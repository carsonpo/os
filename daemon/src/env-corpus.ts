import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

/**
 * Local Secret Corpus Discovery for os-daemon (exact parity with megaclimb/src/vault.mote
 * and conmigo/apps/server/src/llm/secrets.ts, plus attached workspace `.env*` discovery).
 *
 * Security invariant: Raw secret values stay strictly inside daemon memory and are NEVER
 * sent in discovery listings—only variable names, sources, lengths, and masked previews.
 */

export const MIN_SECRET_LEN = 8;
const MAX_KEY_BYTES = 65_536;
const MAX_FILE_BYTES = 1_048_576;

const PUBLIC_NAMES = new Set([
  "AWS_REGION",
  "AWS_DEFAULT_REGION",
  "AWS_PROFILE",
  "NEBIUS_PROFILE",
  "PATH",
  "HOME",
  "EDITOR",
  "LANG",
  "ACCOUNT",
  "REG",
  "GOOGLE_OAUTH_CLIENT_ID",
  "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
  "HF_XET_HIGH_PERFORMANCE",
  "HF_HUB_ENABLE_HF_TRANSFER",
]);

const PUBLIC_ENDS = ["_URL", "_HOST", "_PORT", "_REGION", "_PROFILE", "_MODEL", "_ENDPOINT", "_BUCKET", "_ACCOUNT_ID"];
const SECRETISH_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|SIGNING|HASH/i;

export interface DiscoveredSecret {
  id: string;
  name: string;
  value: string;
  source: string;
  len: number;
  preview: string;
  suggested: boolean;
  blacklisted: boolean;
  isPublic: boolean;
  tooShort: boolean;
  pem?: boolean;
}

export type DiscoveredSecretMeta = Omit<DiscoveredSecret, "value">;

export function embedsCredentials(value: string): boolean {
  return /:\/\/[^/\s:@]+:[^/\s@]+@/.test(value);
}

export function isPublicVar(name: string, value: string): boolean {
  if (embedsCredentials(value)) return false;
  if (PUBLIC_NAMES.has(name)) return true;
  return PUBLIC_ENDS.some((end) => name.endsWith(end));
}

/** Hard blacklist (code, not config — always scrubbed, cannot be disabled in UI). */
export function isBlacklistedSecret(name: string, value: string): boolean {
  if (/^STRIPE_/i.test(name)) return true;
  if (/^(sk|rk)_live_/.test(value)) return true;
  return name === "ssh:id_ed25519" || name === "ssh:id_rsa";
}

function unquoteOnce(value: string): string {
  if (value.length < 2) return value;
  const q = value[0];
  if ((q === '"' || q === "'") && value.endsWith(q)) return value.slice(1, -1);
  return value;
}

function parseEnvValue(raw: string): string {
  const v = raw.trim();
  if (!v) return "";
  const q = v[0];
  if (q === '"' || q === "'") {
    const close = v.indexOf(q, 1);
    if (close > 0 && (close === v.length - 1 || /^\s+#|^\s*;?\s*$/.test(v.slice(close + 1)))) {
      return v.slice(1, close);
    }
    return unquoteOnce(v);
  }
  const commentIdx = v.search(/\s#/);
  return commentIdx >= 0 ? v.slice(0, commentIdx).trim() : v;
}

export function parseEnvText(text: string): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (/^export\s+/.test(line)) line = line.replace(/^export\s+/, "").trim();
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const name = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    const value = parseEnvValue(line.slice(eq + 1));
    if (!value) continue;
    out.push({ name, value });
  }
  return out;
}

export function extractPemBodies(text: string): string[] {
  if (!text.includes("PRIVATE KEY-----")) return [];
  const out: string[] = [];
  let body = "";
  let inside = false;
  for (const rawLine of text.replaceAll("\\n", "\n").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("-----BEGIN ")) {
      inside = line.includes("PRIVATE KEY-----");
      body = "";
    } else if (line.startsWith("-----END ")) {
      if (inside && body) out.push(body);
      inside = false;
      body = "";
    } else if (inside && !line.includes(":")) {
      body += line.replaceAll(" ", "");
    }
  }
  if (inside && body) out.push(body);
  return out;
}

