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
});
