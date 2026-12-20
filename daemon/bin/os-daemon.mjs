#!/usr/bin/env bun
/**
 * Zero-TypeScript launcher for the pure-Mote compiled `os-daemon` (`mote build --lib`).
 */
import { hostname, homedir } from "node:os";
import { join } from "node:path";
import * as dm from "../dist/lib.js";

const cmd = process.argv[2] ?? "status";
const homeDir = homedir();
const stateDir = process.env.OS_DAEMON_HOME || join(homeDir, ".os-daemon");

if (cmd === "status") {
  const id = await dm.dmLoadOrCreateIdentity(stateDir);
  const cfg = await dm.dmLoadConfig(stateDir);
  console.log(JSON.stringify({ engine: "mote-lib", daemonId: id.daemonId, stateDir, relays: cfg.relays }, null, 2));
} else if (cmd === "link") {
  const nameIdx = process.argv.indexOf("--name");
  const name = nameIdx >= 0 && process.argv[nameIdx + 1] ? process.argv[nameIdx + 1] : hostname();
  const cfg = await dm.dmLoadConfig(stateDir);
  const res = await dm.dmLinkAll(stateDir, name, cfg.relays);
  console.log("OS Daemon Pairing (Pure Mote Engine)");
  console.log(`  Machine:   ${res.machine}`);
  console.log(`  Daemon ID: ${res.daemonId}`);
  console.log(`  Pair Code: ${res.pairCode}`);
  console.log(`  Pair ID:   ${res.pairId}`);
  console.log("  Relays:");
  for (const r of res.relays) console.log(`    - ${r.url} (${r.status})`);
} else if (cmd === "run") {
  const id = await dm.dmLoadOrCreateIdentity(stateDir);
  const cfg = await dm.dmLoadConfig(stateDir);
  const mem = {};
  console.log(`os-daemon (pure Mote) ${id.daemonId} polling: ${cfg.relays.join(", ")}`);
  const pollLoop = async (url) => {
    let idle = 0;
    let warned = false;
    let connected = false;
    while (true) {
      const r = await dm.dmPollOneRelay(id, homeDir, mem, url);
      if (r.status === 200) {
        if (!connected) {
          console.log(`[relay] ${url} connected`);
          connected = true;
        }
        warned = false;
        idle = r.handled > 0 ? 0 : idle + 1;
        await Bun.sleep(idle < 10 ? 400 : 1500);
      } else if (r.status === 401 || r.status === 404) {
        connected = false;
        if (!warned) {
          console.log(`[relay] ${url} not linked yet (${r.status}) — run 'os-daemon link' to activate`);
          warned = true;
        }
        await Bun.sleep(30_000);
      } else {
        await Bun.sleep(5_000);
      }
    }
  };
  await Promise.all(cfg.relays.map(pollLoop));
} else {
  console.log("Usage: os-daemon-mote <status | link | run>");
}
