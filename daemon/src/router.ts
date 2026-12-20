import { existsSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { checkBudget, evaluateGate, HashChainedLedger, isProtectedPath, nodesDueForReap, type ClimbSpec, type ComputeNode } from "./climb.ts";
import { discoverEnvCorpus, type DiscoveredSecret } from "./env-corpus.ts";
import { runSandboxedCode } from "./exec.ts";
import { UnifiedGateway, type GatewayKeys, type ProviderRouting } from "./gateway.ts";
import { localImapFetchBatch, localImapInspect, localSmtpSend, type ImapConfig, type SmtpConfig } from "./mail.ts";
import { cutAtClauseBoundary, DEFAULT_OPTCHAT_V3, OptChatV3, type OcKind, type OptChatV3Config } from "./optchat.ts";
import { PROVIDER_PATTERNS } from "./redact.ts";
import { SecretGrantManager, type SecretLookupHit } from "./secret-grants.ts";
import { discoverSshHosts, probeSshHost, runRemoteSshCode, runRsyncTransfer, type SshHostInfo } from "./ssh.ts";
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

export const AGENT_EXEC_TOOLS: Array<Record<string, unknown>> = [
  {
    type: "function",
    function: {
      name: "ssh_hosts",
      description: "List available SSH node aliases discovered from ~/.ssh/config and registered cloud nodes (never exposes key paths).",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "secret_request",
      description:
        "Request user approval to grant named environment secrets from their local vault (e.g. ['HF_TOKEN']) to a specific node ('local' or an SSH node alias) for a limited TTL. Values are never shown to you; once approved, pass the names in run_command's `secrets` array.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Short heading shown on the user's approval card" },
          names: { type: "array", items: { type: "string" }, description: "Env var names to request (e.g. ['HF_TOKEN'])" },
          reason: { type: "string", description: "Why this task needs these secrets" },
          node: { type: "string", description: "Target node ('local' or SSH alias from ssh_hosts)" },
          ttl_hours: { type: "number", description: "Grant lifetime in hours (0.25..72, default 12)" },
        },
        required: ["title", "names", "reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description:
        "Run a shell, Python, or Bun command locally or on an SSH node from ssh_hosts. When `node` is set and `sync` is true (default), incrementally rsyncs the workspace there first while preserving remote .gitignore'd artifacts/venvs. Pass granted env var names via `secrets` to inject them safely without ever exposing values to the LLM.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell command or Python/Bun code to execute" },
          runtime: { type: "string", enum: ["shell", "python", "bun"], description: "Runtime (default: shell)" },
          node: { type: "string", description: "Optional SSH node alias from ssh_hosts (omit or 'local' for local Mac)" },
          sync: { type: "boolean", description: "With node: rsync workspace to node before running (default: true)" },
          remoteDir: { type: "string", description: "Optional remote working directory on the SSH node" },
          secrets: {
            type: "array",
            items: { type: "string" },
            description: "Names of secrets already granted to this node via secret_request to inject into env",
          },
          timeoutMs: { type: "number", description: "Timeout in milliseconds" },
        },
        required: ["command"],
      },
    },
  },
];

export class DaemonRouter {
  readonly workspaces = new WorkspaceManager();
  readonly gateway: UnifiedGateway;
  readonly threads = new Map<string, OptChatV3>();
  readonly climbs = new Map<string, ActiveClimb>();
  readonly secretGrants = new SecretGrantManager();
  private readonly registeredNodes = new Map<string, SshHostInfo>();
  private readonly ledgerRoot: string;
  private readonly sandboxRoot: string;
  private readonly threadsRoot: string;
  private readonly homeDir?: string;
  private syncedKeys: GatewayKeys = {};
  private customScrubRules: Array<{ name: string; value: string }> = [];
  private disabledScrubNames = new Set<string>();
  private extraEnabledNames = new Set<string>();
  private lastCorpus: DiscoveredSecret[] = [];
  private lastScanFolders: Array<{ alias: string; path: string }> = [];
  private envWatchers: FSWatcher[] = [];
  private envWatchRev = 0;

