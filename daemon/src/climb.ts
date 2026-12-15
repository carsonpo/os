import { appendFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, closeSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "./crypto.ts";

/**
 * Generalized Autonomous Hill-Climbing Engine for climb.os.software (NEXT_UP_PLAN §7).
 * Generalizes ~/megaclimb to arbitrary objectives, measurement ladders, custom CLI/MCP tools,
 * pluggable cloud compute connectors with 3-layer runaway-cost guards, hash-chained ledger,
 * and deterministic code-only acceptance gates.
 */

export type Direction = "up" | "down";

export interface MetricConstraint {
  key: string;
  op: ">=" | "<=" | "==" | ">" | "<";
  value: number;
  label: string;
}

export interface LadderRung {
  id: string; // e.g., "L0", "L1", "L2"
  name: string;
  role: "sanity" | "directional" | "candidate" | "authoritative";
  runner: string; // "local" | "hub" | "fleet:<profile>"
  exclusive: boolean;
  timeoutSec: number;
  command: string;
}

export interface CustomToolSpec {
  name: string;
  description: string;
  roles: Array<"master" | "worker" | "reviewer" | "researcher">;
  async: boolean;
  runner: string;
  command: string;
  returnsImages?: string[];
}

export interface McpServerSpec {
  name: string;
  url: string;
  roles: Array<"master" | "worker" | "reviewer" | "researcher">;
  tokenSecretName?: string;
}

export interface ClimbBudget {
  llmPerExpUsd: number;
  llmPerDayUsd: number;
  llmTotalUsd: number;
  computePerExpUsd: number;
  computePerDayUsd: number;
  computeTotalUsd: number;
  maxConcurrentNodes: number;
  maxHourlyBurnUsd: number;
  idleReapMinutes: number;
}

export interface ClimbSpec {
  id: string;
  name: string;
  objective: {
    metricKey: string;
    label: string;
    unit: string;
    direction: Direction;
    noiseBandPct: number;
    constraints: MetricConstraint[];
  };
  lanes: string[];
  repos: Array<{ alias: string; path: string; baseBranch: string; trunkBranch: string }>;
  protectedPaths: string[];
  rungs: LadderRung[];
  tools: CustomToolSpec[];
  mcpServers: McpServerSpec[];
  connectors: Array<{ kind: ComputeConnectorKind; profile: string; prefix: string }>;
  budget: ClimbBudget;
}

export type ComputeConnectorKind = "local" | "ssh" | "nebius" | "sfcompute" | "modal" | "runpod" | "aws-ec2" | "custom-mcp";

export interface ComputeNode {
  id: string;
  connector: ComputeConnectorKind;
  shape: string;
  region: string;
  usdPerHour: number;
  preemptible: boolean;
  createdAt: number;
  deadlineAt: number;
  lastJobAt: number;
  state: "booting" | "ready" | "busy" | "destroying" | "destroyed";
}

/** Uniform interface every cloud compute connector implements (with mandatory 3-layer guards). */
export interface ComputeConnector {
  readonly kind: ComputeConnectorKind;
  readonly prefix: string; // e.g., "climb-" strict namespace isolation
  listOffers(): Promise<Array<{ shape: string; region: string; usdPerHour: number; preemptible: boolean }>>;
  create(req: { shape: string; region: string; preemptible: boolean; deadlineAt: number }): Promise<ComputeNode>;
  list(): Promise<ComputeNode[]>;
  extend(nodeId: string, newDeadlineAt: number): Promise<ComputeNode>;
  destroy(nodeId: string): Promise<void>;
}

export type ExpState = "proposed" | "queued" | "running" | "candidate" | "full-run" | "review" | "accepted" | "merged" | "rejected" | "no-change" | "abandoned" | "valley";

export interface ExperimentCard {
  id: string;
  title: string;
  lane: string;
  hypothesis: string;
  prediction: string;
  evidence: string[];
  touches: string[];
  state: ExpState;
  llmSpentUsd: number;
  computeSpentUsd: number;
  primaryMeasured?: number;
  deltaPct?: number;
  verdictWhy?: string;
  dontRetryUnless?: string;
  createdAt: number;
}

export interface LedgerEntry {
  seq: number;
  stream: "card" | "point" | "gate" | "verdict" | "cost" | "approval" | "control";
  at: number;
  prevHash: string;
  hash: string;
  data: Record<string, unknown>;
}

/**
 * Append-only hash-chained ledger (megaclimb §8.3): single writer, verified on load and before
 * every authoritative gate. A mismatch halts the climb immediately.
 */
export class HashChainedLedger {
  readonly entries: LedgerEntry[] = [];
  private readonly filePath: string;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.filePath = join(dir, "ledger.jsonl");
    if (existsSync(this.filePath)) {
      for (const line of readFileSync(this.filePath, "utf8").split("\n")) {
        if (!line.trim()) continue;
        this.entries.push(JSON.parse(line) as LedgerEntry);
      }
      this.verify();
    }
  }

  private computeHash(seq: number, stream: string, at: number, prevHash: string, data: Record<string, unknown>): string {
    return sha256(`${seq}|${stream}|${at}|${prevHash}|${JSON.stringify(data)}`).toString("hex");
  }

  append(stream: LedgerEntry["stream"], data: Record<string, unknown>): LedgerEntry {
    const seq = this.entries.length + 1;
    const prevHash = this.entries.length ? this.entries[this.entries.length - 1]!.hash : "0".repeat(64);
    const at = Date.now();
    const hash = this.computeHash(seq, stream, at, prevHash, data);
    const entry: LedgerEntry = { seq, stream, at, prevHash, hash, data };
    const fd = openSync(this.filePath, "a");
    try {
      appendFileSync(fd, `${JSON.stringify(entry)}\n`, "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    this.entries.push(entry);
    return entry;
  }

  verify(): void {
    let prev = "0".repeat(64);
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i]!;
      if (e.seq !== i + 1 || e.prevHash !== prev) {
        throw new Error(`ledger_tampered at seq ${e.seq}: broken chain`);
      }
      const expected = this.computeHash(e.seq, e.stream, e.at, e.prevHash, e.data);
      if (e.hash !== expected) {
        throw new Error(`ledger_tampered at seq ${e.seq}: hash mismatch`);
      }
      prev = e.hash;
    }
  }
}

