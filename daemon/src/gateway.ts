import { Redactor } from "./redact.ts";

/**
 * Unified Redacting Gateway for OpenRouter (with provider whitelisting + prompt caching),
 * Firecrawl, Exa.ai, and Streamable HTTP MCP servers.
 * Every outbound request passes through Redactor.scrubJson() fail-closed before touching the net.
 */

export interface GatewayKeys {
  openrouter?: string;
  firecrawl?: string;
  exa?: string;
  custom?: Record<string, string>;
}

export interface ProviderRouting {
  only?: string[];
  order?: string[];
  allow_fallbacks?: boolean;
  data_collection?: "deny" | "allow";
}

export class UnifiedGateway {
  readonly redactor = new Redactor();
  private keys: GatewayKeys = {};
  private openrouterBase: string;

  constructor(openrouterBase = process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1") {
    this.openrouterBase = openrouterBase;
    this.syncKeys({
      openrouter: process.env.OPENROUTER_API_KEY,
      firecrawl: process.env.FIRECRAWL_API_KEY,
      exa: process.env.EXA_API_KEY,
    });
  }

  /** Returns true if an OpenRouter API key is currently synced in memory. */
  hasOpenRouterKey(): boolean {
    return Boolean(this.keys.openrouter && this.keys.openrouter.trim().length > 0);
  }

  /** Ingests keys synced over E2EE from ID OS into memory only and registers them in the redactor. */
  syncKeys(next: GatewayKeys): void {
    this.keys = { ...this.keys, ...next };
    this.redactor.registerMany({
      OPENROUTER_API_KEY: this.keys.openrouter,
      FIRECRAWL_API_KEY: this.keys.firecrawl,
      EXA_API_KEY: this.keys.exa,
      ...(this.keys.custom ?? {}),
    });
  }

  async chatCompletion(req: {
    model: string;
    messages: Array<Record<string, unknown>>;
    tools?: Array<Record<string, unknown>>;
    provider?: ProviderRouting;
    reasoning?: { effort?: string; max_tokens?: number; enabled?: boolean };
    max_completion_tokens?: number;
  }): Promise<{ body: Record<string, unknown>; redactedHits: string[] }> {
    if (!this.keys.openrouter) throw new Error("OpenRouter API key not configured (set in ID OS AI & Keys or env)");
    const payload: Record<string, unknown> = {
      model: req.model,
      messages: req.messages,
      max_completion_tokens: req.max_completion_tokens ?? 16000,
      ...(req.tools && req.tools.length > 0 ? { tools: req.tools } : {}),
      ...(req.provider ? { provider: req.provider } : {}),
      ...(req.reasoning ? { reasoning: req.reasoning } : {}),
    };
    const { body: safeBody, hits } = this.redactor.scrubJson(payload);
    const res = await fetch(`${this.openrouterBase}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.keys.openrouter}`,
        "x-openrouter-title": "OS Daemon",
      },
      body: JSON.stringify(safeBody),
    });
    if (!res.ok) throw new Error(`OpenRouter refused (${res.status}): ${(await res.text()).slice(0, 500)}`);
    return { body: (await res.json()) as Record<string, unknown>, redactedHits: hits };
  }

  async searchExa(query: string, numResults = 6): Promise<Array<{ title: string; url: string; text: string }>> {
    if (!this.keys.exa) throw new Error("Exa.ai API key not configured");
    const { body } = this.redactor.scrubJson({ query, numResults, contents: { text: { maxCharacters: 1500 } } });
    const res = await fetch("https://api.exa.ai/search", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": this.keys.exa },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Exa refused (${res.status})`);
    const data = (await res.json()) as { results?: Array<{ title?: string; url?: string; text?: string }> };
    return (data.results ?? []).map((r) => ({ title: r.title ?? r.url ?? "", url: r.url ?? "", text: r.text ?? "" }));
  }

  async scrapeFirecrawl(url: string): Promise<string> {
    if (!this.keys.firecrawl) throw new Error("Firecrawl API key not configured");
    const { body } = this.redactor.scrubJson({ url, formats: ["markdown"], onlyMainContent: true });
    const res = await fetch("https://api.firecrawl.dev/v1/scrape", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.keys.firecrawl}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Firecrawl refused (${res.status})`);
    const data = (await res.json()) as { data?: { markdown?: string } };
    return data.data?.markdown ?? "";
  }

  /** Calls a Streamable HTTP MCP server tool with fail-closed redaction on both request and response. */
  async callMcpTool(mcpUrl: string, toolName: string, args: Record<string, unknown>, bearerToken?: string): Promise<Record<string, unknown>> {
    const rpc = { jsonrpc: "2.0", id: Date.now(), method: "tools/call", params: { name: toolName, arguments: args } };
    const { body } = this.redactor.scrubJson(rpc);
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(bearerToken ? { authorization: `Bearer ${bearerToken}` } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`MCP server refused (${res.status})`);
    const rawText = await res.text();
    const { text: cleanText } = this.redactor.scrub(rawText);
    return JSON.parse(cleanText) as Record<string, unknown>;
  }
}
