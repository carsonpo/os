import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";

/**
 * Zero-knowledge local IMAPS (RFC 3501 + Gmail X-GM-EXT-1) and SMTPS/STARTTLS (RFC 5321)
 * client inside `os-daemon`. Runs directly on the user's Mac so Gmail App Passwords never
 * leave their machine.
 */

export interface ImapConfig {
  host: string;
  port: number;
  email: string;
  password: string;
}

export interface SmtpConfig {
  host: string;
  port: number;
  email: string;
  password: string;
}

export interface ImapFolderInfo {
  name: string;
  delimiter: string;
  flags: string[];
  noselect: boolean;
  special: string;
}

export interface ImapInspectResult {
  ok: boolean;
  error: string;
  isGmail: boolean;
  folders: ImapFolderInfo[];
  inboxCount: number;
  allMailCount: number;
  defaultMailbox: string;
}

export interface ImapFetchedMsg {
  uid: number;
  flags: string[];
  gmLabels: string[];
  gmThreadId: string;
  internalDate: string;
  size: number;
  rawB64u: string;
}

export interface ImapBatchReq {
  mailbox: string;
  sinceUid: number;
  beforeUid: number;
  limit: number;
  isGmail: boolean;
  maxTotalBytes?: number;
}

export interface ImapBatchResult {
  ok: boolean;
  error: string;
  uidValidity: number;
  exists: number;
  highestUid: number;
  lowestUid: number;
  hasMoreOlder: boolean;
  messages: ImapFetchedMsg[];
}

class BufferedLineSocket {
  private buf = Buffer.alloc(0);
  private closed = false;
  private err: Error | null = null;
  private waiters: Array<() => void> = [];

  constructor(private sock: Socket | TLSSocket) {
    this.attach(sock);
  }

  private attach(s: Socket | TLSSocket): void {
    s.on("data", (chunk: Buffer) => {
      this.buf = this.buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buf, chunk]);
      this.wake();
    });
    s.on("error", (e: Error) => {
      this.err = e;
      this.closed = true;
      this.wake();
    });
    s.on("close", () => {
      this.closed = true;
      this.wake();
    });
  }

  private wake(): void {
    const ws = this.waiters.splice(0);
    for (const w of ws) w();
  }

  private async waitForData(timeoutMs: number): Promise<void> {
    if (this.err) throw this.err;
    if (this.closed) throw new Error("Connection closed unexpectedly");
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(onWake);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error(`Socket read timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      const onWake = () => {
        clearTimeout(timer);
        if (this.err) reject(this.err);
        else resolve();
      };
      this.waiters.push(onWake);
    });
  }

  async readLine(timeoutMs = 45_000): Promise<string> {
    while (true) {
      const idx = this.buf.indexOf(0x0a); // \n
      if (idx >= 0) {
        const end = idx > 0 && this.buf[idx - 1] === 0x0d ? idx - 1 : idx;
        const line = this.buf.subarray(0, end).toString("utf8");
        this.buf = this.buf.subarray(idx + 1);
        return line;
      }
      if (this.closed) {
        if (this.err) throw this.err;
        if (this.buf.length > 0) {
          const rest = this.buf.toString("utf8");
          this.buf = Buffer.alloc(0);
          return rest;
        }
        throw new Error("Connection closed while reading line");
      }
      await this.waitForData(timeoutMs);
    }
  }

  async readExact(n: number, timeoutMs = 60_000): Promise<Buffer> {
    while (this.buf.length < n) {
      if (this.closed) {
        if (this.err) throw this.err;
        throw new Error(`Connection closed with ${this.buf.length}/${n} literal bytes`);
      }
      await this.waitForData(timeoutMs);
    }
    const out = Buffer.from(this.buf.subarray(0, n));
    this.buf = this.buf.subarray(n);
    return out;
  }

  async write(data: string | Buffer): Promise<void> {
    if (this.closed) throw new Error("Cannot write to closed socket");
    await new Promise<void>((resolve, reject) => {
      this.sock.write(data, (e?: Error | null) => (e ? reject(e) : resolve()));
    });
  }

  async upgradeTls(servername: string, timeoutMs = 15_000): Promise<void> {
    const old = this.sock;
    old.removeAllListeners("data");
    old.removeAllListeners("error");
    old.removeAllListeners("close");
    const upgraded = await new Promise<TLSSocket>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("STARTTLS handshake timed out")), timeoutMs);
      const t = tlsConnect({ socket: old, servername, rejectUnauthorized: true }, () => {
        clearTimeout(timer);
        resolve(t);
      });
      t.once("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
    this.sock = upgraded;
    this.attach(upgraded);
  }

  close(): void {
    this.closed = true;
    try {
      this.sock.destroy();
    } catch {
      // ignore
    }
    this.wake();
  }
}

async function openSocket(host: string, port: number, implicitTls: boolean, timeoutMs = 15_000): Promise<BufferedLineSocket> {
  const sock = await new Promise<Socket | TLSSocket>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Connect to ${host}:${port} timed out`)), timeoutMs);
    const s = implicitTls
      ? tlsConnect({ host, port, servername: host, rejectUnauthorized: true }, () => {
          clearTimeout(timer);
          resolve(s);
        })
      : netConnect({ host, port }, () => {
          clearTimeout(timer);
          resolve(s);
        });
    s.once("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
  return new BufferedLineSocket(sock);
}

