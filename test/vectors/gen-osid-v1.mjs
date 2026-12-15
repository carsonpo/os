// Generates test/vectors/osid-v1.json: known answers for every construction in docs/PROTOCOL.md
// (osid/v1: §2 to §4 and §8; os/v1: §5 to §7), so packages/crypto (and any other implementation)
// can be checked against code it shares nothing with. Written from the protocol's text, in plain
// JavaScript on WebCrypto, with RSPM's Argon2id and ML-KEM (~/rspm/core, or RSPM_CORE) as the
// only primitives not in WebCrypto. It does not use Mote, and nothing here is ported from it.
//
// Inputs come from a fixed seed, so running it again gives the same bytes. While no real account
// exists (PROTOCOL §1.2) the protocol may change and this file is run again; after that the
// output is frozen.
//
// Usage: node test/vectors/gen-osid-v1.mjs            (writes test/vectors/osid-v1.json)
//        node test/vectors/gen-osid-v1.mjs --check    (fails if the file on disk differs)

import { readFileSync, writeFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { createPrivateKey, createPublicKey, sign as edSign, diffieHellman, webcrypto } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const core = process.env.RSPM_CORE ?? join(homedir(), "rspm", "core");
const { argon2id } = await import(pathToFileURL(join(core, "argon2.js")).href);
const mlkem = await import(pathToFileURL(join(core, "mlkem.js")).href);

const subtle = webcrypto.subtle;
const enc = new TextEncoder();
const u8 = (x) => (typeof x === "string" ? enc.encode(x) : x);
const cat = (...parts) => {
  const all = parts.map(u8);
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) { out.set(p, at); at += p.length; }
  return out;
};
const hex = (b) => Buffer.from(b).toString("hex");
const b64u = (b) => Buffer.from(b).toString("base64url");
const b32 = (b) => {
  const abc = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0, value = 0, out = "";
  for (const x of b) {
    value = (value << 8) | x; bits += 8;
    while (bits >= 5) { out += abc[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += abc[(value << (5 - bits)) & 31];
  return out;
};
const u16be = (n) => new Uint8Array([(n >>> 8) & 255, n & 255]);
const u32be = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b; };
const u64be = (n) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n)); return b; };

const H = async (...parts) => new Uint8Array(await subtle.digest("SHA-256", cat(...parts)));
const hmac = async (key, ...parts) => {
  const k = await subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await subtle.sign("HMAC", k, cat(...parts)));
};
const hkdf = async (ikm, salt, info, len = 32) => {
  const k = await subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: u8(salt), info: u8(info) }, k, len * 8));
};
const gcm = async (key, nonce, plain, aad) => {
  const k = await subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
  return new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: u8(aad) }, k, u8(plain)));
};

// Curves from a 32-byte seed (RFC 7748, RFC 8032), through PKCS #8.
const pkcs8 = (oid, seed) => Buffer.concat([Buffer.from(`302e020100300506032b65${oid}04220420`, "hex"), Buffer.from(seed)]);
const edPair = (seed) => {
  const priv = createPrivateKey({ key: pkcs8("70", seed), format: "der", type: "pkcs8" });
  const pub = createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(-32);
  return { priv, pub: new Uint8Array(pub) };
};
const edSignWith = (seed, msg) => new Uint8Array(edSign(null, Buffer.from(msg), edPair(seed).priv));
const xPair = (seed) => {
  const priv = createPrivateKey({ key: pkcs8("6e", seed), format: "der", type: "pkcs8" });
  const pub = createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(-32);
  return { priv, pub: new Uint8Array(pub) };
};
const xShared = (seed, pub) => new Uint8Array(diffieHellman({
  privateKey: xPair(seed).priv,
  publicKey: createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b656e032100", "hex"), Buffer.from(pub)]), format: "der", type: "spki" }),
}));

// Deterministic bytes: SHA-256 of a counter, end to end.
let counter = 0;
const det = async (n) => {
  const out = [];
  while (out.length < n) out.push(...(await H("os/v1/vectors", u32be(counter++))));
  return new Uint8Array(out.slice(0, n));
};

// ── The protocol, written out ─────────────────────────────────────────────────────────────

