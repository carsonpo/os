/**
 * 7-Boundary Fail-Closed Secret Redactor (NEXT_UP_PLAN §8.1, megaclimb/src/redact.mote, conmigo/llm/redact.ts).
 * Scrubs registered secrets (.env / .envrc / .ssh / .nebius / ID OS synced keys / custom E2EE values)
 * across all 6 encodings + 16-char sliding windows + 15 credential shape patterns before any data
 * leaves for a model provider, MCP server, OptChat log, tool stream, or ledger.
 */

export interface RedactResult {
  text: string;
  hits: string[];
}

export const PROVIDER_PATTERNS: Array<{ name: string; rx: RegExp }> = [
  { name: "PEM_PRIVATE_KEY", rx: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g },
  { name: "PEM_PRIVATE_KEY", rx: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[A-Za-z0-9+/=\s\\n]{40,}/g },
  { name: "OPENROUTER_KEY", rx: /\bsk-or-v1-[A-Za-z0-9]{20,}\b/g },
  { name: "ANTHROPIC_KEY", rx: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { name: "STRIPE_KEY", rx: /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { name: "OPENAI_KEY", rx: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{24,}\b/g },
  { name: "FIRECRAWL_KEY", rx: /\bfc-[a-fA-F0-9]{20,}\b/g },
  { name: "GITHUB_TOKEN", rx: /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{20,}\b/g },
  { name: "HF_TOKEN", rx: /\bhf_[A-Za-z0-9]{20,}\b/g },
  { name: "AWS_ACCESS_KEY", rx: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "SLACK_TOKEN", rx: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: "GOOGLE_KEY", rx: /\bAIza[A-Za-z0-9_-]{35}\b/g },
  { name: "CLOUDFLARE_TOKEN", rx: /\bcfut_[A-Za-z0-9]{30,}\b/g },
  { name: "NEBIUS_TOKEN", rx: /\bne1[A-Za-z0-9_-]{40,}\b/g },
  { name: "JWT", rx: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
];

export class Redactor {
  private exact = new Map<string, string>(); // variant -> secret name
  private windows = new Map<string, string>(); // 16-char sliding windows for long values
  private names = new Set<string>();

  clear(): void {
    this.exact.clear();
    this.windows.clear();
    this.names.clear();
  }

  registeredNames(): string[] {
    return [...this.names].sort();
  }

  register(name: string, value: string): void {
    const v = value.trim();
    if (v.length < 8) return;
    this.names.add(name);
    const b64 = Buffer.from(v, "utf8").toString("base64");
    const variants = [
      v,
      JSON.stringify(v).slice(1, -1),
      encodeURIComponent(v),
      b64,
      Buffer.from(v, "utf8").toString("base64url"),
      Buffer.from(v, "utf8").toString("hex"),
    ];
    for (const variant of variants) {
      if (variant.length >= 8) this.exact.set(variant, name);
    }
    if (v.length >= 24) {
      for (let i = 0; i <= v.length - 16; i += 2) {
        this.windows.set(v.slice(i, i + 16), name);
      }
      for (let i = 0; i <= b64.length - 16; i += 4) {
        this.windows.set(b64.slice(i, i + 16), name);
      }
    }
  }

  registerMany(entries: Record<string, string | undefined>): void {
    for (const [k, v] of Object.entries(entries)) {
      if (v) this.register(k, v);
    }
  }

  scrub(input: string): RedactResult {
    let out = input;
    const hitSet = new Set<string>();

    // 1. Exact variants (longest first to prevent partial remnants).
    const sortedExact = [...this.exact.entries()].sort((a, b) => b[0].length - a[0].length);
    for (const [needle, name] of sortedExact) {
      if (out.includes(needle)) {
        out = out.split(needle).join(`«redacted:${name}»`);
        hitSet.add(name);
      }
    }

    // 2. Sliding 16-char windows catch wrapped/truncated fragments of long secrets.
    for (const [win, name] of this.windows.entries()) {
      if (out.includes(win)) {
        out = out.split(win).join(`«redacted:${name}»`);
        hitSet.add(name);
      }
    }

    // 3. Provider-shaped regex net catches unregistered secrets.
    for (const p of PROVIDER_PATTERNS) {
      p.rx.lastIndex = 0;
      if (p.rx.test(out)) {
        p.rx.lastIndex = 0;
        out = out.replace(p.rx, `«redacted:${p.name}»`);
        hitSet.add(p.name);
      }
    }

    return { text: out, hits: [...hitSet] };
  }

  /** Fail-closed JSON body redaction: throws if redacted output fails JSON re-parse. */
  scrubJson<T>(body: T): { body: T; hits: string[] } {
    const raw = JSON.stringify(body);
    const { text, hits } = this.scrub(raw);
    try {
      const parsed = JSON.parse(text) as T;
      return { body: parsed, hits };
    } catch {
      throw new Error("redactor failed closed: scrubbed JSON body was invalid");
    }
  }
}
