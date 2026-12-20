import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { Redactor } from "./redact.ts";

/**
 * Zero-config SSH node discovery (`~/.ssh/config` + `Include` globs, never leaking key paths),
 * incremental `rsync` workspace mirroring (respecting `.gitignore` while preserving remote venvs
 * and build outputs), and non-interactive SSH command execution with safe stdin secret injection
 * and fail-closed Scrub Guard redaction.
 */

export interface SshHostInfo {
  alias: string;
  hostName?: string;
  user?: string;
  port?: number;
  source: "ssh_config" | "registered";
}

const SSH_LINE_RE = /^\s*([A-Za-z]+)\s+(.*)$/;

function expandIncludeGlob(token: string, baseDir: string, home: string): string[] {
  const resolved = token.startsWith("~/")
    ? join(home, token.slice(2))
    : isAbsolute(token)
      ? token
      : join(baseDir, token);

  if (!resolved.includes("*") && !resolved.includes("?")) {
    try {
      return existsSync(resolved) && statSync(resolved).isFile() ? [resolved] : [];
    } catch {
      return [];
    }
  }

  const parent = dirname(resolved);
  const pat = basename(resolved);
  if (!existsSync(parent)) return [];
  const rx = new RegExp(
    `^${pat.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`,
  );
  try {
    return readdirSync(parent)
      .filter((name) => rx.test(name))
      .map((name) => join(parent, name))
      .filter((full) => {
        try {
          return statSync(full).isFile();
        } catch {
          return false;
        }
      })
      .sort();
  } catch {
    return [];
  }
}

/**
 * Parses an OpenSSH config file (following `Include` up to depth 3).
 * Never surfaces `IdentityFile` or other private key paths.
 */
export function parseSshConfigText(
  text: string,
  opts: { baseDir?: string; homeDir?: string; depth?: number } = {},
): SshHostInfo[] {
  const home = opts.homeDir ?? homedir();
  const baseDir = opts.baseDir ?? join(home, ".ssh");
  const depth = opts.depth ?? 0;
  const hosts: SshHostInfo[] = [];
  let current: SshHostInfo[] = [];

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trimEnd();
    if (!line.trim()) continue;
    const m = SSH_LINE_RE.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const val = m[2]!.trim().replace(/^=\s*/, "");

    if (key === "host") {
      current = [];
      for (const pat of val.split(/\s+/).filter(Boolean)) {
        if (/[*?!]/.test(pat)) continue;
        const h: SshHostInfo = { alias: pat, source: "ssh_config" };
        current.push(h);
        hosts.push(h);
      }
      continue;
    }

    if (key === "include" && depth < 3) {
      for (const tok of val.split(/\s+/).filter(Boolean)) {
        for (const file of expandIncludeGlob(tok, baseDir, home)) {
          try {
            hosts.push(...parseSshConfigText(readFileSync(file, "utf8"), { baseDir, homeDir: home, depth: depth + 1 }));
          } catch {
            // Skip unreadable include safely
          }
        }
      }
      continue;
    }

    for (const h of current) {
      if (key === "hostname" && !h.hostName) h.hostName = val;
      else if (key === "user" && !h.user) h.user = val;
      else if (key === "port" && !h.port) h.port = Number(val) || undefined;
    }
  }

  // Deduplicate by alias (first match wins, matching OpenSSH semantics)
  const seen = new Set<string>();
  return hosts.filter((h) => {
    if (seen.has(h.alias)) return false;
    seen.add(h.alias);
    return true;
  });
}

export function discoverSshHosts(homeDir = homedir()): SshHostInfo[] {
  const sshDir = join(homeDir, ".ssh");
  const cfgPath = join(sshDir, "config");
  if (!existsSync(cfgPath)) return [];
  try {
    return parseSshConfigText(readFileSync(cfgPath, "utf8"), { baseDir: sshDir, homeDir });
  } catch {
    return [];
  }
}

export function isValidNodeName(node: string): boolean {
  return /^[a-zA-Z0-9._@:-]{1,128}$/.test(node.trim()) && !node.trim().startsWith("-");
}