  constructor(opts: {
    ledgerRoot: string;
    sandboxRoot?: string;
    threadsRoot?: string;
    gateway?: UnifiedGateway;
    homeDir?: string;
    autoArmLocalEnv?: boolean;
  }) {
    this.ledgerRoot = opts.ledgerRoot;
    this.sandboxRoot = opts.sandboxRoot ?? join(opts.ledgerRoot, "..", "sandbox");
    this.threadsRoot = opts.threadsRoot ?? join(opts.ledgerRoot, "..", "threads");
    this.gateway = opts.gateway ?? new UnifiedGateway();
    this.homeDir = opts.homeDir;
    if (opts.autoArmLocalEnv !== false) {
      this.rebuildRedactor();
      this.startEnvWatchers();
    }
  }

  private startEnvWatchers(): void {
    const home = this.homeDir ?? homedir();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        this.rebuildRedactor();
        this.envWatchRev++;
      }, 250);
    };
    for (const file of [join(home, ".envrc"), join(home, ".env")]) {
      if (!existsSync(file)) continue;
      try {
        const w = watch(file, { persistent: false }, () => schedule());
        w.on("error", () => {});
        this.envWatchers.push(w);
      } catch {
        // ignore unwatched path
      }
    }
  }

  closeWatchers(): void {
    for (const w of this.envWatchers) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    this.envWatchers = [];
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

  private lookupSecret(name: string): SecretLookupHit | null {
    if (this.lastCorpus.length === 0) {
      this.rebuildRedactor();
    }
    const found = this.lastCorpus.find((c) => c.name === name);
    if (found) {
      return { name: found.name, value: found.value, blacklisted: found.blacklisted, source: found.source };
    }
    const custom = this.customScrubRules.find((r) => r.name === name);
    if (custom) {
      return { name: custom.name, value: custom.value, blacklisted: false, source: "custom-e2ee" };
    }
    const syncedCustom = this.syncedKeys.custom?.[name];
    if (typeof syncedCustom === "string" && syncedCustom.trim()) {
      return { name, value: syncedCustom, blacklisted: false, source: "id-os" };
    }
    return null;
  }

  private listAllSshHosts(): SshHostInfo[] {
    const discovered = discoverSshHosts(this.homeDir);
    const merged = new Map<string, SshHostInfo>();
    for (const h of discovered) merged.set(h.alias, h);
    for (const [alias, h] of this.registeredNodes.entries()) merged.set(alias, h);
    return Array.from(merged.values());
  }

  private resolveExecDir(p: Record<string, unknown>): string | undefined {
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
        return candidate;
      }
      return folder.path;
    }
    if (typeof p.cwd === "string" && p.cwd.trim()) {
      const candidate = resolve(p.cwd.trim());
      if (!existsSync(candidate)) throw new Error(`cwd does not exist: ${candidate}`);
      return candidate;
    }
    return undefined;
  }

  private normalizeKind(raw: unknown): OcKind {
    const s = String(raw ?? "user").toLowerCase();
    if (s === "user" || s === "talk" || s === "tool" || s === "echo" || s === "work" || s === "sys" || s === "note") return s;
    if (s === "assistant") return "talk";
    if (s === "system") return "sys";
    return "talk";
  }

  private getOrCreateThread(threadId: string, config?: Partial<OptChatV3Config>): OptChatV3 {
    const safeId = threadId.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 80) || "default";
    let t = this.threads.get(safeId);
    if (!t) {
      const compactorModel = config?.compactorModel ?? DEFAULT_OPTCHAT_V3.compactorModel;
      const nodeBytes = config?.nodeBytes ?? DEFAULT_OPTCHAT_V3.nodeBytes;
      const summarize = async ({
        frozenDigest,
        localWindow,
        step,
      }: {
        frozenDigest: string;
        localWindow: string;
        context: string;
        step: string;
        isRetry?: boolean;
      }): Promise<string> => {
        if (!this.gateway.hasOpenRouterKey()) {
          // Offline / unkeyed deterministic fallback respecting clause boundaries.
          const body = step.split("\n").slice(1).join(" ").replace(/\s+/g, " ").trim();
          return cutAtClauseBoundary(body || step, nodeBytes);
        }
        const sysPart: Record<string, unknown> = {
          type: "text",
          text: "You are the OptChat v3 tree compactor. Output ONLY one dense single line within the requested byte limit, preserving exact file paths, node names, PIDs, flags, and numbers. End at a clean clause boundary. Never tag non-user messages as `user:`.",
          cache_control: { type: "ephemeral" },
        };
        const userParts: Array<Record<string, unknown>> = [];
        if (frozenDigest) {
          userParts.push({
            type: "text",
            text: frozenDigest,
            cache_control: { type: "ephemeral" },
          });
        }
        userParts.push({
          type: "text",
          text: [localWindow, step].filter(Boolean).join("\n\n"),
        });
        const res = await this.gateway.chatCompletion({
          model: compactorModel,
          messages: [
            { role: "system", content: [sysPart] },
            { role: "user", content: userParts },
          ],
          max_completion_tokens: 400,
        });
        const choices = (res.body.choices as Array<{ message?: { content?: string } }> | undefined) ?? [];
        return choices[0]?.message?.content?.trim() ?? cutAtClauseBoundary(step, nodeBytes);
      };
      t = new OptChatV3(join(this.threadsRoot, safeId), summarize, config);
      this.threads.set(safeId, t);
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
                "ssh.exec",
                "ssh.rsync",
                "secret.grants",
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

        case "ssh.hosts": {
          return {
            id: req.id,
            ok: true,
            data: { hosts: this.listAllSshHosts() },
          };
        }

        case "ssh.probe": {
          const all = this.listAllSshHosts();
          const targetAlias = typeof p.alias === "string" && p.alias.trim() ? p.alias.trim() : "";
          const subset = targetAlias
            ? all.filter((h) => h.alias === targetAlias)
            : all.slice(0, 12);
          const toProbe = subset.length > 0 ? subset : targetAlias ? [{ alias: targetAlias, source: "registered" as const }] : [];
          const results = await Promise.all(toProbe.map((h) => probeSshHost(h, this.gateway.redactor, 6_000)));
          return { id: req.id, ok: true, data: { probes: results } };
        }

        case "ssh.register": {
          const alias = String(p.alias ?? "").trim();
          if (!alias || !/^[a-zA-Z0-9._@:-]{1,128}$/.test(alias)) throw new Error("Valid SSH node alias is required");
          const info: SshHostInfo = {
            alias,
            hostName: typeof p.hostName === "string" && p.hostName.trim() ? p.hostName.trim() : undefined,
            user: typeof p.user === "string" && p.user.trim() ? p.user.trim() : undefined,
            port: typeof p.port === "number" && p.port > 0 ? p.port : undefined,
            source: "registered",
          };
          this.registeredNodes.set(alias, info);
          return { id: req.id, ok: true, data: { host: info, hosts: this.listAllSshHosts() } };
        }

        case "ssh.rsync": {
          const node = String(p.node ?? "").trim();
          if (!node) throw new Error("SSH node is required for rsync");
          const localDir = this.resolveExecDir(p) ?? (typeof p.localDir === "string" ? resolve(p.localDir) : "");
          if (!localDir) throw new Error("Provide workspaceId, cwd, or localDir for rsync");
          const remoteDir = String(p.remoteDir ?? "").trim();
          if (!remoteDir) throw new Error("remoteDir is required for rsync");
          const direction = p.direction === "pull" ? "pull" : "push";
          const res = await runRsyncTransfer(
            {
              localDir,
              node,
              remoteDir,
              direction,
              deleteRemoved: Boolean(p.deleteRemoved),
              extraExcludes: Array.isArray(p.excludes) ? (p.excludes as unknown[]).map((x) => String(x)) : undefined,
              timeoutMs: typeof p.timeoutMs === "number" ? p.timeoutMs : undefined,
            },
            this.gateway.redactor,
          );
          return { id: req.id, ok: res.ok, data: res as unknown as Record<string, unknown>, error: res.ok ? undefined : res.stderr };
        }

        case "secret.request": {
          const names = Array.isArray(p.names) ? (p.names as unknown[]).map((x) => String(x)) : [];
          const reqObj = this.secretGrants.request(
            {
              title: String(p.title ?? "Grant secrets for task"),
              names,
              reason: String(p.reason ?? "Requested by agent"),
              node: typeof p.node === "string" ? p.node : undefined,
              ttlHours: typeof p.ttlHours === "number" ? p.ttlHours : typeof p.ttl_hours === "number" ? p.ttl_hours : 12,
            },
            (name) => this.lookupSecret(name),
          );
          return { id: req.id, ok: true, data: { request: reqObj } };
        }

        case "secret.list": {
          if (this.lastCorpus.length === 0) this.rebuildRedactor();
          const st = this.secretGrants.listState();
          const grantableNames = Array.from(
            new Set([
              ...this.lastCorpus.filter((c) => !c.blacklisted && !c.tooShort).map((c) => c.name),
              ...this.customScrubRules.map((r) => r.name),
              ...Object.keys(this.syncedKeys.custom ?? {}),
            ]),
          ).sort();
          return {
            id: req.id,
            ok: true,
            data: {
              ...st,
              grantableNames,
              hosts: this.listAllSshHosts(),
            },
          };
        }

        case "secret.decide": {
          const id = String(p.id ?? "").trim();
          const decision = p.decision === "approve" ? "approve" : "deny";
          const out = this.secretGrants.decide(
            id,
            decision,
            {
              allowNames: Array.isArray(p.allowNames) ? (p.allowNames as unknown[]).map((x) => String(x)) : undefined,
              ttlHours: typeof p.ttlHours === "number" ? p.ttlHours : undefined,
            },
            (name) => this.lookupSecret(name),
          );
          return { id: req.id, ok: true, data: out as unknown as Record<string, unknown> };
        }

        case "secret.revoke": {
          const count = this.secretGrants.revoke({
            node: typeof p.node === "string" ? p.node : undefined,
            name: typeof p.name === "string" ? p.name : undefined,
            requestId: typeof p.requestId === "string" ? p.requestId : undefined,
          });
          return { id: req.id, ok: true, data: { revoked: count } };
        }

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
          const node = typeof p.node === "string" && p.node.trim() ? p.node.trim() : undefined;
          const secretNames = Array.isArray(p.secrets) ? (p.secrets as unknown[]).map((x) => String(x)) : [];
          const injectedEnv = this.secretGrants.resolveForExec(
            node,
            secretNames,
            (name) => this.lookupSecret(name),
            this.gateway.redactor,
          );
          const cwd = this.resolveExecDir(p);

          if (node && node !== "local") {
            const remoteRes = await runRemoteSshCode(
              {
                node,
                runtime,
                code,
                localSyncDir: cwd,
                remoteDir: typeof p.remoteDir === "string" ? p.remoteDir : undefined,
                sync: p.sync !== false,
                timeoutMs: typeof p.timeoutMs === "number" ? p.timeoutMs : undefined,
                injectedEnv,
              },
              this.gateway.redactor,
            );
            return { id: req.id, ok: true, data: remoteRes as unknown as Record<string, unknown> };
          }

          const result = await runSandboxedCode(
            {
              runtime,
              code,
              cwd,
              timeoutMs: typeof p.timeoutMs === "number" ? p.timeoutMs : undefined,
              allowEnvNames: Array.isArray(p.allowEnvNames) ? (p.allowEnvNames as unknown[]).map((x) => String(x)) : undefined,
              extraEnv: injectedEnv,
            },
            this.gateway.redactor,
            this.sandboxRoot,
          );
          return {
            id: req.id,
            ok: true,
            data: {
              ...result,
              node: "local",
              injectedSecretNames: Object.keys(injectedEnv),
            } as unknown as Record<string, unknown>,
          };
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

        case "workspace.tree": {
          const res = await this.workspaces.exploreTree(String(p.path ?? ""));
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
          const thread = this.getOrCreateThread(String(p.threadId ?? "default"), p.config as Partial<OptChatV3Config> | undefined);
          const kind = this.normalizeKind(p.kind ?? p.role);
          const msg = thread.append(kind, String(p.content ?? p.text ?? ""), {
            at: typeof p.at === "number" ? p.at : Date.now(),
            line: typeof p.line === "string" ? p.line : undefined,
            sig: typeof p.sig === "string" ? p.sig : undefined,
            toolName: typeof p.toolName === "string" ? p.toolName : undefined,
          });
          if (p.compact === true) {
            await thread.compactAll();
          }
          const status = thread.buildRequest({ systemPrompt: String(p.systemPrompt ?? "You are OS Code.") });
          return {
            id: req.id,
            ok: true,
            data: {
              index: msg.i,
              duplicate: Boolean(msg.duplicate),
              freezeIdx: status.freezeIdx,
              rebalances: status.rebalances,
              frozenBytes: status.frozenBytes,
              tailBytes: status.tailBytes,
              notesCount: status.notesCount,
              tailTokens: status.tailTokens,
              needsFold: status.needsFold,
              messageCount: status.messageCount,
            },
          };
        }

        case "optchat.compact": {
          const thread = this.getOrCreateThread(String(p.threadId ?? "default"), p.config as Partial<OptChatV3Config> | undefined);
          await thread.compactAll();
          const status = thread.buildRequest({ systemPrompt: String(p.systemPrompt ?? "You are OS Code.") });
          return {
            id: req.id,
            ok: true,
            data: {
              freezeIdx: status.freezeIdx,
              rebalances: status.rebalances,
              frozenBytes: status.frozenBytes,
              tailBytes: status.tailBytes,
              notesCount: status.notesCount,
              tailTokens: status.tailTokens,
              needsFold: status.needsFold,
              messageCount: status.messageCount,
            },
          };
        }

        case "optchat.status": {
          const thread = this.getOrCreateThread(String(p.threadId ?? "default"), p.config as Partial<OptChatV3Config> | undefined);
          const status = thread.buildRequest({ systemPrompt: String(p.systemPrompt ?? "You are OS Code.") });
          const blocks = thread.renderBlocks();
          return {
            id: req.id,
            ok: true,
            data: {
              freezeIdx: status.freezeIdx,
              rebalances: status.rebalances,
              frozenBytes: status.frozenBytes,
              tailBytes: status.tailBytes,
              notesCount: status.notesCount,
              tailTokens: status.tailTokens,
              needsFold: status.needsFold,
              messageCount: status.messageCount,
              lastStamp: blocks.lastStamp,
              compactorDigestBytes: Buffer.byteLength(thread.compactorFrozenDigest(), "utf8"),
            },
          };
        }

        case "optchat.zoom": {
          const thread = this.getOrCreateThread(String(p.threadId ?? "default"), p.config as Partial<OptChatV3Config> | undefined);
          const out = thread.zoom(Number(p.id ?? 0), Number(p.n ?? 1));
          return { id: req.id, ok: true, data: { text: out } };
        }

        case "optchat.date": {
          const thread = this.getOrCreateThread(String(p.threadId ?? "default"), p.config as Partial<OptChatV3Config> | undefined);
          const out = thread.date(Number(p.id ?? 0));
          return { id: req.id, ok: true, data: { iso: out } };
        }

        case "optchat.turn": {
          const thread = this.getOrCreateThread(String(p.threadId ?? "default"), p.config as Partial<OptChatV3Config> | undefined);
          const prompt = String(p.prompt ?? "");
          if (prompt.trim()) {
            thread.append("user", prompt, { at: Date.now() });
          }
          await thread.compactAll();
          const built = thread.buildRequest({
            systemPrompt: String(p.systemPrompt ?? "You are OS Code."),
            cacheControl: p.cacheControl !== false,
            modelContextLimit: typeof p.modelContextLimit === "number" ? p.modelContextLimit : 200_000,
          });
          const messages: Array<Record<string, unknown>> = [...built.messages];
          const extraTools = Array.isArray(p.tools) ? (p.tools as Array<Record<string, unknown>>) : [];
          const agentTools = p.enableAgentTools === true ? AGENT_EXEC_TOOLS : [];
          const tools = [...built.tools, ...agentTools, ...extraTools];
          const wsId = typeof p.workspaceId === "string" ? p.workspaceId : undefined;
          const folderAlias = typeof p.folderAlias === "string" ? p.folderAlias : undefined;

          let reply = "";
          let reasoning = "";
          let usage: Record<string, unknown> = {};
          const redactedHits = new Set<string>();
          const toolCallsLog: Array<{ name: string; args: Record<string, unknown>; result: string }> = [];

          for (let round = 0; round < 6; round++) {
            const res = await this.gateway.chatCompletion({
              model: String(p.model ?? "anthropic/claude-opus-4.6"),
              messages,
              tools,
              provider: p.provider as ProviderRouting | undefined,
              reasoning: p.reasoning as { effort?: string; max_tokens?: number; enabled?: boolean } | undefined,
              max_completion_tokens: typeof p.maxTokens === "number" ? p.maxTokens : 8192,
            });
            for (const h of res.redactedHits) redactedHits.add(h);
            usage = (res.body.usage as Record<string, unknown> | undefined) ?? usage;
            const choices = (res.body.choices as Array<{
              message?: {
                content?: string | null;
                reasoning?: string;
                tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
              };
            }> | undefined) ?? [];
            const msg = choices[0]?.message;
            reply = msg?.content ?? "";
            reasoning = msg?.reasoning ?? reasoning;
            const tcs = msg?.tool_calls ?? [];
            if (tcs.length === 0) break;

            const builtinNames = new Set(["optchat_zoom", "optchat_date", "ssh_hosts", "secret_request", "run_command"]);
            const handledAll = tcs.every((tc) => builtinNames.has(tc.function?.name ?? ""));
            if (!handledAll) break;
            messages.push({ role: "assistant", content: msg?.content ?? null, tool_calls: tcs });
            for (const tc of tcs) {
              const fnName = tc.function?.name ?? "";
              let args: Record<string, unknown> = {};
              try {
                args = JSON.parse(tc.function?.arguments ?? "{}") as Record<string, unknown>;
              } catch {
                args = {};
              }
              let result = "";
              if (fnName === "optchat_zoom") {
                result = thread.zoom(Number(args.id ?? 0), Number(args.n ?? 1));
              } else if (fnName === "optchat_date") {
                result = thread.date(Number(args.id ?? 0));
              } else if (fnName === "ssh_hosts") {
                result = JSON.stringify({ hosts: this.listAllSshHosts() });
              } else if (fnName === "secret_request") {
                const sr = await this.handle({ id: `${req.id}-sr-${round}`, t: "secret.request", payload: args });
                result = JSON.stringify(sr.ok ? sr.data : { ok: false, error: sr.error });
              } else if (fnName === "run_command") {
                const ex = await this.handle({
                  id: `${req.id}-ex-${round}`,
                  t: "exec.run",
                  payload: { ...args, workspaceId: args.workspaceId ?? wsId, folderAlias: args.folderAlias ?? folderAlias },
                });
                thread.append("tool", `${fnName}: ${JSON.stringify(args)}`, { toolName: fnName, at: Date.now() });
                result = JSON.stringify(ex.ok ? ex.data : { ok: false, error: ex.error });
                thread.append("echo", result.slice(0, 8000), { at: Date.now() });
              }
              toolCallsLog.push({ name: fnName, args, result });
              messages.push({ role: "tool", tool_call_id: tc.id ?? `call_${round}`, content: result });
            }
          }

          if (reply) {
            thread.append("talk", reply, { at: Date.now() });
          }
          const promptToks = Number((usage as { prompt_tokens?: number }).prompt_tokens ?? 0);
          const cachedToks = Number(
            ((usage as { prompt_tokens_details?: { cached_tokens?: number } }).prompt_tokens_details?.cached_tokens ?? 0),
          );
          const needsFold =
            promptToks > 0
              ? thread.shouldSlideFold(promptToks, Math.ceil(built.frozenBytes / 4), typeof p.modelContextLimit === "number" ? p.modelContextLimit : 200_000)
              : built.needsFold;
          return {
            id: req.id,
            ok: true,
            data: {
              reply,
              reasoning,
              usage,
              cachedTokens: cachedToks,
              freezeIdx: built.freezeIdx,
              rebalances: built.rebalances,
              frozenBytes: built.frozenBytes,
              tailBytes: built.tailBytes,
              notesCount: built.notesCount,
              tailTokens: built.tailTokens,
              needsFold,
              toolCalls: toolCallsLog,
              redactedHits: Array.from(redactedHits),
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