const here = dirname(fileURLToPath(import.meta.url));
const words = readFileSync(join(here, "bip39-english.txt"), "utf8").trim().split("\n");
if (words.length != 2048 || hex(await H(readFileSync(join(here, "bip39-english.txt")))) != "2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda") throw new Error("bip39-english.txt is not BIP39's list");

// §2.2
const phraseOf = async (k) => {
  let bits = [...k].map((b) => b.toString(2).padStart(8, "0")).join("");
  bits += (await H(k))[0].toString(2).padStart(8, "0").slice(0, 4);
  const out = [];
  for (let i = 0; i < 12; i++) out.push(words[parseInt(bits.slice(i * 11, i * 11 + 11), 2)]);
  return out.join(" ");
};

const normUser = (u) => u8(u.trim().normalize("NFKC").toLowerCase());
const normPassword = (p) => u8(p.normalize("NFC"));
// §2.3
const salt = async (u) => (await H("osid/v1/salt", normUser(u))).slice(0, 16);
const subkeys = async (pwKey, k) => {
  const ikm = cat(pwKey, k);
  const loc = await hkdf(ikm, "osid/v1", "loc");
  const authSeed = await hkdf(ikm, "osid/v1", "auth");
  const kek = await hkdf(ikm, "osid/v1", "kek");
  const loginId = b32((await H("osid/v1/login", await hmac(loc, "account"))).slice(0, 16));
  return { loc, authSeed, authPk: edPair(authSeed).pub, kek, loginId };
};
// §2.4
const slotInner = async (prf, account, cred, mk, nIn) => cat(nIn, await gcm(await hkdf(prf, "osid/v1", "slot-inner"), nIn, mk, cat("osid/v1/slot-inner", account, cred)));
const slotOuter = async (kek, account, cred, inner, nOut) => gcm(await hkdf(kek, "osid/v1", "slot-outer"), nOut, inner, cat("osid/v1/slot-outer", account, cred));

// §5
const pad = (plain) => {
  const need = plain.length + 4;
  let size = 256;
  while (size < need && size < 65536) size *= 2;
  if (need > 65536) size = Math.ceil(need / 65536) * 65536;
  const out = new Uint8Array(size);
  out.set(u32be(plain.length), 0);
  out.set(plain, 4);
  return out;
};
const aadOf = (kind, id) => cat("os/v1/", kind, new Uint8Array([0]), id);
const sealSmall = async (key, kind, id, nonce, plain) => {
  const padded = pad(plain);
  if (padded.length > 65536) throw new Error("too large for a small object");
  return cat(new Uint8Array([1]), nonce, await gcm(key, nonce, padded, aadOf(kind, id)));
};
const sealLarge = async (key, kind, id, nonces, plain, header = null) => {
  const padded = pad(plain);
  const parts = [new Uint8Array([2, header ? 1 : 0])];
  if (header) parts.push(header);
  const count = Math.ceil(padded.length / 65536);
  for (let i = 0; i < count; i++) {
    const seg = padded.subarray(i * 65536, (i + 1) * 65536);
    const aad = cat(aadOf(kind, id), u32be(i), new Uint8Array([i == count - 1 ? 1 : 0]));
    parts.push(nonces[i], await gcm(key, nonces[i], seg, aad));
  }
  return cat(...parts);
};
const hybridSecret = async (ssX, ssK, ephPk, ctK, xPk, ek) =>
  hkdf(cat(ssX, ssK), "os/v1/hybrid", cat(ephPk, await H(ctK), xPk, await H(ek)));
// §4.3
const deviceLock = async (secret, info, label, data, saltHex, nonce) => {
  const key = await hkdf(secret, "osid/v1", info);
  return { nonce: Buffer.from(nonce).toString("base64"), ct: Buffer.from(await gcm(key, nonce, data, `osid/v1/${label}${saltHex}`)).toString("base64") };
};
// §6.1
const signRecord = (seed, type, body) => edSignWith(seed, cat("os/v1/sig/", type, new Uint8Array([0]), body));
const whole = (body, sig) => ({ body: b64u(body), sig: b64u(sig) });
// §8
const locate = async (key, label) => {
  const t = await hmac(key, label);
  return { token: t, locator: (await H("osid/v1/locator", t)).slice(0, 16) };
};
const sealBlock = async (key, locator, type, payload, nonce) => {
  if (payload.length > 4064) throw new Error("a block's payload is at most 4064 bytes");
  const plain = new Uint8Array(4067);
  plain[0] = type;
  plain.set(u16be(payload.length), 1);
  plain.set(payload, 3);
  return cat(new Uint8Array([1]), nonce, await gcm(key, nonce, plain, cat("osid/v1/block", locator)));
};

