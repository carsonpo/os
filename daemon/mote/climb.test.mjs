import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as dm from "../dist/lib.js";

function tmpDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe("Pure-Mote ClimbOS Engine (dist/lib.js)", () => {
  test("hash-chained ledger detects tampering and validates sequence", async () => {
    const dir = tmpDir("os-climb-ledger-");
    try {
      const e1 = await dm.clLedgerAppend(dir, "control", { event: "start" });
      const e2 = await dm.clLedgerAppend(dir, "point", { tok_s: 120.5 });
      expect(e1.seq).toBe(1);
      expect(e2.seq).toBe(2);
      const entries = await dm.clLedgerLoad(dir);
      expect((await dm.clLedgerVerify(entries)).ok).toBe(true);
      // Tamper with payload
      entries[1].data.tok_s = 9999;
      expect((await dm.clLedgerVerify(entries)).ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("deterministic gate enforces hard constraints and noise band", () => {
    const spec = {
      objective: {
        metricKey: "tok_s",
        label: "Tokens/sec",
        unit: "tok/s",
        direction: "up",
        noiseBandPct: 1.5,
        constraintText: "exact == 1 && p90_ms <= 400",
      },
      protectedPaths: ["harness", "tests/goldens"],
    };
    expect(dm.clIsProtectedPath(spec, "harness/l2_gate.py")).toBe(true);
    expect(dm.clIsProtectedPath(spec, "repo/tests/goldens/a.json")).toBe(true);
    expect(dm.clIsProtectedPath(spec, "src/kernel.cu")).toBe(false);

    // Corrupted output fails even with massive speed gain
    const bad = dm.clEvaluateGate(spec, 100, { tok_s: 500, exact: 0, p90_ms: 100 });
    expect(bad.passed).toBe(false);
    // Within noise fails
    const noisy = dm.clEvaluateGate(spec, 100, { tok_s: 101, exact: 1, p90_ms: 100 });
    expect(noisy.passed).toBe(false);
    // Real gain passing constraints succeeds
    const good = dm.clEvaluateGate(spec, 100, { tok_s: 108, exact: 1, p90_ms: 250 });
    expect(good.passed).toBe(true);
    expect(good.deltaPct).toBeCloseTo(8, 1);
  });

  test("exact combinatorial permutation test (clCompareSeries)", () => {
    const overlap = dm.clCompareSeries([100, 102, 105, 104], [103, 106, 108, 109], false);
    expect(overlap.real).toBe(false);
    const underpowered = dm.clCompareSeries([100, 101], [110, 111], false);
    expect(underpowered.real).toBe(false);
    // 4 vs 4 non-overlapping => 2 / C(8,4) = 2/70 = 0.0286 <= 0.05
    const realWin = dm.clCompareSeries([100, 101, 102, 103], [110, 112, 113, 115], false);
    expect(realWin.real).toBe(true);
    expect(realWin.improved).toBe(true);
    expect(realWin.pValue).toBeLessThanOrEqual(0.05);
  });

  test("experiment state machine, touch locks, and evidence-gated verdict notebook", async () => {
    const stateDir = tmpDir("os-climb-exps-");
    try {
      const st = { id: "c_test", expSeq: 0, exps: {}, verdicts: [], spec: {} };
      const p1 = await dm.clProposeExp(stateDir, st, {
        title: "Fuse norm",
        lane: "kernels",
        hypothesis: "Two global passes over activations waste memory bandwidth.",
        prediction: "+4% tok/s",
        touches: "src/norm.cu\nsrc/moe.cu",
      }, "master");
      expect(p1.ok).toBe(true);
      expect(p1.exp.id).toBe("E0001");

      // Invalid transition rejected
      const badMove = await dm.clMoveExp(stateDir, st, "E0001", "merged", "", "master");
      expect(badMove.ok).toBe(false);

      // Move to running and test file-touch conflict lock
      expect((await dm.clMoveExp(stateDir, st, "E0001", "running", "", "master")).ok).toBe(true);
      const lockHit = dm.clCheckTouchLock([st.exps.E0001], ["src/moe.cu"], "E0002");
      expect(lockHit.ok).toBe(false);
      expect(lockHit.conflictExp).toBe("E0001");
      const lockFree = dm.clCheckTouchLock([st.exps.E0001], ["src/attn.cu"], "E0002");
      expect(lockFree.ok).toBe(true);

      // Verdict notebook rejects uncited / bogus ledger entries and short mechanisms
      const badNb1 = await dm.clNbAdd(stateDir, st, "E0001", "worked", "Fused RMSNorm into gather", "too short", "#1", "master");
      expect(badNb1.ok).toBe(false);
      const badNb2 = await dm.clNbAdd(stateDir, st, "E0001", "worked", "Fused RMSNorm into gather", "Eliminated a redundant global memory load/store roundtrip across all hidden states.", "#999", "master");
      expect(badNb2.ok).toBe(false);
      const okNb = await dm.clNbAdd(stateDir, st, "E0001", "worked", "Fused RMSNorm into gather", "Eliminated a redundant global memory load/store roundtrip across all hidden states.", "#1 #2", "master");
      expect(okNb.ok).toBe(true);
      expect(dm.clNbSearch(st, "roundtrip", 10).length).toBe(1);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test("multi-repo bare-mirror worktrees isolate experiments and protect main + harness", async () => {
    const work = tmpDir("os-climb-git-");
    try {
      const repoDir = join(work, "myrepo");
      const stateDir = join(work, "state");
      mkdirSync(join(repoDir, "src"), { recursive: true });
      mkdirSync(join(repoDir, "harness"), { recursive: true });
      writeFileSync(join(repoDir, "src/lib.txt"), "v1\n");
      writeFileSync(join(repoDir, "harness/gate.sh"), "echo ok\n");

      const runGit = (args) => Bun.spawnSync(["git", "-C", repoDir, ...args], { stdout: "pipe", stderr: "pipe" });
      runGit(["init", "-b", "main"]);
      runGit(["config", "user.email", "test@os.software"]);
      runGit(["config", "user.name", "Test"]);
      runGit(["add", "."]);
      runGit(["commit", "-m", "initial"]);

      const spec = {
        id: "c_git",
        repos: [{ alias: "myrepo", path: repoDir, baseBranch: "main", trunkBranch: "climb/trunk" }],
        protectedPaths: ["harness"],
      };
      const mem = {};
      const init = await dm.clTreeInit(stateDir, "c_git", spec, "local", mem, []);
      expect(init.ok).toBe(true);

      const mk = await dm.clTreeMake(stateDir, "c_git", spec, "E0001", "local", mem, []);
      expect(mk.ok).toBe(true);

      // Edit allowed file & commit in E0001 worktree
      const expRepo = join(mk.root, "myrepo");
      writeFileSync(join(expRepo, "src/lib.txt"), "v2-fast\n");
      Bun.spawnSync(["git", "-C", expRepo, "config", "user.email", "test@os.software"]);
      Bun.spawnSync(["git", "-C", expRepo, "config", "user.name", "Test"]);
      Bun.spawnSync(["git", "-C", expRepo, "add", "src/lib.txt"]);
      Bun.spawnSync(["git", "-C", expRepo, "commit", "-m", "optimize"]);

      // Protected check passes & merges cleanly to climb/trunk while leaving main untouched
      expect((await dm.clTreeCheckProtected(stateDir, "c_git", spec, "E0001", "local", mem, [])).ok).toBe(true);
      const mg = await dm.clTreeMergeToTrunk(stateDir, "c_git", spec, "E0001", "local", mem, []);
      expect(mg.ok).toBe(true);
      const mainContent = Bun.file(join(repoDir, "src/lib.txt"));
      expect(await mainContent.text()).toBe("v1\n");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test("fleet prefix guard, structured diagnostics parser, and offline docs indexer", async () => {
    const work = tmpDir("os-climb-docs-");
    try {
      expect(dm.clFleetPrefixOk("climb-b200-8x-ab12")).toBe(true);
      expect(dm.clFleetPrefixOk("prod-hub-01")).toBe(false);
      const badDel = await dm.clFleetDestroy(work, { id: "c1", nodes: [] }, "prod-hub-01", "oops", {}, []);
      expect(badDel.ok).toBe(false);

      const diags = dm.clParseDiagnostics("src/main.rs:42:10: error[E0308]: mismatched types\nFAILED tests/test_a.py::test_x\nok line", 10);
      expect(diags.length).toBe(2);

      const docsDir = join(work, "ptx-docs");
      mkdirSync(docsDir, { recursive: true });
      writeFileSync(join(docsDir, "tcgen05.md"), "# tcgen05.mma\n\n## Syntax\nTensor core MMA on Blackwell.\n\n## Examples\ntcgen05.mma.cta_group::1\n");
      const idx = await dm.clDocsIndexPack(work, "ptx", docsDir);
      expect(idx.ok).toBe(true);
      expect(idx.pages).toBe(1);
      expect(await dm.clDocsSearch(work, "ptx", "blackwell", "")).toContain("tcgen05.md");
      expect(await dm.clDocsRead(work, "ptx", "tcgen05.md", "Examples")).toContain("cta_group::1");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test("OptChat v3 persistent thread compaction, cache_control breakpoints, and zoom/date", async () => {
    const cfg = { ...dm.oc3DefaultConfig(), viewSoftBytes: 420, viewHardBytes: 700, nodeBytes: 200 };
    const th = dm.clOcEmptyThread();
    for (let i = 0; i < 8; i++) {
      await dm.clOcAppend(th, i === 0 ? "user" : "talk", `Message ${i}: measuring kernel throughput tok_s=${100 + i} on B200 lane ${i} with full details`, null, null, cfg);
    }
    await dm.clOcCompact("", cfg, th, []);
    // Tree merged pairs so fewer parts remain than raw 8 messages, while freezeIdx locked prefix
    expect(th.parts.length).toBeLessThan(8);
    const built = dm.clOcBuildMessages("You are Master.", "<notebook></notebook>", "", th, "Continue.");
    expect(built[0].role).toBe("system");
    expect(built[0].content[0].cache_control?.type).toBe("ephemeral");
    // Verbatim zoom retrieves exact original message 0 even after compaction
    const z0 = dm.clOcZoom(th, 0, 1);
    expect(z0).toContain("tok_s=100");
    const z2 = dm.clOcZoom(th, 0, 4);
    expect(z2.length).toBeGreaterThan(10);
    expect(dm.clOcDate(th, 0)).toContain("#0 (user)");
  });

  test("policy approval gating catches destructive bash and large GPU bursts", () => {
    const spec = { budget: { autoApproveUsd: 25 } };
    expect(dm.clPolicyCheck(spec, "worker", "bash", { cmd: "cargo test" }).needsApproval).toBe(false);
    expect(dm.clPolicyCheck(spec, "worker", "bash", { cmd: "rm -rf /tmp/foo" }).needsApproval).toBe(true);
    expect(dm.clPolicyCheck(spec, "worker", "bash", { cmd: "git push origin main" }).needsApproval).toBe(true);
    expect(dm.clPolicyCheck(spec, "master", "fleet_create", { gpu: "h100", count: 1, hours: 2 }).needsApproval).toBe(false);
    expect(dm.clPolicyCheck(spec, "master", "fleet_create", { gpu: "b200", count: 8, hours: 2 }).needsApproval).toBe(true);
  });

  test("SF Compute grid math and Nebius host-key pinning cloud-init", async () => {
    const work = tmpDir("os-climb-fleet-");
    try {
      const grid = [3600, 7200, 10800, 14400];
      expect(dm.clSfcGridUp(grid, 3601)).toBe(7200);
      expect(dm.clSfcFirstEnd(grid, 3500, 14400)).toBe(7200);
      const top = dm.clSfcNextTopUp(grid, 7200, 14400, 5000);
      expect(top.buy).toBe(true);
      expect(top.start).toBe(7200);
      expect(top.end).toBe(10800);

      const hk = await dm.clGenHostKeyPair(work, "climb-b200-1x-ab12");
      expect(hk.pub.startsWith("ssh-ed25519 ")).toBe(true);
      await dm.clPinKnownHost(work, "203.0.113.42", hk.pub);
      const kh = await Bun.file(join(work, "known_hosts")).text();
      expect(kh).toContain("203.0.113.42 ssh-ed25519 ");
      const ci = dm.clCloudInitScript("climb-b200-1x-ab12", 90, "ssh-ed25519 AAAATEST user@mac", hk.priv, hk.pub);
      expect(ci).toContain("shutdown -P +90");
      expect(ci).toContain("ed25519_private:");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test("MCP Streamable HTTP client discovers and invokes tools with fail-closed redaction", async () => {
    let sawAuth = "";
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        sawAuth = req.headers.get("authorization") ?? "";
        const body = await req.json();
        if (body.method === "initialize") {
          return Response.json({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2024-11-05" } });
        }
        if (body.method === "tools/list") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              tools: [{ name: "gpu_profile", description: "Profile GPU kernel", inputSchema: { type: "object", properties: { kernel: { type: "string" } } } }],
            },
          });
        }
        if (body.method === "tools/call") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { content: [{ type: "text", text: `Profiled ${body.params.arguments.kernel} with leak sk-or-v1-1234567890abcdef1234` }] },
          });
        }
        return Response.json({ jsonrpc: "2.0", id: body.id, error: { message: "unknown method" } });
      },
    });
    try {
      const secrets = [{ name: "MCP_TOKEN", value: "tok_secret_value_99999", blacklisted: false }];
      const spec = { mcp: [{ name: "profiler", url: `http://127.0.0.1:${server.port}/mcp`, tokenSecretName: "MCP_TOKEN", roles: ["worker"] }] };
      const mem = {};
      const defs = await dm.clMcpToolDefs(spec, "worker", mem, secrets);
      expect(defs.length).toBe(1);
      expect(defs[0].function.name).toBe("mcp_profiler__gpu_profile");
      expect(sawAuth).toBe("Bearer tok_secret_value_99999");

      const inv = await dm.clMcpInvoke(spec, "mcp_profiler__gpu_profile", { kernel: "gemm_fp4" }, secrets);
      expect(inv.handled).toBe(true);
      expect(inv.ok).toBe(true);
      expect(inv.text).toContain("gemm_fp4");
      expect(inv.text).toContain("«redacted:OPENROUTER_KEY»");
      expect(inv.text).not.toContain("sk-or-v1-1234567890");
    } finally {
      server.stop(true);
    }
  });
});
