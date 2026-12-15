// RSPM's store as a Mote back end (tests/all.sh real_store): tests/store/app.mote, asked by plain
// fetch as RSPM's own clients ask a store. The cases are those of RSPM's worker tests
// (rspm/test/worker.test.js) for PROTOCOL §9.1, with what a real server adds: two PUTs at once,
// HEAD, what may be cached, and the answers a browser of another origin is given.
//
//   node tests/store.mjs <port> <the bits of work the store asks for>
import { createHash, randomBytes } from "node:crypto";

const [port, bitsSaid] = process.argv.slice(2);
const BITS = Number(bitsSaid);
const API = `http://localhost:${port}/v1/`;
const say = (...xs) => console.log(...xs);
const sha256 = (...parts) => createHash("sha256").update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest();

// ---- what a client of the store computes (PROTOCOL §4.2, §9.2, §9.3)
const LETTERS = "abcdefghijklmnopqrstuvwxyz234567";
const b32 = (bytes) => {
  let out = "", acc = 0, bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) { bits -= 5; out += LETTERS[(acc >>> bits) & 31]; }
    acc &= (1 << bits) - 1;
  }
  return bits ? out + LETTERS[(acc << (5 - bits)) & 31] : out;
};
const zeroBits = (digest) => {
  let n = 0;
  for (const b of digest) {
    if (b) return n + Math.clz32(b) - 24;
    n += 8;
  }
  return n;
};
// A proof of work for one method, path and body: the first nonce whose digest has `bits` zero
// bits in front (`weak`: one that has fewer than the store asks for).
const solve = ({ method, path, body, bits = BITS, ts = Math.floor(Date.now() / 1000), weak = false }) => {
  const pre = Buffer.concat([Buffer.from(`rspm/v1/pow${ts} ${method} ${path}`), sha256(body)]);
  const nonce = Buffer.alloc(16);
  for (let i = 0; ; i++) {
    nonce.writeUInt32BE(i, 12);
    const z = zeroBits(sha256(pre, nonce));
    if (weak ? z < BITS : z >= bits) return `${ts}.${b32(nonce)}`;
  }
};
const rotl = (x, r) => ((x << (r & 31)) | (x >>> ((32 - (r & 31)) & 31))) >>> 0;
const popcount = (w) => { let n = 0; for (let x = w >>> 0; x; x >>>= 1) n += x & 1; return n; };
// rspm/wasm/tag.wat, by hand.
const tag = (now = Date.now() / 1000) => {
  const w = Math.floor(now / 30);
  let x = Math.imul(w ^ 0x5253504d, 0x9e3779b1);
  x ^= rotl(x, (popcount(w) + 7) & 31);
  for (let y = 3; y > 0; y--) {
    x ^= x >>> 15;
    x = Math.imul(x, 0x2c1b3c6d | ((x >>> 28) << 1));
    x ^= rotl(x, 32 - (y + 9));
  }
  return ((x | 1) >>> 0).toString(16).padStart(8, "0");
};

const send = (method, path, body, { headers = {}, ...pow } = {}) =>
  fetch(API + path, { method, body, headers: { "RSPM-PoW": solve({ method, path, body, ...pow }), "RSPM-Tag": tag(), ...headers } });
const block = () => { const b = randomBytes(4096); b[0] = 1; return b; };
// A path nobody has, and the token that deletes what is put there.
const freshPath = () => {
  const token = randomBytes(32);
  return { path: `b/${b32(sha256(Buffer.from("rspm/v1/locator"), token).subarray(0, 16))}`, token };
};
const hourNow = () => Math.floor(Date.now() / 3600000);
const pick = (r, names) => names.map((n) => `${n}: ${r.headers.get(n)}`).join("; ");
const statuses = async (...asked) => (await Promise.all(asked)).map((r) => r.status).join(" ");