// ── The vectors ───────────────────────────────────────────────────────────────────────────

const v = { note: "Generated by test/vectors/gen-osid-v1.mjs from docs/PROTOCOL.md. Byte strings are hex unless the field name says otherwise.", version: "osid/v1 and os/v1" };

// §2.2: BIP39's own vectors for 16 bytes, then made-up keys.
v.phrase = [];
for (const k of ["00000000000000000000000000000000", "7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f", "80808080808080808080808080808080", "ffffffffffffffffffffffffffffffff"]) v.phrase.push({ key: k, words: await phraseOf(Buffer.from(k, "hex")) });
for (let i = 0; i < 4; i++) { const k = await det(16); v.phrase.push({ key: hex(k), words: await phraseOf(k) }); }
if (v.phrase[1].words != "legal winner thank year wave sausage worth useful legal winner thank yellow") throw new Error("the phrase does not match BIP39's vector");

v.salt = [];
for (const u of ["ada@os.email", "  Ada@OS.Email ", "ａｄａ＠ｏｓ．ｅｍａｉｌ", "Ünïcødé@acme.example", "a.b+c@acme.example"]) v.salt.push({ address: u, salt: hex(await salt(u)) });

v.subkeys = [];
for (let i = 0; i < 3; i++) {
  const pwKey = await det(32), k = await det(16);
  const s = await subkeys(pwKey, k);
  v.subkeys.push({ argon2_output: hex(pwKey), phrase_key: hex(k), loc_key: hex(s.loc), auth_seed: hex(s.authSeed), auth_pk: hex(s.authPk), kek: hex(s.kek), login_id: s.loginId });
}

{
  const k = await det(16);
  const address = "ada@os.email", password = "correct horse battery staple";
  const pwKey = await argon2id(normPassword(password), await salt(address), { m: 65536, t: 3, p: 1, len: 32 });
  const s = await subkeys(pwKey, k);
  v.derive = { address, password, phrase_key: hex(k), phrase: await phraseOf(k), argon2: { m: 65536, t: 3, p: 1, len: 32 }, argon2_output: hex(pwKey), loc_key: hex(s.loc), auth_seed: hex(s.authSeed), auth_pk: hex(s.authPk), kek: hex(s.kek), login_id: s.loginId };
}

// §2.4: a slot, and the same slot after a password change (the inner layer as it was).
v.slot = [];
for (const credLen of [16, 64]) {
  const kek = await det(32), prf = await det(32), account = await det(16), cred = await det(credLen), mk = await det(32), nIn = await det(12), nOut = await det(12);
  const inner = await slotInner(prf, account, cred, mk, nIn);
  const ct = await slotOuter(kek, account, cred, inner, nOut);
  const kek2 = await det(32), nOut2 = await det(12);
  v.slot.push({
    kek: hex(kek), prf_first: hex(prf), account_id: hex(account), credential_id: hex(cred), mk: hex(mk), n_in: hex(nIn), n_out: hex(nOut),
    k_in: hex(await hkdf(prf, "osid/v1", "slot-inner")), k_out: hex(await hkdf(kek, "osid/v1", "slot-outer")),
    inner: hex(inner), ct: hex(ct),
    rewrap: { kek: hex(kek2), n_out: hex(nOut2), ct: hex(await slotOuter(kek2, account, cred, inner, nOut2)) },
  });
}

