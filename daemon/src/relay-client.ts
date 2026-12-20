import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { b32Encode, generateDaemonIdentity, sha256, type DaemonIdentity, type PairingBundle } from "./crypto.ts";

/**
 * Persistent daemon identity (~/.os-daemon/identity.json, mode 0600),
 * multi-relay config (~/.os-daemon/config.json), and Ed25519-signed HTTP relay client
 * for code.os.software, climb.os.software, mail.os.software, and chat.os.software.
 */

export const DEFAULT_RELAYS = [
  "https://id.os.software",
  "https://code.os.software",
  "https://climb.os.software",
  "https://mail.os.software",
  "https://chat.os.software",
] as const;

export interface DaemonConfig {
  relays: string[];
  machineName?: string;
}

export class RelayHttpError extends Error {
  constructor(
    readonly status: number,
    readonly endpoint: string,
    readonly detail: string,
  ) {
    super(`Relay ${endpoint} failed (${status}): ${detail}`);
    this.name = "RelayHttpError";
  }
}

export function normalizeRelayUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

export function loadDaemonConfig(stateDir = defaultStateDir()): DaemonConfig {
  mkdirSync(stateDir, { recursive: true });
  const file = join(stateDir, "config.json");
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<DaemonConfig>;
      const relays = Array.isArray(parsed.relays)
        ? Array.from(new Set(parsed.relays.map((r) => normalizeRelayUrl(String(r))).filter((r) => /^https?:\/\//.test(r))))
        : [];
      return {
        relays: relays.length > 0 ? relays : [...DEFAULT_RELAYS],
        machineName: typeof parsed.machineName === "string" ? parsed.machineName : undefined,
      };
    } catch {
      // fall through to defaults
    }
  }
  return { relays: [...DEFAULT_RELAYS] };
}

export function saveDaemonConfig(cfg: DaemonConfig, stateDir = defaultStateDir()): DaemonConfig {
  mkdirSync(stateDir, { recursive: true });
  const normalized: DaemonConfig = {
    relays: Array.from(new Set(cfg.relays.map((r) => normalizeRelayUrl(r)).filter((r) => /^https?:\/\//.test(r)))),
    machineName: cfg.machineName,
  };
  if (normalized.relays.length === 0) normalized.relays = [...DEFAULT_RELAYS];
  const file = join(stateDir, "config.json");
  writeFileSync(file, JSON.stringify(normalized, null, 2), { encoding: "utf8", mode: 0o600 });
  return normalized;
}

export function addRelaysToConfig(urls: string[], stateDir = defaultStateDir(), machineName?: string): DaemonConfig {
  const cur = loadDaemonConfig(stateDir);
  const next = new Set<string>(cur.relays);
  for (const u of urls) {
    const clean = normalizeRelayUrl(u);
    if (/^https?:\/\//.test(clean)) next.add(clean);
  }
  return saveDaemonConfig({ relays: Array.from(next), machineName: machineName ?? cur.machineName }, stateDir);
}

interface SavedIdentity {
  signPrivPem: string;
  xPrivPem: string;
  name?: string;
}

export function defaultStateDir(): string {
  return process.env.OS_DAEMON_HOME || join(homedir(), ".os-daemon");
}

export function loadOrCreateIdentity(stateDir = defaultStateDir()): DaemonIdentity {
  mkdirSync(stateDir, { recursive: true });
  const file = join(stateDir, "identity.json");
  if (existsSync(file)) {
    const raw = JSON.parse(readFileSync(file, "utf8")) as SavedIdentity;
    const signPrivate = createPrivateKey(raw.signPrivPem);
    const signPublic = createPublicKey(signPrivate);
    const xPrivate = createPrivateKey(raw.xPrivPem);
    const xPublic = createPublicKey(xPrivate);
    const signPkRaw = Buffer.from(signPublic.export({ type: "spki", format: "der" }).subarray(-32));
    const xPkRaw = Buffer.from(xPublic.export({ type: "spki", format: "der" }).subarray(-32));
    const daemonId = b32Encode(sha256(signPkRaw).subarray(0, 16));
    return { signPublic, signPrivate, xPublic, xPrivate, signPkRaw, xPkRaw, daemonId };
  }
  const id = generateDaemonIdentity();
  const saved: SavedIdentity = {
    signPrivPem: id.signPrivate.export({ type: "pkcs8", format: "pem" }).toString(),
    xPrivPem: id.xPrivate.export({ type: "pkcs8", format: "pem" }).toString(),
  };
  writeFileSync(file, JSON.stringify(saved, null, 2), { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // ignore on platforms without chmod
  }
  return id;
}

export function signRelayMessage(id: DaemonIdentity, msg: string): string {
  return sign(null, Buffer.from(msg, "utf8"), id.signPrivate).toString("base64url");
}

export class RelayClient {
  constructor(
    readonly baseUrl: string,
    readonly identity: DaemonIdentity,
  ) {}

  private url(path: string): string {
    return `${this.baseUrl.replace(/\/+$/, "")}${path}`;
  }

  async postPairing(bundle: PairingBundle): Promise<void> {
    const body = JSON.stringify({
      id: this.identity.daemonId,
      name: bundle.name,
      signPk: bundle.signPkB64u,
      xPk: bundle.xPkB64u,
      tag: bundle.tagHex,
    });
    const res = await fetch(this.url("/v1/daemon/pair"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: bundle.pairId, body }),
    });
    if (!res.ok) {
      throw new RelayHttpError(res.status, "/v1/daemon/pair", (await res.text()).slice(0, 200));
    }
  }

  async sendFrame(ct: Buffer): Promise<string> {
    const ts = Date.now();
    const ctB64u = ct.toString("base64url");
    const sigB64u = signRelayMessage(this.identity, `os/v1/daemon-send|${this.identity.daemonId}|${ts}|${ctB64u}`);
    const res = await fetch(this.url("/v1/daemon/send"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ daemonId: this.identity.daemonId, ts, ctB64u, sigB64u }),
    });
    if (!res.ok) {
      throw new RelayHttpError(res.status, "/v1/daemon/send", (await res.text()).slice(0, 200));
    }
    const j = (await res.json()) as { id?: string };
    return j.id ?? "";
  }

  async pollFrames(): Promise<Buffer[]> {
    const ts = Date.now();
    const sigB64u = signRelayMessage(this.identity, `os/v1/daemon-poll|${this.identity.daemonId}|${ts}`);
    const res = await fetch(this.url("/v1/daemon/poll"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ daemonId: this.identity.daemonId, ts, sigB64u }),
    });
    if (!res.ok) {
      throw new RelayHttpError(res.status, "/v1/daemon/poll", (await res.text()).slice(0, 200));
    }
    const j = (await res.json()) as { frames?: string[] };
    return (j.frames ?? []).map((b64) => Buffer.from(b64, "base64url"));
  }
}
