import { createHash } from "node:crypto";
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * OptChat v3 Engine (NEXT_UP_PLAN.md §6, integrating ~/codo/optchat.md + ~/optchat_feedback.md).
 *
 * Key upgrades over v1/v2:
 *  - Strict kind separation (`user` is strictly human-authored; never re-tags notes/reports).
 *  - Deduplicated `<notes>` channel: cross-chat memories are hashed, stored once in `notes.jsonl`,
 *    and emitted in a single `<notes>` section (never repeated 6× inside `<chat>` or tagged `user:`).
 *  - Pinned `USER` lines inside `<chat>` (up to span 64) + verbatim `<recent-orders>` AFTER `</chat>`
 *    so typing a user message NEVER invalidates the `<chat>` KV prompt cache.
 *  - Compact `+1` tool-call lines + auto-inferred signatures (no multi-line raw bash JSON dumps at `+1`;
 *    `zoom(id, 1)` always returns the full verbatim command).
 *  - Lookback-24 delta compaction + cycle-aware poll & empty-sleep collapse (collapses repeating
 *    1..3-call poll loops and `sleep` + empty output pairs into a single compact line).
 *  - Clause-boundary truncation (zero mid-word cuts).
 *  - Compact UTC timestamps on hour dividers, `USER` lines, `<recent-orders>`, AND the tail line.
 *  - Epoch-Frozen Prefix Compaction + `buildRequest()` with Anthropic/OpenRouter `cache_control`
 *    breakpoints locking `view[0..freezeIdx)` byte-identical across consecutive rollovers.
 *  - Token-budget sliding fold + Working-Set Carry-Forward (retires the 20-minute timer).
 */

export type OcKind = "user" | "talk" | "tool" | "echo" | "work" | "sys" | "note";

export interface OcMessage {
  i: number;
  kind: OcKind;
  text: string;
  size: number;
  at: number;
  line?: string;
  sig?: string;
  duplicate?: boolean;
}

export interface OcNote {
  hash: string;
  text: string;
  firstAt: number;
  lastAt: number;
  seen: number;
}

export interface OcNode {
  l: number;
  i: number;
  text: string;
  user: string;
  at: number;
  sig: string;
  kind: OcKind | "merge";
  size: number;
}

export interface OcPart {
  l: number;
  i: number;
}

export interface OptChatV3Config {
  nodeBytes: number;
  viewSoftBytes: number;
  viewHardBytes: number;
  workingTailTokens: number;
  carryExchanges: number;
  userSpanMax: number;
  ordersBudgetBytes: number;
  notesBudgetBytes: number;
  compactorModel: string;
  jobs: number;
  tries: number;
}

export const DEFAULT_OPTCHAT_V3: OptChatV3Config = {
  nodeBytes: 1024,
  viewSoftBytes: 96 * 1024,
  viewHardBytes: 128 * 1024,
  workingTailTokens: 48_000,
  carryExchanges: 2,
  userSpanMax: 64,
  ordersBudgetBytes: 8 * 1024,
  notesBudgetBytes: 8 * 1024,
  compactorModel: "deepseek/deepseek-v4.1-flash-1017",
  jobs: 8,
  tries: 5,
};

export type OptChatConfig = OptChatV3Config;

export type SummarizeFn = (args: {
  /** Condensed, epoch-frozen background digest (stable across calls for KV prompt caching). */
  frozenDigest: string;
  /** Compact immediate neighbor window (<= 8 recent entries right before the target node). */
  localWindow: string;
  /** Combined concise background (kept for backward compatibility with simple summarize fns). */
  context: string;
  step: string;
  isRetry?: boolean;
}) => Promise<string>;

export const OPTCHAT_TOOLS: Array<Record<string, unknown>> = [
  {
    type: "function",
    function: {
      name: "optchat_zoom",
      description: "Expand a summarized span `id+n` from <chat> into its two halves (or full verbatim message when n=1).",
      parameters: {
        type: "object",
        properties: {
          id: { type: "number", description: "Start message index of the line (e.g. 200 for 200+4)" },
          n: { type: "number", description: "Power-of-two span to expand (1 for verbatim raw message, 2/4/8... for halves)" },
        },
        required: ["id", "n"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "optchat_date",
      description: "Return the exact ISO-8601 UTC timestamp of message `id`.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "number", description: "Message index" },
        },
        required: ["id"],
      },
    },
  },
];

const PLACEHOLDER = "(not summarized yet: zoom it)";
const keyOf = (l: number, i: number) => `${l}:${i}`;
const spanOf = (l: number) => 2 ** l;
const startOf = (p: OcPart) => p.i * spanOf(p.l);
const bytesOf = (s: string) => Buffer.byteLength(s, "utf8");
const flat = (s: string) => s.replace(/\s*\r?\n\s*/g, " ").trim();