// §4.1, §7.1, §7.2
{
  const mk = await det(32), journal = await det(16), device = await det(16), account = await det(16);
  const apps = {};
  for (const app of ["id", "mail", "vault", "chat", "code", "messenger", "docs", "photos"]) apps[app] = hex(await hkdf(mk, "osid/v1", `app/${app}`));
  const ak = Buffer.from(apps.chat, "hex");
  const chatJournal = (await H("os/v1/journal", "chat", new Uint8Array([0]), account, new Uint8Array([0]), "chat")).slice(0, 16);
  v.app_keys = {
    mk: hex(mk), apps, journal_id: hex(journal), device_id: hex(device), account_id: hex(account),
    chat_journal_key: hex(await hkdf(ak, "os/v1", cat("journal/", journal))),
    chat_cache_key: hex(await hkdf(ak, "os/v1", cat("cache/", device))),
    mail_cache_key: hex(await hkdf(Buffer.from(apps.mail, "hex"), "os/v1", cat("cache/", device))),
    mail_notify_key: hex(await hkdf(Buffer.from(apps.mail, "hex"), "os/v1", cat("notify/", device))),
    named_journal: { app: "chat", name: "chat", journal_id: hex(chatJournal) },
  };
}

v.entry_id = [];
{
  const journal = await det(16);
  for (const n of [1, 2, 500, 2 ** 40]) v.entry_id.push({ journal_id: hex(journal), n, id: hex((await H("os/v1/entry", journal, u64be(n))).slice(0, 16)) });
}

v.padding = [];
for (const len of [0, 1, 252, 253, 508, 65532, 65533, 131068, 131069]) v.padding.push({ length: len, padded: pad(new Uint8Array(len)).length });

v.small = [];
for (const [kind, len] of [["env", 0], ["env", 37], ["j", 252], ["kr", 253], ["msg", 5000]]) {
  const key = await det(32), id = await det(16), nonce = await det(12), plain = await det(len);
  v.small.push({ kind, key: hex(key), id: hex(id), nonce: hex(nonce), plaintext: hex(plain), stored: hex(await sealSmall(key, kind, id, nonce, plain)) });
}

{
  const key = await det(32), id = await det(16), nonces = [await det(12), await det(12)], plain = await det(70000);
  const stored = await sealLarge(key, "att", id, nonces, plain);
  v.large = { kind: "att", key: hex(key), id: hex(id), nonces: nonces.map(hex), plaintext_sha256: hex(await H(plain)), length: stored.length, sha256: hex(await H(stored)), head: hex(stored.subarray(0, 100)) };
  v.large_plaintext_hex = hex(plain);
}

{
  const xSeed = await det(32), kemSeed = await det(64), ephSeed = await det(32), m = await det(32);
  const x = xPair(xSeed), kem = mlkem.keygen(kemSeed), eph = xPair(ephSeed);
  const ssX = xShared(ephSeed, x.pub);
  const { ct, ss } = mlkem.encaps(kem.ek, m);
  const s = await hybridSecret(ssX, ss, eph.pub, ct, x.pub, kem.ek);
  const kind = "env", id = await det(16), nonce = await det(12);
  const plain = enc.encode(JSON.stringify({ v: 1, subject: "Hello", from: { name: "Noor", addr: "noor@kestrel.example" } }));
  const objectKey = await hkdf(s, "os/v1", kind);
  v.sealed_to = {
    recipient_x_seed: hex(xSeed), recipient_x_pk: hex(x.pub), recipient_mlkem_seed: hex(kemSeed),
    eph_seed: hex(ephSeed), mlkem_m: hex(m), ss_x: hex(ssX), ct_k: hex(ct), ss_k: hex(ss), secret: hex(s),
    kind, id: hex(id), object_key: hex(objectKey), nonce: hex(nonce), plaintext: hex(plain),
    stored: hex(await sealLarge(objectKey, kind, id, [nonce], plain, cat(eph.pub, ct))),
  };
}

{
  const xSeed = await det(32), kemSeed = await det(64), ephSeed = await det(32), m = await det(32);
  const x = xPair(xSeed), kem = mlkem.keygen(kemSeed), eph = xPair(ephSeed);
  const { ct, ss } = mlkem.encaps(kem.ek, m);
  const s = await hybridSecret(xShared(ephSeed, x.pub), ss, eph.pub, ct, x.pub, kem.ek);
  const kind = "msg", id = await det(16), nonces = [await det(12), await det(12)], plain = await det(70000);
  const objectKey = await hkdf(s, "os/v1", kind);
  const stored = await sealLarge(objectKey, kind, id, nonces, plain, cat(eph.pub, ct));
  v.sealed_large = { recipient_x_seed: hex(xSeed), recipient_mlkem_seed: hex(kemSeed), kind, id: hex(id), object_key: hex(objectKey), plaintext_sha256: hex(await H(plain)), length: stored.length, sha256: hex(await H(stored)) };
  v.sealed_large_hex = hex(stored);
}