// (With a second port: two back ends at one database, and nothing but the PUTs at once.)
const port2 = process.argv[4];
if (port2) {
  let pairs = 0, kept = 0;
  for (let i = 0; i < 20; i++) {
    const { path } = freshPath();
    const a = block(), b = block();
    const put = (to, body) => fetch(`http://localhost:${to}/v1/${path}`, { method: "PUT", body, headers: { "RSPM-PoW": solve({ method: "PUT", path, body }), "RSPM-Tag": tag() } });
    const [ra, rb] = await Promise.all([put(port, a), put(port2, b)]);
    if ([ra.status, rb.status].sort().join(" ") == "201 409") pairs++;
    const now = Buffer.from(await (await fetch(API + path)).arrayBuffer());
    if (now.equals(ra.status == 201 ? a : b)) kept++;
  }
  say(`  of 20 pairs, one PUT to each back end: 201 and 409 in ${pairs}; the block kept is the winner's in ${kept}`);
  process.exit(0);
}

say("-- GET /v1/pow");
let r = await fetch(API + "pow");
const pow = await r.json();
say(`  ${r.status}; d ${pow.d}; now within a minute: ${Math.abs(pow.now - Date.now() / 1000) < 60}; ${pick(r, ["cache-control"])}`);

say("-- made once, read, deleted by its token");
{
  const { path, token } = freshPath();
  const body = block();
  say(`  PUT: ${(await send("PUT", path, body)).status}`);
  say(`  PUT again, another block: ${(await send("PUT", path, block())).status}`);
  r = await fetch(API + path);
  const got = Buffer.from(await r.arrayBuffer());
  say(`  GET: ${r.status}; ${pick(r, ["content-type", "content-length", "cache-control"])}; the block as it was sent: ${got.equals(body)}`);
  say(`  DELETE with a wrong token: ${(await send("DELETE", path, randomBytes(32))).status}`);
  say(`  DELETE with a token of 31 bytes: ${(await send("DELETE", path, randomBytes(31))).status}`);
  say(`  DELETE: ${(await send("DELETE", path, token)).status}`);
  say(`  DELETE again: ${(await send("DELETE", path, token)).status}`);
  say(`  GET after: ${(await fetch(API + path)).status}`);
}

say("-- two PUTs at once: one makes it, the other is told it is there");
{
  let pairs = 0, both = 0, kept = 0;
  for (let i = 0; i < 20; i++) {
    const { path } = freshPath();
    const a = block(), b = block();
    const [ra, rb] = await Promise.all([send("PUT", path, a), send("PUT", path, b)]);
    const got = [ra.status, rb.status].sort().join(" ");
    if (got == "201 409") pairs++;
    if (got == "201 201") both++;
    const now = Buffer.from(await (await fetch(API + path)).arrayBuffer());
    if (now.equals(ra.status == 201 ? a : b)) kept++;
  }
  say(`  of 20 pairs: 201 and 409 in ${pairs}; both 201 in ${both}; the block kept is the winner's in ${kept}`);
  const { path } = freshPath();
  const many = await Promise.all(Array.from({ length: 12 }, () => send("PUT", path, block())));
  const count = (s) => many.filter((m) => m.status == s).length;
  say(`  twelve at once: 201 ${count(201)} time(s), 409 ${count(409)}`);
}

say("-- HEAD: whether a block is there");
{
  const { path } = freshPath();
  const probe = () => fetch(`${API}${path}?${randomBytes(6).toString("hex")}`, { method: "HEAD" });
  r = await probe();
  say(`  before: ${r.status}; ${pick(r, ["cache-control"])}; body ${(await r.arrayBuffer()).byteLength} bytes`);
  await send("PUT", path, block());
  r = await probe();
  say(`  after the PUT: ${r.status}; ${pick(r, ["content-type", "content-length", "cache-control"])}; body ${(await r.arrayBuffer()).byteLength} bytes`);
  const g = await fetch(API + path);
  say(`  the GET's head is the same: ${["content-type", "content-length", "cache-control", "x-content-type-options"].every((n) => g.headers.get(n) == r.headers.get(n))}`);
  say(`  HEAD /v1/pow: ${(await fetch(API + "pow", { method: "HEAD" })).status}`);
}

