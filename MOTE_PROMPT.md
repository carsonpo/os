# Mote: what OS needs from you

You are working in the Mote repository (`~/mote`). This is a request to extend Mote so that a specific product can be written in it with no `extern js` and no `extern script` at all.

## The product, briefly

OS is an end-to-end encrypted workspace: mail (`example@os.email`), direct messages with WebRTC calls, a password manager, and later docs and photos. Each is its own Mote app on a subdomain of `os.software`, installable as a PWA. The server only ever stores ciphertext; keys are derived and used in the browser. The security design is based on RSPM, a password manager whose protocol is at `~/rspm/docs/PROTOCOL.md`.

The full plan is `~/os/PLAN.md`. Read its sections 3 (security design) and 12 (what Mote needs) before starting. Read `~/rspm/docs/PROTOCOL.md` in full before the cryptography and passkey work, because one of the apps must implement it byte for byte.

## What I am asking for

Close the gaps below, in the order of the tiers. Each tier unblocks a phase of the plan, and no phase starts until its tier has landed, so tier 1 matters most.

For each item I give what the product needs and why, what I found in Mote today, a suggested shape, and how I will know it is done. **The shapes are suggestions.** You know Mote's conventions and I only read its docs; where a different shape fits the language better, use it and say what you chose. The needs and the checks are the fixed part.

## What I already know, and how far to trust it

I read `docs/` and the extension READMEs at commit `98f375e`. I did not read the compiler or most of the runtime, so anything below that says "Mote has no X" means "the docs do not describe X". Check each claim against the source before building, and tell me where I was wrong: an item that already exists is good news, and I only need to be pointed at it.

Things I found that already cover what OS needs, so you do not rebuild them: `crypto.hash`, `hmac`, `hkdf`, `pbkdf2`, `argon2id`, `random`, `equal`; `cbor`; `zip.deflate` and `inflate` (raw DEFLATE); `passkey.create` and `passkey.get` with the back end's checks; `tcp.open` with TLS and STARTTLS; `net.lookup` for DNS; `crypto.sign` and `verify` on the back end; the mail extension's SMTP client and message builder; the postgres and s3 extensions; `rtc` calls with screen sharing and TURN; push notifications; `iframe` with `sandbox` and `srcdoc`; `fs` over the private file system; `fs.pickFolder` and `{read: false}`; the `search` battery; `scan` and the totp extension's QR writer; `job fn`, `server at`, `limit`, `rule`.

## Constraints

- Follow the repository's own rules: no crates, batteries built with `rustc` alone, the runtime in Mote's dialect, every doc example passing `docs/check.sh`.
- Every call added works the same in a page, in a worker (`off fn`) and in a `server fn` unless there is a reason it cannot, and the docs say which.
- Cryptographic code is tested against the official vectors of its standard, and where RSPM has vectors, against those too (`~/rspm/test/vectors/`: `rspm.json`, `argon2id.json`, `mlkem768.json`, `mlkem768-acvp.json`, `sha3.json`, `blake2b.json`).
- Secret material must not reach logs, `persist` state, or failure messages. If Mote's `secret()` handling can extend to values derived in the page, tell me how; if it cannot, say so.
- Do not describe anything as built until it is in the tree and tested. If an item turns out to be much larger than it looks, stop and report what you found before spending the time.

---

## Tier 1: the vault and accounts

These unblock the RSPM vault and the account system. Nothing else can start without them.

### 1.1 Cryptography in the page and the back end

**Need.** The browser derives every key and does every encryption. RSPM v1 needs AES-256-GCM with a caller-chosen nonce and AAD, X25519, ML-KEM-768, and a fast SHA-256 search for proof-of-work. The account system also needs Ed25519 from a 32-byte seed.

**Today.** `crypto.seal`, `open`, `sign`, `verify` and `keyPair` are refused in a page (`H092`). `crypto.seal` has its own format (a form byte, HKDF of the key), so it cannot produce RSPM's blocks. There is no X25519 or ML-KEM anywhere. `crypto.argon2id` returns hex and is the one call that does not work in a `server fn`. `crypto.random` returns hex.

**Suggested shape.**