export function imapQuote(s: string): string {
  const clean = s.replace(/\r|\n/g, "");
  return `"${clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function imapParseListTokens(inner: string): string[] {
  const out: string[] = [];
  let i = 0;
  const n = inner.length;
  while (i < n) {
    while (i < n && (inner[i] === " " || inner[i] === "\t")) i++;
    if (i >= n) break;
    if (inner[i] === '"') {
      i++;
      let buf = "";
      while (i < n && inner[i] !== '"') {
        if (inner[i] === "\\" && i + 1 < n) i++;
        buf += inner[i++];
      }
      if (i < n && inner[i] === '"') i++;
      out.push(buf);
    } else {
      const start = i;
      while (i < n && inner[i] !== " " && inner[i] !== "\t" && inner[i] !== ")") i++;
      const tok = inner.slice(start, i);
      if (tok) out.push(tok);
    }
  }
  return out;
}

function imapExtractParensAfter(s: string, marker: string): string {
  const idx = s.toUpperCase().indexOf(marker.toUpperCase());
  if (idx < 0) return "";
  const open = s.indexOf("(", idx + marker.length);
  if (open < 0) return "";
  let depth = 0;
  let inQ = false;
  for (let i = open; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === "\\" && i + 1 < s.length) {
        i++;
        continue;
      }
      if (ch === '"') inQ = false;
    } else {
      if (ch === '"') inQ = true;
      else if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) return s.slice(open + 1, i);
      }
    }
  }
  return "";
}

function imapExtractNumberAfter(s: string, marker: string): number {
  const m = s.match(new RegExp(`${marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*(\\d+)`, "i"));
  return m ? Number(m[1]) : 0;
}

function imapExtractWordAfter(s: string, marker: string): string {
  const m = s.match(new RegExp(`${marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*([^\\s)]+)`, "i"));
  return m ? m[1]! : "";
}

export function imapParseListLine(line: string): ImapFolderInfo | null {
  if (!line.toUpperCase().startsWith("* LIST ")) return null;
  const flagsStr = imapExtractParensAfter(line, "* LIST ");
  const flags = imapParseListTokens(flagsStr);
  const close = line.indexOf(")", 7);
  if (close < 0) return null;
  const rest = line.slice(close + 1).trim();
  let delimiter = "/";
  let after = "";
  if (rest.toUpperCase().startsWith("NIL ")) {
    delimiter = "";
    after = rest.slice(4).trim();
  } else if (rest.startsWith('"')) {
    const endQ = rest.indexOf('"', 1);
    if (endQ < 0) return null;
    delimiter = rest.slice(1, endQ);
    after = rest.slice(endQ + 1).trim();
  } else {
    const sp = rest.indexOf(" ");
    if (sp < 0) return null;
    delimiter = rest.slice(0, sp);
    after = rest.slice(sp + 1).trim();
  }
  let name = after.trim();
  if (name.startsWith('"') && name.endsWith('"') && name.length >= 2) {
    name = name.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  if (!name) return null;
  const low = flags.map((f) => f.toLowerCase());
  const noselect = low.includes("\\noselect");
  const special = low.includes("\\all")
    ? "all"
    : low.includes("\\inbox") || name.toUpperCase() === "INBOX"
      ? "inbox"
      : low.includes("\\sent")
        ? "sent"
        : low.includes("\\trash")
          ? "trash"
          : low.includes("\\junk")
            ? "spam"
            : low.includes("\\drafts")
              ? "drafts"
              : low.includes("\\flagged")
                ? "starred"
                : "";
  return { name, delimiter, flags, noselect, special };
}

interface ImapItem {
  line: string;
  lit: Buffer;
}

async function imapExec(c: BufferedLineSocket, tag: string, cmd: string): Promise<{ ok: boolean; status: string; items: ImapItem[] }> {
  await c.write(`${tag} ${cmd}\r\n`);
  const items: ImapItem[] = [];
  for (let guard = 0; guard < 12_000; guard++) {
    const line = await c.readLine(45_000);
    if (line.startsWith(`${tag} `)) {
      const status = line.slice(tag.length + 1);
      return { ok: status.toUpperCase().startsWith("OK"), status, items };
    }
    const litMatch = line.match(/\{(\d+)\}$/);
    if (litMatch) {
      const len = Number(litMatch[1]);
      if (len > 20_000_000) throw new Error("IMAP literal exceeded 20 MB cap");
      const lit = len === 0 ? Buffer.alloc(0) : await c.readExact(len, 60_000);
      items.push({ line, lit });
    } else {
      items.push({ line, lit: Buffer.alloc(0) });
    }
  }
  throw new Error("IMAP response exceeded line limit");
}

async function imapConnect(cfg: ImapConfig): Promise<BufferedLineSocket> {
  const host = cfg.host.trim();
  const port = Number(cfg.port) || 993;
  if (!host) throw new Error("IMAP host is required");
  if (port !== 993 && port !== 143) throw new Error("IMAP port must be 993 (TLS) or 143 (STARTTLS)");
  const c = await openSocket(host, port, port === 993, 15_000);
  try {
    const greet = await c.readLine(15_000);
    if (!greet.toUpperCase().includes("OK")) throw new Error(`IMAP server greeting rejected: ${greet}`);
    if (port === 143) {
      const st = await imapExec(c, "A0", "STARTTLS");
      if (!st.ok) throw new Error("IMAP server refused STARTTLS");
      await c.upgradeTls(host);
    }
    const login = await imapExec(c, "A1", `LOGIN ${imapQuote(cfg.email.trim())} ${imapQuote(cfg.password)}`);
    if (!login.ok) {
      throw new Error(`IMAP login rejected: ${login.status}. For Gmail, use a Google App Password.`);
    }
    return c;
  } catch (err) {
    c.close();
    throw err;
  }
}

export async function localImapInspect(cfg: ImapConfig): Promise<ImapInspectResult> {
  let c: BufferedLineSocket | null = null;
  try {
    c = await imapConnect(cfg);
    const cap = await imapExec(c, "A2", "CAPABILITY");
    const capText = cap.items.map((it) => it.line).join(" ").toUpperCase();
    const isGmail = capText.includes("X-GM-EXT-1") || cfg.host.toLowerCase().includes("gmail.com");
    const listR = await imapExec(c, "A3", 'LIST "" "*"');
    const folders: ImapFolderInfo[] = [];
    for (const it of listR.items) {
      const f = imapParseListLine(it.line);
      if (f) folders.push(f);
    }
    const allBox = folders.find((f) => f.special === "all" && !f.noselect)?.name ?? "";
    const statusOf = async (tag: string, mbox: string): Promise<number> => {
      const r = await imapExec(c!, tag, `STATUS ${imapQuote(mbox)} (MESSAGES)`);
      if (!r.ok) return 0;
      for (const it of r.items) {
        const n = imapExtractNumberAfter(it.line, "MESSAGES");
        if (n > 0) return n;
      }
      return 0;
    };
    const inboxCount = await statusOf("A4", "INBOX");
    const allMailCount = allBox ? await statusOf("A5", allBox) : inboxCount;
    await imapExec(c, "A9", "LOGOUT").catch(() => {});
    c.close();
    return { ok: true, error: "", isGmail, folders, inboxCount, allMailCount, defaultMailbox: allBox || "INBOX" };
  } catch (err) {
    c?.close();
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      isGmail: false,
      folders: [],
      inboxCount: 0,
      allMailCount: 0,
      defaultMailbox: "INBOX",
    };
  }
}

function parseSearchUids(items: ImapItem[]): number[] {
  const uids: number[] = [];
  for (const it of items) {
    if (it.line.toUpperCase().startsWith("* SEARCH")) {
      for (const tok of it.line.slice(8).trim().split(/\s+/)) {
        if (/^\d+$/.test(tok)) uids.push(Number(tok));
      }
    }
  }
  return uids;
}

export async function localImapFetchBatch(cfg: ImapConfig, req: ImapBatchReq): Promise<ImapBatchResult> {
  const lim = Math.min(20, Math.max(1, Number(req.limit) || 10));
  const mbox = req.mailbox?.trim() || "INBOX";
  // Keep E2EE reply frame safely below the 480 KB relay frame ceiling (base64url adds ~33% overhead)
  const maxRawBytes = Math.min(310_000, Number(req.maxTotalBytes ?? 310_000));
  let c: BufferedLineSocket | null = null;
  try {
    c = await imapConnect(cfg);
    const ex = await imapExec(c, "A2", `EXAMINE ${imapQuote(mbox)}`);
    if (!ex.ok) throw new Error(`Couldn't open mailbox ${mbox}: ${ex.status}`);
    let exists = 0;
    let uidValidity = 0;
    for (const it of ex.items) {
      const mEx = it.line.match(/^\*\s+(\d+)\s+EXISTS/i);
      if (mEx) exists = Number(mEx[1]);
      const uv = imapExtractNumberAfter(it.line, "UIDVALIDITY");
      if (uv > 0) uidValidity = uv;
    }
    if (exists === 0) {
      await imapExec(c, "A9", "LOGOUT").catch(() => {});
      c.close();
      return { ok: true, error: "", uidValidity, exists: 0, highestUid: 0, lowestUid: 0, hasMoreOlder: false, messages: [] };
    }

    let targetUids: number[] = [];
    let hasMoreOlder = false;
    if (req.sinceUid > 0) {
      const sr = await imapExec(c, "A3", `UID SEARCH UID ${req.sinceUid + 1}:*`);
      const found = parseSearchUids(sr.items).filter((u) => u > req.sinceUid);
      targetUids = found.length > lim ? found.slice(found.length - lim) : found;
    } else if (req.beforeUid > 1) {
      const sr = await imapExec(c, "A3", `UID SEARCH UID 1:${req.beforeUid - 1}`);
      const found = parseSearchUids(sr.items).filter((u) => u < req.beforeUid);
      if (found.length > lim) {
        targetUids = found.slice(found.length - lim);
        hasMoreOlder = true;
      } else {
        targetUids = found;
      }
    } else {
      const startSeq = Math.max(1, exists - lim + 1);
      hasMoreOlder = startSeq > 1;
      const sr = await imapExec(c, "A3", `UID SEARCH ${startSeq}:${exists}`);
      targetUids = parseSearchUids(sr.items);
    }

    if (targetUids.length === 0) {
      await imapExec(c, "A9", "LOGOUT").catch(() => {});
      c.close();
      return { ok: true, error: "", uidValidity, exists, highestUid: req.sinceUid, lowestUid: req.beforeUid, hasMoreOlder, messages: [] };
    }

    const uidSet = targetUids.join(",");
    const fields = req.isGmail
      ? "(UID FLAGS INTERNALDATE X-GM-LABELS X-GM-THRID RFC822.SIZE BODY.PEEK[])"
      : "(UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[])";
    const fr = await imapExec(c, "A4", `UID FETCH ${uidSet} ${fields}`);
    await imapExec(c, "A9", "LOGOUT").catch(() => {});
    c.close();
    c = null;
    if (!fr.ok) throw new Error(`IMAP FETCH failed: ${fr.status}`);

    const parsedAll: Array<{ msg: ImapFetchedMsg; rawLen: number }> = [];
    for (let i = 0; i < fr.items.length; ) {
      const it = fr.items[i]!;
      if (it.line.startsWith("* ") && it.line.toUpperCase().includes(" FETCH ")) {
        let meta = it.line;
        let raw = it.lit;
        let j = i + 1;
        while (j < fr.items.length && !fr.items[j]!.line.startsWith("* ")) {
          meta += " " + fr.items[j]!.line;
          if (raw.length === 0 && fr.items[j]!.lit.length > 0) raw = fr.items[j]!.lit;
          j++;
        }
        i = j;
        const uid = imapExtractNumberAfter(meta, "UID");
        if (uid > 0 && raw.length > 0) {
          const flags = imapParseListTokens(imapExtractParensAfter(meta, "FLAGS"));
          const gmLabels = req.isGmail ? imapParseListTokens(imapExtractParensAfter(meta, "X-GM-LABELS")) : [];
          const gmThreadId = req.isGmail ? imapExtractWordAfter(meta, "X-GM-THRID") : "";
          const size = imapExtractNumberAfter(meta, "RFC822.SIZE") || raw.length;
          // If an individual email is huge (e.g. > 240 KB attachment), keep headers + first 180 KB text cleanly
          const capped = raw.length > 240_000 ? raw.subarray(0, 240_000) : raw;
          parsedAll.push({
            rawLen: capped.length,
            msg: { uid, flags, gmLabels, gmThreadId, internalDate: "", size, rawB64u: capped.toString("base64url") },
          });
        }
      } else {
        i++;
      }
    }

    // Fit messages newest-first within the relay frame byte budget
    parsedAll.sort((a, b) => b.msg.uid - a.msg.uid);
    const messages: ImapFetchedMsg[] = [];
    let usedBytes = 0;
    for (const entry of parsedAll) {
      if (messages.length > 0 && usedBytes + entry.rawLen > maxRawBytes) {
        hasMoreOlder = true;
        break;
      }
      messages.push(entry.msg);
      usedBytes += entry.rawLen;
    }

    const highestUid = messages.reduce((a, m) => Math.max(a, m.uid), 0);
    const lowestUid = messages.reduce((a, m) => (a === 0 ? m.uid : Math.min(a, m.uid)), 0);
    return { ok: true, error: "", uidValidity, exists, highestUid, lowestUid, hasMoreOlder, messages };
  } catch (err) {
    c?.close();
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      uidValidity: 0,
      exists: 0,
      highestUid: 0,
      lowestUid: 0,
      hasMoreOlder: false,
      messages: [],
    };
  }
}

