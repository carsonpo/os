#!/usr/bin/env bun
/**
 * Pure-Mote launcher & macOS launchd service manager for `os-daemon` (`mote build --lib`).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname, homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as dm from "../dist/lib.js";

const SERVICE_LABEL = "software.os.daemon";
const cmd = process.argv[2] ?? "status";
const sub = process.argv[3] ?? "";
const homeDir = homedir();
const stateDir = process.env.OS_DAEMON_HOME || join(homeDir, ".os-daemon");
const here = dirname(fileURLToPath(import.meta.url));
const daemonRoot = resolve(here, "..");
const entryScript = resolve(here, "os-daemon.mjs");
const plistPath = join(homeDir, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`);
const stdoutLog = join(stateDir, "daemon.log");
const stderrLog = join(stateDir, "daemon.err.log");
const bunPath = process.execPath || join(homeDir, ".bun", "bin", "bun");
const binWrapper = join(homeDir, ".bun", "bin", "os-daemon");

const xmlEscape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const guiDomain = () => `gui/${typeof process.getuid === "function" ? process.getuid() : 501}`;
const runLaunchctl = (args) => {
  const p = Bun.spawnSync(["/bin/launchctl", ...args], { stdout: "pipe", stderr: "pipe" });
  return {
    ok: p.exitCode === 0,
    code: p.exitCode,
    stdout: Buffer.from(p.stdout).toString("utf8").trim(),
    stderr: Buffer.from(p.stderr).toString("utf8").trim(),
  };
};

const buildPlist = () => {
  const pathEnv = [
    join(homeDir, ".bun", "bin"),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ].join(":");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(SERVICE_LABEL)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(bunPath)}</string>
    <string>${xmlEscape(entryScript)}</string>
    <string>run</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(daemonRoot)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${xmlEscape(homeDir)}</string>
    <key>PATH</key>
    <string>${xmlEscape(pathEnv)}</string>
    <key>OS_DAEMON_HOME</key>
    <string>${xmlEscape(stateDir)}</string>
  </dict>
  <key>StandardOutPath</key>
  <string>${xmlEscape(stdoutLog)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(stderrLog)}</string>
</dict>
</plist>
`;
};

if (cmd === "status") {
  const id = await dm.dmLoadOrCreateIdentity(stateDir);
  const cfg = await dm.dmLoadConfig(stateDir);
  console.log(JSON.stringify({ engine: "mote-lib", daemonId: id.daemonId, stateDir, relays: cfg.relays }, null, 2));
} else if (cmd === "link") {
  const nameIdx = process.argv.indexOf("--name");
  const name = nameIdx >= 0 && process.argv[nameIdx + 1] ? process.argv[nameIdx + 1] : hostname();
  const cfg = await dm.dmLoadConfig(stateDir);
  const res = await dm.dmLinkAll(stateDir, name, cfg.relays);
  console.log("OS Daemon Pairing (Pure Mote Engine)");
  console.log(`  Machine:   ${res.machine}`);
  console.log(`  Daemon ID: ${res.daemonId}`);
  console.log(`  Pair Code: ${res.pairCode}`);
  console.log(`  Pair ID:   ${res.pairId}`);
  console.log("  Relays:");
  for (const r of res.relays) console.log(`    - ${r.url} (${r.status})`);
} else if (cmd === "service") {
  const dom = guiDomain();
  const target = `${dom}/${SERVICE_LABEL}`;
  if (sub === "install") {
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(dirname(plistPath), { recursive: true });
    writeFileSync(plistPath, buildPlist(), "utf8");
    try {
      mkdirSync(dirname(binWrapper), { recursive: true });
      writeFileSync(binWrapper, `#!/bin/sh\nexec ${JSON.stringify(bunPath)} ${JSON.stringify(entryScript)} "$@"\n`, "utf8");
      chmodSync(binWrapper, 0o755);
    } catch {}
    runLaunchctl(["bootout", target]);
    await Bun.sleep(600);
    const boot = runLaunchctl(["bootstrap", dom, plistPath]);
    if (!boot.ok) {
      // If already bootstrapped, kickstart in place
      const ks = runLaunchctl(["kickstart", "-k", target]);
      if (!ks.ok) {
        console.error(`launchctl bootstrap failed: ${boot.stderr || boot.stdout}`);
        process.exit(1);
      }
    } else {
      runLaunchctl(["kickstart", "-k", target]);
    }
    console.log(`Installed & started ${SERVICE_LABEL} (pure-Mote engine) -> ${plistPath}`);
  } else if (sub === "restart") {
    const r = runLaunchctl(["kickstart", "-k", target]);
    console.log(r.ok ? `Restarted ${SERVICE_LABEL}` : `Restart failed: ${r.stderr || r.stdout}`);
  } else if (sub === "uninstall") {
    runLaunchctl(["bootout", target]);
    if (existsSync(plistPath)) unlinkSync(plistPath);
    console.log(`Uninstalled ${SERVICE_LABEL}`);
  } else if (sub === "logs") {
    const tail = (p) => (existsSync(p) ? readFileSync(p, "utf8").split("\n").slice(-60).join("\n") : "(empty)");
    console.log(`=== ${stdoutLog} ===\n${tail(stdoutLog)}\n=== ${stderrLog} ===\n${tail(stderrLog)}`);
  } else {
    const st = runLaunchctl(["print", target]);
    console.log(st.ok ? `Running (${SERVICE_LABEL}, pure-Mote)\n${st.stdout.split("\n").slice(0, 12).join("\n")}` : `Not running (${SERVICE_LABEL})`);
  }
} else if (cmd === "run") {
  const id = await dm.dmLoadOrCreateIdentity(stateDir);
  const cfg = await dm.dmLoadConfig(stateDir);
  const mem = {};
  try { await dm.dmStartEnvWatch(homeDir, mem); } catch {}
  console.log(`os-daemon (pure Mote + Climb Engine) ${id.daemonId} polling: ${cfg.relays.join(", ")}`);

  const pollLoop = async (url) => {
    let idle = 0;
    let warned = false;
    let connected = false;
    while (true) {
      const r = await dm.dmPollOneRelay(id, stateDir, homeDir, mem, url);
      if (r.status === 200) {
        if (!connected) {
          console.log(`[relay] ${url} connected`);
          connected = true;
        }
        warned = false;
        idle = r.handled > 0 ? 0 : idle + 1;
        await Bun.sleep(idle < 10 ? 400 : 1500);
      } else if (r.status === 401 || r.status === 404) {
        connected = false;
        if (!warned) {
          console.log(`[relay] ${url} not linked yet (${r.status}) — run 'os-daemon link' to activate`);
          warned = true;
        }
        await Bun.sleep(30_000);
      } else {
        await Bun.sleep(5_000);
      }
    }
  };

  const inFlightAgents = new Set();
  const MAX_CONCURRENT_AGENTS = 6;

  const climbLoop = async () => {
    while (true) {
      try {
        const plan = await dm.dmClimbSyncAndPlan(id, stateDir, homeDir, mem);
        for (const item of plan?.ready ?? []) {
          const key = `${item.climbId}:${item.slug}`;
          if (inFlightAgents.has(key) || inFlightAgents.size >= MAX_CONCURRENT_AGENTS) continue;
          inFlightAgents.add(key);
          // Run each agent concurrently without blocking sync, measurements, fleet, or sibling workers!
          Promise.resolve()
            .then(() => dm.dmClimbRunOneAgent(id, stateDir, homeDir, mem, item.climbId, item.slug, item.account))
            .catch((err) => console.error(`[climb-agent ${key}]`, err?.message ?? String(err)))
            .finally(() => inFlightAgents.delete(key));
        }
      } catch (err) {
        console.error("[climb-sync]", err?.message ?? String(err));
      }
      await Bun.sleep(2000);
    }
  };

  await Promise.all([...cfg.relays.map(pollLoop), climbLoop()]);
} else {
  console.log("Usage: os-daemon <status | link | run | service <install|status|logs|restart|uninstall>>");
}