// §7.1 and §7.2: a mailbox's journal (its key from MBK), three entries and one checkpoint part.
{
  const mailbox = await det(16), mbk = await det(32);
  const journal = (await H("os/v1/mailbox", mailbox)).slice(0, 16);
  const jkey = await hkdf(mbk, "os/v1", cat("journal/", journal));
  const entryId = async (n) => (await H("os/v1/entry", journal, u64be(n))).slice(0, 16);
  const device = b32(await det(16));
  const opsList = [
    [{ op: "folder.add", id: "inbox", name: "Inbox" }],
    [{ op: "msg.add", id: b32(await det(16)), key: b64u(await det(32)), folder: "inbox", env: { subject: "Hello", from: { addr: "noor@kestrel.example" } } }],
    [{ op: "msg.flags", id: "x", read: true }, { op: "msg.move", id: "x", folder: "archive" }],
  ];
  const entries = [];
  let prev = null;
  for (let i = 0; i < opsList.length; i++) {
    const n = i + 1, nonce = await det(12), at = 1790000000000 + n * 1000;
    const value = { v: 1, n, prev: prev ? b64u(await H(prev)) : "", at, device, ops: opsList[i] };
    const stored = await sealSmall(jkey, "j", await entryId(n), nonce, enc.encode(JSON.stringify(value)));
    entries.push({ n, nonce: hex(nonce), at, ops: opsList[i], stored: hex(stored) });
    prev = stored;
  }
  const upTo = 3, part = "2026-11";
  const ckptId = (await H("os/v1/ckpt", journal, u64be(upTo), part)).slice(0, 16);
  const state = { folders: { inbox: "Inbox" }, msgs: 1 };
  const ckpt = await sealLarge(jkey, "ckpt", ckptId, [await det(12)], enc.encode(JSON.stringify(state)));
  v.journal = { mailbox_id: hex(mailbox), mbk: hex(mbk), journal_id: hex(journal), journal_key: hex(jkey), device, entries,
    checkpoint: { up_to: upTo, part, id: b32(ckptId), nonce: hex(ckpt.subarray(2, 14)), state, stored: hex(ckpt), hash: b64u(await H(ckpt)) } };
}

{
  const seed = await det(32), c = await det(32), authData = await det(37), clientData = enc.encode('{"type":"webauthn.get","challenge":"x","origin":"https://id.os.software"}');
  const msg = cat("osid/v1/login", c, await H(authData, await H(clientData)));
  v.login_transcript = { auth_seed: hex(seed), auth_pk: hex(edPair(seed).pub), challenge: hex(c), authenticator_data: hex(authData), client_data_json: hex(clientData), message: hex(msg), signature: hex(edSignWith(seed, msg)) };
}

{
  const seed = await det(32), c = await det(32);
  const msg = cat("osid/v1/app-login", "mail", new Uint8Array([0]), c);
  v.app_login = { app: "mail", signing_seed: hex(seed), signing_pk: hex(edPair(seed).pub), challenge: hex(c), message: hex(msg), signature: hex(edSignWith(seed, msg)) };
}

// §6.3: over the identity key and the personal mailbox's keys.
{
  const idSeed = await det(32), xSeed = await det(32), kemSeed = await det(64);
  const idPk = edPair(idSeed).pub, xPk = xPair(xSeed).pub, ek = mlkem.keygen(kemSeed).ek;
  const fp = (await H("os/v1/fp", idPk, xPk, ek)).slice(0, 20);
  const groups = [];
  for (let i = 0; i < 20; i += 2) groups.push(String((fp[i] << 8) | fp[i + 1]).padStart(5, "0"));
  v.fingerprint = { identity_pk: hex(idPk), mailbox_x_seed: hex(xSeed), mailbox_x_pk: hex(xPk), mailbox_mlkem_seed: hex(kemSeed), bytes: hex(fp), shown: groups.join(" ") };
}

