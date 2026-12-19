#!/usr/bin/env bun
import { hostname } from "node:os";
import { basename, join, resolve } from "node:path";
import { createPairing, openRpcRequest, type DaemonIdentity } from "./crypto.ts";
import {
  addRelaysToConfig,
  DEFAULT_RELAYS,
  defaultStateDir,
  loadDaemonConfig,
  loadOrCreateIdentity,
  normalizeRelayUrl,
  RelayClient,
  RelayHttpError,
} from "./relay-client.ts";
import { DaemonRouter, type DaemonFrameReq } from "./router.ts";
import {
  getServiceStatus,
  installService,
  readServiceLogs,
  restartService,
  stopService,
  uninstallService,
} from "./service.ts";
import { WorkspaceManager } from "./workspaces.ts";

/**
 * All-in-one `os-daemon` CLI for all OS apps:
 *   - code.os.software  (multi-folder coding agents & local code execution)
 *   - climb.os.software (autonomous hill-climbing studio)
 *   - mail.os.software  (zero-knowledge local IMAPS/SMTPS for Gmail & IMAP providers)
 *   - chat.os.software  (sandboxed local Python / Bun / Shell code runner)
 *
 * Usage:
 *   os-daemon link [--all | --relay URL | --relays URL1,URL2] [--name HOST]
 *   os-daemon run  [--relay URL | --relays URL1,URL2]
 *   os-daemon service <install | uninstall | status | restart | stop | logs>
 *   os-daemon status
 *   os-daemon inspect [dir...]
 */

function argVal(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] && !process.argv[idx + 1]!.startsWith("--") ? process.argv[idx + 1]! : undefined;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

