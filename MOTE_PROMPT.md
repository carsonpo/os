# Mote: what OS needs from you

You are working in the Mote repository (`~/mote`). This is a request to extend Mote so that a specific product can be written in it with no `extern js` and no `extern script` at all.

## The product, briefly

OS is an end-to-end encrypted workspace: mail (`example@os.email`), direct messages with WebRTC calls, a password manager, and later docs and photos. Each is its own Mote app on a subdomain of `os.software`, installable as a PWA. The server only ever stores ciphertext; keys are derived and used in the browser. The security design is based on RSPM, a password manager whose protocol is at `~/rspm/docs/PROTOCOL.md`.

The full plan is `~/os/PLAN.md`. Read its sections 3 (security design) and 12 (what Mote needs) before starting. Read `~/rspm/docs/PROTOCOL.md` in full before the cryptography and passkey work, because one of the apps must implement it byte for byte.

## Status

Everything asked in tiers 1 to 3 is on `main` (`ea7d1e2`), and OS builds against it. Thank you. The sections for tiers 1 to 3 below are kept as the record of what was asked. What is still open is the list that follows.

## Still open

**Tried on PlanetScale, 1 December:** Postgres 18.7, direct (5432) and through its pooler (6432, with `MOTE_SQL_DIRECT`). The vault's store, two back ends at one database: every case as on SQLite, and 80 create-once races with exactly one winner each. Nothing to fix. `tests/pg_models.real.mjs` was not run there, since it stops the database and reads its log.

**OS will try these on the real thing and report back,** each at the start of the phase that needs it: Postgres on PlanetScale (pooled and direct, with your `tests/pg_models.real.mjs` steps); Cloudflare's mail services; the mail library's runbook on port 25; `richtext` on iOS and Android keyboards; the crypto and passkey calls, `htmlframe` and search memory on an iPhone.

**For Mote, in the order OS will hit them.**

1. **Bun 1.4.** OS is pinned to 1.2.20 on your word; say when that can lift.
2. **Safari and Firefox in the suite.** Everything is proven in Chrome only, and OS's main client is an installed app on iOS. Say what it takes for `tests/all.sh` to drive WebKit and Firefox, and do it for the crypto, passkey, fragment, policy, `htmlframe`, `richtext` and search runs at least.
3. **Key bytes out of `persist` and logs.** Nothing stops raw key material being kept or printed. Refuse it where it can be seen at build time, or build the page-side check your docs describe.
4. **HKDF into a key handle** (`crypto.hkdf(…, {as: "aes"})`), so a derived key never exists as bytes.
5. **`notify`'s inbox and devices in Postgres**, the last of the back end's stores still in SQLite.
6. **Legacy Asian character sets on the back end** (Shift_JIS, GBK, Big5, EUC-KR), so a message parses the same everywhere.
7. **Call rooms across processes.**
8. **The SMTP server's spool:** a way to keep an arriving body in memory, or sealed, instead of in a plain file. OS promises that outside mail is never on disk unsealed. Needed when OS runs its own exchanger, not before.
9. **A back end with no page answers 404** for a path no route matches; **a `taken` failure kind** for a create that loses; **a body limit per route**.
10. **Attestation checking for passkeys**, for an organization's "security keys only" policy. Not urgent.
11. **Merging simultaneous edits in `richtext`**, for Docs. Not urgent: it is OS's last phase.