// §6.1: a personal handle with its appkeys and its mailbox, every layer signed.
{
  const opSeed = await det(32), idSeed = await det(32);
  const account = b32(await det(16)), addr = "ada@os.email", at = 1790000000000;
  const idPk = edPair(idSeed).pub;
  const apps = {};
  const appkeys = [];
  for (const app of ["mail", "messenger", "vault", "code"]) {
    const x = xPair(await det(32)).pub, ek = mlkem.keygen(await det(64)).ek, sign = edPair(await det(32)).pub;
    const body = enc.encode(JSON.stringify({ v: 1, account, app, x: b64u(x), ek: b64u(ek), sign: b64u(sign), at }));
    const sig = signRecord(idSeed, "appkeys", body);
    apps[app] = whole(body, sig);
    appkeys.push({ app, body: hex(body), sig: hex(sig) });
  }
  const mbId = b32(await det(16)), mbX = xPair(await det(32)).pub, mbEk = mlkem.keygen(await det(64)).ek, mbSign = edPair(await det(32)).pub;
  const mbBody = enc.encode(JSON.stringify({ v: 1, id: mbId, addr, kind: "personal", x: b64u(mbX), ek: b64u(mbEk), sign: b64u(mbSign), at }));
  const mbSig = signRecord(idSeed, "mailbox", mbBody);
  const hBody = enc.encode(JSON.stringify({ v: 2, addr, account, identity: b64u(idPk), apps, mailbox: whole(mbBody, mbSig), noDevices: false, at }));
  const hSig = signRecord(opSeed, "handle", hBody);
  v.handle = { operator_seed: hex(opSeed), operator_pk: hex(edPair(opSeed).pub), identity_seed: hex(idSeed), identity_pk: hex(idPk), appkeys,
    mailbox: { body: hex(mbBody), sig: hex(mbSig) }, body: hex(hBody), sig: hex(hSig), message: hex(cat("os/v1/sig/", "handle", new Uint8Array([0]), hBody)) };
}

// §6.1: a `send` record.
{
  const seed = await det(32);
  const body = enc.encode(JSON.stringify({ v: 1, account: b32(await det(16)), mailbox: b32(await det(16)), object: b32(await det(16)), rcpt: ["noor@kestrel.example"], at: 1790000000000 }));
  v.send_record = { signing_seed: hex(seed), signing_pk: hex(edPair(seed).pub), body: hex(body), sig: hex(signRecord(seed, "send", body)) };
}

v.paths = { handles: [], domains: [] };
for (const a of ["ada@os.email", " Ada@OS.Email", "noor@kestrel.example"]) v.paths.handles.push({ address: a, path: "h/" + b32((await H("os/v1/handle", normUser(a))).slice(0, 16)) });
for (const [d, n] of [["acme.example", 0], ["ACME.example", 7], ["xn--bcher-kva.example", 1]]) v.paths.domains.push({ domain: d, n, path: `d/${b32((await H("os/v1/domain", d.trim().toLowerCase())).slice(0, 16))}/${n}` });
{
  const body = enc.encode('{"v":1,"domain":"acme.example","n":0,"keys":["11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo"],"srv":"os.software","prev":"","at":1790000000000}');
  v.paths.domain_fp = { body: hex(body), fp: b32((await H("os/v1/domain-fp", body)).slice(0, 20)) };
}

v.fake_answer = [];
{
  const secret = await det(32);
  for (let i = 0; i < 6; i++) {
    const loginId = b32(await det(16));
    const f = await hkdf(secret, "osid/v1", cat("fake/", loginId), 194);
    const count = (f[192] & 1) + 1;
    const creds = [];
    for (let c = 0; c < count; c++) {
      const len = [16, 20, 32, 64][(f[193] >> (2 * c)) & 3];
      creds.push({ id: hex(f.subarray(96 * c, 96 * c + len)), salt: hex(f.subarray(96 * c + 64, 96 * c + 96)) });
    }
    v.fake_answer.push({ fake_secret: hex(secret), login_id: loginId, creds });
  }
}

