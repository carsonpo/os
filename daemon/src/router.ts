import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkBudget, evaluateGate, HashChainedLedger, isProtectedPath, nodesDueForReap, type ClimbSpec, type ComputeNode } from "./climb.ts";
import { discoverEnvCorpus, type DiscoveredSecret } from "./env-corpus.ts";
import { runSandboxedCode } from "./exec.ts";
import { UnifiedGateway, type GatewayKeys, type ProviderRouting } from "./gateway.ts";
import { localImapFetchBatch, localImapInspect, localSmtpSend, type ImapConfig, type SmtpConfig } from "./mail.ts";
import { OptChatV3, type OptChatConfig } from "./optchat.ts";
import { PROVIDER_PATTERNS } from "./redact.ts";
import { WorkspaceManager } from "./workspaces.ts";

/**
 * Unified E2EE Request Router for `os-daemon`.
 * Dispatches decrypted JSON frames across all OS apps (`code`, `climb`, `mail`, `chat`):
 *   - `ping` / `capabilities`: daemon health and supported feature advertisement
 *   - `secrets_sync` / `redact.*`: in-memory key sync & fail-closed 7-boundary Scrub Guard
 *   - `workspace.*`: multi-folder workspace management & root-jailed file I/O
 *   - `exec.*`: sandboxed local code execution (Python, Bun/TS, Shell) with Scrub Guard redaction
 *   - `mail.imap.*` / `mail.smtp.send`: zero-knowledge local TLS IMAPS/SMTPS for Gmail & IMAP providers
 *   - `optchat.*`: OptChat v3 thread append, Epoch-Frozen compaction, and status
 *   - `climb.*`: Climb Flight-Check, deterministic code gate, protected-path guard, budget & reaper
 */

export interface DaemonFrameReq {
  id: string;
  t: string;
  payload?: Record<string, unknown>;
}

export interface DaemonFrameRes {
  id: string;
  ok: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

interface ActiveClimb {
  spec: ClimbSpec;
  ledger: HashChainedLedger;
  baselinePrimary: number;
  spend: { llmDay: number; llmTotal: number; computeDay: number; computeTotal: number };
  nodes: ComputeNode[];
}

export class DaemonRouter {
  readonly workspaces = new WorkspaceManager();
  readonly gateway: UnifiedGateway;
  readonly threads = new Map<string, OptChatV3>();
  readonly climbs = new Map<string, ActiveClimb>();
  private readonly ledgerRoot: string;
  private readonly sandboxRoot: string;
  private readonly homeDir?: string;
  private syncedKeys: GatewayKeys = {};
  private customScrubRules: Array<{ name: string; value: string }> = [];
  private disabledScrubNames = new Set<string>();
  private extraEnabledNames = new Set<string>();
  private lastCorpus: DiscoveredSecret[] = [];
  private lastScanFolders: Array<{ alias: string; path: string }> = [];

  constructor(opts: { ledgerRoot: string; sandboxRoot?: string; gateway?: UnifiedGateway; homeDir?: string; autoArmLocalEnv?: boolean }) {
    this.ledgerRoot = opts.ledgerRoot;
    this.sandboxRoot = opts.sandboxRoot ?? join(opts.ledgerRoot, "..", "sandbox");
    this.homeDir = opts.homeDir;
    this.gateway = opts.gateway ?? new UnifiedGateway();
    if (opts.autoArmLocalEnv !== false) {
      this.rebuildRedactor();
    }
  }