function tokenLike(value: string): boolean {
  if (value.length < 16) return false;
  if (!/^[A-Za-z0-9_\-+/=.~]+$/.test(value)) return false;
  if (value.startsWith("/") || value.startsWith("~") || value.startsWith(".")) return false;
  return !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(value);
}

function collectJsonStrings(v: unknown, out: string[]): void {
  if (typeof v === "string") {
    out.push(v);
  } else if (Array.isArray(v)) {
    for (const x of v) collectJsonStrings(x, out);
  } else if (v && typeof v === "object") {
    for (const x of Object.values(v)) collectJsonStrings(x, out);
  }
}

export function maskSecretPreview(value: string, pem?: boolean): string {
  if (pem) return `PEM private key (${value.length} chars)`;
  if (value.length <= 10) return `${"•".repeat(Math.min(value.length, 6))} (${value.length} chars)`;
  return `${value.slice(0, 4)}…${value.slice(-4)} (${value.length} chars)`;
}

function readSmallFile(fullPath: string, maxBytes: number): string {
  try {
    const st = statSync(fullPath);
    if (!st.isFile() || st.size > maxBytes) return "";
    return readFileSync(fullPath, "utf8");
  } catch {
    return "";
  }
}

function listDirFiles(dir: string, filter: (name: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir)
      .filter(filter)
      .map((n) => join(dir, n));
  } catch {
    return [];
  }
}