```text
crypto.aes.seal(key, nonce, data, {aad})?      bytes: ciphertext ‖ 16-byte tag; key 32 bytes, nonce 12
crypto.aes.open(key, nonce, sealed, {aad})?    bytes; fails "invalid" on any changed bit
crypto.x25519.keyPair(seed?)?                  {private, public}: 32 raw bytes each
crypto.x25519.shared(private, public)?         32 bytes; refuses an all-zero result
crypto.ed25519.keyPair(seed)?                  from a 32-byte seed, deterministic
crypto.ed25519.sign(private, data)?  ·  crypto.ed25519.verify(public, data, signature)?
crypto.mlkem768.keyPair(seed?)?                seed: d ‖ z, 64 bytes (FIPS 203); {decaps, encaps}
crypto.mlkem768.encaps(encapsKey)?             {ciphertext, shared}
crypto.mlkem768.decaps(decapsKey, ciphertext)? shared
crypto.randomBytes(n)                          bytes, not hex
crypto.argon2id(…, {bytes: true})              and the same call in a server fn
crypto.pow(prefix, suffixLength, zeroBits)?    the nonce RSPM §9.2 asks for, searched in a worker
```

- ML-KEM-768 is a new battery. `~/rspm/core/mlkem.js` and `sha3.js` are a tested reference to port from.
- RSPM passes the X25519 public keys, the ML-KEM ciphertext's hash and the encapsulation key's hash as HKDF `info`; check `crypto.hkdf` takes `info` as bytes of that length.
- If `wasm fn` is fit to write the proof-of-work loop in, that is as good as `crypto.pow`. Either way, 2¹⁸ hashes must take well under a second.
- A page's keys are raw bytes in this shape. If you can offer handles that cannot be read back out (WebCrypto's non-extractable keys) without making the API awkward, I would use them for long-lived keys.

**Done when.** Every vector in `~/rspm/test/vectors/` passes in a page, in a worker and in a `server fn`, through tests in Mote's own suite. FIPS 203's and RFC 7748's, 8032's and 9106's published vectors pass. Argon2id at `m = 65536, t = 3, p = 1` matches `argon2id.json`.

### 1.2 The passkey PRF extension

**Need.** A passkey's PRF output (CTAP2 `hmac-secret`) is a key-wrapping secret in both products: RSPM §10.2 for the vault, and PLAN §3.3 for accounts. Without it, neither can be built.

**Today.** `extensions/passkey/README.md` lists PRF and large blobs as left out. `passkey.create` and `passkey.get` return fixed fields and no extension results.

**Suggested shape.**

```text
passkey.create(options)?   options also takes: extensions {prf: {eval: {first}}}, excludeCredentials,
                           userVerification, residentKey, attachment, hints
                           gives also: prf {enabled, first?}, aaguid, attachment
passkey.get(options)?      options also takes: allowCredentials, extensions {prf: {eval: {first}} or
                           {evalByCredential: {id: {first}}}}
                           gives also: prf {first?}
passkey.prfSupported()?    whether this browser can do it at all
```

- **Use with no back end.** The vault registers and asserts passkeys locally and sends nothing anywhere: the challenge is random, nothing is verified, only the PRF output is used. `passkey.create` and `passkey.get` must work in a program that has no `server fn`.
- The PRF output is secret. It is returned as bytes to the page and must not be logged or put in a failure.
- RSPM registers with `userVerification: required`, `residentKey: discouraged`, `attestation: none`, and asserts once with `allowCredentials` set to every registered id.
- For accounts, the back end extension needs to keep at most N passkeys per account (N from the program) and expose the authenticator's AAGUID, so "two distinct authenticators" can be enforced. Attestation checking is wanted later for an organization policy of hardware keys only; say what it would take, do not build it yet.

**Done when.** A test with Chrome's virtual authenticator (with PRF enabled) registers two passkeys, asserts with either, and gets the same PRF output for the same salt each time, in a page with no back end and in one with it. The RSPM device record of §10.2 round-trips in a Mote test.

### 1.3 The address fragment, and leaving for another origin

**Need.** RSPM share links carry their secret in the fragment (`https://rspm.link/#l1.{hour}.{secret}`). The account system hands each app its key through a fragment too (PLAN §3.5): a page navigates to another origin with data in the fragment, and the receiving page reads it and removes it from the address and the history at once.

**Today.** With in-page routes the fragment is the route. With `routes=paths` the docs mention only `href="#id"`. I found no way to read or clear it.

**Suggested shape.** `route.fragment` (reactive text, without the `#`), `route.setFragment("")` replacing the history entry, and confirmation that `go("https://id.os.software/#…")` leaves the page with the fragment intact.

**Done when.** A two-origin test passes a value from one Mote page to another through the fragment, and the receiving page's address bar and history no longer hold it.

### 1.4 Routes: HEAD, and calls from another origin

