import { appendFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, closeSync } from "node:fs";
import { join } from "node:path";

/**
 * OptChat v3 Engine (NEXT_UP_PLAN.md §6, integrating ~/codo/optchat.md + ~/optchat_feedback.md).
 *
 * Key upgrades over v1/v2:
 *  - Strict kind separation (`user` is strictly human-authored; never re-tags notes/reports).
 *  - Pinned USER lines inside <chat> (up to span 64) + verbatim <recent-orders> AFTER <chat>
 *    so typing a user message NEVER invalidates the <chat> KV prompt cache.
 *  - Lookback-24 delta compaction + cycle-aware poll collapse (collapses repeating 1..3-call
 *    poll loops like sleep -> ps -> cat log).
 *  - Clause-boundary truncation (zero mid-word cuts).
 *  - Epoch-Frozen Prefix Compaction: locks view[0..freezeIdx) during active sessions so 75%+
 *    of <chat> stays byte-identical across consecutive rollovers!
 *  - Token-budget sliding fold + Working-Set Carry-Forward (retires the 20-minute timer and
 *    eliminates the prose handoff pause).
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
  jobs: 8,
  tries: 5,
};

export type SummarizeFn = (args: {
  context: string;
  step: string;
  isRetry?: boolean;
}) => Promise<string>;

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
  view: OcPart[] = [];
  freezeIdx = 0;
  rebalances = 0;
  private busy = new Set<string>();
  private readonly mainFile: string;
  private readonly treeFile: string;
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
    this.load();
  }

  private load(): void {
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

  append(kind: OcKind, text: string, opts?: { at?: number; line?: string; sig?: string }): OcMessage {
    const m: OcMessage = {
      i: this.root.length,
      kind,
      text,
      size: bytesOf(`${kind}: ${text}`),
      at: opts?.at ?? Date.now(),
      ...(opts?.line ? { line: opts.line } : {}),
      ...(opts?.sig ? { sig: opts.sig } : {}),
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
      return { l: 0, i: m.i, text: m.line, user: "", at: m.at, sig, kind: m.kind, size: bytesOf(m.line) };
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
      const raw = await this.summarizeClean(this.bareContextBefore(i), step, m.kind);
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
    const line = await this.summarizeClean(this.bareContextBefore((i + 1) * spanOf(l)), step, "merge");
    this.storeNode({ l, i, text: line, user, at: a.at, sig: "", kind: "merge", size: bytesOf(line) + bytesOf(user) });
  }

  private async summarizeClean(context: string, step: string, _kind: string): Promise<string> {
    let best = "";
    for (let t = 0; t < this.cfg.tries; t++) {
      const prompt = t === 0 ? step : `${step}\nPrevious line was ${bytesOf(best)} bytes (limit ${this.cfg.nodeBytes}). Shorten cleanly to end before:\n${cutAtClauseBoundary(best, this.cfg.nodeBytes)}`;
      const line = flat(await this.summarize({ context, step: prompt, isRetry: t > 0 }));
      if (!line) continue;
      if (!best || bytesOf(line) < bytesOf(best)) best = line;
      if (bytesOf(line) <= this.cfg.nodeBytes) return line;
    }
    return best;
  }

  private bareContextBefore(end: number): string {
    const lines: string[] = [];
    for (const p of this.view) {
      if (startOf(p) >= end) break;
      const n = this.tree.get(keyOf(p.l, p.i));
      if (n) lines.push(flat([n.user, n.text].filter(Boolean).join(" ")));
    }
    return `<chat>\n${lines.join("\n")}\n</chat>`;
  }

  /** Detects repeating 1..3-tool unchanged polling cycles at view[k..]. */
  private pollSpanAt(k: number): number {
    if (k >= this.view.length || this.view[k]!.l !== 0) return 0;
    const first = this.tree.get(keyOf(0, this.view[k]!.i));
    if (!first || !first.sig) return 0;
    const sigs = new Set<string>();
    let end = k;
    let unchanged = 0;
    while (end < this.view.length && this.view[end]!.l === 0) {
      const n = this.tree.get(keyOf(0, this.view[end]!.i));
      if (!n || n.user) break;
      if (n.sig) {
        if (!sigs.has(n.sig)) {
          if (sigs.size >= 3) break;
          sigs.add(n.sig);
        }
      } else if (n.kind === "echo") {
        if (/(no change|unchanged|still running|same as)/i.test(n.text)) unchanged++;
      } else {
        break;
      }
      end++;
    }
    return end - k >= 6 && unchanged >= 2 ? end - k : 0;
  }

  /**
   * Renders monotonic cache-ordered blocks:
   *  - frozen: bytes [0..freezeIdx) -> byte-identical across rollovers!
   *  - tail: bytes [freezeIdx..end) -> appends new compacted turns
   *  - recentOrders: verbatim user directives placed AFTER <chat> (never invalidates <chat>!)
   */
  renderBlocks(): { frozen: string; tail: string; recentOrders: string } {
    const frozenLines: string[] = ["<chat>"];
    const tailLines: string[] = [];
    let hour = -1;
    let k = 0;
    while (k < this.view.length) {
      const inFrozen = k < this.freezeIdx;
      const target = inFrozen ? frozenLines : tailLines;
      const p = this.view[k]!;
      const n = this.tree.get(keyOf(p.l, p.i));
      if (n) {
        const h = Math.floor(n.at / 3_600_000);
        if (h !== hour) {
          hour = h;
          target.push(`── ${formatUtcStamp(h * 3_600_000)} ──`);
        }
      }
      const poll = inFrozen ? 0 : this.pollSpanAt(k);
      if (poll > 0) {
        const last = this.view[k + poll - 1]!;
        const fn = this.tree.get(keyOf(0, p.i));
        const ln = this.tree.get(keyOf(0, last.i));
        target.push(`${startOf(p)}–${startOf(last)}|polled ${Math.floor(poll / 2)}× (${formatUtcStamp(fn?.at ?? 0)}→${formatUtcStamp(ln?.at ?? 0)}): ${flat(fn?.text ?? "")}`);
        k += poll;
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
    return { frozen: `${frozenLines.join("\n")}\n`, tail: tailLines.join("\n"), recentOrders };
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