  private rebuildRedactor(folders?: Array<{ alias: string; path: string }>): { armedNames: string[]; discoveredCount: number } {
    if (folders) this.lastScanFolders = folders;
    const allFolders = [...this.lastScanFolders];
    for (const ws of this.workspaces.workspaces.values()) {
      for (const f of ws.folders) {
        if (!allFolders.some((x) => x.path === f.path)) allFolders.push({ alias: f.alias, path: f.path });
      }
    }
    const { items } = discoverEnvCorpus({ homeDir: this.homeDir, workspaceFolders: allFolders });
    this.lastCorpus = items;
    this.gateway.redactor.clear();
    // 1. Always re-register ID OS synced keys
    this.gateway.syncKeys(this.syncedKeys);
    // 2. Register discovered corpus: blacklisted ALWAYS armed; suggested armed unless disabled; public/other armed if explicitly enabled
    for (const item of items) {
      if (item.tooShort) continue;
      const on = item.blacklisted || (item.suggested && !this.disabledScrubNames.has(item.name)) || this.extraEnabledNames.has(item.name);
      if (on) this.gateway.redactor.register(item.name, item.value);
    }
    // 3. Register user custom E2EE scrub values
    for (const rule of this.customScrubRules) {
      if (rule.name && rule.value.trim().length >= 8) {
        this.gateway.redactor.register(rule.name, rule.value);
      }
    }
    return { armedNames: this.gateway.redactor.registeredNames(), discoveredCount: items.length };
  }

  private getOrCreateThread(threadId: string, config?: Partial<OptChatConfig>): OptChatV3 {
    let t = this.threads.get(threadId);
    if (!t) {
      t = new OptChatV3(config);
      this.threads.set(threadId, t);
    }
    return t;
  }