**Need.** RSPM's store is read with `GET` and `HEAD`; clients probe which heads exist with `HEAD` and a random query string, and those answers must never be cached. The store is also called from other origins (the reference RSPM client, a self-hosted vault page), so it needs exact CORS answers.

**Today.** `server route` takes `GET POST PUT PATCH DELETE OPTIONS`. I do not know whether a `GET` route answers `HEAD`, or whether the origin check on calls can be relaxed for one route.

**Suggested shape.** `server route HEAD`, or `GET` answering `HEAD` with the same status and headers and no body; a route-level `cors=` that writes the preflight answer. A route must be able to set `cache-control: no-store`, and read a 4096-byte body exactly as sent (`req.bytes()` appears to do this).

**Done when.** A Mote back end passes RSPM's worker tests for §9.1: create-once `PUT` (two at once, one wins with `201`, the other gets `409`), `DELETE` by token, `HEAD` existence, the size, path, proof-of-work and validity refusals.

### 1.5 How the app is delivered

**Need.** In an end-to-end encrypted web app, whoever controls the served page can steal everything. RSPM's answer is a deterministic build whose hash users can check. OS needs the same, plus a browser policy that limits what an injected script could do.

**Today.** The back end sends `frame-ancestors 'self'` and `nosniff`. The page is one inline module. A new build is fetched by the service worker in the background and takes over.

**Suggested shape.**

- **Reproducible builds.** The same source and the same compiler give the same bytes in `dist/`, on any machine. Say what currently varies, if anything (timestamps, ordering, the build id).
- **The build's hash**, as a value the page can show (`app.build` or similar) and as a file in `dist/`.
- **A strict policy**, opt-in on `app`: a Content Security Policy with the inline module allowed by its hash, `connect-src` from a list the program gives, `wasm-unsafe-eval` only where a battery needs it, no `unsafe-inline`, no `unsafe-eval`; and `Strict-Transport-Security`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy`, `Permissions-Policy`.
- **Updates that ask.** An app can say that a new build waits until the person agrees (`app … update=ask`), with an event carrying the new build's hash, and a call that switches to it.

**Done when.** Two builds of one program on two machines are identical; a built app runs under the strict policy with no violation reports across the test suite's kit runs; an installed app keeps its build until told otherwise.

### 1.6 Accounts that are not an email and a password

**Need.** OS accounts are identified by a random id and authenticated by the program's own check (a signature and a passkey assertion). They have no email address at creation, and no password that the server ever sees.

**Today.** `auth.create(email)` needs an address; `auth.signInAs(userId)` exists and is what I would call after my own check.

**Suggested shape.** `auth.create()` with no address, or `auth.create({name})`, giving an id; everything else as it is. Confirm that `auth.signInAs`, `auth.sessions`, `auth.signOutAll`, rules reading `me`, and `MOTE_ACCOUNTS` with `MOTE_COOKIE_DOMAIN` all work for such an account, and that the built-in limits on sign-in can be applied to a program's own sign-in fn.

**Done when.** A `mote test` makes an account with no address, signs it in through a program-written check, and reads a model under a `me` rule from a second app that shares the accounts.

---

## Tier 2: mail

### 2.1 Models and the runtime's own stores in Postgres

**Need.** The owner chose Postgres (on PlanetScale) as the system of record, for its backups. Accounts, sessions, models, jobs and the answered-once store should all live there.

**Today.** `extensions/postgres/README.md` has a section, "Mote's own models in Postgres", that lists seven steps and estimates weeks. The extension itself has only been run against a stand-in.

**What I am asking.** That work, in the order the README gives, with one addition at the front: run the existing extension against a real Postgres and against PlanetScale's direct and pooled endpoints, and fix what that finds. A transaction pooler rules out session state, so `LISTEN` and advisory locks need a direct connection.

**Done when.** `MOTE_SQL=postgres://…` runs the model tests, `live` values follow writes made by another process, `atomic` keeps its meaning, migrations run once under a lock, and accounts, sessions and jobs are in Postgres. If the whole is too large for one pass, models first, then jobs, then accounts and sessions; tell me where you stopped.

### 2.2 Accepting connections

**Need.** A mail exchanger listens on port 25.

**Today.** The back end opens connections (`tcp.open`) and serves HTTP. `tcp.listen` is refused by the compiler.

**Suggested shape.**

```text
server listen 25 as smtp limit 20 per minute by ip      + a block, run for each connection `c`
  c.remote {address, port}  ·  the reads and writes of tcp.open's connection
  c.startTls({cert, key})?      the server's side of STARTTLS
```