async function readSmtpReply(c: BufferedLineSocket): Promise<{ code: number; text: string }> {
  const lines: string[] = [];
  while (true) {
    const line = await c.readLine(45_000);
    lines.push(line.slice(4));
    if (line[3] !== "-") {
      return { code: Number(line.slice(0, 3)), text: lines.join("\n") };
    }
  }
}

async function smtpSay(c: BufferedLineSocket, cmd: string, wantClass: number): Promise<{ code: number; text: string }> {
  await c.write(`${cmd}\r\n`);
  const r = await readSmtpReply(c);
  if (Math.floor(r.code / 100) !== wantClass) {
    throw new Error(`SMTP refused (${r.code}): ${r.text}`);
  }
  return r;
}

export async function localSmtpSend(
  cfg: SmtpConfig,
  msg: { from: string; to: string[]; cc?: string[]; rawB64u: string },
): Promise<{ ok: boolean; reply?: string; error?: string }> {
  const host = cfg.host.trim();
  const port = Number(cfg.port) || 465;
  if (!host) return { ok: false, error: "SMTP host is required" };
  if (port !== 465 && port !== 587) return { ok: false, error: "SMTP port must be 465 (TLS) or 587 (STARTTLS)" };
  const rcpts = [...msg.to, ...(msg.cc ?? [])].map((a) => a.trim()).filter((a) => a && !/[\r\n]/.test(a));
  if (rcpts.length === 0) return { ok: false, error: "At least one recipient is required" };
  let c: BufferedLineSocket | null = null;
  try {
    c = await openSocket(host, port, port === 465, 20_000);
    const greet = await readSmtpReply(c);
    if (greet.code !== 220) throw new Error(`SMTP greeting rejected (${greet.code}): ${greet.text}`);
    let ehlo = await smtpSay(c, "EHLO os-daemon.local", 2);
    if (port === 587) {
      if (!ehlo.text.toUpperCase().includes("STARTTLS")) throw new Error("SMTP server does not support STARTTLS");
      await smtpSay(c, "STARTTLS", 2);
      await c.upgradeTls(host);
      ehlo = await smtpSay(c, "EHLO os-daemon.local", 2);
    }
    const user = cfg.email.trim();
    const up = ehlo.text.toUpperCase();
    if (up.includes("PLAIN")) {
      const auth = Buffer.from(`\0${user}\0${cfg.password}`, "utf8").toString("base64");
      await smtpSay(c, `AUTH PLAIN ${auth}`, 2);
    } else if (up.includes("LOGIN")) {
      await smtpSay(c, "AUTH LOGIN", 3);
      await smtpSay(c, Buffer.from(user, "utf8").toString("base64"), 3);
      await smtpSay(c, Buffer.from(cfg.password, "utf8").toString("base64"), 2);
    } else {
      throw new Error("SMTP server does not support PLAIN or LOGIN auth");
    }
    await smtpSay(c, `MAIL FROM:<${user}>`, 2);
    for (const r of rcpts) {
      await smtpSay(c, `RCPT TO:<${r}>`, 2);
    }
    await smtpSay(c, "DATA", 3);
    const rawText = Buffer.from(msg.rawB64u, "base64url").toString("utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const stuffed = rawText
      .split("\n")
      .map((l) => (l.startsWith(".") ? `.${l}` : l))
      .join("\r\n");
    await c.write(`${stuffed}\r\n.\r\n`);
    const done = await readSmtpReply(c);
    if (Math.floor(done.code / 100) !== 2) throw new Error(`SMTP rejected DATA (${done.code}): ${done.text}`);
    await c.write("QUIT\r\n").catch(() => {});
    c.close();
    return { ok: true, reply: done.text };
  } catch (err) {
    c?.close();
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