{
  const devSalt = await det(32), prf = await det(32), dk = await det(32), kek = await det(32), k = await det(16), loc = await det(32), authSeed = await det(32);
  const saltHex = hex(devSalt);
  v.device_record = {
    dev_salt: hex(devSalt), prf_second: hex(prf), dk: hex(dk), kek: hex(kek), phrase_key: hex(k), loc_key: hex(loc), auth_seed: hex(authSeed),
    wrap: await deviceLock(prf, "device-wrap", "device-key", dk, saltHex, await det(12)),
    escrow: await deviceLock(kek, "device-escrow", "device-escrow", dk, saltHex, await det(12)),
    sealed: await deviceLock(dk, "device-secrets", "device-secrets", cat(k, loc, authSeed, kek), saltHex, await det(12)),
  };
}

// §4.2: a kept session's ciphertext, for a given key (a page's key is a handle; its bytes are
// given here only to make the vector).
{
  const key = await det(32), nonce = await det(12), account = b32(await det(16));
  const secrets = enc.encode(JSON.stringify({ ak: b64u(await det(32)), address: "ada@os.email" }));
  v.kept = { app: "mail", account, key: hex(key), nonce: hex(nonce), secrets: hex(secrets), aad: hex(cat("osid/v1/kept/", "mail", new Uint8Array([0]), account)), ct: hex(await gcm(key, nonce, secrets, cat("osid/v1/kept/", "mail", new Uint8Array([0]), account))) };
}

{
  const aSeed = await det(32), eSeed = await det(32), ak = await det(32), token = await det(32), nonce = await det(12);
  const app = "mail", origin = "https://mail.os.software", state = "x7k2q9";
  const a = xPair(aSeed), e = xPair(eSeed);
  const key = await hkdf(xShared(eSeed, a.pub), "osid/v1", cat("grant/", app, new Uint8Array([0]), a.pub, e.pub));
  const ct = await gcm(key, nonce, cat(ak, token), cat("osid/v1/grant", origin, new Uint8Array([0]), state));
  v.grant = {
    app, origin, state, app_x_seed: hex(aSeed), app_x_pk: hex(a.pub), id_x_seed: hex(eSeed), id_x_pk: hex(e.pub), ak_app: hex(ak), token: hex(token), nonce: hex(nonce), grant_key: hex(key),
    request: `https://id.os.software/#grant1.${app}.${b32(a.pub)}.${state}`,
    answer: `${origin}/#take1.${state}.${b64u(cat(e.pub, nonce, ct))}`,
  };
}