12. **`re` and `url` in a worker.** A fn that uses either cannot be reached from an `off fn` (H084), so pure code that should run anywhere cannot validate or parse text with them. OS works around it with plain string code. Either let them run in workers, or say so in H084's message (today it says only that the off fn "reads" some fn, not which call is the problem).
13. **`mote dev` and a back end restarting.** Right after a change, the first requests get the build error page or an `ENOENT …/index.html` from the back end. A short readiness wait inside `mote dev`, or a 503 with `retry-after` instead of the error page, would make automated tests reliable.
14. **A passkey check a program's own sign-in can call.** OS's identity back end finds an account by a sign-in id before any passkey is touched, and must check the passkey's assertion and its own Ed25519 signature *together*, failing one way for every cause (otherwise a stolen Account Key plus a password guess learns whether the guess was right). The passkey extension's checks (`passkeyClient`, `passkeyData`, `passkeyKey`, `passkeyAsserted`) are exactly what is needed, but they are bound to `PasskeyCred`, `PasskeyChallenge` and the extension's own sign-in. Wanted: pure back-end fns over values the program keeps itself, say `passkey.checkCreate(made, {challenge, rpId, origins, userVerification})` giving `{credential, key, alg, counter, aaguid, backup, flags}`, and `passkey.checkGet(got, {challenge, rpId, origins, key, alg, counter, userVerification})` giving `{counter, flags, authenticator, clientDataHash}`, each failing with one kind and a reason for the log. Until then OS carries a port of those four fns in `apps/id/webauthn.mote`, marked to be replaced.
15. **`!= none` and a passkey's missing PRF output.** Where an authenticator gives no PRF output as a passkey is made (Chrome's virtual authenticator, and some real ones), `made.prf.first` is JavaScript's `undefined`, and `if first != none` takes it for a value: `first.length` is then `undefined`, and the next `crypto` call fails with "offset is out of bounds". `??` catches it. Either have `runtime/page/passkey.mote` give `none` as every other none is, or make `== none` and `!= none` hold for both; and a test of `passkey.create` with an authenticator that gives no output at creation. Related: a `passkey.create` result handed to a fn (`fn prfOf(made: json, …)`) loses `prf.first` on the way, though `made.prf.enabled` checks true inside the fn and the output's length 32 there; back in the action the returned bytes have no length. If that is the hiding working as meant, H-something at compile time would say so; today it fails later as \"offset is out of bounds\".
16. **`db` is named for the page's path, not the app's root. Urgent.** `runtime/page/storage.mote` opens `indexedDB.open("mote:" + location.pathname)` at the first `db` call. In a program with `routes=paths`, a record written while the page is on `/signup` is not there when the page is opened at `/account`: each route has its own store, and which one a page gets depends on where it was first loaded. (The service worker already uses `registration.scope`.) It should be the app's root (its scope, or its base path), the same for every route. OS works around it in `apps/id` and `apps/vault` by going to `/` for the first `db` call and back (marked SEAM). Note that changing the name moves existing data: say what happens to stores already written under a path.
17. **`ReferenceError: WK is not defined`.** A small page (test/handoff/app.mote in OS, before its `off fn workerHere` was added) that uses `crypto.x25519`, `sha` of byte pieces, base32 and base64url, but has no `off fn` and nothing else that needs a worker, is built with `WK([], {BY, TX, HX, B64, …})` near its top and no `WK` anywhere: the page stops before it draws. Adding any `off fn` makes it work.
18. **H460 (key bytes) works, and caught nothing real in OS, but cost a day of false positives, in three ways.** (a) A shared helper fed a key once taints every answer it gives anywhere: OS's `cat` (join bytes) joined key material in one place, so every public record, AAD and ciphertext built with it became "key bytes"; OS now joins key material with `bytes.join` and keeps `cat` for public pieces. Per-call results for a fn whose answer does not depend on its key argument's bytes (a ciphertext, a hash) would avoid this. (b) A field of a record that holds a key counts as key bytes: `keys.loginId` (a hash) and `made.id` (a passkey's public id, beside its PRF output) needed `crypto.reveal` at each use. (c) A fn handed a key gives key bytes back even when its answer is a ciphertext or a signature (`osSealSmall`, `osSign`): OS reveals at those fns' returns. Also: the message names the call, not which argument; OS found it by revealing all but one in turn. Naming the argument (and the path the bytes took) would make each fix a minute's work.
19. **Mote's mail library does not build into a program that has a page.** (a) With any page state in the program, every plain fn is checked under the page's rules, and `extensions/mail/auth.mote`'s SPF code writes into the state record it is handed (`st.lookups += 1`, lines 540 to 606: H030). (b) A page whose program takes `pkg:mail/mail.mote` is built calling `MWS({MailSuppressed: …})` with no `MWS` in it (`ReferenceError: MWS is not defined`; the same family as item 17's `WK`). OS put all of its mail handling in a program with no page (`apps/carrier`), which is better for OS anyway; but the library says it runs in a page and a worker, and these say otherwise. Either check a fn under the page's rules only where a page can reach it, or have the SPF code return a new state; and include the writes part wherever `MWS` is called.
20. **An awaited call inside `fail(…)`'s argument builds into a page that does not load.** `if x == none fail(cond ? (asyncFn(a) else "…") : "…")?` in an action compiles to `(()=>{throw Object.assign(Error((… (await …) …)))})()`: the throw is wrapped in a plain arrow, so the `await` in its message is outside an async function. The page's module fails to parse (`SyntaxError: Unexpected reserved word`) and nothing on it runs; `mote check` and `mote build` say nothing, and `mote test` does not see it (the back end is not built that way). Found on id.os.software (`apps/id/session.mote`, `signIn`); worked around by working out the message into a `let` before `fail`. Either make the arrow `async` where its argument awaits, or evaluate the argument before the throw; and have the build parse what it writes.
21. **Under `update=ask`, a build whose page cannot run is never replaced.** The service worker keeps serving the build it has (`now`) and fetches the new one into `next`, but only the page can switch (`mote: "update"`). After item 20's broken page reached a browser, a fixed build could not get in: every visit served the broken page from the cache, and only clearing the site's data helped. A new `sw.js` doesn't help either: its install keeps `now`. Suggest: switch to `next` by itself when the page has not reported that it started (a message from `mote.js` after boot) within some seconds of a navigation, or when the page's scripts failed to parse. Related, found the same day: a CDN that edits HTML (Cloudflare's Web Analytics beacon, email obfuscation) makes `index.html` differ from `build.txt`, so the install fails with "is not the file build.txt names" and the browser reports a network error on `sw.js`. The docs should say so, and say how to turn those off (a Cloudflare configuration rule with `disable_rum`, `email_obfuscation: false`, and so on).
22. **On Postgres, a `limit` whose rate is not a whole number a second fails, and takes the call with it.** OS was moved to PlanetScale (PostgreSQL 18.7) on 1 December with `mote migrate --to postgres` (which worked: every table counted and summed the same). Sign-up then worked and sign-in did not: `server fn loginBegin … limit 30 per minute by ip` failed every time with `Postgres: invalid input syntax for type bigint: "0.5"` (`22P02`, `unnamed portal parameter $4`), from `pgLimitTake`'s upsert into `mote_limits` (`runtime/server/pg.mote`), whose `$4` is `count / seconds` (30/60). The statement casts `$4::float8` everywhere, so the parameter seems to be sent declared as a whole number. Any `limit N per minute` with N not a multiple of 60, and most `per hour` and `per day` limits, would do the same; the error is not a refusal the caller sees as `limited` but a failed call. OS went back to SQLite the same hour. Wanted: the rate sent as a float (or as text for the cast), and a test of `limit` on Postgres with a fractional rate. Also found on the way: Bun 1.2.20 does not trust PlanetScale's certificate (Let's Encrypt's newer roots; `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`) and ignores `NODE_EXTRA_CA_CERTS`; `MOTE_SQL_CA` with ISRG Root X1 and X2 works. The docs could say so, and `sslrootcert=system` in the URL (PlanetScale's own connection string has it) could mean the machine's bundle.
23. **On a new Postgres database, a back end says "listening" before its tables are made.** OS's apps were started on empty PlanetScale databases on 2 December (Mote at 8e9f3a5). Mail logged `listening` at 02:18:56.602 and, 0.4 seconds later, failed a request (`GET /live`, from a tab left open) with `Postgres: relation "mote_session" does not exist`; a few seconds later every table was there and nothing failed again. Over a network the schema takes seconds to make, and every request in that time fails. Wanted: no listening until the schema is made (or requests held until it is), and the same after a migration a new build brings.
24. **`notify.enable()` fails in Safari although notifications are allowed.** `enable` asks (`Notification.requestPermission`), calls the back end for the key, then `push.subscribe` asks again; Safari answers a request only in the turn of a press, so the second ask comes back "default" and `subscribe` throws `push: notifications were not allowed`. Patched in place on 2 December (uncommitted, `runtime/page/notify.mote`): neither asks when `Notification.permission` is already `"granted"`. Please keep it, test it in Safari, and check that `pushManager.subscribe` itself, after the back end's key has been fetched, still has the press's activation there (WebKit wants one); if not, fetch the key before asking.
25. **`icon("…")` names in a fn nothing calls are dropped since the build stopped emitting such fns.** Every OS app kept its value-drawn icons' names in `fn glyphs(): string[] = [icon("inbox"), …]`, as the docs suggest ("written `icon("camera")` where they are made"); since 244babb that fn is not emitted, so `self.icons` never gets the names and every `icon glyph` drew a dashed box (in production, unnoticed for a day). Worked around with `state glyphsNamed: string[] = glyphs()`. Wanted: names written with `icon("…")` anywhere in the program count, emitted or not (or H-something when a dashed box is certain).
26. **On Bun 1.2.20, a connection upgraded to TLS leaks its plain socket, and the back end spins at a whole core (patched in place, uncommitted).** `tcpUpgrade` (runtime/server/socket.mote) kept only `upgradeTLS`'s TLS half; `close()` ended and terminated that half alone. On Bun 1.2.20, the plain socket underneath stays open. Once the other side closes, the socket sits in CLOSE-WAIT, and epoll reports `EPOLLRDHUP` on it endlessly. Every back end on PlanetScale did this: Postgres's SSLRequest upgrades every connection, and each pooled connection closed when idle left one behind. The result was seven processes at 100% CPU and 700 CLOSE-WAIT sockets in 10 hours. The same script on 1.2.20 burned 1999 ms of CPU in 2 s with only the TLS half closed, and 3 ms with both halves closed. Patched: `state.plain = pair[0]`, and a new `tcpEndPlain(state)` ends and terminates it, from both `close()` and the `close` handler (the other side may close first). Deployed 4 December. `tests/all.sh real_sockets` and `real_svc_postgres` pass. Wanted: the patch kept, and a test that an upgraded connection, once closed, leaves no socket open (run on 1.2.20, the version shop.work's machine has; 1.4.5 may not show it).

Not asked for: accounts shared between programs under Postgres (OS maps accounts per app), a frame on another origin (`htmlframe` works under `policy=strict`), an encrypted local database (OS seals its own segment files), anything for mail rules.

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

**Need.** OS accounts are authenticated by the program's own check (a signature and a passkey assertion), with no password that the server ever sees. An account's sign-in name is its primary mail address, but the server finds the account at sign-in by an id derived from the user's secrets, not by the address, and an account has several addresses that come and go.

**Today.** `auth.create(email)` needs an address; `auth.signInAs(userId)` exists and is what I would call after my own check.

**Suggested shape.** `auth.create(email)` may be enough as it is, with `auth.setEmail` when the primary address changes; an `auth.create()` with no address would be cleaner for accounts made before their address is confirmed. Confirm that `auth.signInAs`, `auth.sessions`, `auth.signOutAll`, rules reading `me`, and `MOTE_ACCOUNTS` with `MOTE_COOKIE_DOMAIN` all work for such an account, and that the built-in limits on sign-in can be applied to a program's own sign-in fn.

**Done when.** A `mote test` makes an account, signs it in through a program-written check, and reads a model under a `me` rule from a second app that shares the accounts.

---

## Tier 2: mail

### 2.1 Models and the runtime's own stores in Postgres

**Need.** The owner chose Postgres (on PlanetScale) as the system of record, for its backups. Accounts, sessions, models, jobs and the answered-once store should all live there.

**Today.** `extensions/postgres/README.md` has a section, "Mote's own models in Postgres", that lists seven steps and estimates weeks. The extension itself has only been run against a stand-in.

**What I am asking.** That work, in the order the README gives, with one addition at the front: run the existing extension against a real Postgres and against PlanetScale's direct and pooled endpoints, and fix what that finds. A transaction pooler rules out session state, so `LISTEN` and advisory locks need a direct connection.

This is the item OS waits on most: the account system is being built on models over SQLite now and moves to Postgres with `MOTE_SQL` when this lands, so **the move must need no change to a program's code**. The sign-in limits (`auth.limit`) and `limit` counts should live in Postgres too, since several processes will run.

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

**Since tier 1.** `policy=strict` refuses `srcdoc` and `data:` frames, so the cleaned body must be shown from another origin (OS will use `view.os.email`: static, no cookies, no keys) listed in `frames=`. So this item also needs a way, without `extern js`, for a page to hand a value to a frame on another origin and for that frame's own Mote page to receive it, with the sender's origin checked on both sides (`postMessage` underneath). The frame page is itself a Mote build under `policy=strict` that runs no script of the message's. It must also tell the parent its content height, and report a press on a link so the parent can open it outside.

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