export function discoverEnvCorpus(opts?: {
  homeDir?: string;
  workspaceFolders?: Array<{ alias: string; path: string }>;
  processEnv?: Record<string, string | undefined>;
}): { items: DiscoveredSecret[]; metadata: DiscoveredSecretMeta[] } {
  const home = opts?.homeDir ?? homedir();
  const procEnv = opts?.processEnv ?? process.env;
  const raw: Array<{ name: string; value: string; source: string; pem?: boolean }> = [];

  // 1. Central ~/.envrc, ~/.env, and vault *.envrc folders (megaclimb + conmigo + os-daemon)
  const envFiles: Array<{ path: string; label: string }> = [
    { path: join(home, ".envrc"), label: "~/.envrc" },
    { path: join(home, ".env"), label: "~/.env" },
    ...listDirFiles(join(home, ".conmigo", "vault"), (n) => n.endsWith(".envrc") || n.startsWith(".env")).map((p) => ({
      path: p,
      label: `~/.conmigo/vault/${basename(p)}`,
    })),
    ...listDirFiles(join(home, "megaclimb-data", "vault"), (n) => n.endsWith(".envrc") || n.startsWith(".env")).map((p) => ({
      path: p,
      label: `~/megaclimb-data/vault/${basename(p)}`,
    })),
    ...listDirFiles(join(home, ".os-daemon", "vault"), (n) => n.endsWith(".envrc") || n.startsWith(".env")).map((p) => ({
      path: p,
      label: `~/.os-daemon/vault/${basename(p)}`,
    })),
  ];

  // 2. Attached workspace folders' .env / .env.* / .envrc files
  for (const wf of opts?.workspaceFolders ?? []) {
    const abs = resolve(wf.path);
    if (!existsSync(abs)) continue;
    const found = listDirFiles(abs, (n) => n === ".env" || n === ".envrc" || (n.startsWith(".env.") && !n.endsWith(".example") && !n.endsWith(".sample")));
    for (const p of found) {
      envFiles.push({ path: p, label: `${wf.alias}/${basename(p)}` });
    }
  }

  for (const ef of envFiles) {
    const txt = readSmallFile(ef.path, MAX_FILE_BYTES);
    if (!txt) continue;
    for (const kv of parseEnvText(txt)) {
      raw.push({ name: kv.name, value: kv.value, source: ef.label });
    }
  }

  // 3. Private keys in ~/.ssh and ~/.conmigo/keys
  for (const [dir, prefix] of [
    [join(home, ".ssh"), "ssh"],
    [join(home, ".conmigo", "keys"), "key"],
  ] as const) {
    const files = listDirFiles(dir, (n) => !n.endsWith(".pub") && !/^(config|known_hosts|authorized_keys)/.test(n));
    for (const fp of files) {
      const txt = readSmallFile(fp, MAX_KEY_BYTES);
      for (const body of extractPemBodies(txt)) {
        raw.push({ name: `${prefix}:${basename(fp)}`, value: body, source: `~/${prefix === "ssh" ? ".ssh" : ".conmigo/keys"}/${basename(fp)}`, pem: true });
      }
    }
  }

  // 4. ~/.nebius credentials
  const nebFiles = listDirFiles(join(home, ".nebius"), (n) => n === "credentials.yaml" || ((n.endsWith(".json") || n.endsWith(".pem")) && n !== "config.json"));
  for (const fp of nebFiles) {
    const bn = basename(fp);
    const txt = readSmallFile(fp, MAX_FILE_BYTES);
    if (!txt) continue;
    const label = `~/.nebius/${bn}`;
    if (bn.endsWith(".pem")) {
      for (const body of extractPemBodies(txt)) raw.push({ name: `nebius:${bn}`, value: body, source: label, pem: true });
    } else if (bn.endsWith(".json")) {
      try {
        const strs: string[] = [];
        collectJsonStrings(JSON.parse(txt), strs);
        for (const s of strs) {
          if (s.includes("PRIVATE KEY-----")) {
            for (const body of extractPemBodies(s)) raw.push({ name: `nebius:${bn}`, value: body, source: label, pem: true });
          } else if (s.length >= 16 && !s.includes("-----BEGIN ")) {
            raw.push({ name: `nebius:${bn}`, value: s, source: label });
          }
        }
      } catch {
        // ignore invalid json
      }
    } else {
      for (const body of extractPemBodies(txt)) raw.push({ name: `nebius:${bn}`, value: body, source: label, pem: true });
      for (const rawLine of txt.split(/\r?\n/)) {
        const line = rawLine.trim().replace(/^-\s+/, "");
        const idx = line.indexOf(": ");
        if (idx < 1) continue;
        const val = parseEnvValue(line.slice(idx + 2));
        if (tokenLike(val)) raw.push({ name: `nebius:${bn}`, value: val, source: label });
      }
    }
  }

  // 5. Running process env secret-ish variables
  for (const [k, v] of Object.entries(procEnv)) {
    if (!v || !SECRETISH_NAME.test(k)) continue;
    raw.push({ name: k, value: v, source: "process.env" });
  }

  // Deduplicate by (name + value) keeping first discovered source; keep distinct names visible in UI
  const seenKey = new Set<string>();
  const items: DiscoveredSecret[] = [];
  for (const entry of raw) {
    const key = `${entry.name}::${entry.value}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    const tooShort = entry.value.length < MIN_SECRET_LEN;
    const isPublic = isPublicVar(entry.name, entry.value);
    const blacklisted = isBlacklistedSecret(entry.name, entry.value);
    const suggested = blacklisted || (!tooShort && !isPublic);
    items.push({
      id: `${entry.source}:${entry.name}`,
      name: entry.name,
      value: entry.value,
      source: entry.source,
      len: entry.value.length,
      preview: maskSecretPreview(entry.value, entry.pem),
      suggested,
      blacklisted,
      isPublic,
      tooShort,
      pem: entry.pem,
    });
  }

  // Sort: blacklisted first, then suggested, then alphabetically
  items.sort((a, b) => Number(b.blacklisted) - Number(a.blacklisted) || Number(b.suggested) - Number(a.suggested) || a.name.localeCompare(b.name));

  const metadata: DiscoveredSecretMeta[] = items.map(({ value: _omit, ...meta }) => meta);
  return { items, metadata };
}
