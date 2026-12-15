// The vault's block store (apps/store, docs/PROTOCOL.md §8.7) asked by plain fetch, as the vault's
// page asks it: made once, read, deleted by its token; two PUTs at once; HEAD; what is not
// ciphertext; the proof of work bound to its method, path and body; blocks that expire; what a
// browser of another origin is told. Everything here is computed from the protocol text, not
// from our Mote code.
//
//   sh test/dev/up.sh store                 (POW_BITS=10, APP_ORIGINS=http://localhost:4871)
//   node test/store/http.mjs [base] [bits] [app origin]
//     base defaults to http://localhost:4882, bits to 10, the origin to http://localhost:4871.
//   With a second base (STORE2=http://…): two back ends at one database, and only PUTs at once.
import { createHash, randomBytes } from "node:crypto";

const BASE = process.argv[2] ?? "http://localhost:4882";
const BITS = Number(process.argv[3] ?? "10");
const APP = process.argv[4] ?? "http://localhost:4871";
const API = `${BASE}/v1/`;
let failed = 0;
const check = (what, ok, seen = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "pass" : "FAIL"}  ${what}${seen === "" ? "" : ` (${seen})`}`);
};
const sha256 = (...parts) => createHash("sha256").update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest();

// ---- what a client of the store computes (PROTOCOL §8.2, §8.7)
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
// `osid-pow`: "{ts}.{b32(nonce)}", SHA-256("osid/v1/pow" ‖ ts ‖ " " ‖ method ‖ " " ‖ path ‖
// SHA-256(body) ‖ nonce) with `bits` zero bits in front (`weak`: fewer than the store asks).
const solve = ({ method, path, body, bits = BITS, ts = Math.floor(Date.now() / 1000), weak = false }) => {
  const pre = Buffer.concat([Buffer.from(`osid/v1/pow${ts} ${method} ${path}`), sha256(body)]);
  const nonce = Buffer.alloc(16);
  for (let i = 0; ; i++) {
    nonce.writeUInt32BE(i, 12);
    const z = zeroBits(sha256(pre, nonce));
    if (weak ? z < BITS : z >= bits) return `${ts}.${b32(nonce)}`;
  }
};
const send = (method, path, body, { headers = {}, ...pow } = {}) =>
  fetch(API + path, { method, body, headers: { "osid-pow": solve({ method, path, body, ...pow }), ...headers } });
const block = () => { const b = randomBytes(4096); b[0] = 1; return b; };
// A path nobody has, and the token that deletes what is put there.
const freshPath = () => {
  const token = randomBytes(32);
  return { path: `b/${b32(sha256(Buffer.from("osid/v1/locator"), token).subarray(0, 16))}`, token };
};
const hourNow = () => Math.floor(Date.now() / 3600000);
const head = (r, n) => r.headers.get(n);
const bodyOf = async (r) => Buffer.from(await r.arrayBuffer());

const BASE2 = process.env.STORE2;
if (BASE2) {
  let pairs = 0, kept = 0;
  for (let i = 0; i < 20; i++) {
    const { path } = freshPath();
    const a = block(), b = block();
    const put = (base, body) => fetch(`${base}/v1/${path}`, { method: "PUT", body, headers: { "osid-pow": solve({ method: "PUT", path, body }) } });
    const [ra, rb] = await Promise.all([put(BASE, a), put(BASE2, b)]);
    if ([ra.status, rb.status].sort().join(" ") == "201 409") pairs++;
    if ((await bodyOf(await fetch(API + path))).equals(ra.status == 201 ? a : b)) kept++;
  }
  check("one PUT to each of two back ends: one 201 and one 409, every time", pairs == 20, `${pairs} of 20`);
  check("the block kept is the winner's", kept == 20, `${kept} of 20`);
  process.exit(failed ? 1 : 0);
}

{
  const r = await fetch(API + "pow");
  const pow = await r.json();
  check("GET /v1/pow says the bits and the time", r.status == 200 && pow.d == BITS && Math.abs(pow.now - Date.now() / 1000) < 60, `${r.status} d ${pow.d}`);
  check("and is not cached", /no-store|no-cache/.test(head(r, "cache-control") ?? ""), head(r, "cache-control"));
}

// Made once, read, deleted by its token.
{
  const { path, token } = freshPath();
  const body = block();
  check("a PUT makes a block", (await send("PUT", path, body)).status == 201);
  check("a second PUT at that path is told it is there", (await send("PUT", path, block())).status == 409);
  const r = await fetch(API + path);
  const got = await bodyOf(r);
  check("a GET gives the block as it was sent", r.status == 200 && got.equals(body), `${r.status} ${head(r, "content-type")} ${head(r, "content-length")}`);
  check("as bytes, never sniffed", head(r, "content-type") == "application/octet-stream" && head(r, "x-content-type-options") == "nosniff", `${head(r, "content-type")}; ${head(r, "x-content-type-options")}`);
  check("a DELETE with a wrong token is refused", (await send("DELETE", path, randomBytes(32))).status == 403);
  check("a token of 31 bytes is refused", (await send("DELETE", path, randomBytes(31))).status == 400);
  check("its own token deletes it", (await send("DELETE", path, token)).status == 204);
  check("again: not there", (await send("DELETE", path, token)).status == 404);
  check("and a GET after: not there", (await fetch(API + path)).status == 404);
}

// Two PUTs at once: one makes it, the other is told it is there.
{
  let pairs = 0, kept = 0;
  for (let i = 0; i < 20; i++) {
    const { path } = freshPath();
    const a = block(), b = block();
    const [ra, rb] = await Promise.all([send("PUT", path, a), send("PUT", path, b)]);
    if ([ra.status, rb.status].sort().join(" ") == "201 409") pairs++;
    if ((await bodyOf(await fetch(API + path))).equals(ra.status == 201 ? a : b)) kept++;
  }
  check("of two PUTs at once, one is made and the other told 409", pairs == 20, `${pairs} of 20`);
  check("the block kept is the winner's", kept == 20, `${kept} of 20`);
  const { path } = freshPath();
  const many = await Promise.all(Array.from({ length: 12 }, () => send("PUT", path, block())));
  const count = (s) => many.filter((m) => m.status == s).length;
  check("of twelve at once, one is made", count(201) == 1 && count(409) == 11, `201 ×${count(201)}, 409 ×${count(409)}`);
}

// HEAD: whether a block is there.
{
  const { path } = freshPath();
  const probe = () => fetch(`${API}${path}?${randomBytes(6).toString("hex")}`, { method: "HEAD" });
  let r = await probe();
  check("HEAD of nothing: 404, no body", r.status == 404 && (await r.arrayBuffer()).byteLength == 0);
  await send("PUT", path, block());
  r = await probe();
  check("HEAD of a block: 200, its length, no body", r.status == 200 && head(r, "content-length") == "4096" && (await r.arrayBuffer()).byteLength == 0, `${r.status} ${head(r, "content-length")}`);
  const g = await fetch(API + path);
  check("the same head as the GET's", ["content-type", "content-length", "cache-control", "x-content-type-options"].every((n) => head(g, n) == head(r, n)));
  check("HEAD /v1/pow", (await fetch(API + "pow", { method: "HEAD" })).status == 200);
}

// What is plainly not ciphertext is refused, and nothing of it is kept.
{
  const cases = {
    "zeros": () => { const b = Buffer.alloc(4096); b[0] = 1; return b; },
    "text": () => Buffer.from("\x01" + "my free storage ".repeat(300)).subarray(0, 4096),
    "base64": () => Buffer.from("\x01" + randomBytes(3100).toString("base64")).subarray(0, 4096),
    "hex": () => Buffer.from("\x01" + randomBytes(2048).toString("hex")).subarray(0, 4096),
    "a version byte of 2": () => { const b = randomBytes(4096); b[0] = 2; return b; },
    "4095 bytes": () => { const b = randomBytes(4095); b[0] = 1; return b; },
  };
  for (const [name, make] of Object.entries(cases)) {
    const { path } = freshPath();
    const r = await send("PUT", path, make());
    check(`${name}: refused and not kept`, r.status == 400 && (await fetch(API + path)).status == 404, `${r.status} ${(await r.text()).slice(0, 40)}`);
  }
}

{
  let made = 0;
  for (let i = 0; i < 200; i++) if ((await send("PUT", freshPath().path, block())).status == 201) made++;
  check("200 random blocks are all made", made == 200, `${made}`);
}

// The work, bound to its method, path and body.
{
  const { path } = freshPath();
  check("work with too few zero bits is refused", (await send("PUT", path, block(), { weak: true })).status == 403);
  check("work five minutes and a second old is refused", (await send("PUT", path, block(), { ts: Math.floor(Date.now() / 1000) - 301 })).status == 403);
  check("no work at all is refused", (await fetch(API + path, { method: "PUT", body: block() })).status == 403);
  check("a header of another shape is refused", (await fetch(API + path, { method: "PUT", body: block(), headers: { "osid-pow": "1.2.3" } })).status == 403);
  const body = block();
  const work = solve({ method: "PUT", path, body });
  check("work done for one path, sent to another, is refused", (await fetch(API + freshPath().path, { method: "PUT", body, headers: { "osid-pow": work } })).status == 403);
  check("work done for one block, sent with another, is refused", (await fetch(API + path, { method: "PUT", body: block(), headers: { "osid-pow": work } })).status == 403);
  check("a PUT's work on a DELETE is refused", (await fetch(API + path, { method: "DELETE", body, headers: { "osid-pow": work } })).status == 403);
  check("and where it was done for, it is taken", (await fetch(API + path, { method: "PUT", body, headers: { "osid-pow": work } })).status == 201);
  check("RSPM's labels are not this store's", (await fetch(API + freshPath().path, { method: "PUT", body: block(), headers: { "RSPM-PoW": work } })).status == 403);
}

// Blocks that expire.
{
  const at = (h) => `e/${h}/${freshPath().path.slice(2)}`;
  check("an expiry of this hour is refused", (await send("PUT", at(hourNow()), block())).status == 400);
  check("one 721 hours on is refused", (await send("PUT", at(hourNow() + 721), block())).status == 400);
  const p = at(hourNow() + 1);
  check("the next hour is made, read and HEADed", (await send("PUT", p, block())).status == 201 && (await fetch(API + p)).status == 200 && (await fetch(API + p, { method: "HEAD" })).status == 200);
}

// No handle records here (§8.7: the store holds blocks and nothing else).
check("a handle path is no path", (await send("PUT", `h/${freshPath().path.slice(2)}`, block())).status == 400);

// From another origin.
{
  const { path } = freshPath();
  let r = await fetch(API + "pow", { headers: { Origin: APP } });
  check("a GET from the vault's origin is allowed it, with no credentials", r.status == 200 && head(r, "access-control-allow-origin") == APP && head(r, "access-control-allow-credentials") != "true", `${head(r, "access-control-allow-origin")}; credentials ${head(r, "access-control-allow-credentials")}`);
  r = await fetch(API + "pow", { headers: { Origin: "https://evil.example" } });
  check("a GET from another origin is answered, without the header", r.status == 200 && head(r, "access-control-allow-origin") == null, `${head(r, "access-control-allow-origin")}`);
  const pre = (origin, method, asks) => fetch(API + path, { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": method, ...(asks ? { "Access-Control-Request-Headers": asks } : {}) } });
  r = await pre(APP, "PUT", "osid-pow");
  check("a PUT's preflight from the vault allows osid-pow", r.status < 300 && head(r, "access-control-allow-origin") == APP && /osid-pow/i.test(head(r, "access-control-allow-headers") ?? ""), `${r.status}; ${head(r, "access-control-allow-headers")}`);
  r = await pre(APP, "DELETE", "osid-pow");
  check("and a DELETE's", r.status < 300 && /DELETE/.test(head(r, "access-control-allow-methods") ?? ""), `${r.status}; ${head(r, "access-control-allow-methods")}`);
  r = await pre("https://evil.example", "PUT", "osid-pow");
  check("a preflight from another origin is not allowed", head(r, "access-control-allow-origin") == null, `${r.status}; ${head(r, "access-control-allow-origin")}`);
  r = await send("PUT", path, block(), { headers: { Origin: APP } });
  check("a PUT from the vault carries the header", r.status == 201 && head(r, "access-control-allow-origin") == APP);
  r = await send("PUT", path, block(), { headers: { Origin: APP } });
  check("so does a refusal", r.status == 409 && head(r, "access-control-allow-origin") == APP);
  r = await fetch(API + "b/short", { headers: { Origin: APP } });
  check("and a 400", r.status == 400 && head(r, "access-control-allow-origin") == APP);
  check("no cookie is ever set", head(r, "set-cookie") == null);
}

// What is not asked for rightly.
{
  check("a path too short", (await fetch(API + "b/short")).status == 400);
  check("a kind there is not", (await fetch(API + "x/aaaaaaaaaaaaaaaaaaaaaaaaaa")).status == 400);
  check("a PUT at such a path", (await send("PUT", "x/aaaaaaaaaaaaaaaaaaaaaaaaaa", block())).status == 400);
  check("5000 bytes", (await send("PUT", freshPath().path, randomBytes(5000))).status == 413);
  const r = await fetch(API + freshPath().path, { method: "POST", body: "x" });
  check("a POST is no method here", r.status == 404 || r.status == 405, `${r.status}`);
}

process.exit(failed ? 1 : 0);
