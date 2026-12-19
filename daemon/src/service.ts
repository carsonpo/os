import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultStateDir, loadDaemonConfig, saveDaemonConfig } from "./relay-client.ts";

/**
 * macOS `launchd` LaunchAgent manager for the all-in-one `os-daemon`.
 * Installs `~/Library/LaunchAgents/software.os.daemon.plist` so the daemon runs
 * automatically at login, restarts cleanly on failure, and logs to `~/.os-daemon/`.
 */

export const SERVICE_LABEL = "software.os.daemon";

export interface ServicePaths {
  plistPath: string;
  stateDir: string;
  stdoutLog: string;
  stderrLog: string;
  entryScript: string;
  daemonRoot: string;
  bunPath: string;
  binWrapper: string;
}

export function resolveServicePaths(stateDir = defaultStateDir()): ServicePaths {
  const home = homedir();
  const here = dirname(fileURLToPath(import.meta.url));
  const entryScript = resolve(here, "index.ts");
  const daemonRoot = resolve(here, "..");
  const bunPath = process.execPath || join(home, ".bun", "bin", "bun");
  return {
    plistPath: join(home, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`),
    stateDir,
    stdoutLog: join(stateDir, "daemon.log"),
    stderrLog: join(stateDir, "daemon.err.log"),
    entryScript,
    daemonRoot,
    bunPath,
    binWrapper: join(home, ".bun", "bin", "os-daemon"),
  };
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function buildLaunchAgentPlist(paths: ServicePaths): string {
  const home = homedir();
  const pathEnv = [
    join(home, ".bun", "bin"),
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
    <string>${xmlEscape(paths.bunPath)}</string>
    <string>run</string>
    <string>${xmlEscape(paths.entryScript)}</string>
    <string>run</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(paths.daemonRoot)}</string>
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
    <string>${xmlEscape(home)}</string>
    <key>PATH</key>
    <string>${xmlEscape(pathEnv)}</string>
    <key>OS_DAEMON_HOME</key>
    <string>${xmlEscape(paths.stateDir)}</string>
  </dict>
  <key>StandardOutPath</key>
  <string>${xmlEscape(paths.stdoutLog)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(paths.stderrLog)}</string>
</dict>
</plist>
`;
}

function guiDomain(): string {
  const uid = typeof process.getuid === "function" ? process.getuid() : 501;
  return `gui/${uid}`;
}

function runLaunchctl(args: string[]): { ok: boolean; code: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync(["/bin/launchctl", ...args], { stdout: "pipe", stderr: "pipe" });
  return {
    ok: proc.exitCode === 0,
    code: proc.exitCode,
    stdout: Buffer.from(proc.stdout).toString("utf8").trim(),
    stderr: Buffer.from(proc.stderr).toString("utf8").trim(),
  };
}

export function installBinWrapper(paths: ServicePaths): boolean {
  try {
    mkdirSync(dirname(paths.binWrapper), { recursive: true });
    const script = `#!/bin/sh\nexec "${paths.bunPath}" run "${paths.entryScript}" "$@"\n`;
    writeFileSync(paths.binWrapper, script, { encoding: "utf8", mode: 0o755 });
    chmodSync(paths.binWrapper, 0o755);
    return true;
  } catch {
    return false;
  }
}

export interface ServiceStatusInfo {
  supported: boolean;
  label: string;
  installed: boolean;
  loaded: boolean;
  running: boolean;
  pid: number | null;
  plistPath: string;
  stdoutLog: string;
  stderrLog: string;
  binWrapperInstalled: boolean;
  binWrapperPath: string;
  detail: string;
}

export function getServiceStatus(stateDir = defaultStateDir()): ServiceStatusInfo {
  const paths = resolveServicePaths(stateDir);
  if (process.platform !== "darwin") {
    return {
      supported: false,
      label: SERVICE_LABEL,
      installed: false,
      loaded: false,
      running: false,
      pid: null,
      plistPath: paths.plistPath,
      stdoutLog: paths.stdoutLog,
      stderrLog: paths.stderrLog,
      binWrapperInstalled: existsSync(paths.binWrapper),
      binWrapperPath: paths.binWrapper,
      detail: `launchd is macOS-only (current platform: ${process.platform})`,
    };
  }
  const installed = existsSync(paths.plistPath);
  const res = runLaunchctl(["print", `${guiDomain()}/${SERVICE_LABEL}`]);
  if (!res.ok) {
    return {
      supported: true,
      label: SERVICE_LABEL,
      installed,
      loaded: false,
      running: false,
      pid: null,
      plistPath: paths.plistPath,
      stdoutLog: paths.stdoutLog,
      stderrLog: paths.stderrLog,
      binWrapperInstalled: existsSync(paths.binWrapper),
      binWrapperPath: paths.binWrapper,
      detail: installed ? "Installed but not loaded in launchd" : "Not installed",
    };
  }
  const pidMatch = res.stdout.match(/\bpid\s*=\s*(\d+)/);
  const stateMatch = res.stdout.match(/\bstate\s*=\s*(\w+)/);
  const pid = pidMatch ? Number(pidMatch[1]) : null;
  const state = stateMatch ? stateMatch[1] : "unknown";
  const running = Boolean(pid && pid > 0) || state === "running";
  return {
    supported: true,
    label: SERVICE_LABEL,
    installed,
    loaded: true,
    running,
    pid,
    plistPath: paths.plistPath,
    stdoutLog: paths.stdoutLog,
    stderrLog: paths.stderrLog,
    binWrapperInstalled: existsSync(paths.binWrapper),
    binWrapperPath: paths.binWrapper,
    detail: running ? `running (pid ${pid ?? "?"})` : `loaded (${state})`,
  };
}

export function installService(stateDir = defaultStateDir(), relays?: string[]): ServiceStatusInfo {
  if (process.platform !== "darwin") {
    throw new Error(`macOS launchd service install requires darwin (got ${process.platform})`);
  }
  const paths = resolveServicePaths(stateDir);
  mkdirSync(paths.stateDir, { recursive: true });
  mkdirSync(dirname(paths.plistPath), { recursive: true });

  // Ensure config.json exists with all configured relays
  const cur = loadDaemonConfig(stateDir);
  saveDaemonConfig({ relays: relays && relays.length > 0 ? relays : cur.relays, machineName: cur.machineName }, stateDir);

  writeFileSync(paths.plistPath, buildLaunchAgentPlist(paths), { encoding: "utf8", mode: 0o644 });
  installBinWrapper(paths);

  const dom = guiDomain();
  // Unload any previous instance first (ignore error if not currently loaded)
  runLaunchctl(["bootout", `${dom}/${SERVICE_LABEL}`]);
  runLaunchctl(["enable", `${dom}/${SERVICE_LABEL}`]);
  const boot = runLaunchctl(["bootstrap", dom, paths.plistPath]);
  if (!boot.ok) {
    throw new Error(`launchctl bootstrap failed (${boot.code}): ${boot.stderr || boot.stdout}`);
  }
  runLaunchctl(["kickstart", "-k", `${dom}/${SERVICE_LABEL}`]);
  return getServiceStatus(stateDir);
}

export function restartService(stateDir = defaultStateDir()): ServiceStatusInfo {
  if (process.platform !== "darwin") throw new Error("launchd is macOS-only");
  const dom = guiDomain();
  const kick = runLaunchctl(["kickstart", "-k", `${dom}/${SERVICE_LABEL}`]);
  if (!kick.ok) {
    const paths = resolveServicePaths(stateDir);
    if (existsSync(paths.plistPath)) {
      const boot = runLaunchctl(["bootstrap", dom, paths.plistPath]);
      if (!boot.ok) throw new Error(`launchctl restart failed: ${boot.stderr || boot.stdout}`);
    } else {
      throw new Error("Service is not installed. Run `os-daemon service install` first.");
    }
  }
  return getServiceStatus(stateDir);
}

export function stopService(stateDir = defaultStateDir()): ServiceStatusInfo {
  if (process.platform !== "darwin") throw new Error("launchd is macOS-only");
  runLaunchctl(["bootout", `${guiDomain()}/${SERVICE_LABEL}`]);
  return getServiceStatus(stateDir);
}

export function uninstallService(stateDir = defaultStateDir()): ServiceStatusInfo {
  if (process.platform !== "darwin") throw new Error("launchd is macOS-only");
  const paths = resolveServicePaths(stateDir);
  runLaunchctl(["bootout", `${guiDomain()}/${SERVICE_LABEL}`]);
  if (existsSync(paths.plistPath)) unlinkSync(paths.plistPath);
  return getServiceStatus(stateDir);
}

export function readServiceLogs(stateDir = defaultStateDir(), lines = 60): { stdout: string; stderr: string } {
  const paths = resolveServicePaths(stateDir);
  const tail = (p: string): string => {
    if (!existsSync(p)) return "";
    const all = readFileSync(p, "utf8").split("\n");
    return all.slice(-Math.max(1, lines)).join("\n").trim();
  };
  return { stdout: tail(paths.stdoutLog), stderr: tail(paths.stderrLog) };
}