say("-- what is plainly not ciphertext is refused, and nothing of it is kept");
{
  const cases = {
    zeros: () => { const b = Buffer.alloc(4096); b[0] = 1; return b; },
    text: () => Buffer.from("\x01" + "my free storage ".repeat(300)).subarray(0, 4096),
    base64: () => Buffer.from("\x01" + randomBytes(3100).toString("base64")).subarray(0, 4096),
    hex: () => Buffer.from("\x01" + randomBytes(2048).toString("hex")).subarray(0, 4096),
    wrongVersion: () => { const b = randomBytes(4096); b[0] = 2; return b; },
    short: () => { const b = randomBytes(4095); b[0] = 1; return b; },
  };
  for (const [name, make] of Object.entries(cases)) {
    const { path } = freshPath();
    r = await send("PUT", path, make());
    say(`  ${name}: ${r.status} ${(await r.text()).slice(0, 2)}; kept: ${(await fetch(API + path)).status == 200}`);
  }
}

say("-- honest blocks pass");
{
  let made = 0;
  for (let i = 0; i < 200; i++) if ((await send("PUT", freshPath().path, block())).status == 201) made++;
  say(`  200 random blocks: ${made} made`);
}

say("-- the work and the tag");
{
  const { path } = freshPath();
  say(`  work with too few zero bits: ${(await send("PUT", path, block(), { weak: true })).status}`);
  say(`  work five minutes and a second old: ${(await send("PUT", path, block(), { ts: Math.floor(Date.now() / 1000) - 301 })).status}`);
  say(`  no work at all: ${(await fetch(API + path, { method: "PUT", body: block(), headers: { "RSPM-Tag": tag() } })).status}`);
  say(`  a wrong tag: ${(await send("PUT", path, block(), { headers: { "RSPM-Tag": "deadbeef" } })).status}`);
  say(`  the tag of the window before: ${(await send("PUT", freshPath().path, block(), { headers: { "RSPM-Tag": tag(Date.now() / 1000 - 30) } })).status}`);
  const body = block();
  const work = solve({ method: "PUT", path, body });
  const other = freshPath().path;
  say(`  work done for one path, sent to another: ${(await fetch(API + other, { method: "PUT", body, headers: { "RSPM-PoW": work, "RSPM-Tag": tag() } })).status}`);
  say(`  work done for one block, sent with another: ${(await fetch(API + path, { method: "PUT", body: block(), headers: { "RSPM-PoW": work, "RSPM-Tag": tag() } })).status}`);
  say(`  a PUT's work on a DELETE: ${(await fetch(API + path, { method: "DELETE", body, headers: { "RSPM-PoW": work, "RSPM-Tag": tag() } })).status}`);
  say(`  and where it was done for: ${(await fetch(API + path, { method: "PUT", body, headers: { "RSPM-PoW": work, "RSPM-Tag": tag() } })).status}`);
}

say("-- blocks that expire");
{
  const at = (h) => `e/${h}/${freshPath().path.slice(2)}`;
  say(`  this hour: ${(await send("PUT", at(hourNow()), block())).status}`);
  say(`  721 hours on: ${(await send("PUT", at(hourNow() + 721), block())).status}`);
  const p = at(hourNow() + 1);
  say(`  the next hour: ${(await send("PUT", p, block())).status}; read: ${(await fetch(API + p)).status}; HEAD: ${(await fetch(API + p, { method: "HEAD" })).status}`);
}

say("-- a handle's record");
{
  // (A record as §8.3.1 lays it out, as far as the store looks: the magic, the delete token's
  // hash at 1223, the handle's length at 1255 and the handle after it; all else random.)
  const record = (handle, token) => {
    const b = randomBytes(4096);
    b[0] = 1;
    b.write("RSPMH1", 1, "latin1");
    sha256(token).copy(b, 1223);
    b[1255] = handle.length;
    b.write(handle, 1256, "latin1");
    return b;
  };
  const at = (handle) => `h/${b32(sha256(Buffer.from("rspm/v1/handle"), Buffer.from(handle)).subarray(0, 16))}`;
  const token = randomBytes(32), next = randomBytes(32);
  const rec = record("carson", token);
  say(`  at another handle's path: ${(await send("PUT", at("someoneelse"), rec)).status}`);
  say(`  at its own: ${(await send("PUT", at("carson"), rec)).status}`);
  say(`  again: ${(await send("PUT", at("carson"), record("carson", next))).status}`);
  const hex = (b) => b.toString("hex");
  say(`  replaced with a wrong token: ${(await send("PUT", at("carson"), record("carson", next), { headers: { "RSPM-Replace": hex(randomBytes(32)) } })).status}`);
  const newer = record("carson", next);
  say(`  replaced with its token: ${(await send("PUT", at("carson"), newer, { headers: { "RSPM-Replace": hex(token) } })).status}; the new record is read: ${Buffer.from(await (await fetch(API + at("carson"))).arrayBuffer()).equals(newer)}`);
  say(`  replaced again with the old token: ${(await send("PUT", at("carson"), record("carson", token), { headers: { "RSPM-Replace": hex(token) } })).status}`);
  say(`  a replace of a handle nobody has: ${(await send("PUT", at("nobody"), record("nobody", token), { headers: { "RSPM-Replace": hex(token) } })).status}`);
  say(`  a replace of a block that is no handle's: ${(await send("PUT", freshPath().path, block(), { headers: { "RSPM-Replace": hex(token) } })).status}`);
  say(`  deleted with the old token: ${(await send("DELETE", at("carson"), token)).status}; with the new: ${(await send("DELETE", at("carson"), next)).status}; again: ${(await send("DELETE", at("carson"), next)).status}`);
}

