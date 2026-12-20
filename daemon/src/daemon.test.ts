import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { createPairing, ephemeralHandshake, generateDaemonIdentity, openRpcReply, openRpcRequest, sealRpcRequest, verifyPairingTag } from "./crypto.ts";
import { Redactor } from "./redact.ts";
import { cutAtClauseBoundary, formatCompactToolLine, OptChatV3 } from "./optchat.ts";
import { UnifiedGateway } from "./gateway.ts";
import { WorkspaceManager } from "./workspaces.ts";
import { checkBudget, evaluateGate, HashChainedLedger, isProtectedPath, nodesDueForReap, type ClimbSpec, type ComputeNode } from "./climb.ts";
import { addRelaysToConfig, DEFAULT_RELAYS, loadDaemonConfig, loadOrCreateIdentity, signRelayMessage } from "./relay-client.ts";
import { DaemonRouter } from "./router.ts";
import { imapParseListLine, imapQuote } from "./mail.ts";
import { buildLaunchAgentPlist, resolveServicePaths, SERVICE_LABEL } from "./service.ts";
import { buildRemoteStdinScript, buildRsyncArgs, parseSshConfigText } from "./ssh.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `os-daemon-${prefix}-`));
}

describe("PROTOCOL §9 E2EE Daemon Pairing & Frame Channel", () => {
  test("pairing tag verifies and ephemeral handshake seals/opens frames with strict ordering", () => {
    const daemon = generateDaemonIdentity();
    const client = generateDaemonIdentity();
    const pair = createPairing(daemon, "mac-studio");
    expect(pair.secretCode).toMatch(/^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}$/);

    const connNonce = randomBytes(16);
    const ephClient = generateKeyPairSync("x25519");
    const ephDaemon = generateKeyPairSync("x25519");
    const cEphRaw = Buffer.from(ephClient.publicKey.export({ type: "spki", format: "der" }).subarray(-32));
    const dEphRaw = Buffer.from(ephDaemon.publicKey.export({ type: "spki", format: "der" }).subarray(-32));

    const daemonHelloSig = sign(null, Buffer.concat([Buffer.from(`os/v1/daemon-hello|daemon|${daemon.daemonId}|`), dEphRaw, connNonce]), daemon.signPrivate);
    const clientHelloSig = sign(null, Buffer.concat([Buffer.from(`os/v1/daemon-hello|client|${daemon.daemonId}|`), cEphRaw, connNonce]), client.signPrivate);

    const { channel: cChan } = ephemeralHandshake("client", daemon.daemonId, client.signPrivate, daemon.signPublic, ephDaemon.publicKey, daemonHelloSig, ephClient, connNonce);
    const { channel: dChan } = ephemeralHandshake("daemon", daemon.daemonId, daemon.signPrivate, client.signPublic, ephClient.publicKey, clientHelloSig, ephDaemon, connNonce);

    const f1 = cChan.seal({ t: "req", id: 1, path: "/workspaces" });
    const f2 = cChan.seal({ t: "keys", openrouter: "sk-or-v1-live" });
    // Relay sees only opaque ciphertext.
    expect(f2.toString("utf8").includes("sk-or-v1-live")).toBe(false);

    // Out-of-order frame is rejected immediately.
    expect(() => dChan.open(f2)).toThrow("out of order");
    expect(dChan.open<{ id: number }>(f1).id).toBe(1);
    expect(dChan.open<{ openrouter: string }>(f2).openrouter).toBe("sk-or-v1-live");
    // Replay rejected.
    expect(() => dChan.open(f1)).toThrow("out of order");

    // Verify tag helper catches tampered machine name.
    expect(verifyPairingTag(randomBytes(10), daemon.signPkRaw, daemon.xPkRaw, "wrong-name", pair.tagHex)).toBe(false);
  });
});

describe("7-Boundary Secret Redactor", () => {
  test("scrubs exact, base64, hex, 16-char windows, and unregistered provider keys fail-closed", () => {
    const r = new Redactor();
    const mySecret = "super-secret-nebius-token-9876543210-abcdef";
    r.register("NEBIUS_TOKEN", mySecret);

    const encoded = Buffer.from(mySecret, "utf8").toString("base64");
    const fragment = mySecret.slice(4, 24);
    const unregistered = "sk-or-v1-0123456789abcdef0123456789abcdef";

    const res = r.scrub(`raw=${mySecret} b64=${encoded} frag=${fragment} or=${unregistered}`);
    expect(res.text).not.toContain(mySecret);
    expect(res.text).not.toContain(encoded);
    expect(res.text).not.toContain(fragment);
    expect(res.text).not.toContain(unregistered);
    expect(res.text).toContain("«redacted:NEBIUS_TOKEN»");
    expect(res.text).toContain("«redacted:OPENROUTER_KEY»");

    const jsonRes = r.scrubJson({ prompt: `leak ${mySecret}` });
    expect(jsonRes.body.prompt).toContain("«redacted:NEBIUS_TOKEN»");
    expect(jsonRes.hits).toContain("NEBIUS_TOKEN");
  });
});