export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

/**
 * Builds the `rsync` argument vector for mirroring a local workspace directory onto a remote SSH
 * node. Preserves `.gitignore`'d artifacts, `.git`, `.venv`, `node_modules`, and `target` on the
 * destination so remote build caches survive across runs.
 */
export function buildRsyncArgs(opts: {
  localDir: string;
  node: string;
  remoteDir: string;
  direction?: "push" | "pull";
  deleteRemoved?: boolean;
  extraExcludes?: string[];
}): string[] {
  const localNorm = resolve(opts.localDir).replace(/\/+$/, "");
  const remoteNorm = opts.remoteDir.replace(/\/+$/, "");
  const sshCmd = "ssh -T -o BatchMode=yes -o ConnectTimeout=12 -o ServerAliveInterval=15";
  const excludes = [".git", ".venv", "venv", "node_modules", "target", "__pycache__", ...(opts.extraExcludes ?? [])];

  const args = ["-az", "--compress", "-e", sshCmd];
  if (opts.direction !== "pull") {
    // Respect project .gitignore when pushing code so build outputs & datasets aren't overwritten
    if (existsSync(join(localNorm, ".gitignore"))) {
      args.push("--filter=:- .gitignore");
    }
    if (opts.deleteRemoved) args.push("--delete-after");
  }
  for (const ex of excludes) {
    args.push("--exclude", ex);
  }

  if (opts.direction === "pull") {
    args.push(`${opts.node}:${remoteNorm}/`, `${localNorm}/`);
  } else {
    args.push(`${localNorm}/`, `${opts.node}:${remoteNorm}/`);
  }
  return args;
}

export async function runRsyncTransfer(
  opts: {
    localDir: string;
    node: string;
    remoteDir: string;
    direction?: "push" | "pull";
    deleteRemoved?: boolean;
    extraExcludes?: string[];
    timeoutMs?: number;
  },
  redactor: Redactor,
): Promise<{ ok: boolean; durationMs: number; stdout: string; stderr: string; exitCode: number }> {
  const node = opts.node.trim();
  if (!isValidNodeName(node)) throw new Error(`Invalid SSH node name: ${opts.node}`);
  const timeoutMs = Math.min(300_000, Math.max(5_000, Number(opts.timeoutMs ?? 60_000)));
  const start = Date.now();

  // Ensure remote destination directory exists before pushing
  if (opts.direction !== "pull") {
    const mk = Bun.spawnSync(
      ["ssh", "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=12", node, `mkdir -p ${shellQuote(opts.remoteDir)}`],
      { stdout: "pipe", stderr: "pipe" },
    );
    if (mk.exitCode !== 0) {
      const errTxt = redactor.scrub(Buffer.from(mk.stderr).toString("utf8")).text;
      return {
        ok: false,
        durationMs: Date.now() - start,
        stdout: "",
        stderr: `SSH mkdir failed on ${node}: ${errTxt.slice(0, 2000)}`,
        exitCode: mk.exitCode,
      };
    }
  }

  const args = buildRsyncArgs(opts);
  const proc = Bun.spawn(["rsync", ...args], { stdout: "pipe", stderr: "pipe" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }, timeoutMs);

  const [outBuf, errBuf, code] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).arrayBuffer(),
    proc.exited,
  ]);
  clearTimeout(timer);

  const stdout = redactor.scrub(Buffer.from(outBuf).toString("utf8").slice(0, 16_000)).text;
  const stderr = redactor.scrub(Buffer.from(errBuf).toString("utf8").slice(0, 16_000)).text;
  const exitCode = timedOut ? 124 : code;
  return {
    ok: !timedOut && exitCode === 0,
    durationMs: Date.now() - start,
    stdout,
    stderr: timedOut ? `${stderr}\n[rsync timed out after ${timeoutMs}ms]`.trim() : stderr,
    exitCode,
  };
}

