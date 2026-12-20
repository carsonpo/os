import { randomBytes } from "node:crypto";
import type { Redactor } from "./redact.ts";

/**
 * Explicit Per-Node Secret Request & Time-Bounded Grant Manager for `os-daemon`.
 *
 * Security invariants:
 *  - Agents NEVER see raw secret values. They request env var names + reason + target node.
 *  - Hard-blacklisted secrets (Stripe, AWS root, private SSH keys, etc.) can NEVER be granted.
 *  - Every grant is scoped to one `(node, name)` pair and expires automatically after `ttlHours`.
 *  - Grants live strictly in daemon RAM (never persisted to disk or sent to relay servers).
 *  - Every injected value is re-armed in the 7-boundary fail-closed `Redactor` before execution.
 */

export interface SecretLookupHit {
  name: string;
  value: string;
  blacklisted: boolean;
  source: string;
}

export type SecretLookupFn = (name: string) => SecretLookupHit | null;

export interface SecretGrantRequest {
  id: string;
  title: string;
  names: string[];
  missing: string[];
  blocked: string[];
  reason: string;
  node: string;
  ttlHours: number;
  status: "pending" | "approved" | "denied" | "revoked";
  createdAt: number;
  decidedAt?: number;
  expiresAt?: number;
}

export interface ActiveSecretGrant {
  id: string;
  requestId: string;
  node: string;
  name: string;
  reason: string;
  grantedAt: number;
  expiresAt: number;
}

function normalizeNode(node?: string): string {
  const n = (node ?? "").trim();
  return n === "" ? "local" : n;
}

function normalizeName(name: string): string {
  return name.trim().replace(/^\$/, "");
}

export class SecretGrantManager {
  private readonly requests = new Map<string, SecretGrantRequest>();
  private readonly grants = new Map<string, ActiveSecretGrant>(); // key: `${node}::${name}`

  private grantKey(node: string, name: string): string {
    return `${normalizeNode(node)}::${name}`;
  }

  pruneExpired(nowMs = Date.now()): void {
    for (const [k, g] of this.grants.entries()) {
      if (g.expiresAt <= nowMs) this.grants.delete(k);
    }
  }