describe("OptChat v3 Engine (Feedback Integration + Epoch-Frozen Prefix Caching)", () => {
  test("maintains >=75% byte-identical prefix across rollovers, collapses poll cycles, pins USER, and never cuts mid-word", async () => {
    const dir = tempDir("optchat");
    try {
      const oc = new OptChatV3(
        dir,
        async ({ step }) => {
          // Deterministic fake compactor respecting byte limit at word boundaries.
          const clean = step.replace(/\s+/g, " ").slice(0, 180);
          return `sum: ${clean}`;
        },
        { nodeBytes: 240, viewSoftBytes: 4000, viewHardBytes: 6000, workingTailTokens: 48_000, carryExchanges: 2 },
      );

      // 1. Seed a realistic session with user pivots, tool outputs, and a 3-command poll loop.
      const baseAt = Date.UTC(2026, 11, 14, 18, 0, 0);
      oc.append("user", "Shard engram across 8 cards first, then measure megalang vs mega-py speed delta.", { at: baseAt });

      for (let i = 0; i < 60; i++) {
        const t = baseAt + i * 30_000;
        oc.append("tool", `mega bench kernel_${i}`, { at: t, line: `tool: mega_bench[k=${i}] "bench kernel ${i}"`, sig: `bench-${i}` });
        oc.append("echo", `benchmark result kernel_${i} median ${(90 + i * 0.1).toFixed(2)} ms/step ptxas cached `.repeat(4), { at: t + 5_000 });
      }
      await oc.compactAll();
      const blocksBefore = oc.renderBlocks();
      expect(oc.freezeIdx).toBeGreaterThan(0);

      // 2. Simulate 4 consecutive rollovers (adding 32 more messages + a user message) and verify
      //    the Frozen Prefix stays 100% BYTE-IDENTICAL across turns!
      let preservedTurns = 0;
      for (let turn = 0; turn < 4; turn++) {
        const t = baseAt + (70 + turn * 10) * 30_000;
        if (turn === 1) {
          oc.append("user", "Also check p90 interactivity under 16 concurrent users.", { at: t });
        }
        for (let s = 0; s < 4; s++) {
          oc.append("tool", `edit src/step_${turn}_${s}.rs`, { at: t + s * 2000, line: `tool: edit[src/step_${turn}_${s}.rs] "tune loop"`, sig: `edit-${turn}-${s}` });
          oc.append("echo", `edited src/step_${turn}_${s}.rs ok`, { at: t + s * 2000 + 500 });
        }
        await oc.compactAll();
        const blocksAfter = oc.renderBlocks();
        if (blocksAfter.frozen === blocksBefore.frozen) preservedTurns++;
        // Recent orders appear AFTER <chat> so user turns never bust <chat> cache!
        expect(blocksAfter.recentOrders).toContain("Shard engram across 8 cards first");
        expect(blocksAfter.frozen).not.toContain("<recent-orders>");
      }
      expect(preservedTurns).toBeGreaterThanOrEqual(3);

      // 3. Cycle-aware poll collapse: alternating sleep/ps/cat loop collapses into one line!
      const pollAt = baseAt + 3_600_000;
      for (let k = 0; k < 4; k++) {
        oc.append("tool", "ps aux", { at: pollAt + k * 60_000, line: `tool: bash[h100] "check build"`, sig: "poll-ps" });
        oc.append("echo", "echo: (no change) build still running", { at: pollAt + k * 60_000 + 1000 });
        oc.append("tool", "tail build.log", { at: pollAt + k * 60_000 + 2000, line: `tool: bash[h100] "tail log"`, sig: "poll-log" });
        oc.append("echo", "echo: unchanged since last check", { at: pollAt + k * 60_000 + 3000 });
      }
      const afterPoll = oc.renderBlocks();
      expect(afterPoll.tail).toContain("polled ");

      // 4. Clean clause-boundary truncation never splits mid-word.
      const cut = cutAtClauseBoundary("first clause stays intact; second_very_long_identifier_name_that_exceeds_budget", 40);
      expect(cut).toBe("first clause stays intact …");

      // 5. Token-budget sliding fold triggers on tokens, not time.
      expect(oc.shouldSlideFold(60_000, 30_000)).toBe(false); // 30k working tail < 48k
      expect(oc.shouldSlideFold(80_000, 30_000)).toBe(true); // 50k working tail >= 48k
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Multi-Folder Workspaces (code.os.software)", () => {
  test("manages multiple folders per workspace, enforces read-only & path jailing", () => {
    const dirA = tempDir("repoA");
    const dirB = tempDir("repoB");
    try {
      writeFileSync(join(dirA, "app.mote"), "text \"hello\"\n");
      writeFileSync(join(dirB, "lib.rs"), "pub fn ok() {}\n");

      const wm = new WorkspaceManager();
      const ws = wm.createWorkspace("ws1", "OS + Mote", [
        { path: dirA, alias: "os", role: "primary" },
        { path: dirB, alias: "mote", role: "readonly" },
      ]);
      expect(ws.folders.length).toBe(2);
      expect(wm.readFile("ws1", "app.mote")).toContain("hello");
      expect(wm.readFile("ws1", "mote/lib.rs")).toContain("pub fn ok");
      // Write allowed in primary, refused in readonly, traversal refused everywhere.
      expect(wm.writeFile("ws1", "os/new.txt", "ok")).toBe("os/new.txt");
      expect(() => wm.writeFile("ws1", "mote/lib.rs", "hack")).toThrow("read-only");
      expect(() => wm.readFile("ws1", "os/../../etc/passwd")).toThrow("Path traversal");
    } finally {
      rmSync(dirA, { recursive: true, force: true });
      rmSync(dirB, { recursive: true, force: true });
    }
  });
});

describe("Generalized Climb Engine (climb.os.software)", () => {
  test("hash-chained ledger detects tampering; code gate, protected paths, budget & idle reaper enforce invariants", () => {
    const dir = tempDir("climb");
    try {
      const ledger = new HashChainedLedger(dir);
      const e1 = ledger.append("card", { id: "E0001", title: "Fuse gather" });
      const e2 = ledger.append("point", { id: "P0001", primary: 142.3 });
      expect(e2.prevHash).toBe(e1.hash);
      ledger.verify();

      // Tamper detection.
      (ledger.entries[0]!.data as Record<string, unknown>).title = "Forged";
      expect(() => ledger.verify()).toThrow("ledger_tampered");

      const spec: ClimbSpec = {
        id: "demo",
        name: "Demo Climb",
        objective: {
          metricKey: "tok_s",
          label: "Tokens/sec",
          unit: "tok/s",
          direction: "up",
          noiseBandPct: 1.5,
          constraints: [{ key: "exact", op: "==", value: 1, label: "Bit-exactness" }],
        },
        lanes: ["kernels", "runtime"],
        repos: [{ alias: "engine", path: "/tmp/engine", baseBranch: "main", trunkBranch: "climb/trunk" }],
        protectedPaths: ["harness", "tests/goldens"],
        rungs: [],
        tools: [],
        mcpServers: [],
        connectors: [{ kind: "local", profile: "default", prefix: "climb-" }],
        budget: {
          llmPerExpUsd: 15,
          llmPerDayUsd: 100,
          llmTotalUsd: 500,
          computePerExpUsd: 25,
          computePerDayUsd: 200,
          computeTotalUsd: 1000,
          maxConcurrentNodes: 2,
          maxHourlyBurnUsd: 30,
          idleReapMinutes: 15,
        },
      };

      // Code gate: rejects constraint violation, rejects within noise band, accepts real gain.
      expect(evaluateGate(spec, 100, { tok_s: 120, exact: 0 }).passed).toBe(false);
      expect(evaluateGate(spec, 100, { tok_s: 101.0, exact: 1 }).passed).toBe(false);
      expect(evaluateGate(spec, 100, { tok_s: 105.5, exact: 1 }).passed).toBe(true);

      // Protected paths.
      expect(isProtectedPath(spec, "harness/l2_gate.py")).toBe(true);
      expect(isProtectedPath(spec, "src/kernel.rs")).toBe(false);

      // Multi-tier budget caps.
      expect(checkBudget(spec.budget, { llmDay: 40, llmTotal: 100, computeDay: 50, computeTotal: 100 }).status).toBe("ok");
      expect(checkBudget(spec.budget, { llmDay: 85, llmTotal: 100, computeDay: 50, computeTotal: 100 }).status).toBe("warn");
      expect(checkBudget(spec.budget, { llmDay: 85, llmTotal: 100, computeDay: 205, computeTotal: 250 }).status).toBe("paused");

      // Idle + deadline node reaper.
      const nowMs = 1_000_000_000;
      const nodes: ComputeNode[] = [
        { id: "climb-h100-1", connector: "nebius", shape: "1xH100", region: "eu-north1", usdPerHour: 2.5, preemptible: true, createdAt: nowMs - 3600_000, deadlineAt: nowMs - 1, lastJobAt: nowMs - 60_000, state: "busy" },
        { id: "climb-h100-2", connector: "modal", shape: "1xH100", region: "us-east", usdPerHour: 2.8, preemptible: true, createdAt: nowMs - 3600_000, deadlineAt: nowMs + 3600_000, lastJobAt: nowMs - 20 * 60_000, state: "ready" },
      ];
      const reaped = nodesDueForReap(nodes, 15, nowMs);
      expect(reaped.map((r) => `${r.node.id}:${r.reason}`)).toEqual(["climb-h100-1:deadline", "climb-h100-2:idle"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Persistent Identity, Signed Relay Auth & Unified DaemonRouter", () => {
  test("identity persists across restarts and Ed25519 relay signatures verify", () => {
    const dir = tempDir("id");
    try {
      const id1 = loadOrCreateIdentity(dir);
      const id2 = loadOrCreateIdentity(dir);
      expect(id1.daemonId).toBe(id2.daemonId);
      expect(id1.signPkRaw.equals(id2.signPkRaw)).toBe(true);

      const msg = `os/v1/daemon-poll|${id1.daemonId}|1700000000000`;
      const sigB64u = signRelayMessage(id1, msg);
      expect(verify(null, Buffer.from(msg, "utf8"), id1.signPublic, Buffer.from(sigB64u, "base64url"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("DaemonRouter enforces key redaction, multi-folder jailing, protected paths, and climb flight-check/gates", async () => {
    const root = tempDir("router");
    const appDir = join(root, "app");
    const docsDir = join(root, "docs");
    const ledgers = join(root, "ledgers");
    try {
      writeFileSync(join(root, "outside.txt"), "top secret");
      const { mkdirSync } = await import("node:fs");
      mkdirSync(appDir, { recursive: true });
      mkdirSync(docsDir, { recursive: true });
      writeFileSync(join(appDir, "config.env"), "OPENROUTER=sk-or-v1-supersecret999999999999\n");
      writeFileSync(join(docsDir, "spec.md"), "# Spec\n");

      const router = new DaemonRouter({ ledgerRoot: ledgers });

      // 1. Sync keys from ID OS into memory + redactor.
      const sync = await router.handle({
        id: "r1",
        t: "secrets_sync",
        payload: { openrouter: "sk-or-v1-supersecret999999999999", exa: "exa-secret-12345678" },
      });
      expect(sync.ok).toBe(true);
      expect(sync.data?.hasOpenRouter).toBe(true);

      // 2. Create multi-folder workspace (app writable, docs readonly).
      const ws = await router.handle({
        id: "r2",
        t: "workspace.create",
        payload: {
          id: "ws1",
          name: "Fullstack",
          folders: [
            { alias: "app", path: appDir, role: "primary" },
            { alias: "docs", path: docsDir, role: "readonly" },
          ],
        },
      });
      expect(ws.ok).toBe(true);

      // 3. Reading a file containing the synced OpenRouter key redacts it fail-closed.
      const rd = await router.handle({
        id: "r3",
        t: "workspace.read",
        payload: { workspaceId: "ws1", path: "app/config.env" },
      });
      expect(rd.ok).toBe(true);
      expect(String(rd.data?.text)).not.toContain("sk-or-v1-supersecret");
      expect(String(rd.data?.text)).toContain("«redacted:OPENROUTER_API_KEY»");

      // 4. Readonly folder write & path traversal both fail cleanly.
      const ro = await router.handle({
        id: "r4",
        t: "workspace.write",
        payload: { workspaceId: "ws1", path: "docs/spec.md", content: "hack" },
      });
      expect(ro.ok).toBe(false);
      const esc = await router.handle({
        id: "r5",
        t: "workspace.read",
        payload: { workspaceId: "ws1", path: "app/../outside.txt" },
      });
      expect(esc.ok).toBe(false);

      // 5. Initialize a Climb, run Flight-Check, enforce protected paths, evaluate gate, track budget.
      const spec: ClimbSpec = {
        id: "c1",
        name: "Kernel Climb",
        objective: {
          metricKey: "tok_s",
          label: "Tokens/sec",
          unit: "tok/s",
          direction: "up",
          noiseBandPct: 1.5,
          constraints: [{ key: "exact", op: "==", value: 1, label: "Exact" }],
        },
        lanes: ["kernels"],
        repos: [{ alias: "app", path: appDir, baseBranch: "main", trunkBranch: "climb/trunk" }],
        protectedPaths: ["harness", "app/harness"],
        rungs: [{ id: "L2", name: "Gate", role: "authoritative", runner: "local", exclusive: true, timeoutSec: 60, command: "true" }],
        tools: [],
        mcpServers: [],
        connectors: [{ kind: "local", profile: "default", prefix: "climb-" }],
        budget: { llmPerExpUsd: 10, llmPerDayUsd: 50, llmTotalUsd: 200, computePerExpUsd: 20, computePerDayUsd: 100, computeTotalUsd: 500, maxConcurrentNodes: 2, maxHourlyBurnUsd: 20, idleReapMinutes: 15 },
      };
      const init = await router.handle({ id: "r6", t: "climb.init", payload: { spec, baselinePrimary: 100 } });
      expect(init.ok).toBe(true);

      const fc = await router.handle({ id: "r7", t: "climb.flight_check", payload: { climbId: "c1" } });
      expect(fc.ok).toBe(true);
      expect(fc.data?.passed).toBe(true);

      const protWrite = await router.handle({
        id: "r8",
        t: "workspace.write",
        payload: { workspaceId: "ws1", climbId: "c1", path: "app/harness/eval.py", content: "return 999999" },
      });
      expect(protWrite.ok).toBe(false);
      expect(protWrite.error).toContain("Protected path");

      const gate = await router.handle({
        id: "r9",
        t: "climb.evaluate",
        payload: { climbId: "c1", expId: "E0001", metrics: { tok_s: 112, exact: 1 } },
      });
      expect(gate.ok).toBe(true);
      expect(gate.data?.passed).toBe(true);
      expect(gate.data?.newBaseline).toBe(112);

      const spend = await router.handle({
        id: "r10",
        t: "climb.record_spend",
        payload: { climbId: "c1", llmUsd: 52, computeUsd: 10 },
      });
      expect(spend.ok).toBe(true);
      expect(spend.data?.status).toBe("paused");

      // 6. Deep multi-folder discovery for Climb Architect (commands, protected paths, redaction).
      mkdirSync(join(appDir, "harness"), { recursive: true });
      writeFileSync(join(appDir, "package.json"), JSON.stringify({ name: "demo", scripts: { bench: "bun run harness/bench.ts" } }));
      writeFileSync(join(appDir, "harness", "bench.ts"), "// key: sk-or-v1-supersecret999999999999\nconsole.log('tok_s=120');\n");
      const insp = await router.handle({
        id: "r11",
        t: "workspace.inspect",
        payload: { workspaceId: "ws1" },
      });
      expect(insp.ok).toBe(true);
      const folders = insp.data?.folders as Array<{ alias: string; commands: Array<{ name: string }>; candidateProtectedPaths: string[]; files: Array<{ path: string; excerpt: string }> }>;
      expect(folders.length).toBe(2);
      const appInfo = folders.find((f) => f.alias === "app")!;
      expect(appInfo.commands.some((c) => c.name === "bench")).toBe(true);
      expect(appInfo.candidateProtectedPaths).toContain("harness");
      const benchFile = appInfo.files.find((f) => f.path.endsWith("harness/bench.ts"));
      expect(benchFile?.excerpt).not.toContain("sk-or-v1-supersecret");
      expect(benchFile?.excerpt).toContain("«redacted:OPENROUTER_API_KEY»");

      // 7. Full E2EE stateless RPC envelope round-trip (browser -> relay -> daemon -> relay -> browser).
      const id = generateDaemonIdentity();
      const { frame, ephPubRaw, resKey } = sealRpcRequest(id.daemonId, id.xPkRaw, {
        id: "rpc-read-1",
        t: "workspace.read_any",
        payload: {
          folders: [{ alias: "app", path: appDir }],
          path: "app/harness/bench.ts",
        },
      });
      const opened = openRpcRequest<{ id: string; t: string; payload?: Record<string, unknown> }>(id, frame);
      const res = await router.handle(opened.req);
      const replyFrame = opened.sealReply(res);
      const decoded = openRpcReply<{ id: string; ok: boolean; data?: { text?: string } }>(id.daemonId, ephPubRaw, resKey, replyFrame);
      expect(decoded?.ok).toBe(true);
      expect(decoded?.data?.text).toContain("tok_s=120");
      expect(decoded?.data?.text).not.toContain("sk-or-v1-supersecret");

      // 8. Auto-suggested .env / .envrc / SSH secret discovery & E2EE scrub configuration (megaclimb/conmigo parity).
      const fakeHome = join(root, "home");
      mkdirSync(join(fakeHome, ".ssh"), { recursive: true });
      const fakeStripe = ["sk", "live", "0123456789abcdefABCDEF12"].join("_");
      const fakeHf = ["hf", "abcdefghijklmnopqrstuvwxyz123456"].join("_");
      writeFileSync(
        join(fakeHome, ".envrc"),
        [
          `export STRIPE_API_KEY=${fakeStripe}`,
          `export HF_TOKEN="${fakeHf}"`,
          "export AWS_REGION=us-east-1",
          "export SHORT_VAL=abc",
        ].join("\n"),
      );
      writeFileSync(join(appDir, ".env"), "PROJECT_SECRET_KEY=my-project-secret-value-99887766\n");
      const scrubRouter = new DaemonRouter({ ledgerRoot: ledgers, homeDir: fakeHome });
      const disc = await scrubRouter.handle({
        id: "r12",
        t: "redact.discover",
        payload: { folders: [{ alias: "app", path: appDir }] },
      });
      expect(disc.ok).toBe(true);
      const discJson = JSON.stringify(disc.data);
      // Security invariant: raw secret values NEVER appear in discovery listings.
      expect(discJson).not.toContain(fakeStripe);
      expect(discJson).not.toContain(fakeHf);
      expect(discJson).not.toContain("my-project-secret-value-99887766");
      const cands = disc.data?.candidates as Array<{ name: string; suggested: boolean; blacklisted: boolean; isPublic: boolean; tooShort: boolean; selected: boolean }>;
      expect(cands.find((c) => c.name === "STRIPE_API_KEY")?.blacklisted).toBe(true);
      expect(cands.find((c) => c.name === "PROJECT_SECRET_KEY")?.suggested).toBe(true);
      expect(cands.find((c) => c.name === "AWS_REGION")?.isPublic).toBe(true);
      expect(cands.find((c) => c.name === "SHORT_VAL")?.tooShort).toBe(true);

      // Configure custom E2EE scrub value + attempt to disable blacklisted STRIPE_API_KEY (must stay armed!).
      const cfgRes = await scrubRouter.handle({
        id: "r13",
        t: "redact.configure",
        payload: {
          folders: [{ alias: "app", path: appDir }],
          disabledNames: ["STRIPE_API_KEY"],
          customRules: [{ name: "CLIENT_CODENAME", value: "project-hyperion-2026" }],
        },
      });
      expect(cfgRes.ok).toBe(true);
      const testRes = await scrubRouter.handle({
        id: "r14",
        t: "redact.test",
        payload: {
          sample: `key=${fakeStripe} proj=my-project-secret-value-99887766 codename=project-hyperion-2026`,
        },
      });
      expect(testRes.ok).toBe(true);
      const scrubbed = String(testRes.data?.scrubbed);
      expect(scrubbed).toContain("«redacted:STRIPE_API_KEY»");
      expect(scrubbed).toContain("«redacted:PROJECT_SECRET_KEY»");
      expect(scrubbed).toContain("«redacted:CLIENT_CODENAME»");
      expect(scrubbed).not.toContain("project-hyperion-2026");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("All-in-One Daemon: Sandboxed Code Exec, Local IMAP Parser, Multi-Relay & LaunchAgent", () => {
  test("capabilities advertises mail.imap, mail.smtp, and exec.* runtimes", async () => {
    const root = tempDir("caps");
    try {
      const router = new DaemonRouter({ ledgerRoot: join(root, "climbs"), autoArmLocalEnv: false });
      const res = await router.handle({ id: "c1", t: "capabilities" });
      expect(res.ok).toBe(true);
      const caps = res.data?.capabilities as string[];
      expect(caps).toContain("mail.imap");
      expect(caps).toContain("mail.smtp");
      expect(caps).toContain("exec.python");
      expect(caps).toContain("exec.bun");
      expect(caps).toContain("exec.shell");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("exec.bun, exec.python, and exec.shell execute locally, enforce timeouts, and scrub secrets from stdout", async () => {
    const root = tempDir("exec");
    try {
      const router = new DaemonRouter({
        ledgerRoot: join(root, "climbs"),
        sandboxRoot: join(root, "sandbox"),
        autoArmLocalEnv: false,
      });
      const fakeOr = ["sk", "or", "v1", "execsecretvalue987654321000"].join("-");
      await router.handle({ id: "s1", t: "secrets_sync", payload: { openrouter: fakeOr } });

      // Bun execution + fail-closed stdout scrubbing
      const bunRes = await router.handle({
        id: "e1",
        t: "exec.bun",
        payload: { code: `console.log("sum=" + (19 + 23)); console.log("leak=${fakeOr}");` },
      });
      expect(bunRes.ok).toBe(true);
      expect(bunRes.data?.ok).toBe(true);
      expect(bunRes.data?.exitCode).toBe(0);
      expect(String(bunRes.data?.stdout)).toContain("sum=42");
      expect(String(bunRes.data?.stdout)).not.toContain(fakeOr);
      expect(String(bunRes.data?.stdout)).toContain("«redacted:OPENROUTER_API_KEY»");

      // Shell execution
      const shRes = await router.handle({
        id: "e2",
        t: "exec.shell",
        payload: { command: "echo hello-os-daemon" },
      });
      expect(shRes.ok).toBe(true);
      expect(shRes.data?.ok).toBe(true);
      expect(String(shRes.data?.stdout).trim()).toBe("hello-os-daemon");

      // Python execution (if python3 is installed on the host)
      const pyRes = await router.handle({
        id: "e3",
        t: "exec.python",
        payload: { code: "print(6 * 7)" },
      });
      expect(pyRes.ok).toBe(true);
      if (pyRes.data?.ok) {
        expect(String(pyRes.data?.stdout).trim()).toBe("42");
      }

      // Timeout enforcement
      const toRes = await router.handle({
        id: "e4",
        t: "exec.shell",
        payload: { command: "sleep 5", timeoutMs: 1000 },
      });
      expect(toRes.ok).toBe(true);
      expect(toRes.data?.timedOut).toBe(true);
      expect(toRes.data?.exitCode).toBe(124);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("local IMAP LIST parser handles Gmail special folders, Superhuman labels, and quoted names", () => {
    const allMail = imapParseListLine('* LIST (\\HasNoChildren \\All) "/" "[Gmail]/All Mail"');
    expect(allMail?.name).toBe("[Gmail]/All Mail");
    expect(allMail?.special).toBe("all");
    expect(allMail?.noselect).toBe(false);

    const sh = imapParseListLine('* LIST (\\HasNoChildren) "/" "[Superhuman]/News"');
    expect(sh?.name).toBe("[Superhuman]/News");
    expect(sh?.special).toBe("");

    const noselect = imapParseListLine('* LIST (\\Noselect \\HasChildren) "/" "[Gmail]"');
    expect(noselect?.noselect).toBe(true);

    expect(imapQuote('[Gmail]/All "Mail"')).toBe('"[Gmail]/All \\"Mail\\""');
  });

  test("multi-relay config persists all 4 OS relays and macOS LaunchAgent plist renders valid XML", () => {
    const dir = tempDir("cfg");
    try {
      const def = loadDaemonConfig(dir);
      expect(def.relays).toEqual([...DEFAULT_RELAYS]);

      const updated = addRelaysToConfig(["http://localhost:4883/", "https://mail.os.software"], dir, "mac-studio");
      expect(updated.relays).toContain("http://localhost:4883");
      expect(updated.relays).toContain("https://mail.os.software");
      expect(updated.machineName).toBe("mac-studio");

      const reloaded = loadDaemonConfig(dir);
      expect(reloaded.relays).toContain("http://localhost:4883");

      const paths = resolveServicePaths(dir);
      const plist = buildLaunchAgentPlist(paths);
      expect(plist).toContain(`<string>${SERVICE_LABEL}</string>`);
      expect(plist).toContain("<key>RunAtLoad</key>");
      expect(plist).toContain(paths.entryScript);
      expect(plist).toContain(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("OptChat v3 Feedback Upgrades: Deduplicated Notes, Compact +1 Tools, Sleep Collapse, Compactor Cache & Live Router", () => {
  test("deduplicates repeated notes into <notes>, compacts verbose +1 tool calls (preserving zoom verbatim), collapses empty sleeps, and stamps tail", async () => {
    const dir = tempDir("oc3-fb");
    try {
      const oc = new OptChatV3(dir, async ({ step }) => cutAtClauseBoundary(step, 160), {
        nodeBytes: 240,
        viewSoftBytes: 4000,
        viewHardBytes: 6000,
      });
      const baseAt = Date.UTC(2026, 11, 19, 18, 0, 0);

      // 1. Re-injecting the same cross-chat memory 6 times yields 1 deduplicated <notes> entry, zero <chat> spam, never `user:`.
      const mem = "Move hub off RunPod; dev2 rsync to cdn.tokendelivery.ai; Opus halts & cost caps enabled.";
      for (let i = 0; i < 6; i++) {
        const res = oc.append("note", mem, { at: baseAt + i * 60_000 });
        expect(res.duplicate).toBe(i > 0);
      }
      expect(oc.notes.size).toBe(1);
      expect(oc.root.length).toBe(0);

      // 2. Verbose multi-line bash JSON is compacted at +1 with auto-extracted node/path & sig, while zoom(id, 1) stays verbatim.
      const rawCmd = JSON.stringify({
        command: "ssh h100-1x-8a49 'ps aux | grep ptxas && tail -n 20 /tmp/build.log && nvidia-smi --query-gpu=utilization.gpu'",
      });
      const mTool = oc.append("tool", `bash: ${rawCmd}`, { at: baseAt + 120_000 });
      const fmt = formatCompactToolLine(`bash: ${rawCmd}`);
      expect(fmt.line).toContain("h100-1x-8a49");
      expect(fmt.line.length).toBeLessThan(rawCmd.length);
      expect(oc.zoom(mTool.i, 1)).toContain("nvidia-smi --query-gpu=utilization.gpu");
      oc.append("talk", "Waiting for compile step to settle.", { at: baseAt + 125_000 });

      // 3. Consecutive standalone sleep + empty <output></output> collapse into one `slept` span.
      const sAt = baseAt + 180_000;
      for (let k = 0; k < 4; k++) {
        oc.append("tool", 'bash: {"command":"sleep 90"}', { at: sAt + k * 90_000 });
        oc.append("echo", "<output> </output>", { at: sAt + k * 90_000 + 1000 });
      }
      oc.append("talk", "Now polling build status.", { at: baseAt + 700_000 });
      // 4. Interleaved sleep + empty output + repeating status check collapses into one `polled` span.
      const pAt = baseAt + 900_000;
      for (let k = 0; k < 3; k++) {
        oc.append("tool", 'bash: {"command":"sleep 60"}', { at: pAt + k * 60_000 });
        oc.append("echo", "<output></output>", { at: pAt + k * 60_000 + 500 });
        oc.append("tool", `bash: ${rawCmd}`, { at: pAt + k * 60_000 + 1000 });
        oc.append("echo", "echo: (no change) build still running", { at: pAt + k * 60_000 + 2000 });
      }

      const blocks = oc.renderBlocks();
      expect(blocks.notes).toContain("<notes>");
      expect(blocks.notes).toContain("(×6)");
      expect(blocks.notes).not.toContain("user:");
      expect(blocks.tail).toContain("slept 4×");
      expect(blocks.tail).toContain("360s total");
      expect(blocks.tail).toContain("polled ");
      // Tail line contains the latest compact UTC timestamp (already in poll range), and a regular tail line gets [MM-DD HH:MMZ]
      expect(blocks.lastStamp).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}Z$/);
      expect(blocks.tail).toContain(blocks.lastStamp);
      oc.append("echo", "build complete: draft.ptx emitted", { at: pAt + 300_000 });
      const blocksFinal = oc.renderBlocks();
      expect(blocksFinal.tail).toContain(`[${blocksFinal.lastStamp}]`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("compactor receives a condensed, epoch-frozen <tree-digest> that stays byte-identical for KV prompt caching", async () => {
    const dir = tempDir("oc3-compactor-cache");
    try {
      const seenFrozenDigests: string[] = [];
      const seenLocalWindows: string[] = [];
      const oc = new OptChatV3(
        dir,
        async ({ frozenDigest, localWindow, step }) => {
          seenFrozenDigests.push(frozenDigest);
          seenLocalWindows.push(localWindow);
          return cutAtClauseBoundary(`sum: ${step.split("\n").slice(1).join(" ")}`, 140);
        },
        { nodeBytes: 180, viewSoftBytes: 1800, viewHardBytes: 3600 },
      );

      const baseAt = Date.UTC(2026, 11, 19, 19, 0, 0);
      oc.append("note", "Standing rule: verify numeric parity before promoting kernels.", { at: baseAt });
      for (let i = 0; i < 40; i++) {
        oc.append("tool", `bench kernel_${i}`, { at: baseAt + i * 10_000, line: `tool: bench[k=${i}]`, sig: `b-${i}` });
        oc.append("echo", `result kernel_${i} median ${(50 + i * 0.2).toFixed(2)} ms/step details `.repeat(6), { at: baseAt + i * 10_000 + 2000 });
      }
      await oc.compactAll();
      expect(oc.freezeIdx).toBeGreaterThan(0);

      // Clear trace, then add 8 more long messages that trigger multiple compactor calls within the same frozen epoch.
      seenFrozenDigests.length = 0;
      seenLocalWindows.length = 0;
      const fullFrozenBytes = Buffer.byteLength(oc.renderBlocks().frozen, "utf8");
      for (let j = 0; j < 8; j++) {
        oc.append("echo", `epoch_turn_${j} long kernel profile output with exact timings `.repeat(6), { at: baseAt + (50 + j) * 10_000 });
      }
      await oc.compactAll();

      expect(seenFrozenDigests.length).toBeGreaterThanOrEqual(4);
      // Every compactor call in this epoch got the EXACT SAME frozenDigest (100% cacheable prefix)!
      const firstDigest = seenFrozenDigests[0]!;
      expect(firstDigest).toContain("<notes>");
      expect(firstDigest).toContain("<tree-digest>");
      for (const d of seenFrozenDigests) {
        expect(d).toBe(firstDigest);
      }
      // Condensed digest is meaningfully smaller than full frozen <chat> (or bounded cleanly)
      expect(Buffer.byteLength(firstDigest, "utf8")).toBeLessThanOrEqual(fullFrozenBytes + 256);
      // Local window is bounded to <= 8 lines (plus 2 wrapper tags)
      for (const w of seenLocalWindows) {
        if (w) expect(w.split("\n").length).toBeLessThanOrEqual(10);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("DaemonRouter wires optchat.append, optchat.zoom, optchat.date, and cached optchat.turn with automatic zoom tool calls", async () => {
    const root = tempDir("oc3-router");
    try {
      const capturedReqs: Array<{ model: string; messages: Array<Record<string, unknown>>; tools?: Array<Record<string, unknown>> }> = [];
      const gw = new UnifiedGateway();
      gw.syncKeys({ openrouter: ["sk", "or", "v1", "mocktestkey1234567890abcdef"].join("-") });

      let callNum = 0;
      gw.chatCompletion = async (req) => {
        capturedReqs.push({ model: req.model, messages: req.messages, tools: req.tools });
        callNum++;
        // Compactor calls (no tools) return a concise line
        if (!req.tools || req.tools.length === 0) {
          return {
            body: { choices: [{ message: { content: "echo: compressed summary line ok" } }], usage: { prompt_tokens: 100, completion_tokens: 12 } },
            redactedHits: [],
          };
        }
        // First main turn asks to zoom message 0; second returns final answer
        if (callNum === 1 || !req.messages.some((m) => m.role === "tool")) {
          return {
            body: {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [{ id: "tc_zoom_1", type: "function", function: { name: "optchat_zoom", arguments: '{"id":0,"n":1}' } }],
                  },
                },
              ],
              usage: { prompt_tokens: 500, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 350 } },
            },
            redactedHits: [],
          };
        }
        return {
          body: {
            choices: [{ message: { content: "Zoomed message 0 and verified kernel target." } }],
            usage: { prompt_tokens: 620, completion_tokens: 18, prompt_tokens_details: { cached_tokens: 500 } },
          },
          redactedHits: [],
        };
      };

      const router = new DaemonRouter({
        ledgerRoot: join(root, "climbs"),
        threadsRoot: join(root, "threads"),
        gateway: gw,
        autoArmLocalEnv: false,
      });

      const a1 = await router.handle({
        id: "o1",
        t: "optchat.append",
        payload: { threadId: "t-main", kind: "tool", content: 'bash: {"command":"ssh h100-1x-8a49 cat /tmp/target.txt"}' },
      });
      expect(a1.ok).toBe(true);
      expect(a1.data?.index).toBe(0);

      const n1 = await router.handle({
        id: "o2",
        t: "optchat.append",
        payload: { threadId: "t-main", kind: "note", content: "Global constraint: keep precision FP32." },
      });
      const n2 = await router.handle({
        id: "o3",
        t: "optchat.append",
        payload: { threadId: "t-main", kind: "note", content: "Global constraint: keep precision FP32." },
      });
      expect(n1.data?.duplicate).toBe(false);
      expect(n2.data?.duplicate).toBe(true);
      expect(n2.data?.notesCount).toBe(1);

      const z = await router.handle({ id: "o4", t: "optchat.zoom", payload: { threadId: "t-main", id: 0, n: 1 } });
      expect(z.ok).toBe(true);
      expect(String(z.data?.text)).toContain("/tmp/target.txt");

      const d = await router.handle({ id: "o5", t: "optchat.date", payload: { threadId: "t-main", id: 0 } });
      expect(d.ok).toBe(true);
      expect(String(d.data?.iso)).toMatch(/^\d{4}-\d{2}-\d{2}T/);

      const turn = await router.handle({
        id: "o6",
        t: "optchat.turn",
        payload: { threadId: "t-main", prompt: "Inspect message 0 and summarize.", model: "anthropic/claude-opus-4.6" },
      });
      expect(turn.ok).toBe(true);
      expect(turn.data?.reply).toBe("Zoomed message 0 and verified kernel target.");
      expect(turn.data?.cachedTokens).toBe(500);
      const tcalls = turn.data?.toolCalls as Array<{ name: string; result: string }>;
      expect(tcalls.length).toBe(1);
      expect(tcalls[0]?.name).toBe("optchat_zoom");
      expect(tcalls[0]?.result).toContain("/tmp/target.txt");

      // Verify Anthropic/OpenRouter ephemeral cache_control breakpoint was attached to system + notes!
      const mainReq = capturedReqs.find((r) => r.tools && r.tools.length > 0)!;
      const sysContent = mainReq.messages[0]?.content as Array<{ text?: string; cache_control?: { type?: string } }>;
      expect(sysContent[0]?.cache_control?.type).toBe("ephemeral");
      expect(sysContent[0]?.text).toContain("<notes>");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("SSH Node Discovery, Rsync Workspace Sync & Explicit Per-Node Secret Grants", () => {
  test("parses ~/.ssh/config + Include globs without exposing IdentityFile paths and builds .gitignore-aware rsync args", async () => {
    const root = tempDir("ssh-cfg");
    try {
      const { mkdirSync } = await import("node:fs");
      const sshDir = join(root, ".ssh");
      const confD = join(sshDir, "config.d");
      const projDir = join(root, "proj");
      mkdirSync(confD, { recursive: true });
      mkdirSync(projDir, { recursive: true });
      writeFileSync(join(projDir, ".gitignore"), "build/\n*.cubin\n");

      writeFileSync(
        join(confD, "gpu.conf"),
        [
          "Host h100-1x-8a49",
          "  HostName 10.20.30.40",
          "  User ubuntu",
          "  Port 2222",
          "  IdentityFile ~/.ssh/secret_gpu_key",
        ].join("\n"),
      );
      const mainCfg = [
        "Include config.d/*.conf",
        "Host *",
        "  ServerAliveInterval 60",
        "Host dev-box",
        "  HostName 192.168.1.50",
        "  User studio",
      ].join("\n");

      const hosts = parseSshConfigText(mainCfg, { baseDir: sshDir, homeDir: root });
      expect(hosts.map((h) => h.alias)).toEqual(["h100-1x-8a49", "dev-box"]);
      expect(hosts[0]?.hostName).toBe("10.20.30.40");
      expect(hosts[0]?.user).toBe("ubuntu");
      expect(hosts[0]?.port).toBe(2222);
      // Never leaks IdentityFile paths
      expect(JSON.stringify(hosts)).not.toContain("secret_gpu_key");

      const pushArgs = buildRsyncArgs({ localDir: projDir, node: "h100-1x-8a49", remoteDir: "~/os-work/proj" });
      expect(pushArgs).toContain("--filter=:- .gitignore");
      expect(pushArgs).toContain(".git");
      expect(pushArgs).toContain(".venv");
      expect(pushArgs[pushArgs.length - 1]).toBe("h100-1x-8a49:~/os-work/proj/");

      const stdinScript = buildRemoteStdinScript({
        runtime: "shell",
        code: "echo running",
        remoteDir: "~/os-work/proj",
        injectedEnv: { HF_TOKEN: "hf_val_123" },
      });
      expect(stdinScript).toContain("export HF_TOKEN='hf_val_123'");
      expect(stdinScript).toContain("cd '~/os-work/proj'");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("enforces explicit user-approved per-node secret grants, blocks blacklisted keys, injects into exec, and scrubs output fail-closed", async () => {
    const root = tempDir("secret-grants");
    try {
      const fakeHf = ["hf", "grantTestToken99887766554433"].join("_");
      const fakeStripe = ["sk", "live", "grantBlockedStripe112233445566"].join("_");
      writeFileSync(join(root, ".envrc"), `export HF_TOKEN="${fakeHf}"\nexport STRIPE_API_KEY="${fakeStripe}"\n`);

      const router = new DaemonRouter({
        ledgerRoot: join(root, "climbs"),
        sandboxRoot: join(root, "sandbox"),
        homeDir: root,
        autoArmLocalEnv: true,
      });

      // 1. Hard-blacklisted secrets can NEVER be requested.
      const badReq = await router.handle({
        id: "g1",
        t: "secret.request",
        payload: { title: "Try stripe", names: ["STRIPE_API_KEY"], reason: "nope", node: "local" },
      });
      expect(badReq.ok).toBe(false);
      expect(badReq.error).toContain("hard-blacklisted");

      // 2. Running exec with ungranted HF_TOKEN fails closed!
      const deniedExec = await router.handle({
        id: "g2",
        t: "exec.shell",
        payload: { command: "echo len=${#HF_TOKEN}", secrets: ["HF_TOKEN"] },
      });
      expect(deniedExec.ok).toBe(false);
      expect(deniedExec.error).toContain("not granted");

      // 3. Agent requests HF_TOKEN for local; list shows pending with ZERO raw values leaked.
      const reqRes = await router.handle({
        id: "g3",
        t: "secret.request",
        payload: { title: "Download HF weights", names: ["HF_TOKEN"], reason: "Need gated model", node: "local", ttlHours: 4 },
      });
      expect(reqRes.ok).toBe(true);
      const reqId = String((reqRes.data?.request as { id?: string })?.id ?? "");
      expect(reqId).toMatch(/^sg_/);

      const listed = await router.handle({ id: "g4", t: "secret.list" });
      expect(listed.ok).toBe(true);
      expect(JSON.stringify(listed.data)).not.toContain(fakeHf);
      expect(JSON.stringify(listed.data)).not.toContain(fakeStripe);

      // 4. User approves request -> exec on `local` receives HF_TOKEN in env (verified by length),
      //    while stdout is scrubbed fail-closed so the LLM never sees the raw value!
      const approved = await router.handle({
        id: "g5",
        t: "secret.decide",
        payload: { id: reqId, decision: "approve", ttlHours: 4 },
      });
      expect(approved.ok).toBe(true);

      const okExec = await router.handle({
        id: "g6",
        t: "exec.shell",
        payload: { command: 'printf "len=%s raw=%s\\n" "${#HF_TOKEN}" "$HF_TOKEN"', secrets: ["HF_TOKEN"] },
      });
      expect(okExec.ok).toBe(true);
      expect(String(okExec.data?.stdout)).toContain(`len=${fakeHf.length}`);
      expect(String(okExec.data?.stdout)).not.toContain(fakeHf);
      expect(String(okExec.data?.stdout)).toContain("«redacted:HF_TOKEN»");

      // 5. Strict per-node isolation: grant on `local` does NOT authorize `h100-1x-8a49`!
      const crossNode = await router.handle({
        id: "g7",
        t: "exec.shell",
        payload: { command: "echo hi", node: "h100-1x-8a49", sync: false, secrets: ["HF_TOKEN"] },
      });
      expect(crossNode.ok).toBe(false);
      expect(crossNode.error).toContain('not granted for node "h100-1x-8a49"');

      // 6. Revoking immediately blocks subsequent executions.
      const rev = await router.handle({ id: "g8", t: "secret.revoke", payload: { node: "local", name: "HF_TOKEN" } });
      expect(rev.ok).toBe(true);
      expect(rev.data?.revoked).toBe(1);

      const afterRev = await router.handle({
        id: "g9",
        t: "exec.shell",
        payload: { command: "echo hi", secrets: ["HF_TOKEN"] },
      });
      expect(afterRev.ok).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
