#!/usr/bin/env bun
import { hostname } from "node:os";
import { basename, join, resolve } from "node:path";
import { createPairing, openRpcRequest } from "./crypto.ts";
import { defaultStateDir, loadOrCreateIdentity, RelayClient } from "./relay-client.ts";
import { DaemonRouter, type DaemonFrameReq } from "./router.ts";
import { WorkspaceManager } from "./workspaces.ts";

/**
 * Unified os-daemon CLI entry point for code.os.software and climb.os.software.
 * Usage:
 *   bun run src/index.ts link [--relay http://localhost:4875] [--name my-mac]
 *   bun run src/index.ts run  [--relay http://localhost:4875]
 *   bun run src/index.ts status
 */

function argVal(flag: string, fallback: string): string {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1]! : fallback;
}

const cmd = process.argv[2] ?? "help";
const stateDir = defaultStateDir();
const relayUrl = argVal("--relay", process.env.OS_RELAY_URL || "https://code.os.software");

async function main(): Promise<void> {
  if (cmd === "link") {
    const name = argVal("--name", hostname());
    const id = loadOrCreateIdentity(stateDir);
    const pair = createPairing(id, name);
    const client = new RelayClient(relayUrl, id);
    let posted = false;
    try {
      await client.postPairing(pair);
      posted = true;
    } catch (err) {
      console.error(`Warning: could not post pairing to ${relayUrl}: ${err instanceof Error ? err.message : String(err)}`);
    }
    console.log("OS Daemon Pairing");
    console.log(`  Machine:   ${pair.name}`);
    console.log(`  Daemon ID: ${id.daemonId}`);
    console.log(`  Relay:     ${relayUrl} (${posted ? "published" : "offline"})`);
    console.log(`  Pair Code: ${pair.secretCode}`);
    console.log(`  Pair ID:   ${pair.pairId}`);
    console.log("\nEnter the Pair Code in code.os.software or climb.os.software to link this machine.");
    return;
  }

  if (cmd === "status") {
    const id = loadOrCreateIdentity(stateDir);
    console.log(JSON.stringify({ daemonId: id.daemonId, stateDir, relayUrl, signPk: id.signPkRaw.toString("base64url") }, null, 2));
    return;
  }

  if (cmd === "inspect") {
    const dirs = process.argv.slice(3).filter((a) => !a.startsWith("--"));
    const targets = (dirs.length > 0 ? dirs : [process.cwd()]).map((p, i) => ({
      alias: basename(resolve(p)).toLowerCase().replace(/[^a-z0-9_-]/g, "-") || `dir-${i + 1}`,
      path: resolve(p),
      role: i === 0 ? "primary" : "companion",
    }));
    const wm = new WorkspaceManager();
    const { Redactor } = await import("./redact.ts");
    const redactor = new Redactor();
    redactor.registerMany(process.env as Record<string, string | undefined>);
    const report = await wm.inspectFolders(targets, (s) => redactor.scrub(s).text);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (cmd === "run") {
    const id = loadOrCreateIdentity(stateDir);
    const client = new RelayClient(relayUrl, id);
    const router = new DaemonRouter({ ledgerRoot: join(stateDir, "climbs") });
    console.log(`os-daemon ${id.daemonId} polling ${relayUrl} (E2EE relay active)`);
    let idleTicks = 0;
    while (true) {
      try {
        const frames = await client.pollFrames();
        if (frames.length > 0) {
          idleTicks = 0;
          for (const frame of frames) {
            try {
              const { req, sealReply } = openRpcRequest<DaemonFrameReq>(id, frame);
              console.log(`[rpc] ${req.t} (${req.id})`);
              const res = await router.handle(req);
              let replyBuf = sealReply(res);
              // Keep frame safely under relay 512 KB cap
              if (replyBuf.length > 480_000) {
                replyBuf = sealReply({ id: req.id, ok: false, error: `Response too large (${replyBuf.length} bytes) for single relay frame` });
              }
              await client.sendFrame(replyBuf);
            } catch (err) {
              console.error(`Frame dispatch error: ${err instanceof Error ? err.message : String(err)}`);
            }
          }
        } else {
          idleTicks++;
        }
      } catch (err) {
        console.error(`Poll error: ${err instanceof Error ? err.message : String(err)}`);
      }
      await Bun.sleep(idleTicks < 10 ? 500 : 1200);
    }
  }

  console.log("Usage: os-daemon <link | run | status> [--relay URL] [--name HOST]");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