// §8: the vault's keys, two labels located, a head block and a data block, a share, a backup and
// a proof of work's digest.
{
  const akVault = await det(32);
  const vk = await hkdf(akVault, "osid/v1", "vault/personal");
  const loc = await hkdf(vk, "osid/v1", "vault/loc"), encKey = await hkdf(vk, "osid/v1", "vault/enc");
  const w = await det(16);
  const labelHead = cat("head", u64be(1)), labelData = cat("data", u64be(1), w, u32be(0));
  const head = await locate(loc, labelHead), data = await locate(loc, labelData);
  const doc = { v: 1, items: [{ id: b32(await det(16)), type: "login", name: "Example", updated: 1790000000, url: "https://example.com", username: "ada", password: "hunter2", notes: "" }], tombstones: {}, shares: [] };
  const raw = deflateRawSync(enc.encode(JSON.stringify(doc)));
  const headPayload = enc.encode(JSON.stringify({ v: 1, gen: 1, w: b32(w), n: 8, len: raw.length, ts: 1790000000 }));
  const n1 = await det(12), n2 = await det(12);
  v.vault = {
    ak_vault: hex(akVault), vk: hex(vk), v_loc: hex(loc), v_enc: hex(encKey), w: hex(w),
    head: { label: hex(labelHead), token: hex(head.token), locator: b32(head.locator), path: `b/${b32(head.locator)}`, payload: hex(headPayload), nonce: hex(n1), block_sha256: hex(await H(await sealBlock(encKey, head.locator, 0x01, headPayload, n1))), block_head: hex((await sealBlock(encKey, head.locator, 0x01, headPayload, n1)).subarray(0, 64)) },
    data0: { label: hex(labelData), token: hex(data.token), locator: b32(data.locator), payload: hex(raw), nonce: hex(n2), block_sha256: hex(await H(await sealBlock(encKey, data.locator, 0x02, raw, n2))) },
    document: doc,
  };
  v.vault_head_block_hex = hex(await sealBlock(encKey, head.locator, 0x01, headPayload, n1));
  const s = await det(32), hour = 497222;
  const shLoc = await hkdf(s, "osid/v1", "share/loc"), shEnc = await hkdf(s, "osid/v1", "share/enc");
  const sh0 = await locate(shLoc, cat("share", u32be(0)));
  v.share = { s: hex(s), hour, share_loc: hex(shLoc), share_enc: hex(shEnc), locator0: b32(sh0.locator), path0: `e/${hour}/${b32(sh0.locator)}`, link: `https://vault.os.software/#l1.${hour}.${b32(s)}` };
  const bNonce = await det(12), backupKey = await hkdf(encKey, "osid/v1", "backup");
  v.backup = { v_enc: hex(encKey), backup_key: hex(backupKey), nonce: hex(bNonce), ct_b64: Buffer.from(await gcm(backupKey, bNonce, enc.encode(JSON.stringify(doc)), "osid/v1/backup")).toString("base64") };
  const body = await det(4096), nonce = await det(16), ts = 1790000000, method = "PUT", path = `b/${b32(head.locator)}`;
  v.pow = { ts, method, path, body_sha256: hex(await H(body)), nonce_b32: b32(nonce), header: `${ts}.${b32(nonce)}`, digest: hex(await H("osid/v1/pow", `${ts}`, " ", method, " ", path, await H(body), nonce)) };
  v.locator_of_token = { token: hex(head.token), locator: b32((await H("osid/v1/locator", head.token)).slice(0, 16)) };
}

// §7.6 Conversations: the epoch's journal id, and the two signed messages (Ed25519 is
// deterministic, so the signatures are vectors too).
{
  const conv = await det(16), epoch = 0, ck = await det(32), seed = await det(32), at = 1790000000123;
  const jid = (await H("os/v1/conversation", conv, u32be(epoch))).slice(0, 16);
  const members = JSON.stringify([{ account: "aaaaaaaaaaaaaaaaaaaaaaaaaa", addr: "ada@os.email" }, { account: "bbbbbbbbbbbbbbbbbbbbbbbbbb", addr: "bo@os.email" }]);
  const keyMsg = cat("os/v1/conversation-key", conv, u32be(epoch), await H(ck), await H(members), "bbbbbbbbbbbbbbbbbbbbbbbbbb", new Uint8Array([0]), u64be(at));
  const id = b32(await det(16)), text = "Lunch on Thursday?";
  const msg = cat("os/v1/message", conv, u32be(epoch), id, new Uint8Array([0]), "aaaaaaaaaaaaaaaaaaaaaaaaaa", new Uint8Array([0]), await H(text), u64be(at));
  v.conversation = {
    conv: hex(conv), epoch, journal_id: hex(jid), ck: hex(ck), journal_key: hex(await hkdf(ck, "os/v1", cat("journal/", jid))),
    sign_seed: hex(seed), sign_pk: hex(edPair(seed).pub), members, to: "bbbbbbbbbbbbbbbbbbbbbbbbbb", at,
    key_message: hex(keyMsg), key_sig: hex(edSignWith(seed, keyMsg)),
    message: { id, from: "aaaaaaaaaaaaaaaaaaaaaaaaaa", text, bytes: hex(msg), sig: hex(edSignWith(seed, msg)) },
  };
}

const out = JSON.stringify(v, null, 1) + "\n";
const file = join(here, "osid-v1.json");
if (process.argv.includes("--check")) {
  const same = readFileSync(file, "utf8") == out;
  console.log(same ? "osid-v1.json is what this script makes" : "osid-v1.json DIFFERS from what this script makes");
  process.exit(same ? 0 : 1);
}
writeFileSync(file, out);
console.log(`wrote ${file} (${out.length} bytes)`);
