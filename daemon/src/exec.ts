import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Redactor } from "./redact.ts";

/**
 * Sandboxed local code execution engine for Chat, Code, and Climb agents inside `os-daemon`.
 * Supports `python`, `bun` (TypeScript/JS), and `shell` (zsh/sh) with:
 *   - Hard wall-clock timeout (default 30s, max 120s)
 *   - Output byte caps (stdout <= 48 KB, stderr <= 24 KB)
 *   - Clean environment stripping (never leaks daemon/shell secrets into ad-hoc agent scripts)
 *   - Fail-closed 7-boundary E2EE Scrub Guard on all stdout & stderr before returning to any LLM
 */

export interface ExecRequest {
  runtime: "python" | "bun" | "shell";
  code: string;
  cwd?: string;
  timeoutMs?: number;
  allowEnvNames?: string[];
  /** Explicitly user-approved secret values injected into this child process only (still armed in Redactor). */
  extraEnv?: Record<string, string>;
}

export interface ExecResult {
  ok: boolean;
  runtime: "python" | "bun" | "shell";
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
  cwd: string;
  stdout: string;
  stderr: string;
  truncated: boolean;
  redactedHits: string[];
}

const SAFE_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "SHELL",
  "LANG",
  "LC_ALL",
  "TERM",
  "TMPDIR",
  "VIRTUAL_ENV",
  "CONDA_PREFIX",
  "PYTHONPATH",
];

function buildSafeEnv(allowExtra: string[] = []): Record<string, string> {
  const out: Record<string, string> = {
    PATH: process.env.PATH || "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
    NO_COLOR: "1",
    PYTHONUNBUFFERED: "1",
  };
  const allow = new Set([...SAFE_ENV_KEYS, ...allowExtra]);
  for (const k of allow) {
    const v = process.env[k];
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

export async function runSandboxedCode(req: ExecRequest, redactor: Redactor, defaultSandboxRoot: string): Promise<ExecResult> {
  const runtime = req.runtime === "python" || req.runtime === "bun" ? req.runtime : "shell";
  const timeoutMs = Math.min(120_000, Math.max(1_000, Number(req.timeoutMs ?? 30_000)));
  const sandboxDir = req.cwd ? resolve(req.cwd) : join(defaultSandboxRoot, `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const ephemeral = !req.cwd;
  if (ephemeral) mkdirSync(sandboxDir, { recursive: true });

  const start = Date.now();
  let tempScript = "";
  let argv: string[];
  if (runtime === "python") {
    tempScript = join(tmpdir(), `os-exec-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.py`);
    writeFileSync(tempScript, req.code, "utf8");
    argv = ["python3", tempScript];
  } else if (runtime === "bun") {
    tempScript = join(tmpdir(), `os-exec-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.ts`);
    writeFileSync(tempScript, req.code, "utf8");
    argv = [process.execPath || "bun", "run", tempScript];
  } else {
    const shellBin = existsSync("/bin/zsh") ? "/bin/zsh" : existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh";
    argv = [shellBin, "-c", req.code];
  }

  let timedOut = false;
  let exitCode = -1;
  let rawStdout = "";
  let rawStderr = "";
  let truncated = false;

  try {
    const proc = Bun.spawn(argv, {
      cwd: sandboxDir,
      env: { ...buildSafeEnv(req.allowEnvNames), ...(req.extraEnv ?? {}) },
      stdout: "pipe",
      stderr: "pipe",
    });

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
    exitCode = timedOut ? 124 : code;

    const maxOut = 48_000;
    const maxErr = 24_000;
    const outBytes = new Uint8Array(outBuf);
    const errBytes = new Uint8Array(errBuf);
    if (outBytes.length > maxOut) {
      truncated = true;
      rawStdout = Buffer.from(outBytes.subarray(0, maxOut)).toString("utf8") + "\n… [stdout truncated]";
    } else {
      rawStdout = Buffer.from(outBytes).toString("utf8");
    }
    if (errBytes.length > maxErr) {
      truncated = true;
      rawStderr = Buffer.from(errBytes.subarray(0, maxErr)).toString("utf8") + "\n… [stderr truncated]";
    } else {
      rawStderr = Buffer.from(errBytes).toString("utf8");
    }
  } finally {
    if (tempScript) {
      try {
        rmSync(tempScript, { force: true });
      } catch {
        // ignore
      }
    }
    if (ephemeral) {
      try {
        rmSync(sandboxDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }

  const scrubbedOut = redactor.scrub(rawStdout);
  const scrubbedErr = redactor.scrub(rawStderr);
  const hits = Array.from(new Set([...scrubbedOut.hits, ...scrubbedErr.hits]));

  return {
    ok: !timedOut && exitCode === 0,
    runtime,
    exitCode,
    timedOut,
    durationMs: Date.now() - start,
    cwd: sandboxDir,
    stdout: scrubbedOut.text,
    stderr: scrubbedErr.text,
    truncated,
    redactedHits: hits,
  };
}