With certificates read from files and re-read when they change, a cap on connections at once and per address, timeouts on every read, and a clean close at `server stop`. A program with only `server listen` blocks and no page is a valid program.

**Done when.** A Mote program accepts a connection, upgrades it to TLS, and survives a client that sends nothing, sends too much, or disconnects mid-line.

### 2.3 A mail library

**Need.** Receiving, checking, parsing and sending mail, and reading mailbox dumps. Parsing runs on the back end (for inbound mail) and in a page's worker (for import and display), so it must work in both.

**Today.** The mail extension builds messages and sends them by SMTP to a relay, and refuses a server with no STARTTLS.

**What is needed**, as one or more extensions:

| Piece | Notes |
|---|---|
| SMTP server | ESMTP over 2.2: `EHLO`, `STARTTLS`, `SIZE`, `PIPELINING`, `8BITMIME`, `SMTPUTF8`; hooks for each recipient (accept, refuse, defer) and for the finished message; the body handed over as a stream, never held whole. |
| Message parser | RFC 5322 and MIME: headers with RFC 2047 words and RFC 2231 parameters, nested multiparts, base64 and quoted-printable, the common legacy character sets, address lists with groups. Tolerant of the malformed mail that real senders produce. Streams: a 50 MB attachment is not one value in memory. |
| Address handling | Parsing and comparing addresses, internationalized domains (Punycode), and the Public Suffix List for DMARC's organizational domain. |
| Authentication | DKIM verify and sign (`rsa-sha256`, `ed25519-sha256`; relaxed and simple), SPF, DMARC, ARC verify. `net.lookup` already reads the records. |
| Sending to the world | Delivery to a domain's MX hosts in order, opportunistic STARTTLS, MTA-STS, retries on a schedule through `job fn`, bounce messages parsed into a result. |
| Mailbox files | An mbox reader (`mboxo` and `mboxrd` quoting) that takes a stream and gives messages one at a time with their byte offsets. |

**Done when.** The exchanger built on it accepts mail from Gmail, Outlook and Fastmail in a real test and reports correct SPF, DKIM and DMARC results; a message with nested multiparts, a legacy character set and an inline picture parses to the same structure on the back end and in a page; DKIM passes the RFC 6376 examples and verifies at a real receiver; a 5 GB mbox is read start to end in a page's worker within a fixed memory bound.

### 2.4 Showing mail safely

**Need.** HTML mail is hostile input. It must be parsed and cleaned in the browser (the server cannot see it) and shown where it can run nothing and fetch nothing unasked.

**Today.** `iframe sandbox srcdoc` exists and `H232` guards it. There is no HTML parser or sanitizer.

**Suggested shape.** `html.clean(text, {images: "block" | "proxy" | "allow", proxy, cid: {…}})` giving a safe document and a report (remote pictures found, links, whether anything was removed): elements and attributes by allow-list, CSS by allow-list of properties, no scripts, no forms that post, no external fetches except through the rewrite, links opening outside with `noopener`. Plus `html.text(text)` for snippets, search and quoting. Plus a frame that sizes itself to its content without allowing scripts inside it.

**Done when.** A corpus of known sanitizer bypasses (the OWASP and DOMPurify test sets are the obvious sources) produces no script execution and no network request in a browser test, and a sample of real newsletters still looks right.

### 2.5 A rich text editor

**Need.** Writing mail: bold, italic, lists, links, quotes, headings, inline pictures, pasted content cleaned on the way in; output as mail-safe HTML with a plain-text alternative. The same component later carries Docs, so its document should be a value the program holds, not the DOM.

**Today.** `editor` is a code editor. I found no rich text component in the kit.

**Done when.** The kit has a component a mail composer can be built on, with keyboard and screen-reader behaviour tested, that works on iOS and Android keyboards.

### 2.6 Large files in the page

**Need.** Importing a 20 GB mailbox from a Google Takeout archive in a browser, and keeping an encrypted cache and search index in the private file system.

**Today.** `fs.bytes(f)` reads a picked file whole. `csv.open` shows a file can be read a piece at a time, but only for CSV. `zip.unpack` is in memory. In a page, `fs` has `text`, `bytes`, `write`, `del`, `list`; `append`, `info`, `move` and the rest are back end only.

**Suggested shape.**

