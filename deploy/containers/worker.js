// Shared Cloudflare Workers Containers wrapper for every OS back end
// (id, mail, carrier, chat, code, climb, vault, store, messenger).
//
// Each app's `wrangler.jsonc` points `"image": "./dist/Dockerfile"` directly at Mote's generated
// Dockerfile (unchanged). Every request routes to the Durable Object named "main", which starts
// the container if stopped, waits for `/readyz`, forwards HTTP + WebSocket upgrades with verified
// `cf-connecting-ip`, and keeps the container warm via a 1-minute cron trigger (or lets low-traffic
// apps sleep after `KEEP_MS` when `OS_SLEEP_MINUTES` is set).
import { DurableObject } from "cloudflare:workers";

const PORT = 4870;
const DEFAULT_KEEP_MS = 30 * 60 * 1000;

// Env vars & wrangler secrets passed into the container. Never passes Cloudflare bindings/tokens.
const PASS = /^(MOTE_|ID_|CARRIER_|MAIL_|OPERATOR_|FAKE_|SIGNUP_|POW_|APP_|RULES_|AA_|IN_)/;

export class MoteApp extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const keepMs = this.keepMs();
    if (ctx.container?.running) {
      void ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(keepMs));
    }
  }

  keepMs() {
    const mins = Number(this.env.OS_SLEEP_MINUTES ?? 0);
    return Number.isFinite(mins) && mins > 0 ? mins * 60 * 1000 : DEFAULT_KEEP_MS;
  }

  async ready() {
    const c = this.ctx.container;
    let exited = "";
    if (!c.running) {
      const env = { PORT: String(PORT) };
      for (const [k, v] of Object.entries(this.env)) {
        if (PASS.test(k) && typeof v === "string") env[k] = v;
      }
      // On PlanetScale Postgres (`*.pg.psdb.cloud`), route through built-in PgBouncer (:6432) in
      // transaction mode so all 9 containers share Postgres slots cleanly without permanent LISTEN
      // connections (unneeded with max_instances: 1). Pass `?pooler=none` in MOTE_SQL to opt out.
      if (env.MOTE_SQL && env.MOTE_SQL.includes(".pg.psdb.cloud")) {
        try {
          const u = new URL(env.MOTE_SQL);
          if (!u.searchParams.has("pooler")) {
            u.port = "6432";
            u.searchParams.set("pooler", "transaction");
            if (!u.searchParams.has("pool")) u.searchParams.set("pool", "3");
            if (!u.searchParams.has("idle")) u.searchParams.set("idle", "10000");
            env.MOTE_SQL = u.toString();
          }
        } catch {}
      }
      console.log("[mote-do] starting container", { url: env.MOTE_URL || "" });
      c.start({ env, enableInternet: true });
      this.ctx.waitUntil(
        c.monitor().then(
          () => {
            exited = "container exited cleanly";
            console.log("[mote-do] os container exited");
          },
          (e) => {
            exited = `container failed: ${String(e)}`;
            console.error("[mote-do] os container failed", String(e));
          },
        ),
      );
      await c.setInactivityTimeout(this.keepMs());
    }
    const deadline = Date.now() + 20000;
    let lastErr = "";
    let tries = 0;
    while (Date.now() < deadline) {
      tries += 1;
      if (exited) {
        throw new Error(exited);
      }
      try {
        const r = await c.getTcpPort(PORT).fetch("http://container/readyz", {
          signal: AbortSignal.timeout(2000),
        });
        if (r.ok) return;
        lastErr = `readyz HTTP ${r.status}`;
      } catch (e) {
        lastErr = String(e);
      }
      if (tries === 1 || tries % 10 === 0) {
        console.log("[mote-do] waiting for readyz", { tries, running: c.running, lastErr });
      }
      await new Promise((ok) => setTimeout(ok, 250));
    }
    throw new Error(`OS back end did not become ready within 20s (${exited || lastErr || "timeout"})`);
  }

  async fetch(request) {
    try {
      await this.ready();
    } catch (e) {
      console.error("[mote-do] ready failed:", String(e));
      return new Response(`Starting service; try again in a moment. (${String(e)})`, {
        status: 503,
        headers: { "retry-after": "5" },
      });
    }
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    // MOTE_PROXY=1 reads the last X-Forwarded-For entry: set strictly from Cloudflare's edge header.
    headers.set("x-forwarded-for", request.headers.get("cf-connecting-ip") ?? "");
    headers.set("x-forwarded-proto", url.protocol.slice(0, -1));
    headers.set("x-forwarded-host", url.host);
    const inner = new Request(new URL(url.pathname + url.search, "http://container"), {
      method: request.method,
      headers,
      body: request.body,
      redirect: "manual",
    });
    return this.ctx.container.getTcpPort(PORT).fetch(inner);
  }
}

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    // On os-mail, forward inbound Cloudflare Email Worker deliveries (`POST /in`) privately to os-carrier.
    if (url.pathname === "/in" && env.CARRIER) {
      return env.CARRIER.fetch(request);
    }
    return env.APP.getByName("main").fetch(request);
  },

  // 1-minute keep-alive cron for always-warm apps (id, mail, carrier, chat).
  async scheduled(_event, env) {
    const origin = env.MOTE_URL || "https://os.software";
    const r = await env.APP.getByName("main").fetch(`${origin}/healthz`);
    if (!r.ok) console.error("keep-alive /healthz failed:", r.status);
  },
};