/** Deterministic code-only acceptance gate (no LLM can ever declare a benchmark win). */
export function evaluateGate(spec: ClimbSpec, baselinePrimary: number, candidateMetrics: Record<string, number>): { passed: boolean; deltaPct: number; reason: string } {
  for (const c of spec.objective.constraints) {
    const v = candidateMetrics[c.key];
    if (v === undefined || !Number.isFinite(v)) {
      return { passed: false, deltaPct: 0, reason: `Missing required constraint metric "${c.key}"` };
    }
    const ok =
      c.op === ">=" ? v >= c.value :
      c.op === "<=" ? v <= c.value :
      c.op === "==" ? v === c.value :
      c.op === ">" ? v > c.value :
      v < c.value;
    if (!ok) {
      return { passed: false, deltaPct: 0, reason: `Constraint failed: ${c.label} (${c.key}=${v}, need ${c.op} ${c.value})` };
    }
  }
  const cand = candidateMetrics[spec.objective.metricKey];
  if (cand === undefined || !Number.isFinite(cand)) {
    return { passed: false, deltaPct: 0, reason: `Missing primary metric "${spec.objective.metricKey}"` };
  }
  const rawDeltaPct = baselinePrimary === 0 ? 0 : ((cand - baselinePrimary) / Math.abs(baselinePrimary)) * 100;
  const gainPct = spec.objective.direction === "up" ? rawDeltaPct : -rawDeltaPct;
  if (gainPct <= spec.objective.noiseBandPct) {
    return {
      passed: false,
      deltaPct: gainPct,
      reason: `Gain ${gainPct.toFixed(2)}% does not exceed noise band ±${spec.objective.noiseBandPct}%`,
    };
  }
  return {
    passed: true,
    deltaPct: gainPct,
    reason: `Passed: +${gainPct.toFixed(2)}% improvement on ${spec.objective.label} (exceeds ±${spec.objective.noiseBandPct}% band)`,
  };
}

/** Guard against workers editing protected harness/golden/evaluator paths. */
export function isProtectedPath(spec: ClimbSpec, filePath: string): boolean {
  const norm = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
  return spec.protectedPaths.some((p) => {
    const pref = p.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
    return norm === pref || norm.startsWith(`${pref}/`);
  });
}

/** Multi-tier budget guard (LLM + Compute, per-experiment / per-day / total, 80% warn / 100% pause). */
export function checkBudget(
  budget: ClimbBudget,
  spend: { llmDay: number; llmTotal: number; computeDay: number; computeTotal: number; expLlm?: number; expCompute?: number },
): { status: "ok" | "warn" | "paused"; reasons: string[] } {
  const reasons: string[] = [];
  let paused = false;
  let warn = false;

  const check = (label: string, val: number, cap: number) => {
    if (cap <= 0) return;
    const ratio = val / cap;
    if (ratio >= 1) {
      paused = true;
      reasons.push(`${label} reached $${val.toFixed(2)} / $${cap.toFixed(2)} (100%)`);
    } else if (ratio >= 0.8) {
      warn = true;
      reasons.push(`${label} at ${Math.round(ratio * 100)}% ($${val.toFixed(2)} / $${cap.toFixed(2)})`);
    }
  };

  check("LLM daily cap", spend.llmDay, budget.llmPerDayUsd);
  check("LLM total cap", spend.llmTotal, budget.llmTotalUsd);
  check("Compute daily cap", spend.computeDay, budget.computePerDayUsd);
  check("Compute total cap", spend.computeTotal, budget.computeTotalUsd);
  if (spend.expLlm !== undefined) check("Experiment LLM cap", spend.expLlm, budget.llmPerExpUsd);
  if (spend.expCompute !== undefined) check("Experiment compute cap", spend.expCompute, budget.computePerExpUsd);

  return { status: paused ? "paused" : warn ? "warn" : "ok", reasons };
}

/** 3-layer idle + deadline reaper for ephemeral compute nodes. */
export function nodesDueForReap(nodes: ComputeNode[], idleReapMinutes: number, nowMs = Date.now()): Array<{ node: ComputeNode; reason: "deadline" | "idle" }> {
  const idleMs = idleReapMinutes * 60_000;
  const due: Array<{ node: ComputeNode; reason: "deadline" | "idle" }> = [];
  for (const n of nodes) {
    if (n.state === "destroyed" || n.state === "destroying") continue;
    if (nowMs >= n.deadlineAt) {
      due.push({ node: n, reason: "deadline" });
    } else if (n.state === "ready" && idleReapMinutes > 0 && nowMs - n.lastJobAt >= idleMs) {
      due.push({ node: n, reason: "idle" });
    }
  }
  return due;
}