  /**
   * Creates a pending secret grant request from an agent.
   * Never exposes secret values; validates existence and hard-refuses blacklisted names.
   */
  request(
    input: {
      title: string;
      names: string[];
      reason: string;
      node?: string;
      ttlHours?: number;
    },
    lookup: SecretLookupFn,
    nowMs = Date.now(),
  ): SecretGrantRequest {
    this.pruneExpired(nowMs);
    const node = normalizeNode(input.node);
    const ttlHours = Math.min(72, Math.max(0.25, Number(input.ttlHours ?? 12) || 12));
    const uniqueNames = Array.from(new Set(input.names.map(normalizeName).filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n))));
    if (uniqueNames.length === 0) {
      throw new Error("Provide at least one valid environment variable name (e.g. HF_TOKEN).");
    }

    const valid: string[] = [];
    const missing: string[] = [];
    const blocked: string[] = [];

    for (const nm of uniqueNames) {
      const hit = lookup(nm);
      if (!hit) {
        missing.push(nm);
      } else if (hit.blacklisted) {
        blocked.push(nm);
      } else {
        valid.push(nm);
      }
    }

    if (blocked.length > 0 && valid.length === 0) {
      throw new Error(`Refused: [${blocked.join(", ")}] are hard-blacklisted secrets and can never be granted to agents.`);
    }

    const id = `sg_${randomBytes(6).toString("hex")}`;
    const req: SecretGrantRequest = {
      id,
      title: input.title.trim().slice(0, 120) || `Grant ${valid.join(", ")} to ${node}`,
      names: valid,
      missing,
      blocked,
      reason: input.reason.trim().slice(0, 500) || "Requested by agent",
      node,
      ttlHours,
      status: valid.length > 0 ? "pending" : "denied",
      createdAt: nowMs,
    };
    this.requests.set(id, req);
    return req;
  }

  /** User approves or denies a pending secret request from the Code or Climb UI. */
  decide(
    id: string,
    decision: "approve" | "deny",
    opts: { allowNames?: string[]; ttlHours?: number } = {},
    lookup?: SecretLookupFn,
    nowMs = Date.now(),
  ): { request: SecretGrantRequest; granted: ActiveSecretGrant[] } {
    this.pruneExpired(nowMs);
    const req = this.requests.get(id);
    if (!req) throw new Error(`Unknown secret request: ${id}`);
    if (req.status !== "pending") {
      throw new Error(`Secret request ${id} is already ${req.status}.`);
    }

    req.decidedAt = nowMs;
    if (decision === "deny") {
      req.status = "denied";
      return { request: req, granted: [] };
    }

    const ttlHours = Math.min(72, Math.max(0.25, Number(opts.ttlHours ?? req.ttlHours) || req.ttlHours));
    const expiresAt = nowMs + Math.round(ttlHours * 3_600_000);
    const allowedSet = opts.allowNames && opts.allowNames.length > 0 ? new Set(opts.allowNames.map(normalizeName)) : null;
    const granted: ActiveSecretGrant[] = [];

    for (const nm of req.names) {
      if (allowedSet && !allowedSet.has(nm)) continue;
      if (lookup) {
        const hit = lookup(nm);
        if (!hit || hit.blacklisted) continue;
      }
      const grant: ActiveSecretGrant = {
        id: `gr_${randomBytes(5).toString("hex")}`,
        requestId: req.id,
        node: req.node,
        name: nm,
        reason: req.reason,
        grantedAt: nowMs,
        expiresAt,
      };
      this.grants.set(this.grantKey(req.node, nm), grant);
      granted.push(grant);
    }

    req.status = granted.length > 0 ? "approved" : "denied";
    req.expiresAt = granted.length > 0 ? expiresAt : undefined;
    return { request: req, granted };
  }

  /** Revokes one active grant by `(node, name)` or all grants on a node. */
  revoke(opts: { node?: string; name?: string; requestId?: string }): number {
    let count = 0;
    const targetNode = opts.node ? normalizeNode(opts.node) : undefined;
    const targetName = opts.name ? normalizeName(opts.name) : undefined;
    for (const [k, g] of this.grants.entries()) {
      const matchNode = !targetNode || g.node === targetNode;
      const matchName = !targetName || g.name === targetName;
      const matchReq = !opts.requestId || g.requestId === opts.requestId;
      if (matchNode && matchName && matchReq) {
        this.grants.delete(k);
        count++;
      }
    }
    if (opts.requestId) {
      const r = this.requests.get(opts.requestId);
      if (r && r.status === "approved") r.status = "revoked";
    }
    return count;
  }

  /** Returns zero-knowledge metadata for UI display (never includes secret values). */
  listState(nowMs = Date.now()): { pending: SecretGrantRequest[]; history: SecretGrantRequest[]; active: ActiveSecretGrant[] } {
    this.pruneExpired(nowMs);
    const allReqs = Array.from(this.requests.values()).sort((a, b) => b.createdAt - a.createdAt);
    return {
      pending: allReqs.filter((r) => r.status === "pending"),
      history: allReqs.filter((r) => r.status !== "pending").slice(0, 30),
      active: Array.from(this.grants.values()).sort((a, b) => a.expiresAt - b.expiresAt),
    };
  }

  /**
   * Resolves requested env vars for an execution on `node`.
   * Fails closed if ANY requested secret lacks an active user-approved grant on `node`.
   * Re-arms every resolved value in `redactor` so output can NEVER leak it.
   */
  resolveForExec(
    node: string | undefined,
    names: string[] | undefined,
    lookup: SecretLookupFn,
    redactor: Redactor,
    nowMs = Date.now(),
  ): Record<string, string> {
    if (!names || names.length === 0) return {};
    this.pruneExpired(nowMs);
    const targetNode = normalizeNode(node);
    const missingGrants: string[] = [];
    const env: Record<string, string> = {};

    for (const rawName of names) {
      const nm = normalizeName(rawName);
      if (!nm) continue;
      const g = this.grants.get(this.grantKey(targetNode, nm));
      if (!g || g.expiresAt <= nowMs) {
        missingGrants.push(nm);
        continue;
      }
      const hit = lookup(nm);
      if (!hit || hit.blacklisted) {
        missingGrants.push(nm);
        continue;
      }
      // Always arm the value in the fail-closed redactor before injecting into child process!
      redactor.register(nm, hit.value);
      env[nm] = hit.value;
    }

    if (missingGrants.length > 0) {
      throw new Error(
        `Secret(s) [${missingGrants.join(", ")}] are not granted for node "${targetNode}". Call secret_request first and wait for user approval.`,
      );
    }
    return env;
  }
}