/**
 * Builds a POSIX shell script passed over `ssh` stdin (NEVER via argv, so secrets never show up in
 * `ps aux` or remote shell history) that exports explicitly granted secrets and executes the user's
 * command inside `remoteDir`.
 */
export function buildRemoteStdinScript(opts: {
  runtime: "python" | "bun" | "shell";
  code: string;
  remoteDir: string;
  injectedEnv?: Record<string, string>;
}): string {
  const lines: string[] = ["set -o pipefail 2>/dev/null || true"];
  lines.push(`mkdir -p ${shellQuote(opts.remoteDir)} && cd ${shellQuote(opts.remoteDir)}`);
  for (const [k, v] of Object.entries(opts.injectedEnv ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
    lines.push(`export ${k}=${shellQuote(v)}`);
  }
  const b64 = Buffer.from(opts.code, "utf8").toString("base64");
  if (opts.runtime === "python") {
    lines.push(`python3 -c "import base64,sys; exec(compile(base64.b64decode('${b64}').decode('utf-8'), '<os-remote>', 'exec'))"`);
  } else if (opts.runtime === "bun") {
    lines.push(`TMPF=$(mktemp /tmp/os-bun-XXXXXX.ts) && printf '%s' '${b64}' | base64 -d > "$TMPF" && bun run "$TMPF"; RC=$?; rm -f "$TMPF"; exit $RC`);
  } else {
    lines.push(opts.code);
  }
  return `${lines.join("\n")}\n`;
}

export interface RemoteExecResult {
  ok: boolean;
  node: string;
  remoteDir: string;
  synced: boolean;
  syncMs: number;
  runtime: "python" | "bun" | "shell";
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  injectedSecretNames: string[];
  redactedHits: string[];
}

export async function runRemoteSshCode(
  opts: {
    node: string;
    runtime: "python" | "bun" | "shell";
    code: string;
    localSyncDir?: string;
    remoteDir?: string;
    sync?: boolean;
    timeoutMs?: number;
    injectedEnv?: Record<string, string>;
  },
  redactor: Redactor,
): Promise<RemoteExecResult> {
  const node = opts.node.trim();
  if (!isValidNodeName(node)) throw new Error(`Invalid SSH node name: ${opts.node}`);
  const timeoutMs = Math.min(300_000, Math.max(1_000, Number(opts.timeoutMs ?? 60_000)));
  const remoteDir =
    opts.remoteDir?.trim() ||
    (opts.localSyncDir ? `~/os-work/${basename(resolve(opts.localSyncDir)).replace(/[^a-zA-Z0-9._-]/g, "-")}` : "~/os-work/scratch");

  let synced = false;
  let syncMs = 0;
  if (opts.sync !== false && opts.localSyncDir) {
    const syncRes = await runRsyncTransfer(
      { localDir: opts.localSyncDir, node, remoteDir, direction: "push", timeoutMs: Math.min(timeoutMs, 90_000) },
      redactor,
    );
    syncMs = syncRes.durationMs;
    if (!syncRes.ok) {
      return {
        ok: false,
        node,
        remoteDir,
        synced: false,
        syncMs,
        runtime: opts.runtime,
        exitCode: syncRes.exitCode,
        timedOut: syncRes.exitCode === 124,
        durationMs: syncMs,
        stdout: syncRes.stdout,
        stderr: `Workspace rsync to ${node}:${remoteDir} failed: ${syncRes.stderr}`,
        truncated: false,
        injectedSecretNames: Object.keys(opts.injectedEnv ?? {}),
        redactedHits: [],
      };
    }
    synced = true;
  }

  const script = buildRemoteStdinScript({
    runtime: opts.runtime,
    code: opts.code,
    remoteDir,
    injectedEnv: opts.injectedEnv,
  });

  const start = Date.now();
  let timedOut = false;
  const proc = Bun.spawn(
    ["ssh", "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15", node, "sh -s"],
    {
      stdin: new Blob([script]),
      stdout: "pipe",
      stderr: "pipe",
    },
  );

  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }, timeoutMs);

  const [outBuf, errBuf, code] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).arrayBuffer(),
    proc.exited,
  ]);
  clearTimeout(timer);

  const maxOut = 48_000;
  const maxErr = 24_000;
  const outBytes = new Uint8Array(outBuf);
  const errBytes = new Uint8Array(errBuf);
  const truncated = outBytes.byteLength > maxOut || errBytes.byteLength > maxErr;
  const rawOut = Buffer.from(outBytes.subarray(0, maxOut)).toString("utf8");
  const rawErr = Buffer.from(errBytes.subarray(0, maxErr)).toString("utf8");

  // Fail-closed 7-boundary Scrub Guard on ALL remote stdout & stderr!
  const cleanOut = redactor.scrub(rawOut);
  const cleanErr = redactor.scrub(rawErr);
  const hits = Array.from(new Set([...cleanOut.hits, ...cleanErr.hits]));
  const exitCode = timedOut ? 124 : code;

  return {
    ok: !timedOut && exitCode === 0,
    node,
    remoteDir,
    synced,
    syncMs,
    runtime: opts.runtime,
    exitCode,
    timedOut,
    durationMs: Date.now() - start,
    stdout: cleanOut.text,
    stderr: timedOut ? `${cleanErr.text}\n[remote ssh execution timed out after ${timeoutMs}ms]`.trim() : cleanErr.text,
    truncated,
    injectedSecretNames: Object.keys(opts.injectedEnv ?? {}),
    redactedHits: hits,
  };
}