export function formatUtcStamp(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}Z`;
}

/** Never cuts mid-word or mid-path. Breaks cleanly at sentence, clause, or word boundary. */
export function cutAtClauseBoundary(line: string, maxBytes: number): string {
  if (bytesOf(line) <= maxBytes) return line;
  const raw = Buffer.from(line, "utf8").subarray(0, maxBytes).toString("utf8").replace(/\uFFFD$/, "");
  const clause = Math.max(raw.lastIndexOf("; "), raw.lastIndexOf(". "), raw.lastIndexOf(", "));
  const cut = clause >= Math.floor(raw.length * 0.5) ? clause : raw.lastIndexOf(" ");
  const head = cut > 0 ? raw.slice(0, cut).trimEnd() : raw.trimEnd();
  return `${head} …`;
}

export function normalizeNoteHash(text: string): string {
  const norm = text
    .replace(/^\s*(note|memory|context)\s*:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return createHash("sha256").update(norm).digest("hex").slice(0, 16);
}

/**
 * Formats verbose `+1` tool calls (e.g. `bash: {"command":"...6 lines..."}`) into a concise
 * single line with key args (node/path) + a stable signature for lookback delta & poll collapsing.
 * The raw verbatim text remains untouched in `main.jsonl` so `zoom(id, 1)` shows the exact command.
 */
export function formatCompactToolLine(
  rawText: string,
  toolNameHint?: string,
): { line: string; sig: string; isSleep: boolean; sleepSecs: number } {
  const trimmed = rawText.trim();
  let toolName = (toolNameHint ?? "").trim();
  let payloadStr = trimmed;

  // Parse `<toolName>: <json-or-args>` prefix if present
  const prefixMatch = trimmed.match(/^([a-zA-Z0-9_.-]+)\s*:\s*([\s\S]+)$/);
  if (prefixMatch) {
    if (!toolName) toolName = prefixMatch[1]!;
    payloadStr = prefixMatch[2]!.trim();
  }
  if (!toolName) toolName = "tool";

  let parsedObj: Record<string, unknown> | null = null;
  if (payloadStr.startsWith("{") && payloadStr.endsWith("}")) {
    try {
      const obj = JSON.parse(payloadStr);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        parsedObj = obj as Record<string, unknown>;
      }
    } catch {
      // keep raw payloadStr
    }
  }

  const cmdText =
    parsedObj && typeof parsedObj.command === "string"
      ? parsedObj.command
      : parsedObj && typeof parsedObj.cmd === "string"
        ? parsedObj.cmd
        : toolName === "bash" || toolName === "shell" || toolName === "run_shell"
          ? payloadStr
          : "";

  // Detect pure `sleep N` calls cleanly so empty sleep loops collapse instead of burning +1 lines.
  const sleepMatch = (cmdText || trimmed).trim().match(/^(?:bash\s*:\s*)?sleep\s+(\d+(?:\.\d+)?)\s*;?$/i);
  if (sleepMatch) {
    const secs = Math.round(Number(sleepMatch[1]));
    return { line: `tool: sleep ${secs}s`, sig: "sleep", isSleep: true, sleepSecs: secs };
  }

  // Extract concise key identifiers (node/host, path/file, title/description)
  const hints: string[] = [];
  if (parsedObj) {
    for (const k of ["node", "host", "machine", "path", "file", "target", "url", "query", "id"]) {
      const v = parsedObj[k];
      if (typeof v === "string" && v.trim()) {
        hints.push(flat(v).slice(0, 48));
        if (hints.length >= 2) break;
      }
    }
  }

  if (cmdText) {
    const cmdFlat = flat(cmdText);
    // Extract remote host / GPU node names (e.g. ssh h100-1x-8a49 or root@host)
    const sshMatch = cmdFlat.match(/\bssh\s+(?:-[^\s]+\s+)*(?:[a-zA-Z0-9_.-]+@)?([a-zA-Z0-9_.-]+)/);
    if (sshMatch && !hints.includes(sshMatch[1]!)) hints.unshift(sshMatch[1]!);
    // Extract first notable file path (e.g. /tmp/build.log or src/foo.cu)
    const pathMatch = cmdFlat.match(/(?:\/[a-zA-Z0-9_.-]+){2,}|[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+/);
    if (pathMatch && hints.length < 2 && !hints.includes(pathMatch[0]!)) hints.push(pathMatch[0]!);

    const title = parsedObj && typeof parsedObj.title === "string" && parsedObj.title.trim() ? flat(parsedObj.title) : "";
    const summary = title || cutAtClauseBoundary(cmdFlat, hints.length > 0 ? 56 : 80);
    const scope = hints.length > 0 ? `[${hints.join(", ")}] ` : "";
    const sigBase = cmdFlat
      .replace(/\b\d+\b/g, "N")
      .replace(/\s+/g, " ")
      .slice(0, 80);
    const sig = `${toolName}:${createHash("sha256").update(sigBase).digest("hex").slice(0, 10)}`;
    return {
      line: `tool: ${toolName} ${scope}"${summary}"`,
      sig,
      isSleep: false,
      sleepSecs: 0,
    };
  }

  // Non-shell structured tool call
  const title =
    parsedObj && typeof parsedObj.title === "string" && parsedObj.title.trim()
      ? flat(parsedObj.title)
      : parsedObj && typeof parsedObj.description === "string" && parsedObj.description.trim()
        ? flat(parsedObj.description)
        : "";
  const argPreview =
    hints.length > 0
      ? `(${hints.join(", ")})`
      : cutAtClauseBoundary(flat(payloadStr), 96);
  const line = title ? `tool: ${toolName} ${argPreview} — ${cutAtClauseBoundary(title, 64)}` : `tool: ${toolName} ${argPreview}`;
  const sig = `${toolName}:${createHash("sha256").update(`${toolName}|${hints.join("|") || flat(payloadStr).slice(0, 64)}`).digest("hex").slice(0, 10)}`;
  return { line: cutAtClauseBoundary(line, 180), sig, isSleep: false, sleepSecs: 0 };
}

function isBlankEchoText(text: string): boolean {
  const t = text
    .replace(/^echo\s*:\s*/i, "")
    .replace(/<\/?output>/gi, "")
    .trim();
  return t === "" || t === "(empty)" || t === "(no output)" || t === "ok";
}

function appendFsync(path: string, line: string): void {
  const fd = openSync(path, "a");
  try {
    appendFileSync(fd, `${line}\n`, "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export class OptChatV3 {
  readonly root: OcMessage[] = [];
  readonly tree = new Map<string, OcNode>();
  readonly notes = new Map<string, OcNote>();
  view: OcPart[] = [];
  freezeIdx = 0;
  rebalances = 0;
  private busy = new Set<string>();
  private readonly mainFile: string;
  private readonly treeFile: string;
  private readonly notesFile: string;
  readonly cfg: OptChatV3Config;

  constructor(
    private readonly dir: string,
    private readonly summarize: SummarizeFn,
    cfg: Partial<OptChatV3Config> = {},
  ) {
    this.cfg = { ...DEFAULT_OPTCHAT_V3, ...cfg };
    mkdirSync(dir, { recursive: true });
    this.mainFile = join(dir, "main.jsonl");
    this.treeFile = join(dir, "tree.jsonl");
    this.notesFile = join(dir, "notes.jsonl");
    this.load();
  }

  private load(): void {
    if (existsSync(this.notesFile)) {
      for (const line of readFileSync(this.notesFile, "utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          const n = JSON.parse(line) as OcNote;
          if (n.hash) this.notes.set(n.hash, n);
        } catch {
          // Skip torn line safely
        }
      }
    }
    if (existsSync(this.treeFile)) {
      for (const line of readFileSync(this.treeFile, "utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          const n = JSON.parse(line) as OcNode;
          this.tree.set(keyOf(n.l, n.i), n);
        } catch {
          // Skip torn line safely (optchat.md §2)
        }
      }
    }
    if (existsSync(this.mainFile)) {
      for (const line of readFileSync(this.mainFile, "utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          const m = JSON.parse(line) as OcMessage;
          this.root.push(m);
          this.view.push({ l: 0, i: m.i });
          this.fitFrozen();
        } catch {
          // Skip torn line safely
        }
      }
    }
  }

  append(
    kind: OcKind,
    text: string,
    opts?: { at?: number; line?: string; sig?: string; toolName?: string },
  ): OcMessage {
    const at = opts?.at ?? Date.now();

    // Deduplicated <notes> channel (optchat_feedback.md #1):
    // Notes are stored once by normalized content hash and rendered in a dedicated <notes> block,
    // never duplicated repeatedly inside <chat> or mis-tagged as `user:`.
    if (kind === "note") {
      const cleanNote = text.replace(/^\s*(?:user|note)\s*:\s*/i, "").trim();
      const hash = normalizeNoteHash(cleanNote);
      const existing = this.notes.get(hash);
      if (existing) {
        const updated: OcNote = { ...existing, lastAt: at, seen: existing.seen + 1 };
        this.notes.set(hash, updated);
        appendFsync(this.notesFile, JSON.stringify(updated));
        return { i: -1, kind: "note", text: cleanNote, size: bytesOf(cleanNote), at, duplicate: true };
      }
      const created: OcNote = { hash, text: cleanNote, firstAt: at, lastAt: at, seen: 1 };
      this.notes.set(hash, created);
      appendFsync(this.notesFile, JSON.stringify(created));
      return { i: -1, kind: "note", text: cleanNote, size: bytesOf(cleanNote), at, duplicate: false };
    }

    // Compact `+1` tool-call formatter (optchat_feedback.md #6):
    // Auto-generates a concise 1-line summary and stable signature when callers pass raw tool text,
    // while keeping `m.text` verbatim in `main.jsonl` for `zoom(id, 1)`.
    let line = opts?.line;
    let sig = opts?.sig;
    if (kind === "tool" && (!line || !sig)) {
      const formatted = formatCompactToolLine(text, opts?.toolName);
      if (!line) line = formatted.line;
      if (!sig) sig = formatted.sig;
    }

    const m: OcMessage = {
      i: this.root.length,
      kind,
      text,
      size: bytesOf(`${kind}: ${text}`),
      at,
      ...(line ? { line } : {}),
      ...(sig ? { sig } : {}),
    };
    appendFsync(this.mainFile, JSON.stringify(m));
    this.root.push(m);
    this.view.push({ l: 0, i: m.i });
    // Build free level-0 node immediately at zero cost if it fits.
    const free = this.freeNode0(m);
    if (free) this.storeNode(free);
    this.fitFrozen();
    return m;
  }

  private freeNode0(m: OcMessage): OcNode | null {
    const sig = m.sig ?? "";
    if (m.line) {
      const safeLine = m.kind === "user" ? m.line : m.line.replace(/^user:\s*/i, `${m.kind}: `);
      return { l: 0, i: m.i, text: safeLine, user: "", at: m.at, sig, kind: m.kind, size: bytesOf(safeLine) };
    }
    const whole = `${m.kind}: ${m.text}`;
    if (bytesOf(whole) > this.cfg.nodeBytes) return null;
    if (m.kind === "user") {
      const u = `[${formatUtcStamp(m.at)}] ${m.i} USER: ${flat(m.text)}`;
      return { l: 0, i: m.i, text: "", user: u, at: m.at, sig: "", kind: "user", size: bytesOf(u) };
    }
    return { l: 0, i: m.i, text: whole, user: "", at: m.at, sig, kind: m.kind, size: bytesOf(whole) };
  }

  private freeNodeUp(l: number, i: number, a: OcNode, b: OcNode): OcNode | null {
    const user = spanOf(l) <= this.cfg.userSpanMax ? [a.user, b.user].filter(Boolean).join("\n") : "";
    const ta = user ? a.text : [a.user, a.text].filter(Boolean).join(" ");
    const tb = user ? b.text : [b.user, b.text].filter(Boolean).join(" ");
    const text = [ta, tb].filter(Boolean).join("\n");
    if (bytesOf(text) > this.cfg.nodeBytes) return null;
    return { l, i, text, user, at: a.at, sig: "", kind: "merge", size: bytesOf(text) + bytesOf(user) };
  }

  private storeNode(n: OcNode): void {
    const k = keyOf(n.l, n.i);
    if (this.tree.has(k)) return;
    appendFsync(this.treeFile, JSON.stringify(n));
    this.tree.set(k, n);
    this.fitFrozen();
  }

  partBytes(p: OcPart): number {
    const n = this.tree.get(keyOf(p.l, p.i));
    return n ? bytesOf(n.text) + bytesOf(n.user) : bytesOf(PLACEHOLDER);
  }

  viewBytes(): number {
    return this.view.reduce((s, p) => s + this.partBytes(p), 0);
  }

  private mergeMostDue(minIdx: number): boolean {
    const T = this.root.length;
    let best = -1;
    let bestDue = -Infinity;
    for (let k = Math.max(0, minIdx); k + 1 < this.view.length; k++) {
      const a = this.view[k]!;
      const b = this.view[k + 1]!;
      if (a.l === b.l && a.i % 2 === 0 && b.i === a.i + 1 && this.tree.has(keyOf(a.l + 1, a.i / 2))) {
        const due = (T - startOf(a)) / spanOf(a.l + 2);
        if (due > bestDue) {
          bestDue = due;
          best = k;
        }
      }
    }
    if (best < 0) return false;
    const a = this.view[best]!;
    this.view.splice(best, 2, { l: a.l + 1, i: a.i / 2 });
    return true;
  }

  private pickFreezeIndex(targetBytes: number): number {
    let acc = 0;
    let k = 0;
    while (k < this.view.length) {
      const next = acc + this.partBytes(this.view[k]!);
      if (next > targetBytes) break;
      acc = next;
      k++;
    }
    return k;
  }

  /**
   * Epoch-Frozen Prefix Compaction:
   * Preserves bytes [0..freezeIdx) across consecutive turns & rollovers while view <= viewHard.
   * Only performs a full rebalance when the mutable tail pushes past viewHard.
   */
  fitFrozen(): void {
    this.freezeIdx = Math.min(this.freezeIdx, this.view.length);
    // 1. Merge within mutable tail only.
    while (this.viewBytes() > this.cfg.viewSoftBytes) {
      if (!this.mergeMostDue(this.freezeIdx)) break;
    }
    // 2. If still under viewHard, keep frozen prefix intact!
    if (this.viewBytes() <= this.cfg.viewHardBytes) {
      if (this.freezeIdx === 0 && this.viewBytes() >= Math.floor(this.cfg.viewSoftBytes * 0.75)) {
        this.freezeIdx = this.pickFreezeIndex(Math.floor(this.cfg.viewSoftBytes * 0.75));
      }
      return;
    }
    // 3. Tail hit viewHard -> rebalance full tree down to viewSoft and lock new freeze boundary.
    while (this.viewBytes() > this.cfg.viewSoftBytes) {
      if (!this.mergeMostDue(0)) break;
    }
    this.rebalances++;
    this.freezeIdx = this.pickFreezeIndex(Math.floor(this.cfg.viewSoftBytes * 0.75));
  }

  /** Lookback-24 delta lookup: finds prior echo of the same tool sig even in multi-step poll cycles. */
  previousEchoFor(msgIdx: number): string {
    const m = this.root[msgIdx];
    if (!m || m.kind !== "echo" || msgIdx === 0) return "";
    const call = this.root[msgIdx - 1];
    if (!call || call.kind !== "tool" || !call.sig) return "";
    const floor = Math.max(0, msgIdx - 24);
    for (let j = msgIdx - 2; j >= floor; j--) {
      const prev = this.root[j];
      if (prev && prev.kind === "tool" && prev.sig === call.sig) {
        const prevEcho = this.root[j + 1];
        if (prevEcho && prevEcho.kind === "echo") return prevEcho.text.slice(0, 6000);
      }
    }
    return "";
  }

  /** Build all currently due nodes (awaitable for deterministic tests & settle). */
  async compactAll(upToMsg?: number): Promise<void> {
    const T = Math.min(this.root.length, upToMsg ?? this.root.length);
    for (let l = 0; spanOf(l) <= T; l++) {
      for (let i = 0; (i + 1) * spanOf(l) <= T; i++) {
        const k = keyOf(l, i);
        if (this.tree.has(k) || this.busy.has(k)) continue;
        if (l > 0 && (!this.tree.has(keyOf(l - 1, 2 * i)) || !this.tree.has(keyOf(l - 1, 2 * i + 1)))) continue;
        this.busy.add(k);
        try {
          await this.buildNode(l, i);
        } finally {
          this.busy.delete(k);
        }
      }
    }
    this.fitFrozen();
  }

  private async buildNode(l: number, i: number): Promise<void> {
    if (l === 0) {
      const m = this.root[i]!;
      const free = this.freeNode0(m);
      if (free) {
        this.storeNode(free);
        return;
      }
      const prev = this.previousEchoFor(i);
      const delta = prev ? `\nPrevious output of this call:\n${prev}\nReport ONLY what changed, or "echo: (no change)".` : "";
      const step = `Compress this ${m.kind} message into one line <= ${this.cfg.nodeBytes} bytes (end at a clause boundary, never mid-word; keep source tag "${m.kind}:"):\n${m.kind}: ${m.text}${delta}`;
      const raw = await this.summarizeClean(i, step, m.kind);
      if (m.kind === "user") {
        const u = `[${formatUtcStamp(m.at)}] ${m.i} USER: ${flat(raw.replace(/^user:\s*/i, ""))}`;
        this.storeNode({ l: 0, i, text: "", user: u, at: m.at, sig: "", kind: "user", size: bytesOf(u) });
      } else {
        // Guardrail: never allow non-user messages to be mis-tagged as `user:` (optchat_feedback #1)
        const safeLine = raw.replace(/^user:\s*/i, `${m.kind}: `);
        this.storeNode({ l: 0, i, text: safeLine, user: "", at: m.at, sig: m.sig ?? "", kind: m.kind, size: bytesOf(safeLine) });
      }
      return;
    }
    const a = this.tree.get(keyOf(l - 1, 2 * i))!;
    const b = this.tree.get(keyOf(l - 1, 2 * i + 1))!;
    const free = this.freeNodeUp(l, i, a, b);
    if (free) {
      this.storeNode(free);
      return;
    }
    const user = spanOf(l) <= this.cfg.userSpanMax ? [a.user, b.user].filter(Boolean).join("\n") : "";
    const step = `Merge these two lines into one <= ${this.cfg.nodeBytes} bytes (end at a clause boundary):\n${flat([a.user, a.text].filter(Boolean).join(" "))}\n${flat([b.user, b.text].filter(Boolean).join(" "))}`;
    const line = await this.summarizeClean((i + 1) * spanOf(l), step, "merge");
    const safeLine = line.replace(/^user:\s*/i, "sum: ");
    this.storeNode({ l, i, text: safeLine, user, at: a.at, sig: "", kind: "merge", size: bytesOf(safeLine) + bytesOf(user) });
  }

  private async summarizeClean(beforeMsg: number, step: string, _kind: string): Promise<string> {
    const frozenDigest = this.compactorFrozenDigest();
    const localWindow = this.compactorLocalWindow(beforeMsg);
    const context = [frozenDigest, localWindow].filter(Boolean).join("\n\n");
    let best = "";
    for (let t = 0; t < this.cfg.tries; t++) {
      const prompt =
        t === 0
          ? step
          : `${step}\nPrevious line was ${bytesOf(best)} bytes (limit ${this.cfg.nodeBytes}). Shorten cleanly to end before:\n${cutAtClauseBoundary(best, this.cfg.nodeBytes)}`;
      const line = flat(await this.summarize({ frozenDigest, localWindow, context, step: prompt, isRetry: t > 0 }));
      if (!line) continue;
      if (!best || bytesOf(line) < bytesOf(best)) best = line;
      if (bytesOf(line) <= this.cfg.nodeBytes) return line;
    }
    return cutAtClauseBoundary(best, this.cfg.nodeBytes);
  }

  /**
   * Condensed, epoch-frozen background digest for the compactor/summarizer.
   * Built strictly from `<notes>` + `view[0..freezeIdx)` (each span capped to <=140 bytes) so it is
   * ~5-8x smaller than full `<chat>` AND stays 100% byte-identical across every compaction call
   * within an epoch — maximizing KV prompt cache hits on OpenRouter/Anthropic/DeepSeek.
   */
  compactorFrozenDigest(): string {
    const parts: string[] = [];
    const notesBlock = this.renderNotes();
    if (notesBlock) parts.push(notesBlock);
    const lines: string[] = [];
    const limit = Math.min(this.freezeIdx, this.view.length);
    for (let k = 0; k < limit; k++) {
      const p = this.view[k]!;
      const n = this.tree.get(keyOf(p.l, p.i));
      if (!n) continue;
      const condensed = cutAtClauseBoundary(flat([n.user, n.text].filter(Boolean).join(" ")), 140);
      if (condensed) lines.push(`${startOf(p)}+${spanOf(p.l)}|${condensed}`);
    }
    if (lines.length > 0) {
      parts.push(`<tree-digest>\n${lines.join("\n")}\n</tree-digest>`);
    }
    return parts.join("\n");
  }

  /**
   * Compact local neighbor window (<= 8 immediate spans prior to `end`, each <= 180 bytes) so the
   * compactor keeps entity/file/PID continuity without ever receiving the full `<chat>` buffer.
   */
  compactorLocalWindow(end: number, maxEntries = 8): string {
    const windowLines: string[] = [];
    const startIdx = Math.min(this.freezeIdx, this.view.length);
    for (let k = startIdx; k < this.view.length; k++) {
      const p = this.view[k]!;
      if (startOf(p) >= end) break;
      const n = this.tree.get(keyOf(p.l, p.i));
      if (!n) continue;
      const condensed = cutAtClauseBoundary(flat([n.user, n.text].filter(Boolean).join(" ")), 180);
      if (condensed) windowLines.push(`${startOf(p)}+${spanOf(p.l)}|${condensed}`);
    }
    const tail = windowLines.slice(-maxEntries);
    return tail.length > 0 ? `<recent-context>\n${tail.join("\n")}\n</recent-context>` : "";
  }

  /**
   * Detects repeating 1..3-tool unchanged polling cycles (and interleaved `sleep` + blank echo pairs)
   * at `view[k..]`. Returns `{ span, kind: "poll" | "sleep", cycles, summary }`.
   */
  private collapseSpanAt(k: number): { span: number; kind: "poll" | "sleep"; cycles: number; summary: string } | null {
    if (k >= this.view.length || this.view[k]!.l !== 0) return null;
    const first = this.tree.get(keyOf(0, this.view[k]!.i));
    if (!first || !first.sig) return null;

    const nonSleepSigs = new Set<string>();
    let firstNonSleepText = "";
    let end = k;
    let unchanged = 0;
    let sleepPairs = 0;
    let totalSleepSecs = 0;

    while (end < this.view.length && this.view[end]!.l === 0) {
      const n = this.tree.get(keyOf(0, this.view[end]!.i));
      if (!n || n.user) break;
      if (n.sig === "sleep") {
        // Absorb sleep + optional empty echo
        const sm = n.text.match(/sleep\s+(\d+)/i);
        totalSleepSecs += sm ? Number(sm[1]) : 0;
        sleepPairs++;
        end++;
        if (end < this.view.length && this.view[end]!.l === 0) {
          const next = this.tree.get(keyOf(0, this.view[end]!.i));
          if (next && next.kind === "echo" && isBlankEchoText(next.text)) {
            end++;
          }
        }
        continue;
      }
      if (n.sig) {
        if (!nonSleepSigs.has(n.sig)) {
          if (nonSleepSigs.size >= 3) break;
          nonSleepSigs.add(n.sig);
          if (!firstNonSleepText) firstNonSleepText = flat(n.text);
        }
        end++;
        continue;
      }
      if (n.kind === "echo") {
        if (/(no change|unchanged|still running|same as)/i.test(n.text) || isBlankEchoText(n.text)) {
          unchanged++;
          end++;
          continue;
        }
        break;
      }
      break;
    }

    const span = end - k;
    // Repeating poll cycle (optionally interleaved with sleeps)
    if (nonSleepSigs.size > 0 && span >= 6 && unchanged >= 2) {
      const cycles = Math.max(2, Math.floor((span - sleepPairs * 2) / Math.max(2, nonSleepSigs.size * 2)) || Math.floor(span / 2));
      return { span, kind: "poll", cycles, summary: firstNonSleepText || flat(first.text) };
    }
    // Consecutive standalone sleep + empty echo pairs (2+ sleeps)
    if (nonSleepSigs.size === 0 && sleepPairs >= 2 && span >= 4) {
      return { span, kind: "sleep", cycles: sleepPairs, summary: `${totalSleepSecs}s total` };
    }
    return null;
  }

  /** Renders deduplicated `<notes>` section (each unique memory appears once, never as `user:`). */
  renderNotes(): string {
    if (this.notes.size === 0) return "";
    const sorted = Array.from(this.notes.values()).sort((a, b) => a.firstAt - b.firstAt);
    const lines: string[] = [];
    let acc = 0;
    for (const n of sorted) {
      const line = `[${formatUtcStamp(n.firstAt)}] note: ${cutAtClauseBoundary(flat(n.text), 600)}${n.seen > 1 ? ` (×${n.seen})` : ""}`;
      if (acc + bytesOf(line) + 1 > this.cfg.notesBudgetBytes && lines.length > 0) break;
      lines.push(line);
      acc += bytesOf(line) + 1;
    }
    return `<notes>\n${lines.join("\n")}\n</notes>`;
  }

  /**
   * Renders monotonic cache-ordered blocks:
   *  - notes: deduplicated `<notes>` block (placed before `<chat>`, never repeated in stream)
   *  - frozen: bytes `[0..freezeIdx)` -> byte-identical across rollovers!
   *  - tail: bytes `[freezeIdx..end)` -> appends new compacted turns + tail UTC timestamp
   *  - recentOrders: verbatim user directives placed AFTER `</chat>` (never invalidates `<chat>`!)
   */
  renderBlocks(): { notes: string; frozen: string; tail: string; recentOrders: string; lastStamp: string } {
    const frozenLines: string[] = ["<chat>"];
    const tailLines: string[] = [];
    let hour = -1;
    let lastAt = 0;
    let k = 0;
    while (k < this.view.length) {
      const inFrozen = k < this.freezeIdx;
      const target = inFrozen ? frozenLines : tailLines;
      const p = this.view[k]!;
      const n = this.tree.get(keyOf(p.l, p.i));
      if (n) {
        lastAt = Math.max(lastAt, n.at);
        const h = Math.floor(n.at / 3_600_000);
        if (h !== hour) {
          hour = h;
          target.push(`── ${formatUtcStamp(h * 3_600_000)} ──`);
        }
      }
      const collapsed = inFrozen ? null : this.collapseSpanAt(k);
      if (collapsed) {
        const last = this.view[k + collapsed.span - 1]!;
        const fn = this.tree.get(keyOf(0, p.i));
        const ln = this.tree.get(keyOf(0, last.i));
        if (ln) lastAt = Math.max(lastAt, ln.at);
        if (collapsed.kind === "sleep") {
          target.push(
            `${startOf(p)}–${startOf(last)}|slept ${collapsed.cycles}× (${formatUtcStamp(fn?.at ?? 0)}→${formatUtcStamp(ln?.at ?? 0)}, ${collapsed.summary})`,
          );
        } else {
          target.push(
            `${startOf(p)}–${startOf(last)}|polled ${collapsed.cycles}× (${formatUtcStamp(fn?.at ?? 0)}→${formatUtcStamp(ln?.at ?? 0)}): ${collapsed.summary}`,
          );
        }
        k += collapsed.span;
        continue;
      }
      if (!n) {
        target.push(`${startOf(p)}+${spanOf(p.l)}|${PLACEHOLDER}`);
      } else {
        if (n.user) target.push(...n.user.split("\n"));
        if (n.text) target.push(`${startOf(p)}+${spanOf(p.l)}|${flat(n.text)}`);
      }
      k++;
    }

    // Stamp the final tail line with a compact UTC timestamp so staleness is scannable in 1s (feedback #5).
    const lastStamp = lastAt > 0 ? formatUtcStamp(lastAt) : "";
    if (lastStamp && tailLines.length > 0) {
      const lastIdx = tailLines.length - 1;
      if (!tailLines[lastIdx]!.includes(lastStamp)) {
        tailLines[lastIdx] = `${tailLines[lastIdx]} [${lastStamp}]`;
      }
    }
    tailLines.push("</chat>");

    // Build <recent-orders> AFTER <chat> with per-message 1500B cap so one paste never drops earlier orders.
    const users = this.root.filter((m) => m.kind === "user");
    const orderLines: string[] = [];
    let orderSize = 0;
    for (let idx = users.length - 1; idx >= 0; idx--) {
      const m = users[idx]!;
      const body = bytesOf(m.text) > 1500 ? `${cutAtClauseBoundary(m.text, 1450)} [zoom(${m.i}, 1) for full]` : flat(m.text);
      const line = `[${formatUtcStamp(m.at)}] ${m.i}: ${body}`;
      if (orderSize + bytesOf(line) + 1 > this.cfg.ordersBudgetBytes && orderLines.length > 0) break;
      orderLines.unshift(line);
      orderSize += bytesOf(line) + 1;
    }
    const recentOrders = orderLines.length ? `<recent-orders>\n${orderLines.join("\n")}\n</recent-orders>` : "";
    return {
      notes: this.renderNotes(),
      frozen: `${frozenLines.join("\n")}\n`,
      tail: tailLines.join("\n"),
      recentOrders,
      lastStamp,
    };
  }

  /**
   * Builds cache-aligned OpenRouter/Anthropic messages with `cache_control: { type: "ephemeral" }`
   * breakpoints on (1) the system prompt + deduplicated `<notes>` and (2) the Epoch-Frozen `<chat>`
   * prefix `blocks.frozen`, keeping the mutable tail + `<recent-orders>` after the cache boundary.
   */
  buildRequest(opts: {
    systemPrompt: string;
    cacheControl?: boolean;
    lastPromptTokens?: number;
    baseTokens?: number;
    modelContextLimit?: number;
  }): {
    messages: Array<Record<string, unknown>>;
    tools: Array<Record<string, unknown>>;
    frozenBytes: number;
    tailBytes: number;
    notesCount: number;
    freezeIdx: number;
    rebalances: number;
    tailTokens: number;
    needsFold: boolean;
    messageCount: number;
  } {
    const blocks = this.renderBlocks();
    const useCache = opts.cacheControl !== false;
    const sysText = blocks.notes ? `${opts.systemPrompt}\n\n${blocks.notes}` : opts.systemPrompt;
    const tailBlock = blocks.recentOrders ? `${blocks.tail}\n\n${blocks.recentOrders}` : blocks.tail;

    const sysPart: Record<string, unknown> = { type: "text", text: sysText };
    if (useCache) sysPart.cache_control = { type: "ephemeral" };

    const userContent: Array<Record<string, unknown>> = [];
    if (blocks.frozen.trim() && this.freezeIdx > 0) {
      const frozenPart: Record<string, unknown> = { type: "text", text: blocks.frozen };
      if (useCache) frozenPart.cache_control = { type: "ephemeral" };
      userContent.push(frozenPart);
      userContent.push({ type: "text", text: tailBlock });
    } else {
      userContent.push({ type: "text", text: `${blocks.frozen}${tailBlock}` });
    }

    const frozenBytes = bytesOf(blocks.frozen);
    const tailBytes = bytesOf(tailBlock);
    const estTailTokens = Math.ceil(tailBytes / 4);
    const estBaseTokens = opts.baseTokens ?? Math.ceil((bytesOf(sysText) + frozenBytes) / 4);
    const estPromptTokens = opts.lastPromptTokens ?? estBaseTokens + estTailTokens;
    const needsFold = this.shouldSlideFold(estPromptTokens, estBaseTokens, opts.modelContextLimit ?? 200_000);

    return {
      messages: [
        { role: "system", content: [sysPart] },
        { role: "user", content: userContent },
      ],
      tools: OPTCHAT_TOOLS,
      frozenBytes,
      tailBytes,
      notesCount: this.notes.size,
      freezeIdx: this.freezeIdx,
      rebalances: this.rebalances,
      tailTokens: estTailTokens,
      needsFold,
      messageCount: this.root.length,
    };
  }

  /** Token-budget sliding fold trigger (no 20-minute wall-clock timer!). */
  shouldSlideFold(lastPromptTokens: number, baseTokens: number, modelContextLimit = 200_000): boolean {
    const workingTail = Math.max(0, lastPromptTokens - baseTokens);
    return workingTail >= this.cfg.workingTailTokens || lastPromptTokens >= Math.floor(modelContextLimit * 0.72);
  }

  zoom(id: number, n: number): string {
    const T = this.root.length;
    if (n < 1 || (n & (n - 1)) !== 0 || id % n !== 0 || id + n > T) return `No line ${id}+${n}.`;
    if (n === 1) {
      const m = this.root[id]!;
      return `${id}+0|${m.kind}: ${m.text}`;
    }
    const l = Math.log2(n) - 1;
    const i = (2 * id) / n;
    const half = n / 2;
    const a = this.tree.get(keyOf(l, i));
    const b = this.tree.get(keyOf(l, i + 1));
    const show = (s: number, nd?: OcNode) => `${s}+${half}|${nd ? flat([nd.user, nd.text].filter(Boolean).join(" ")) : PLACEHOLDER}`;
    return `${show(id, a)}\n${show(id + half, b)}`;
  }

  date(id: number): string {
    const m = this.root[id];
    return m ? new Date(m.at).toISOString() : `No message ${id}.`;
  }
}