function resolveTargetRelays(stateDir: string, defaultAll: boolean): string[] {
  const explicitList = argVal("--relays");
  if (explicitList) {
    return Array.from(
      new Set(
        explicitList
          .split(",")
          .map((s) => normalizeRelayUrl(s))
          .filter((s) => /^https?:\/\//.test(s)),
      ),
    );
  }
  const single = argVal("--relay");
  if (single) return [normalizeRelayUrl(single)];
  if (hasFlag("--all")) return [...DEFAULT_RELAYS];
  if (process.env.OS_RELAY_URLS) {
    const envList = process.env.OS_RELAY_URLS.split(",")
      .map((s) => normalizeRelayUrl(s))
      .filter((s) => /^https?:\/\//.test(s));
    if (envList.length > 0) return Array.from(new Set(envList));
  }
  if (process.env.OS_RELAY_URL) {
    return [normalizeRelayUrl(process.env.OS_RELAY_URL)];
  }
  const cfg = loadDaemonConfig(stateDir);
  if (defaultAll) {
    return Array.from(new Set([...DEFAULT_RELAYS, ...cfg.relays]));
  }
  return cfg.relays;
}

const cmd = process.argv[2] ?? "help";
const stateDir = defaultStateDir();

async function pollRelayLoop(url: string, id: DaemonIdentity, router: DaemonRouter, stopSignal: { stopped: boolean }): Promise<void> {
  const client = new RelayClient(url, id);
  let idleTicks = 0;
  let notifiedUnpaired = false;
  let wasConnected = false;
  let lastErrKey = "";

  while (!stopSignal.stopped) {
    try {
      const frames = await client.pollFrames();
      if (!wasConnected) {
        console.log(`[relay] ${url} connected`);
        wasConnected = true;
      }
      notifiedUnpaired = false;
      lastErrKey = "";
      if (frames.length > 0) {
        idleTicks = 0;
        for (const frame of frames) {
          try {
            const { req, sealReply } = openRpcRequest<DaemonFrameReq>(id, frame);
            console.log(`[rpc ${new URL(url).host}] ${req.t} (${req.id})`);
            const res = await router.handle(req);
            let replyBuf = sealReply(res);
            // Keep frame safely under relay 512 KB cap
            if (replyBuf.length > 480_000) {
              replyBuf = sealReply({
                id: req.id,
                ok: false,
                error: `Response too large (${replyBuf.length} bytes) for single relay frame`,
              });
            }
            await client.sendFrame(replyBuf);
          } catch (err) {
            console.error(`[rpc ${new URL(url).host}] dispatch error: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      } else {
        idleTicks++;
      }
      await Bun.sleep(idleTicks < 10 ? 400 : 1500);
    } catch (err) {
      if (err instanceof RelayHttpError && err.status === 401) {
        wasConnected = false;
        if (!notifiedUnpaired) {
          console.log(`[relay] ${url} not linked yet (401) — run 'os-daemon link' and paste the Pair Code in that app to activate`);
          notifiedUnpaired = true;
        }
        await Bun.sleep(30_000);
      } else if (err instanceof RelayHttpError && err.status === 404) {
        wasConnected = false;
        if (!notifiedUnpaired) {
          console.log(`[relay] ${url} relay endpoint not live yet (404) — will retry periodically`);
          notifiedUnpaired = true;
        }
        await Bun.sleep(60_000);
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg !== lastErrKey) {
          console.error(`[relay ${url}] poll error: ${msg}`);
          lastErrKey = msg;
        }
        await Bun.sleep(5_000);
      }
    }
  }
}

async function main(): Promise<void> {
  if (cmd === "link") {
    const name = argVal("--name") ?? hostname();
    const id = loadOrCreateIdentity(stateDir);
    const pair = createPairing(id, name);
    const relays = resolveTargetRelays(stateDir, true);
    addRelaysToConfig(relays, stateDir, name);

    const results: Array<{ url: string; status: string }> = [];
    for (const url of relays) {
      const client = new RelayClient(url, id);
      try {
        await client.postPairing(pair);
        results.push({ url, status: "published" });
      } catch (err) {
        results.push({ url, status: `offline (${err instanceof Error ? err.message : String(err)})` });
      }
    }

    console.log("OS Daemon Pairing (All-in-One)");
    console.log(`  Machine:   ${pair.name}`);
    console.log(`  Daemon ID: ${id.daemonId}`);
    console.log(`  Pair Code: ${pair.secretCode}`);
    console.log(`  Pair ID:   ${pair.pairId}`);
    console.log("  Relays:");
    for (const r of results) {
      console.log(`    - ${r.url} (${r.status})`);
    }
    console.log("\nPaste the Pair Code into Mail, Chat, Code, or Climb (valid 10 minutes) to link this machine.");
    return;
  }

  if (cmd === "status") {
    const id = loadOrCreateIdentity(stateDir);
    const cfg = loadDaemonConfig(stateDir);
    const svc = getServiceStatus(stateDir);
    console.log(
      JSON.stringify(
        {
          daemonId: id.daemonId,
          stateDir,
          relays: cfg.relays,
          signPk: id.signPkRaw.toString("base64url"),
          service: svc,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === "service") {
    const sub = process.argv[3] ?? "status";
    if (sub === "install") {
      const relays = resolveTargetRelays(stateDir, true);
      const id = loadOrCreateIdentity(stateDir);
      const st = installService(stateDir, relays);
      console.log(`Installed & started ${st.label} (${st.detail})`);
      console.log(`  Daemon ID: ${id.daemonId}`);
      console.log(`  Plist:     ${st.plistPath}`);
      console.log(`  Logs:      ${st.stdoutLog}`);
      if (st.binWrapperInstalled) console.log(`  CLI:       ${st.binWrapperPath}`);
      console.log(`  Relays:    ${relays.join(", ")}`);
      return;
    }
    if (sub === "uninstall") {
      const st = uninstallService(stateDir);
      console.log(`Uninstalled ${st.label} (${st.detail})`);
      return;
    }
    if (sub === "restart") {
      const st = restartService(stateDir);
      console.log(`Restarted ${st.label} (${st.detail})`);
      return;
    }
    if (sub === "stop") {
      const st = stopService(stateDir);
      console.log(`Stopped ${st.label} (${st.detail})`);
      return;
    }
    if (sub === "logs") {
      const lines = Number(argVal("--lines") ?? "60");
      const { stdout, stderr } = readServiceLogs(stateDir, Number.isFinite(lines) ? lines : 60);
      if (stdout) {
        console.log("=== daemon.log ===");
        console.log(stdout);
      }
      if (stderr) {
        console.log("=== daemon.err.log ===");
        console.log(stderr);
      }
      if (!stdout && !stderr) console.log("No service logs yet.");
      return;
    }
    const st = getServiceStatus(stateDir);
    console.log(JSON.stringify(st, null, 2));
    return;
  }

  if (cmd === "inspect") {
    const dirs = process.argv.slice(3).filter((a) => !a.startsWith("--"));
    const targets = (dirs.length > 0 ? dirs : [process.cwd()]).map((p, i) => ({
      alias: basename(resolve(p)).toLowerCase().replace(/[^a-z0-9_-]/g, "-") || `dir-${i + 1}`,
      path: resolve(p),
      role: i === 0 ? "primary" : "companion",
    }));
    const wm = new WorkspaceManager();
    const { Redactor } = await import("./redact.ts");
    const redactor = new Redactor();
    redactor.registerMany(process.env as Record<string, string | undefined>);
    const report = await wm.inspectFolders(targets, (s) => redactor.scrub(s).text);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (cmd === "run") {
    const id = loadOrCreateIdentity(stateDir);
    const relays = resolveTargetRelays(stateDir, false);
    const router = new DaemonRouter({
      ledgerRoot: join(stateDir, "climbs"),
      sandboxRoot: join(stateDir, "sandbox"),
      threadsRoot: join(stateDir, "threads"),
    });
    const stopSignal = { stopped: false };
    const handleStop = (sig: string) => {
      console.log(`os-daemon received ${sig}, shutting down...`);
      stopSignal.stopped = true;
      setTimeout(() => process.exit(0), 250);
    };
    process.on("SIGTERM", () => handleStop("SIGTERM"));
    process.on("SIGINT", () => handleStop("SIGINT"));

    console.log(`os-daemon ${id.daemonId} starting (E2EE multi-relay: ${relays.join(", ")})`);
    await Promise.all(relays.map((url) => pollRelayLoop(url, id, router, stopSignal)));
    return;
  }

  console.log(
    [
      "Usage: os-daemon <command> [options]",
      "",
      "Commands:",
      "  link [--all | --relay URL] [--name HOST]  Publish a 10-min Pair Code across OS apps",
      "  run  [--relay URL | --relays URL1,URL2]   Run multi-relay E2EE daemon in foreground",
      "  service <install|uninstall|status|restart|stop|logs>",
      "                                            Manage macOS launchd background service",
      "  status                                    Show daemon ID, relays, and service status",
      "  inspect [dir...]                          Scan folders for Climb Architect",
    ].join("\n"),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