export interface SshProbeResult {
  alias: string;
  hostName?: string;
  user?: string;
  port?: number;
  online: boolean;
  latencyMs: number;
  remoteHost: string;
  os: string;
  load: string;
  gpu: string;
  liaison: "ssh-direct" | "offline";
  error?: string;
}

/** Fast non-interactive SSH health & liaison probe (<= 6s timeout). */
export async function probeSshHost(host: SshHostInfo, redactor: Redactor, timeoutMs = 6_000): Promise<SshProbeResult> {
  const start = Date.now();
  const cmd =
    `printf 'H=%s\\n' "$(hostname 2>/dev/null || echo unknown)"; ` +
    `printf 'O=%s\\n' "$(uname -sm 2>/dev/null || echo unknown)"; ` +
    `printf 'L=%s\\n' "$(uptime 2>/dev/null | sed 's/.*load average[s]*: //')"; ` +
    `printf 'G=%s\\n' "$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -n 4 | paste -sd ',' - || true)"`;
  const proc = Bun.spawn(
    ["ssh", "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "-o", "StrictHostKeyChecking=accept-new", host.alias, cmd],
    { stdout: "pipe", stderr: "pipe" },
  );
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }, timeoutMs);

  const [outBuf, errBuf, code] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).arrayBuffer(),
    proc.exited,
  ]);
  clearTimeout(timer);
  const latencyMs = Date.now() - start;

  if (timedOut || code !== 0) {
    const errTxt = redactor.scrub(Buffer.from(errBuf).toString("utf8").trim()).text.slice(0, 240);
    return {
      alias: host.alias,
      hostName: host.hostName,
      user: host.user,
      port: host.port,
      online: false,
      latencyMs,
      remoteHost: "",
      os: "",
      load: "",
      gpu: "",
      liaison: "offline",
      error: timedOut ? "SSH probe timed out" : errTxt || `exit ${code}`,
    };
  }

  const out = redactor.scrub(Buffer.from(outBuf).toString("utf8")).text;
  const kv = new Map<string, string>();
  for (const line of out.split(/\r?\n/)) {
    const idx = line.indexOf("=");
    if (idx > 0) kv.set(line.slice(0, idx), line.slice(idx + 1).trim());
  }
  return {
    alias: host.alias,
    hostName: host.hostName,
    user: host.user,
    port: host.port,
    online: true,
    latencyMs,
    remoteHost: kv.get("H") ?? host.alias,
    os: kv.get("O") ?? "",
    load: kv.get("L") ?? "",
    gpu: kv.get("G") ?? "",
    liaison: "ssh-direct",
  };
}