  async handle(req: DaemonFrameReq): Promise<DaemonFrameRes> {
    const p = req.payload ?? {};
    try {
      switch (req.t) {
        case "ping":
          return { id: req.id, ok: true, data: { pong: true, at: Date.now() } };

        case "capabilities":
          return {
            id: req.id,
            ok: true,
            data: {
              capabilities: [
                "mail.imap",
                "mail.smtp",
                "exec.python",
                "exec.bun",
                "exec.shell",
                "workspace",
                "optchat",
                "climb",
                "redact",
              ],
              platform: process.platform,
              arch: process.arch,
              bunVersion: typeof Bun !== "undefined" ? Bun.version : "node",
              at: Date.now(),
            },
          };

        case "mail.imap.inspect": {
          const cfg: ImapConfig = {
            host: String(p.host ?? "imap.gmail.com"),
            port: Number(p.port ?? 993),
            email: String(p.email ?? ""),
            password: String(p.password ?? ""),
          };
          const res = await localImapInspect(cfg);
          return { id: req.id, ok: res.ok, data: res as unknown as Record<string, unknown>, error: res.ok ? undefined : res.error };
        }

        case "mail.imap.fetch_batch": {
          const cfg: ImapConfig = {
            host: String(p.host ?? "imap.gmail.com"),
            port: Number(p.port ?? 993),
            email: String(p.email ?? ""),
            password: String(p.password ?? ""),
          };
          const res = await localImapFetchBatch(cfg, {
            mailbox: String(p.mailbox ?? "INBOX"),
            sinceUid: Number(p.sinceUid ?? 0),
            beforeUid: Number(p.beforeUid ?? 0),
            limit: Number(p.limit ?? 20),
            isGmail: Boolean(p.isGmail),
            maxTotalBytes: typeof p.maxTotalBytes === "number" ? p.maxTotalBytes : undefined,
          });
          return { id: req.id, ok: res.ok, data: res as unknown as Record<string, unknown>, error: res.ok ? undefined : res.error };
        }

        case "mail.smtp.send": {
          const cfg: SmtpConfig = {
            host: String(p.host ?? "smtp.gmail.com"),
            port: Number(p.port ?? 465),
            email: String(p.email ?? ""),
            password: String(p.password ?? ""),
          };
          const res = await localSmtpSend(cfg, {
            from: String(p.from ?? cfg.email),
            to: Array.isArray(p.to) ? (p.to as unknown[]).map((x) => String(x)) : [],
            cc: Array.isArray(p.cc) ? (p.cc as unknown[]).map((x) => String(x)) : [],
            rawB64u: String(p.rawB64u ?? ""),
          });
          return { id: req.id, ok: res.ok, data: res as unknown as Record<string, unknown>, error: res.ok ? undefined : res.error };
        }

        case "exec.run":
        case "exec.python":
        case "exec.bun":
        case "exec.shell": {
          const runtime =
            req.t === "exec.python"
              ? "python"
              : req.t === "exec.bun"
                ? "bun"
                : req.t === "exec.shell"
                  ? "shell"
                  : p.runtime === "python" || p.runtime === "bun"
                    ? p.runtime
                    : "shell";
          const code = String(p.code ?? p.command ?? "");
          if (!code.trim()) throw new Error("Code or command is required");
          let cwd: string | undefined;
          if (typeof p.workspaceId === "string" && p.workspaceId.trim()) {
            const ws = this.workspaces.workspaces.get(p.workspaceId.trim());
            if (!ws) throw new Error(`Unknown workspace: ${p.workspaceId}`);
            const folder =
              (typeof p.folderAlias === "string" && ws.folders.find((f) => f.alias === p.folderAlias)) ||
              ws.folders.find((f) => f.role === "primary") ||
              ws.folders[0];
            if (!folder) throw new Error(`Workspace ${ws.id} has no attached folders`);
            if (typeof p.cwd === "string" && p.cwd.trim()) {
              const candidate = resolve(folder.path, p.cwd.trim());
              const rootNorm = resolve(folder.path);
              if (candidate !== rootNorm && !candidate.startsWith(`${rootNorm}/`)) {
                throw new Error(`cwd escapes workspace root: ${p.cwd}`);
              }
              cwd = candidate;
            } else {
              cwd = folder.path;
            }
          } else if (typeof p.cwd === "string" && p.cwd.trim()) {
            const candidate = resolve(p.cwd.trim());
            if (!existsSync(candidate)) throw new Error(`cwd does not exist: ${candidate}`);
            cwd = candidate;
          }
          const result = await runSandboxedCode(
            {
              runtime,
              code,
              cwd,
              timeoutMs: typeof p.timeoutMs === "number" ? p.timeoutMs : undefined,
              allowEnvNames: Array.isArray(p.allowEnvNames) ? (p.allowEnvNames as unknown[]).map((x) => String(x)) : undefined,
            },
            this.gateway.redactor,
            this.sandboxRoot,
          );
          return { id: req.id, ok: true, data: result as unknown as Record<string, unknown> };
        }

        case "secrets_sync": {
          const keys: GatewayKeys = {
            openrouter: typeof p.openrouter === "string" ? p.openrouter : undefined,
            firecrawl: typeof p.firecrawl === "string" ? p.firecrawl : undefined,
            exa: typeof p.exa === "string" ? p.exa : undefined,
            custom: (p.custom && typeof p.custom === "object" ? (p.custom as Record<string, string>) : undefined),
          };
          this.syncedKeys = { ...this.syncedKeys, ...keys };
          this.gateway.syncKeys(keys);
          return {
            id: req.id,
            ok: true,
            data: {
              synced: true,
              hasOpenRouter: Boolean(keys.openrouter),
              hasFirecrawl: Boolean(keys.firecrawl),
              hasExa: Boolean(keys.exa),
              armedCount: this.gateway.redactor.registeredNames().length,
            },
          };
        }

        case "redact.discover": {
          const folders = Array.isArray(p.folders) ? (p.folders as Array<{ alias: string; path: string }>) : undefined;
          const { armedNames } = this.rebuildRedactor(folders);
          const armedSet = new Set(armedNames);
          const candidates = this.lastCorpus.map(({ value: _omit, ...meta }) => ({
            ...meta,
            selected: meta.blacklisted || (!meta.tooShort && armedSet.has(meta.name)),
          }));
          return {
            id: req.id,
            ok: true,
            data: {
              candidates,
              armedNames,
              armedCount: armedNames.length,
              customNames: this.customScrubRules.map((r) => r.name),
              patternCount: PROVIDER_PATTERNS.length,
              e2ee: true,
            },
          };
        }

        case "redact.configure": {
          const folders = Array.isArray(p.folders) ? (p.folders as Array<{ alias: string; path: string }>) : undefined;
          if (Array.isArray(p.disabledNames)) {
            this.disabledScrubNames = new Set((p.disabledNames as unknown[]).map((x) => String(x)));
          }
          if (Array.isArray(p.enabledNames)) {
            this.extraEnabledNames = new Set((p.enabledNames as unknown[]).map((x) => String(x)));
          }
          if (Array.isArray(p.customRules)) {
            this.customScrubRules = (p.customRules as Array<{ name?: string; value?: string }>)
              .map((r) => ({ name: String(r.name ?? "").trim(), value: String(r.value ?? "") }))
              .filter((r) => r.name.length > 0 && r.value.trim().length >= 8);
          }
          const { armedNames } = this.rebuildRedactor(folders);
          return {
            id: req.id,
            ok: true,
            data: {
              armedCount: armedNames.length,
              armedNames,
              customCount: this.customScrubRules.length,
              patternCount: PROVIDER_PATTERNS.length,
            },
          };
        }

        case "redact.test": {
          const sample = String(p.sample ?? "");
          const res = this.gateway.redactor.scrub(sample);
          return { id: req.id, ok: true, data: { scrubbed: res.text, hits: res.hits } };
        }

        case "workspace.create": {
          const ws = this.workspaces.createWorkspace(
            String(p.id),
            String(p.name ?? "Workspace"),
            (p.folders as Array<{ path: string; alias?: string; host?: string; role?: "primary" | "companion" | "readonly" }>) ?? [],
          );
          return { id: req.id, ok: true, data: { workspace: ws } };
        }

        case "workspace.attach": {
          const added = this.workspaces.attachFolder(String(p.workspaceId), {
            path: String(p.path),
            alias: typeof p.alias === "string" ? p.alias : undefined,
            host: typeof p.host === "string" ? p.host : undefined,
            role: p.role === "readonly" ? "readonly" : "companion",
          });
          return { id: req.id, ok: true, data: { folder: added } };
        }

        case "workspace.read": {
          const text = this.workspaces.readFile(String(p.workspaceId), String(p.path), typeof p.folderAlias === "string" ? p.folderAlias : undefined);
          const { text: clean, hits } = this.gateway.redactor.scrub(text);
          return { id: req.id, ok: true, data: { text: clean, redactedHits: hits } };
        }

        case "workspace.write": {
          const climbId = typeof p.climbId === "string" ? p.climbId : undefined;
          if (climbId) {
            const c = this.climbs.get(climbId);
            if (c && isProtectedPath(c.spec, String(p.path))) {
              throw new Error(`Protected path cannot be modified by agent: ${String(p.path)}`);
            }
          }
          const written = this.workspaces.writeFile(
            String(p.workspaceId),
            String(p.path),
            String(p.content ?? ""),
            typeof p.folderAlias === "string" ? p.folderAlias : undefined,
          );
          return { id: req.id, ok: true, data: { written } };
        }

        case "workspace.status": {
          const repos = await this.workspaces.multiRepoStatus(String(p.workspaceId));
          return { id: req.id, ok: true, data: { repos } };
        }

        case "workspace.browse": {
          const res = this.workspaces.browseLocal(String(p.path ?? "/"));
          return { id: req.id, ok: true, data: res as unknown as Record<string, unknown> };
        }

        case "workspace.inspect": {
          const folders = Array.isArray(p.folders)
            ? (p.folders as Array<{ alias: string; path: string; role?: string }>)
            : (() => {
                const ws = this.workspaces.workspaces.get(String(p.workspaceId ?? ""));
                if (!ws) throw new Error("Provide either workspaceId or folders[] to inspect");
                return ws.folders.map((f) => ({ alias: f.alias, path: f.path, role: f.role }));
              })();
          const report = await this.workspaces.inspectFolders(folders, (txt) => this.gateway.redactor.scrub(txt).text);
          return { id: req.id, ok: true, data: report as unknown as Record<string, unknown> };
        }

        case "workspace.read_any": {
          const folders = Array.isArray(p.folders)
            ? (p.folders as Array<{ alias: string; path: string; role?: string }>)
            : [];
          if (folders.length === 0) throw new Error("Provide folders[] to jail file read");
          const tempId = `__adhoc_${Date.now()}`;
          this.workspaces.createWorkspace(
            tempId,
            "adhoc",
            folders.map((f) => ({ alias: f.alias, path: f.path, role: "readonly" })),
          );
          try {
            const raw = this.workspaces.readFile(tempId, String(p.path ?? ""), typeof p.folderAlias === "string" ? p.folderAlias : undefined);
            const maxChars = typeof p.maxChars === "number" && p.maxChars > 0 ? Math.min(p.maxChars, 32000) : 12000;
            const { text: clean, hits } = this.gateway.redactor.scrub(raw.slice(0, maxChars));
            return { id: req.id, ok: true, data: { path: String(p.path ?? ""), text: clean, truncated: raw.length > maxChars, redactedHits: hits } };
          } finally {
            this.workspaces.workspaces.delete(tempId);
          }
        }

        case "optchat.append": {
          const thread = this.getOrCreateThread(String(p.threadId), p.config as Partial<OptChatConfig> | undefined);
          thread.append({
            role: (p.role as "user" | "assistant" | "tool") ?? "user",
            content: String(p.content ?? ""),
            toolName: typeof p.toolName === "string" ? p.toolName : undefined,
            status: typeof p.status === "string" ? p.status : undefined,
            at: Date.now(),
          });
          const status = thread.buildRequest(String(p.systemPrompt ?? "You are OS Code."));
          return {
            id: req.id,
            ok: true,
            data: {
              epochId: status.epochId,
              frozenBytes: status.frozenBytes,
              tailTokens: status.tailTokens,
              needsFold: status.needsFold,
              messageCount: status.messages.length,
            },
          };
        }

        case "optchat.turn": {
          const thread = this.getOrCreateThread(String(p.threadId), p.config as Partial<OptChatConfig> | undefined);
          thread.append({ role: "user", content: String(p.prompt ?? ""), at: Date.now() });
          const built = thread.buildRequest(String(p.systemPrompt ?? "You are OS Code."));
          const res = await this.gateway.chatCompletion({
            model: String(p.model ?? "anthropic/claude-opus-4.6"),
            messages: built.messages,
            provider: p.provider as ProviderRouting | undefined,
            reasoning: p.reasoning as { effort?: string; max_tokens?: number; enabled?: boolean } | undefined,
            max_completion_tokens: typeof p.maxTokens === "number" ? p.maxTokens : 8192,
          });
          const choices = (res.body.choices as Array<{ message?: { content?: string; reasoning?: string } }> | undefined) ?? [];
          const reply = choices[0]?.message?.content ?? "";
          thread.append({ role: "assistant", content: reply, at: Date.now() });
          return {
            id: req.id,
            ok: true,
            data: {
              reply,
              reasoning: choices[0]?.message?.reasoning ?? "",
              usage: res.body.usage ?? {},
              epochId: built.epochId,
              frozenBytes: built.frozenBytes,
              tailTokens: built.tailTokens,
              needsFold: built.needsFold,
              redactedHits: res.redactedHits,
            },
          };
        }

        case "climb.init": {
          const spec = p.spec as ClimbSpec;
          if (!spec?.id || !spec?.objective?.metricKey) throw new Error("Invalid ClimbSpec");
          const ledger = new HashChainedLedger(join(this.ledgerRoot, spec.id));
          const baselinePrimary = Number(p.baselinePrimary ?? 100);
          ledger.append("control", { event: "climb.init", name: spec.name, baselinePrimary });
          this.climbs.set(spec.id, {
            spec,
            ledger,
            baselinePrimary,
            spend: { llmDay: 0, llmTotal: 0, computeDay: 0, computeTotal: 0 },
            nodes: [],
          });
          return { id: req.id, ok: true, data: { climbId: spec.id, ledgerSeq: ledger.entries.length } };
        }

        case "climb.flight_check": {
          const c = this.climbs.get(String(p.climbId));
          if (!c) throw new Error(`Unknown climb ${String(p.climbId)}`);
          const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
          for (const r of c.spec.repos) {
            const ok = existsSync(r.path);
            checks.push({ name: `repo:${r.alias}`, ok, detail: ok ? r.path : `Missing repo path ${r.path}` });
          }
          const hasAuth = c.spec.rungs.some((r) => r.role === "authoritative");
          checks.push({
            name: "measurement_ladder",
            ok: hasAuth && c.spec.rungs.length > 0,
            detail: hasAuth ? `${c.spec.rungs.length} rungs with authoritative gate` : "No authoritative rung configured",
          });
          const bud = checkBudget(c.spec.budget, c.spend);
          checks.push({ name: "budget", ok: bud.status !== "paused", detail: bud.reasons.join("; ") || "Within caps" });
          try {
            c.ledger.verify();
            checks.push({ name: "ledger_integrity", ok: true, detail: `${c.ledger.entries.length} hash-chained entries verified` });
          } catch (err) {
            checks.push({ name: "ledger_integrity", ok: false, detail: err instanceof Error ? err.message : String(err) });
          }
          const allOk = checks.every((x) => x.ok);
          return { id: req.id, ok: true, data: { passed: allOk, checks } };
        }

        case "climb.evaluate": {
          const c = this.climbs.get(String(p.climbId));
          if (!c) throw new Error(`Unknown climb ${String(p.climbId)}`);
          c.ledger.verify();
          const metrics = (p.metrics as Record<string, number>) ?? {};
          const gate = evaluateGate(c.spec, c.baselinePrimary, metrics);
          const entry = c.ledger.append("gate", { expId: String(p.expId ?? ""), metrics, ...gate });
          if (gate.passed && typeof metrics[c.spec.objective.metricKey] === "number") {
            c.baselinePrimary = metrics[c.spec.objective.metricKey]!;
          }
          return { id: req.id, ok: true, data: { ...gate, ledgerSeq: entry.seq, newBaseline: c.baselinePrimary } };
        }

        case "climb.record_spend": {
          const c = this.climbs.get(String(p.climbId));
          if (!c) throw new Error(`Unknown climb ${String(p.climbId)}`);
          const llmUsd = Number(p.llmUsd ?? 0);
          const computeUsd = Number(p.computeUsd ?? 0);
          c.spend.llmDay += llmUsd;
          c.spend.llmTotal += llmUsd;
          c.spend.computeDay += computeUsd;
          c.spend.computeTotal += computeUsd;
          const budgetState = checkBudget(c.spec.budget, c.spend);
          c.ledger.append("cost", { llmUsd, computeUsd, status: budgetState.status });
          return { id: req.id, ok: true, data: { spend: c.spend, ...budgetState } };
        }

        case "climb.reap_check": {
          const c = this.climbs.get(String(p.climbId));
          if (!c) throw new Error(`Unknown climb ${String(p.climbId)}`);
          const nodes = (p.nodes as ComputeNode[] | undefined) ?? c.nodes;
          const due = nodesDueForReap(nodes, c.spec.budget.idleReapMinutes, typeof p.nowMs === "number" ? p.nowMs : Date.now());
          return { id: req.id, ok: true, data: { due: due.map((d) => ({ id: d.node.id, reason: d.reason })) } };
        }

        default:
          return { id: req.id, ok: false, error: `Unknown frame type: ${req.t}` };
      }
    } catch (err) {
      return { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