```text
let r = fs.open(f)?            f: a picked file or a private file's path
  r.size · r.read(n)? · r.readAt(offset, n)? · r.until("\nFrom ")? · r.at · r.close()
zip.entries(f)?                a .zip's entries without reading it; zip.openEntry(f, name)? a reader
zip.gunzipStream(reader)?  ·  tar.entries(reader)?         a .tgz, an entry at a time
fs.append · fs.info · fs.move · fs.exists · fs.entries      in a page too
fs.writer(path)?               w.write(data)? … w.close()?: a file written as it is made
net.send(…, {body: {file, from, length}, progress})         from a page, as the back end already can
screen.awake(on)?              keep the screen on (the Wake Lock API)
```

All usable from a worker.

**Done when.** A browser test reads a multi-gigabyte `.zip` holding an `.mbox`, a message at a time, with the tab's memory staying flat, and resumes from a saved offset after a reload.

### 2.7 Search that grows

**Need.** A mailbox's index in the browser: hundreds of thousands of messages, new ones arriving all day, stored encrypted between sessions.

**Today.** `search.index` builds the whole index from all documents; adding one means building again.

**Suggested shape.** Segments: `search.index(docs)` stays; `search.find` takes a list of indexes and ranks across them with one set of statistics; `search.merge([a, b])` joins segments; a way to mark ids removed. Fields with weights (`{id, fields: {subject, from, body}}`), phrase and prefix terms, and for each hit the matched positions so the page can show a snippet. Unicode folding of case and accents; say what happens with Chinese, Japanese and Korean text.

**Done when.** 500,000 short documents in a few dozen segments answer a two-word query in under 100 ms on a mid-range phone, and adding a segment of 500 documents takes well under a second.

### 2.8 The service worker and the manifest

**Need.** Notifications for sealed content, and the installed-app behaviours a mail client is expected to have.

**Today.** The service worker is written by the compiler and shows whatever a push carries.

**Suggested shape.**

- **A push handler of the program's own**, run in the service worker: `on push(data)` with access to `db`, `crypto` and `notify.show`, so a payload sealed to a key the device holds can be opened and shown. If nothing is shown, a default notification must be, because browsers require one.
- **Notification actions** (`Answer`, `Decline`, `Archive`) reported to `on notify.opened`.
- **Manifest entries** from the program: a share target (text, links and files into the app), a handler for `mailto:`, file handlers for `.eml`, shortcuts, a fixed `id` and `scope`.
- Update control is 1.5.

**Done when.** A test sends a sealed push, the service worker opens it with a key from IndexedDB and shows its text with the app closed; a file shared to the installed app arrives in the page.

### 2.9 An encrypted local database (lower priority)

**Need.** The mailbox's envelope index would be simplest as a `local model`, but a local SQLite file is plaintext on the device.

**Suggested shape.** `sql.open("mail", {key})` and a `local model` option, encrypting pages as they are written. If this is large, skip it: the plan has a fallback (encrypted segment files loaded into memory at unlock).

---

## Tier 3: messages and calls

### 3.1 Verifying a call's peers

**Need.** WebRTC encrypts media between browsers, but the keys' fingerprints travel through the signalling server, which could replace them and sit in the middle. The members of a conversation share a secret key the server does not have; each connection's fingerprints must be authenticated with it.

**Suggested shape.** `rtc.join(room, {verify: key})`: on each connection, both sides exchange an HMAC under `key` of the two DTLS fingerprints (in a fixed order) over the data channel; a peer that does not prove it is dropped before any media is shown, and its state says why. Or expose each peer's local and remote fingerprints and let the program do it.

**Done when.** A test in which the back end rewrites the fingerprints in the offers sees both peers refuse the connection.

### 3.2 The rest of calls

- **Relay only:** an option that forces all media through TURN, so peers do not learn each other's addresses. The docs note this is missing.
- **Ringing:** a call offered to people who are not in the room yet, through a push with actions (2.8), with ringing, answered, declined and missed as states the page can follow.
- **More than one process:** room membership is in one back end's memory. With 2.1 done, say what it takes to keep it in Postgres.
- **Not asked for yet:** a forwarding server for large rooms, and frame encryption for it. Tell me only what the `rtc` design would need to allow it later.

---

## Tier 4: docs and photos (not yet)

Nothing to build. When you design 2.5, keep in mind that the same editor will later take edits from several people at once, merged without conflicts and carried as encrypted operations.

---

## What to send back

For each item: whether it was already there (and where), what you built and under what names, the docs page that now describes it, the tests that cover it, and anything you decided differently from the suggestion and why. For anything you did not finish, say exactly what is missing. A short list of things you noticed that I did not ask for but will need is welcome.