say("-- from another origin");
{
  const { path } = freshPath();
  const heads = ["access-control-allow-origin", "access-control-allow-methods", "access-control-allow-headers", "access-control-max-age", "access-control-allow-credentials", "vary"];
  r = await fetch(API + "pow", { headers: { Origin: "https://rspm.me" } });
  say(`  GET from the app's origin: ${r.status}; ${pick(r, heads.filter((h) => h != "access-control-max-age"))}`);
  r = await fetch(API + "pow", { headers: { Origin: "https://evil.example" } });
  say(`  GET from another: ${r.status}; ${pick(r, ["access-control-allow-origin", "vary"])}; answered all the same: d ${(await r.json()).d}`);
  r = await fetch(API + "pow");
  say(`  GET with no origin: ${r.status}; ${pick(r, ["access-control-allow-origin", "vary"])}`);
  const pre = (origin, method, asks) => fetch(API + path, { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": method, ...(asks ? { "Access-Control-Request-Headers": asks } : {}) } });
  r = await pre("https://rspm.me", "PUT", "rspm-pow,rspm-tag");
  say(`  preflight of a PUT: ${r.status}; ${pick(r, heads)}`);
  r = await pre("https://rspm.me", "HEAD");
  say(`  preflight of a HEAD: ${r.status}; ${pick(r, heads)}`);
  r = await pre("https://vault.example", "DELETE", "rspm-pow,rspm-tag");
  say(`  preflight from the second origin listed: ${r.status}; ${pick(r, ["access-control-allow-origin"])}`);
  r = await pre("https://evil.example", "PUT", "rspm-pow,rspm-tag");
  say(`  preflight from another origin: ${r.status}; ${pick(r, heads)}`);
  r = await pre("https://rspm.me", "PATCH");
  say(`  preflight of a method no route takes: ${r.status}; ${pick(r, ["access-control-allow-origin", "allow"])}`);
  r = await send("PUT", path, block(), { headers: { Origin: "https://rspm.me" } });
  say(`  PUT from the app's origin: ${r.status}; ${pick(r, ["access-control-allow-origin"])}`);
  r = await send("PUT", path, block(), { headers: { Origin: "https://rspm.me" } });
  say(`  a refusal carries it too: ${r.status}; ${pick(r, ["access-control-allow-origin"])}`);
  r = await fetch(API + "b/short", { headers: { Origin: "https://rspm.me" } });
  say(`  and so does a 400: ${r.status}; ${pick(r, ["access-control-allow-origin"])}`);
}

say("-- what is not asked for rightly");
{
  say(`  a path too short: ${(await fetch(API + "b/short")).status}`);
  say(`  a kind there is not: ${(await fetch(API + "x/aaaaaaaaaaaaaaaaaaaaaaaaaa")).status}`);
  say(`  a PUT at such a path: ${(await send("PUT", "x/aaaaaaaaaaaaaaaaaaaaaaaaaa", block())).status}`);
  say(`  5000 bytes: ${(await send("PUT", freshPath().path, randomBytes(5000))).status}`);
  r = await fetch(API + freshPath().path, { method: "POST", body: "x" });
  say(`  a POST: ${r.status}; ${pick(r, ["allow", "cache-control"])}`);
}
