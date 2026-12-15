# OS: plan

Draft 2, 2026-12-01. The UI mockup ([mockup/](mockup/)) and the landing page ([apps/www/](apps/www/)) exist; nothing else is built. Nothing is published, and nothing is committed beyond the first draft of this plan.

OS is a self-hosted, end-to-end encrypted workspace written in [Mote](../mote): mail first, then direct messages and calls, then docs and photos, with an RSPM password and two-factor manager beside them. Its security design is taken from [RSPM](../rspm/docs/PROTOCOL.md) and extended where a mail system needs things a password vault does not.

Companion files:

- [MOTE_PROMPT.md](MOTE_PROMPT.md): what Mote still lacks, written for the Mote agent. The plan assumes no `extern js` anywhere.
- [mockup/](mockup/): every screen with invented data. Run `mote dev mockup/app.mote`.
- [test/from-mote/](test/from-mote/): the tests that check Mote's cryptography against RSPM's own bytes, copied from Mote's working branches.

## Contents

0. [Read this first: rules for whoever builds this](#read-this-first-rules-for-whoever-builds-this)
1. [What we are building](#1-what-we-are-building)
2. [Domains, apps and origins](#2-domains-apps-and-origins)
3. [Security design](#3-security-design)
4. [Accounts: the flows](#4-accounts-the-flows)
5. [The vault: RSPM v1, exactly](#5-the-vault-rspm-v1-exactly)
6. [Organizations, domains and federation](#6-organizations-domains-and-federation)
7. [Mail](#7-mail)
8. [Rules: sorting mail in plain words](#8-rules-sorting-mail-in-plain-words)
9. [Import from Google and Proton](#9-import-from-google-and-proton)
10. [Direct messages and calls](#10-direct-messages-and-calls)
11. [Docs and photos](#11-docs-and-photos)
12. [Design](#12-design)
13. [Data and the back ends](#13-data-and-the-back-ends)
14. [Infrastructure and operations](#14-infrastructure-and-operations)
15. [PWA](#15-pwa)
16. [What Mote has, and what it still needs](#16-what-mote-has-and-what-it-still-needs)
17. [Repository layout](#17-repository-layout)
18. [Testing](#18-testing)
19. [Phases](#19-phases)
20. [Decisions](#20-decisions)
21. [Risks](#21-risks)
22. [Constants: every label, length and layout](#22-constants-every-label-length-and-layout)
23. [Shapes and calls, written out](#23-shapes-and-calls-written-out)
24. [Build order, step by step](#24-build-order-step-by-step)
25. [Glossary](#25-glossary)
26. [Invariants: things that must never happen](#26-invariants-things-that-must-never-happen)

## Read this first: rules for whoever builds this

This plan is written to be followed literally. Where it gives a name, a label string, a byte order or a number, use exactly that. Where it is silent, the rules below say what to do.

### Order of authority

When two sources disagree, the higher one wins, and the disagreement is a bug to report, not to resolve quietly.

1. `~/rspm/docs/PROTOCOL.md`, for anything in the vault.
2. `docs/PROTOCOL.md` in this repository, once a section of it exists.
3. This plan: §22 (constants), §23 (shapes) and §26 (invariants) before the prose sections.
4. The mockup, for what screens look like and say. It is a picture, not a specification of behaviour.
5. Mote's docs in `~/mote/docs/`, for what Mote can do. The compiler's own messages outrank the docs.

### What you may decide, and what you may not

- **Stop and ask** before changing anything in §19.2 (the one-way decisions), any label string or layout in §22, anything in §26, or what the server is allowed to see (§3.9).
- **Decide, do it, and write one line in the commit or hand-off note** for everything else: file names inside a package, component structure, helper functions, wording of error messages, test names.
- **Never invent cryptography.** Use only the constructions named in §3 and §22. If something seems to need a new one, stop and ask.
- **Never weaken a check to make a test pass.** A failing vector means the code is wrong.

### Tools and commands

| | |
|---|---|
| The compiler | `mote`, built from `~/mote` `main`. To rebuild: `cd ~/mote/compiler && cargo build --release`. |
| Check a program | `mote check apps/<app>/app.mote`. Run it after every change. Its messages name the fix; trust them over memory. |
| Run a program | `mote dev apps/<app>/app.mote --port <n>`. Ports: vault 4871, id 4872, mail 4873, chat 4874, www 4880, the mockup 4870. |
| Back-end tests | `mote test apps/<app>/app.mote`. They always run on SQLite. |
| Browser tests | Mote's driver: `node ~/mote/tests/real.mjs <url> <steps.mjs>`. It gives clicks, typing and screenshots in headless Chrome. |
| Bun | Version 1.2.20 exactly, until Mote says otherwise. |
| Mote's language in brief | `mote card`, or `~/mote/docs/card.md`. Read it before writing any Mote. |

### Things about Mote that will bite

Each of these cost time while building the mockup.

- **A `mote dev` server that hits a compile error can stop rebuilding.** If the browser still shows an old error after `mote check` passes, stop the server and start it again.
- **An icon whose name is a value** (a prop, a field, a `cond ? "a" : "b"`) draws as a dashed box unless that name appears somewhere in the program as `icon("name")`. Keep one `fn glyphs()` listing every such name.
- **A computed `border=`** such as `border=(on ? "1px solid" : "none")` loses its colour. Write `border="1px solid"` and compute `border-color`, using `"transparent"` for none.
- **A conditional style line cannot override a computed value** on the same element (`order=(x ? 1 : 2)` beats a `phone order=1` line). Put `screen.phone` inside the computed expression instead.
- **Only Mote's nine colour roles work bare** (`fg bg dim card line accent danger ok warn`). Any other variable is written `"var(--name)"`.
- **A CSS keyword that is not a role or a number is quoted** on a `root` line: `scroll-behavior="smooth"`.
- **A prop must not share a name with a function it calls** (a prop `mono` hides `mono()`).
- **In markup a space ends a value.** Anything with an operator goes in parentheses: `text (a ?? "")`.
- **`b.base32()` pads with `=`.** RSPM and `os/v1` use lower case with no padding: use the helper in `packages/crypto/encoding.mote`, never the raw call.
- **`db` is per path under `routes=paths`**, and the service worker sees only the root's store. Keep device records and the notification key in the root's.
- **`mote test` cannot test Postgres.** Postgres behaviour is tested by running the app against a real database.
- **A fn that uses `re` or `url` cannot run in a worker** (an `off fn`, or anything it calls): the build fails with H084, "`off fn` … reads …". Code meant to run everywhere (all of `packages/crypto`) uses plain string code instead; see `onlyOf` and `without` in `encoding.mote`.
- **`mote dev` puts a program's back end on the next port up.** A program on 4871 also takes 4872. Give each running program two free ports.
- **Right after a file changes, `mote dev` restarts its back end**, and for a moment calls fail or the page shows a build error. A test that starts then fails at its first step; wait for `/v1/pow` (or any route) to answer first.
- **A browser test must never wait unbounded.** Cap each wait (a few seconds; 15 for Argon2id), and cap the whole run (`perl -e 'alarm 240; exec @ARGV' node …`).

### Handling secrets in code

- A key, a password, an Account Key, a PRF output or any value derived from one is **never**: put in a `persist` state, written with `store`, passed to `log`, included in a `fail(...)` message, sent as an argument to a `server fn`, or put in a URL other than a fragment that §4.4 names.
- Long-lived AES keys are turned into handles with `crypto.aes.key(bytes)` at once, and the bytes are not kept.
- The only places secret bytes are stored are device records (§4.3), and only sealed.
- Randomness is `crypto.randomBytes(n)` only. Never `Math.random`, never `uid()` for anything secret.
- Secrets are compared with `crypto.equal`, never `==`.

### What "done" means for a piece of work

1. `mote check` is clean for every app touched.
2. Its vectors or tests exist and pass, in every place the code runs (page, worker, back end) where §18 says so.
3. Each invariant of §26 that it touches has a test that would fail if the invariant broke.
4. The screen, if any, matches the mockup at 1440 and 390 wide, light and dark, checked by screenshot.
5. `mote check --access` shows no rule wider than §13 describes.
6. Nothing in §26 is violated.

### Git and publishing

- **Nothing is published.** No push, no remote, no public repository, until told.
- **Do not commit unless asked.** When version 1 is ready it goes in as **one commit named `initial commit`**; the history before that will be squashed away, so do not rely on it.
- Never put a secret, a real person's mail or a real address in the repository. The mockup's people and messages are invented and stay invented.


## 1. What we are building

| Product | What it is | Phase |
|---|---|---|
| Accounts | Sign-up and sign-in with the mail address, a password, a 128-bit Account Key and one or two passkeys. On a trusted device, a passkey alone after the first sign-in. No recovery by anyone. | 2 |
| Vault | A password and two-factor manager that implements RSPM v1 byte for byte. Its credentials and storage are separate from the account system. | 1 |
| Mail | `example@os.email` first, carried by Cloudflare; custom domains once we run our own exchanger. Encrypted at rest; search runs in the browser. | 3, 6 |
| Rules | Mail sorted by rules written in plain words ("put all Uber Eats and DoorDash orders in a `delivery` folder"). Each rule is compiled once into fixed logic over the labels of our own classifier, which runs inside the system. | 3 |
| Import | Bulk import of a Google Takeout dump and a Proton export, done in the browser. | 4 |
| Organizations | An owner claims a domain, invites members, sets policy. Every member makes their account the same way the owner did. Mail on the organization's own domain arrives with our own exchanger. | 2, 6 |
| Messages and calls | Direct messages by address, inside an organization and across organizations; voice, video and screen sharing over WebRTC. | 5 |
| Open source and self-hosting | All of it is public and anyone can run their own. Other deployments and other domains find each other's keys through public records and DNS. | Public at version 1; federation in 7 |
| Docs, Photos | Later. No sheets or slides. | 8 |

Principles, in the order they win when they conflict:

1. **The server never holds a key that decrypts stored data.** It holds ciphertext, public keys and the routing data it cannot work without.
2. **The plan says plainly what the server and any third party see.** Mail from or to the outside world passes through the server in the clear for a moment. Writing a rule sends that rule's sentence to an outside language model, and mail only if a button that says so is pressed. Sections 3.9 and 8 list everything.
3. **No recovery by the operator.** Losing the credentials loses the data, as in RSPM.
4. **The passkey is a cryptographic factor, not only a login check.** Stored data cannot be decrypted without a registered authenticator.
5. **Everything is Mote.** Where Mote cannot do something, Mote grows; we do not reach for JavaScript. One stated exception: the few lines of Cloudflare Worker that hand arriving mail to our back end (§7.1), which exist only while Cloudflare carries our mail.
6. **The spec comes before the code, a part at a time.** Each phase writes its section of `docs/PROTOCOL.md` and its known-answer vectors before its code, as RSPM did. The few decisions that cannot be undone are named and settled first (§19.2).
7. **The interface is quiet.** One typeface, black on white, hairlines; security is said in a line of plain text, not dressed up (§12).
8. **It is open source.** That is the "os" in os.software. Everything that runs is public, anyone can build it and get the same bytes we serve, and anyone can host it themselves (§14.1).

## 2. Domains, apps and origins

`os.email` is for mail addresses. `os.software` is for the apps. Each app is its own origin, its own Mote program, its own back end process and its own installable PWA.

| Host | What it serves | Back end |
|---|---|---|
| `os.software` | Landing page and app launcher. | none (static) |
| `id.os.software` | Sign-up, sign-in, passkeys, Emergency Kit, devices, organizations, domains, invitations. The only origin that ever holds the master key. | `apps/id` |
| `mail.os.software` | Mail and rules. Also the route arriving mail is posted to. | `apps/mail` |
| `chat.os.software` | Direct messages and calls. | `apps/chat` |
| `vault.os.software` | The RSPM vault and its block store (`/v1/…`). No cookies, no accounts. | `apps/vault` |
| `docs.os.software`, `photos.os.software` | Later. | later |
| `turn.os.software` | A TURN relay for calls (coturn). The one piece that is not Mote, besides the databases. | coturn |
| `os.email` | A landing page and `/.well-known/` files. Its DNS is at Cloudflare, which receives and sends its mail to begin with (§7.1). | none (static) |
| `mx1.os.email`, `mx2.os.email` | Later (phase 6): our own mail exchangers, for `os.email` and for custom domains. | `apps/mx` (no page) |

Rules that follow from the layout:

- **No user-controlled content is ever served from an `os.software` origin.** Passkeys are registered for `os.software` so that one key works in every app, which means any subdomain can ask for an assertion. Mail HTML is never served at all: it is cleaned in the browser and built, element by element, into Mote's `htmlframe`, a sandboxed frame in which nothing can run (§7.5). Attachments open from `blob:` addresses.
- **Every session cookie is host-only.** `MOTE_COOKIE_DOMAIN` is never set, so a cookie made by `mail.os.software` goes only there, and nothing an app sets reaches `vault.os.software`. Each app signs in for itself (§4.5), and a cookie stolen from one app opens no other.
- **Sibling subdomains are same-site.** Every `server route` that trusts the cookie checks `Origin` itself or uses `cors=`.
- **An organization's own domain is for mail addresses only.** `alice@acme.com` signs in at `id.os.software`. This keeps the passkey's relying party fixed.
- **Each app holds only its own key** (§3.5).
- **Every app is built with `policy=strict` and `update=ask`** (§3.10), with `connect=` naming only its own back end and, for mail and photos, the blob store.
- **HSTS** is sent with `includeSubDomains` on both domains.

## 3. Security design

This section becomes `docs/PROTOCOL.md` (version string `os/v1`) and `docs/THREAT_MODEL.md`. Notation is RSPM's (PROTOCOL §2.3): `‖`, `H` (SHA-256), `HMAC`, `HKDF(ikm, salt, info, L)`, `b32` (lower case, no padding), `trunc16`.

### 3.1 What is kept from RSPM, and what changes

| RSPM | OS |
|---|---|
| Username, password and a 128-bit Account Key together open the vault (§3). The username is private. | Kept, with the same normalization and Argon2id parameters, except that the username is the mail address and so is public. |
| The Account Key is generated. | Generated by default, or supplied by the user. |
| A passkey protects the Account Key a device remembers (§10.2). Optional and local. | Kept for device records, and made mandatory. The passkey's PRF output is also mixed into the key that unwraps the account, and the server checks an assertion at sign-in. |
| Storage is a public bucket of unlinkable 4096-byte blocks. | Dropped for mail: a mail server must know which mailbox a message is for. Storage is per account, behind a session. The vault keeps the public bucket. |
| No accounts; proof-of-work limits abuse. | Accounts and quotas. Proof-of-work is kept for sign-up and for the vault's store. |
| Create-once heads, generations and rollback detection (§6). | Kept as the model for all mutable state: a hash-chained journal whose next entry is created once (§3.7). |
| The locator is bound into the AAD of every block (§4.3). | Kept: every ciphertext's AAD names its kind and its id. |
| Hybrid X25519 + ML-KEM-768 for sharing (§8.3.2). | Kept, same construction, for inbound mail, messages and sharing. |
| Public handle records, first come first served, fingerprints checked out of band (§8.3.1). | Kept, and strengthened: a handle in an organization is signed by the organization's key, which DNS anchors (§6). |
| Changing credentials makes a new vault (§7). | Changed: credentials wrap a master key, so a change rewraps it. Full rotation is separate (§3.8). |
| The one trusted component is the HTML (THREAT_MODEL A4). | The same limit. Mitigations in §3.10. |

### 3.2 Credentials

| Secret | Chosen by | Notes |
|---|---|---|
| Sign-in name `U` | user | The account's primary mail address. Public. Normalized as RSPM §3.1. |
| Password `P` | user | Required the first time a device signs in. Never stored, never sent. |
| Account Key `K` | generated, or supplied | 16 bytes. Shown once, on the Emergency Kit. Encoded as RSPM §3.2 with the prefix `OS1-` and checksum label `os/v1/akey`. |
| Passkeys | user | One required, two allowed, never more. Each must support the WebAuthn PRF extension. |

- **The address as the sign-in name.** RSPM keeps the username secret and uses it as a salt. Here the salt is public and adds no secrecy. That is sound because the Account Key and the passkey carry the weight: someone who knows the address still needs 128 unguessable bits and a registered authenticator before a password guess can even be tested.
- **A custom Account Key.** At sign-up the user may paste 16 bytes of their own (hex, base32, or an `OS1-…` or `RSPM1-…` key). The client checks length and checksum and warns that everything rests on these bits being random. It cannot measure randomness and does not pretend to.
- **Two passkeys.** The limit keeps the set of things that can open an account small enough to reason about. Registration refuses an authenticator without PRF, because such a key could pass the server's check but could not decrypt anything. Mote's `excludeCredentials` stops one authenticator registering twice; the AAGUID is recorded but proves only a make and model.

### 3.3 Key derivation

```
salt      = trunc16(H("os/v1/salt" ‖ U))
pw_key    = Argon2id(P, salt, m = 65536 KiB, t = 3, p = 1, len = 32)
ikm       = pw_key ‖ K
loc_key   = HKDF(ikm, "os/v1", "loc", 32)
auth_seed = HKDF(ikm, "os/v1", "auth", 32)        // seed of an Ed25519 key pair (auth_sk, auth_pk)
kek       = HKDF(ikm, "os/v1", "kek", 32)
login_id  = b32(trunc16(H("os/v1/login" ‖ HMAC(loc_key, "account"))))
```

Each account has a random 32-byte master key `MK`, made at sign-up and unchanged by a password change. Each passkey has a slot:

```
prf_i      = PRF(credential_i, prf_salt_i)                 // prf_salt_i: 32 random bytes, kept by the server
slot_key_i = HKDF(kek ‖ prf_i, "os/v1", "slot", 32)
wrap_i     = AES-256-GCM(slot_key_i, nonce, MK, aad = "os/v1/slot" ‖ account_id ‖ credential_id_i)
```

- `MK` needs all of: the password, the Account Key, and a touch of a registered authenticator (or, on a trusted device, that device's record and the touch: §4.3).
- The server stores `login_id`, `auth_pk`, and per passkey its credential id, public key, counter, AAGUID, `prf_salt_i` and `wrap_i`. None of it helps an attacker who lacks `K`: every offline guess needs the 128-bit key. This is why no password-authenticated key exchange is needed.
- In Mote these are `crypto.argon2id(…, {bytes: true})` in a worker, `crypto.hkdf`, `crypto.hmac`, `crypto.ed25519.keyPair(seed)`, `crypto.aes.seal`. Keys held for a session are `crypto.aes.key` handles, which cannot be read back or serialized.

### 3.4 Signing in: the protocol

1. The client derives the keys of §3.3, or on a trusted device opens them from its device record (§4.3).
2. `begin(login_id)`: the server answers with a one-time challenge `c` (32 bytes, five minutes, single use), the credential ids and their PRF salts. **An unknown `login_id` gets a made-up answer** derived from a server secret (`HMAC(secret, login_id)`), stable for that id and indistinguishable from a real one. Otherwise `begin` would tell someone holding a stolen Account Key whether a password guess was right, without a passkey.
3. One WebAuthn assertion: user verification required, challenge `c`, `prf.evalByCredential` set to the salts. The PRF output stays in the page (Mote keeps it out of JSON, logs and calls).
4. The client signs `"os/v1/login" ‖ c ‖ H(authenticator data ‖ client data hash)` with `auth_sk`, tying both factors into one transcript.
5. `finish`: the server checks the assertion (origin, RP id hash, UV, counter, signature) and the Ed25519 signature, calls `auth.signInAs`, and returns the wraps. The client unwraps `MK`.

- `begin` and `finish` each start with `auth.limit(…)`, so they share Mote's built-in limits (10 a minute per key, 30 per caller address).
- A wrong password therefore fails at the passkey step ("this key isn't registered"). The page turns that into one message: "Couldn't sign in. Check your password and Account Key." A mistyped Account Key is caught earlier by its checksum.
- A session cookie authorizes fetching ciphertext and nothing more. Actions that matter beyond that (sending mail, changing keys, inviting a member, changing rules the server runs) carry a signature from one of the account's keys, so a stolen cookie cannot perform them.

### 3.5 Keys under the master key

```
AK_app = HKDF(MK, "os/v1", "app/" ‖ app, 32)        // app: "id", "mail", "chat", "docs", "photos"
```

| Key | Held by | Made of | Used for |
|---|---|---|---|
| `MK` | `id` only, in memory | random | Deriving every `AK_app`. |
| Identity signing key | `id` | Ed25519 (a field reserved for ML-DSA-65) | Signing the handle record, app-key certificates, invitations, organization records. |
| `AK_app` | that app | derived | Wrapping that app's private keys, journals, item keys and device cache. |
| App receiving key | `mail`, `chat`, … | X25519 + ML-KEM-768 | What others seal to. Certified by the identity key, published in the handle record. |
| App signing key | `mail`, `chat`, … | Ed25519 | Signing sends and that app's sign-in challenge. Certified by the identity key. |
| Journal key | that app | `HKDF(AK_app, "os/v1", "journal/" ‖ journal_id)` | One journal's entries. |
| Item key | that app | random per object | One message, attachment or file. Wrapped in a journal entry. |
| Cache key | that app, that device | `HKDF(AK_app, "os/v1", "cache/" ‖ device_id)` | The device's local cache and search index. |

A cross-site scripting bug in one app exposes that app's key, not the master key or another app's. How an app obtains `AK_app` and how it signs in are §4.4 and §4.5.

### 3.6 Ciphertext format

```
small:  0x01 ‖ nonce(12) ‖ AES-256-GCM(key, nonce, pad(plaintext), aad = "os/v1/" ‖ kind ‖ id)
large:  0x02 ‖ header ‖ segments of 64 KiB, each AES-256-GCM under its own nonce,
        aad = "os/v1/" ‖ kind ‖ id ‖ u32be(index) ‖ last_flag
```

- Every object has its own random 256-bit key, so nonce limits are never a concern.
- Kind, id, index and the last-segment flag in the AAD mean the server cannot swap, reorder or truncate anything unnoticed.
- Plaintext is padded to a size class before encryption (powers of two up to 64 KiB, then multiples of 64 KiB), so the server learns a class, not a size.
- Large objects decrypt as they stream and can be read by range, which attachments, photos and video need.
- The exact byte layouts, the AAD with its separator, and the padding rule are in §22.3; where this section and §22 differ, §22 is right.
- Kinds: `env` (a message's envelope), `msg` (a raw message), `att` (an attachment stored apart), `j` (a journal entry), `ckpt` (a checkpoint), `kr` (a keyring), `slot`, `file`.

**Sealing to a public key** (inbound mail, a first message, a share) is RSPM §8.3.2 with the label `os/v1/hybrid`:

```
(eph_sk, eph_pk) = X25519 keygen;   ss_x = X25519(eph_sk, x_pk)
(ct_k, ss_k)     = ML-KEM-768.Encaps(ek)
s = HKDF(ss_x ‖ ss_k, "os/v1/hybrid", eph_pk ‖ H(ct_k) ‖ x_pk ‖ H(ek), 32)
object_key = HKDF(s, "os/v1", kind, 32)
```

The sealed object's header carries `eph_pk` and `ct_k` (1,120 bytes). Breaking it requires breaking both X25519 and ML-KEM.

### 3.7 Mutable state: journals

Read state, labels, folders, drafts, contacts, rules, settings and conversation history are **journals**: append-only sequences of encrypted entries, one per mailbox or conversation.

```
entry n (kind "j"; its object id is derived from the journal id and n, §22.4), plaintext:
  { v: 1, n, prev: H(ciphertext of entry n − 1), at, device, ops: [ … ] }
```

- **Entry `n` is created once.** The store refuses a second write of `(journal_id, n)`. Two devices that both try cannot both succeed; the loser fetches, merges and retries. This is RSPM's head rule (§6.3), and in Postgres it is a primary key.
- **The chain.** Each entry holds the hash of the one before, so the server cannot drop or reorder entries without breaking it.
- **Rollback.** Each device remembers the highest `n` it has verified and its hash. A journal that comes back shorter is a rollback: the client warns and refuses to write, as RSPM §6.4. A brand-new device cannot detect one (RSPM R6).
- **Merge.** Ops are per item, last writer wins by `(at, device)`, with tombstones (RSPM §6.6). Ops are written so that replaying one twice changes nothing.
- **Checkpoints.** Every 500 entries a device writes a checkpoint: the folded state as large objects, segmented (for a mailbox, by month), with their hashes named in a journal entry. A new device reads the newest checkpoint and the entries after it, and fetches older segments only when scrolled to.
- **Sync.** A device subscribes to a journal's head as a `live` value; a new `n` arrives on the open line and the device fetches the entries it lacks.

### 3.8 Changing and rotating credentials

| Change | What happens | What it costs |
|---|---|---|
| Password or Account Key | New `kek`, `login_id`, `auth_pk`, wraps. | One touch of each passkey. Other trusted devices lose their records and sign in in full once. |
| Primary address | The address is the salt, so the same as a password change. | The same. Aliases are free. |
| Remove a passkey | Its slot and device wraps are deleted. | A touch of the other passkey. |
| Add a passkey | A new slot, wrapped from the unlocked session. | A touch of the new one. |
| App key rotation | New receiving and signing keys, certified and published; old receiving key kept to open old sealed mail not yet re-keyed. | Background. |
| Full rotation | New `MK`, new app keys, every item key rewrapped (bodies stay under their own keys). | Minutes for a large mailbox; the answer to a suspected compromise. |

The residual risk is RSPM's R4: someone who copied the old wraps and later learns the old credentials and holds the old authenticator can open what they copied.

### 3.9 What the server sees

| The server sees | The server never sees |
|---|---|
| Which account each stored object belongs to, its size class, when it arrived. | Passwords, Account Keys, PRF outputs, `MK`, any private key. |
| Mail arriving from outside, in the clear, until it is sealed and the plaintext dropped. While Cloudflare carries our mail, **Cloudflare sees it too**, in both directions. | Stored mail, drafts, read state, labels, folders, contacts, search queries, the search index. |
| Mail leaving to outside recipients, in the clear, while it is sent. | Mail between OS users and between federated deployments: sealed in the sender's browser. |
| The classifier's labels for each arriving outside message, which it computes itself before sealing (§8.1). The sentence of a rule, in passing, when one is written. | Rules themselves, and what they do: they live in the journal and run on the device. |
| Mail addresses, organization membership, public keys, public records. | Direct messages, call media, files, the vault's contents. |
| Network metadata: addresses, timing, who fetches what. | Which vault blocks belong together, or to whom. |

Two limits, stated without softening. An operator who turns hostile, or is compelled, can keep copies of external mail from that moment on; no mail system that speaks SMTP can prevent that. And the operator can deny service or delete data.

### 3.10 Threat model

| Threat | Answer | What remains |
|---|---|---|
| Whoever controls the served page (RSPM A4) | The source is public and builds are reproducible (`mote build --check`), so **anyone can check that what we serve is what the source says**: the build's hash from `app.build()` is shown in the app and published in the repository for each release. `policy=strict`; `update=ask`, so an installed app keeps its build until the person agrees. Hardware keys and signed commits on every deploy account. | A first visit still trusts the server, and a targeted bad page served to one person is not caught by others checking. Anyone who needs more runs their own deployment, which is a supported path, not an escape hatch. |
| Server compromise, or a leaked backup | Everything stored is ciphertext; wraps need `K` and a passkey. | Metadata of §3.9; external mail from then on. |
| Stolen Emergency Kit and known password (RSPM A2) | Not enough: the slot also needs a passkey's PRF. | None, without an authenticator. |
| Stolen trusted device (RSPM R12) | Its record is passkey-wrapped; nothing opens without the authenticator's own user verification. | Device plus a passable authenticator opens the account without the password. |
| Stolen YubiKey alone | Opens nothing: no device record, no password, no `K`. | None. |
| Stolen session cookie | Ciphertext only; sensitive actions need a signature; cookies are host-only. | Reading metadata for that app until the session ends. |
| Key substitution by the server (RSPM R7) | Organization-signed handle records anchored in DNS that clients check themselves; an append-only public log of record changes; fingerprints checkable by hand. | A personal `os.email` address has only the operator's signature until verified in person. |
| Phishing (RSPM R9) | A passkey answers only for its own site. | The Account Key can still be typed into a fake page; it is useless there without the passkey. |
| Hostile mail content | Three layers, each enough alone: cleaned by an allow-list in the browser (`html.clean`); built into a frame whose sandbox allows no script, no forms and no navigation; under a policy of `default-src 'none'`. Remote images off, then proxied. | A cleaner bug no longer runs code; it could at worst show something misleading. |
| A message crafted to fool the classifier (§8) | Rules can only do reversible, low-harm things; nothing a rule does overrides a failed sender check; every rule action is shown, explained and undoable. | Mis-sorted mail. |
| Spam and abuse of free addresses | Sign-up needs proof-of-work and, at first, an invitation; outbound limits per account. | Ordinary abuse handling. |
| Quantum adversary (RSPM A6) | Storage is symmetric, 256-bit. Sealing is hybrid. | Signatures are Ed25519 until ML-DSA lands; forging them needs a quantum computer at the time, not later. |
| Our own cryptographic code (RSPM R11) | AES and the curves are the platform's. ML-KEM, Argon2id and the proof-of-work loop are Mote batteries tested on official vectors and RSPM's. All of it, and Mote itself, is public. | Reviewed in the open (§14.1), not certified by a firm. |
| Loss of credentials (RSPM R5) | None, by decision. | Lose the password and every trusted device, or the Account Key and every trusted device, or both passkeys, and the data is gone. |

## 4. Accounts: the flows

> **Changed on 2 December by §24.5:** up to five passkeys, a two-layer slot, the key shown only as twelve words, a reload that does not sign out, and `chat` now meaning AI chat (messaging is `messenger`). Where this section and §24.5 differ, §24.5 is right.

The screens are in the mockup (`/signup`, `/signin`, `/unlock`, `/invite`, `/account`).

### 4.1 Signing up

| Step | In the browser | On the server |
|---|---|---|
| 1. Address | Type a name; availability is checked as typed. | `available(name)`, limited, with a proof-of-work on the final claim. Reserved names refused. |
| 2. Password | Strength shown. Nothing sent. | |
| 3. Account Key | Generated with `crypto.randomBytes(16)`, or pasted. Shown with copy. Argon2id runs now, in a worker (about one to three seconds). | |
| 4. Passkeys | `passkey.create` with PRF, user verification required, `residentKey: discouraged`. If the authenticator returns no PRF output at creation, one `passkey.get` follows. Refused if `prf.enabled` is false. | `begin` gives the challenge and a fresh PRF salt. |
| 5. Keys | Make `MK`, the identity key, each app's key pairs; wrap, certify, seal the keyring; sign the handle record. | `create(…)`: stores `login_id`, `auth_pk`, the passkey, salt, wrap, keyring ciphertext, handle record. `auth.create()` then `auth.setEmail`. |
| 6. Emergency Kit | A one-page PDF made in the page (`pdf.make`): address, Account Key, a QR of both, a blank for the password, the sign-in address. Saved with `fs.save`. A box must be ticked to go on. | Nothing: the kit never leaves the device. |
| 7. Second passkey | Offered at once; the account shows "no spare" until done. | A second slot. |

An invited member enters at step 2 with the address fixed by the invitation (§6.3).

### 4.2 Signing in on a new device

Address, password, Account Key (typed, pasted, or scanned from the kit's QR with `scan`), then the passkey, per §3.4. A "Trust this device" box is ticked by default where the organization allows it.

### 4.3 Trusted devices

A device record is RSPM §10.2 with `os/v1` labels: a random device key `DK`, wrapped once per registered passkey by that passkey's PRF output under a device-local salt, sealing what the device remembers. A record is always passkey-wrapped; there is no unprotected form.

```
sealed = lock(DK, "device-secrets", "device-secrets", K ‖ loc_key ‖ auth_seed ‖ kek)
```

- This is RSPM's password-free unlock. **The password itself is never saved**, only keys derived from it, so a password reused elsewhere stays safe if the device is taken.
- One touch does everything: its PRF output under the device salt opens `DK`; the same assertion carries the server's salt, whose output with `kek` opens the slot for `MK`. (Mote's PRF option takes a `first` and a `second` salt, so both should ride one ceremony; whether every authenticator returns both is part of the phase 1 device matrix, and the fallback is a second touch.)
- The server still gets a fresh assertion and signature for every session.
- The trade-off is RSPM's R12 (§3.10). Other devices are unaffected.
- Untrusting a device deletes its record. An organization may forbid trusted devices.
- Records live in IndexedDB (`db`), and the app asks the browser to keep its storage (`db.persist`).

### 4.4 How an app gets its key

1. The app makes a one-time X25519 pair and sends the user to `https://id.os.software/#grant1.{app}.{b32(eph_pk)}.{state}`.
2. The identity app, once unlocked, looks the app up in a list compiled into its build (name to origin), derives `AK_app`, and asks its back end for a one-time sign-in token bound to that app and `eph_pk`, good for two minutes.
3. It seals `AK_app ‖ token` to `eph_pk` (X25519, HKDF, AES-GCM, with the app's origin and `state` in the AAD) and sends the user to that app's fixed address with the result in the fragment.
4. The app reads it with `route.takeFragment()`, which strips it from the address and history before anything else runs, opens it, and writes its own device record.

Fragments never reach a server. The return address comes from the compiled list, so there is no open redirect. Both apps use `routes=paths`, which `takeFragment` requires.

### 4.5 How an app signs in

- **First time on a device:** the app's back end redeems the token with the identity back end (an `extern server fn`, signed with `MOTE_PEER_SECRET`) and calls `auth.signInAs`.
- **After that:** a passkey touch opens the app's device record; the app signs its own back end's challenge with its certified signing key; the back end checks the signature against the public key in the handle record and signs the account in.
- **Each app keeps its own Mote accounts.** Under Postgres, Mote's accounts belong to one program's database and cannot be shared between programs, so each app has a small model mapping its own Mote account to the identity app's account id, made the first time someone signs in there.
- **Signing out everywhere** is a signed call from the identity back end to each app (`extern server fn`), which ends that account's sessions there. If Mote later lets programs share accounts under Postgres, this collapses to one `auth.signOutAll`; nothing else changes.

### 4.6 The account page

Passkeys (two slots; removing one needs the other), devices (trusted or not, with untrust and sign out), password and Emergency Kit (change, re-issue), the key fingerprint for reading aloud, addresses and aliases, sign out everywhere. On a phone it also links to the organization.

## 5. The vault: RSPM v1, exactly

> **Superseded on 2 December by §24.5.** The vault is no longer RSPM-compatible: its keys come from the account's master key, its labels are `osid/v1`, it has no credentials of its own, and its store is on an origin of its own. What follows is how it was first built; build from §24.5.

`vault.os.software` implements [RSPM PROTOCOL.md](../rspm/docs/PROTOCOL.md) with no deviations: credentials and derivation (§3), 4096-byte blocks (§4), the vault document and padding (§5), generations, head search, rollback detection and merge (§6), credential changes (§7), link and recipient shares and handles (§8), the store's API with proof-of-work, the client tag and the validity checks (§9), the backup file and passkey-protected device records (§10).

| Part | How it is built | Status of the pieces |
|---|---|---|
| Derivation, blocks, shares | `packages/crypto/rspm.mote`, from the constructions already written as Mote in [test/from-mote/crypto/checks.mote](test/from-mote/crypto/checks.mote). | Every RSPM vector passed in Mote, in a page, a worker and a `server fn`. |
| Device record (§10.2) | From [test/from-mote/passkey/device.mote](test/from-mote/passkey/device.mote). | Opened a record RSPM's own code wrote. |
| The store (§9) | Mote server routes with `cors=`; blocks in a model; create-once as `has` then `add` in one `atomic`; proof-of-work verified with `crypto.hash`; the tag function ported from `tag.wat`; hourly expiry with `server every`. From [test/from-mote/store/](test/from-mote/store/). | RSPM's worker tests passed, bar one: an unknown path answers 200, a Mote gap (§16). |
| Vault document, generations, merge | New code, against `rspm.json`. | To write. |
| UI | The mockup's `/vault` screens, plus lock, share, backup and settings. | Mocked. |

- **Proof of conformance:** every vector in `~/rspm/test/vectors` passes, and a vault written by this app opens in the reference client pointed at the same store, and the reverse.
- **Distinct from the account system:** its own sign-in name, password and Account Key; no cookies; its passkeys registered for `vault.os.software`, a different relying party from the accounts' `os.software`. The server cannot tie a vault to an OS account except by network address.
- **Custom Account Key:** accepted at creation, which is within the protocol.
- RSPM's reference worker admits only its own app by CORS, so the vault uses our store, not `api.rspm.me`.
- The protocol is still a draft. We track it.

## 6. Organizations, domains and federation

### 6.1 Identity records

Public records live in a public, create-once store shaped like RSPM's `h/` prefix. They are an OS extension (`os/v1`).

| Record | Path | Holds | Signed by |
|---|---|---|---|
| Handle | `h/{b32 of the address's hash, §22.1}` | The account's identity signing key, its certified app keys, a fingerprint. | The organization's key. |
| Domain | `d/{b32 of the domain's hash, §22.1}/{n}` | The organization's signing keys and the address of its deployment. | Entry `n` by the key in entry `n − 1`; entry 0 by itself. |
| Log | `l/{n}` | One line per record change: path, hash, time. Hash-chained. | The deployment. |

- Domain records form a chain. A key change appends an entry; nothing is rewritten. Clients remember the highest entry seen for each domain and refuse a shorter chain.
- The log makes a substituted key visible to the party it was substituted for: each client checks, when it syncs, that the log's entry for its own handle is the record it wrote.
- `fingerprint = trunc(H("os/v1/fp" ‖ identity_pk ‖ mail receiving keys), 20 bytes)`, shown as ten groups of five digits (§22.1). The mockup's four-digit groups are only a picture.

### 6.2 Claiming a domain

1. The owner creates an organization. Their browser makes its signing key, stores the private half in their keyring, and writes domain record 0.
2. The owner publishes DNS records:

| Record | Purpose |
|---|---|
| `_os.acme.com TXT "v=os1; fp=<fingerprint of record 0>; srv=os.software"` | Binds the domain to the organization's key and names its deployment. |
| `MX 10 mx1.os.email`, `MX 20 mx2.os.email` | Inbound mail. |
| `TXT "v=spf1 include:_spf.os.email -all"` | Outbound mail is accepted. |
| `os1._domainkey TXT "v=DKIM1; k=ed25519; p=…"` (and an RSA selector for receivers that lack Ed25519) | Outbound mail is signed. |
| `_dmarc TXT "v=DMARC1; p=reject; rua=…"` | Receivers reject forgeries. |

3. The server checks the records (`net.lookup`). **Clients check them too**, through DNS-over-HTTPS from two resolvers, so the server's word is not the only evidence. The mockup's Domains tab shows each record as found or waiting.

**Mail on a custom domain needs our own exchanger.** Cloudflare can only carry mail for a domain whose DNS it hosts, so the `MX`, SPF, DKIM and DMARC rows above wait for phase 6. Before then an organization can claim its domain with the `_os` record alone, which is enough for its identity, its members' keys and chat; its members' mail is at `os.email` addresses until the exchanger exists.

`os.email` is an organization like any other, owned by the operator, with its fingerprint in DNS and in the app's build.

### 6.3 Inviting members

- The owner's browser signs an invitation (organization, address, role, expiry) and puts it behind a link whose secret is in the fragment, as an RSPM link share (§8.2).
- The invited person sees who invited them, that the domain is verified, and the organization's policies, then **makes an account by the full protocol of §4.1**. There is no lighter path.
- Their browser sends the new identity's public keys to the owner. The owner's browser checks them against the invitation and signs the member's handle record. That signature is what makes `alice@acme.com` Alice.
- Roles: owner, admin, member. Admins invite and remove; only owners change policy, domains and recovery.

### 6.4 Policies

| Policy | Effect | Mote piece |
|---|---|---|
| Two passkeys required | Joining cannot finish with one. | `passkeysOf(user)?.length >= 2` |
| Security keys only | No platform or synced passkeys. | `passkeyMay(about)` on transports and the backup flag; full enforcement needs attestation (§16). |
| No trusted devices | The password at every sign-in. | Client refuses to write a device record; the handle record says so. |
| Recovery key | Off by default. An owner may switch on a hybrid key pair whose private half the owners hold; every member's `MK` is also sealed to it from then on. Members are told when it is switched on and when they join. | |

Without a recovery key, a departed employee's mail is unreadable to the company. `os.email` itself never has one.

### 6.5 Federation

- **Finding keys.** For any address, a client resolves `_os.<domain>`, fetches the domain chain from the deployment it names, checks the fingerprint against DNS, then fetches and checks the handle record. No central directory.
- **Delivery.** Between two OS deployments, mail and messages are sealed by the sender's browser and passed server to server over HTTPS. To a domain with no `_os` record, mail falls back to SMTP.
- **An RSPM identity as a federated identity.** An RSPM vault's `identity` has no signing key, but possession can be proved: the verifier seals a random value to the handle's X25519 and ML-KEM keys, and only the holder can return it. With that, an RSPM handle can be linked to an OS account, named as an organization's owner, or used to prove who someone is to another deployment. This uses RSPM v1 as it stands.

## 7. Mail

### 7.1 Inbound

**To begin with, Cloudflare receives mail for `os.email`.** Its Email Routing accepts the message and runs a Worker of ours: about fifteen lines that post the raw message, the envelope sender and recipient, and a signature made with a shared secret to a route on the mail back end. That Worker is the project's one piece of JavaScript.

`POST /in` on `apps/mail` is then the only place plaintext mail is touched:

1. Check the signature (`webhook.check`) and that the recipient exists and has room. A refusal goes back to the Worker, which rejects the message so the sender gets the bounce.
2. Verify DKIM, DMARC and ARC on the raw bytes with Mote's mail library. SPF needs the connecting server's address, which only Cloudflare saw, so its result is read from the headers Cloudflare adds. Score for spam. Record the results.
3. Parse just enough to build the **envelope**: sender, recipients, subject, date, a snippet of the text, whether there are attachments, message and thread ids, list headers, the check results.
4. Run the classifier and the field extractors (§8.1, §8.4) and put the label scores and fields in the envelope. No outside service is involved.
5. Seal to the recipient's mail receiving key (§3.6): one large object for the raw message, one small object for the envelope.
6. Store both in the bucket, add a row (account, object ids, size class, arrival time), send a push, and drop the plaintext. The message is held in memory only between steps 1 and 6.

The first device to sync a message opens it with the private key and writes a journal entry holding the message's key wrapped under the journal key. Later reads skip the public-key step, and rotating the receiving key strands nothing.

**What starting on Cloudflare costs.**

- Cloudflare reads every outside message, in and out. It was a postcard already; this is one more reader, and §3.9 says so.
- Only `os.email` addresses get mail. Custom domains wait for phase 6 (§6.2).
- Message size and volume limits are Cloudflare's. What exactly the Worker is given, and what headers Cloudflare adds, is found out by sending the first message through it at the start of phase 3. Nothing else depends on the answer, because everything past `arrive` is the same for any carrier (§19.1).

**Later, our own exchanger (phase 6).** `apps/mx`, a Mote back end with no page, accepts SMTP on port 25 with Mote's `server listen` and `smtpServe`, checks SPF itself, and hands the message to the same steps 2 to 6. Nothing after "a raw message arrived" changes, which is why the start on Cloudflare is cheap to leave.

### 7.2 Outbound

| To | What happens |
|---|---|
| An OS address, or a federated domain | The browser looks up the recipient's keys (§6.5) and seals. The server relays ciphertext. |
| Anyone else | The browser hands the server the message with a signature from the mail signing key. The server queues it (`job fn`) and sends it through Cloudflare Email Service with Mote's mail extension (`MAIL_PROVIDER=cloudflare`), which signs it for `os.email`. It is dropped once accepted or refused; a bounce comes back as a sealed message. |
| Both in one message | Each recipient gets their kind; the compose window says which before sending. |

- The sender's own copy is sealed in the browser before anything is sent.
- Sending through Cloudflare means its reputation, not a new address range's, and no warm-up. Our own DKIM keys and direct delivery come with the exchanger in phase 6.
- Outside sending is heavily restricted, for a long time. See §7.2.1.

#### 7.2.1 Limits on outside mail

**Why.** Every account sends outside mail as `os.email`. A handful of spammers would get the whole domain blocked by Gmail and Outlook within days, and every honest user's mail with it. Reputation is slow to build and fast to lose, so the limits start tight and loosen only with evidence. They apply to **outside** mail only: mail between OS users never touches another provider and is limited only against abuse of our own servers.

**Tiers.** An account moves up only by time and clean history, never by asking.

| Tier | Who | Outside messages a day | Outside recipients per message | New outside recipients a day |
|---|---|---|---|---|
| 0 | The first 7 days of an account | 0 (replies to mail they received are allowed: 5 a day) | 1 | 0 |
| 1 | After 7 days, no strikes | 10 | 3 | 5 |
| 2 | After 30 days in tier 1, no strikes, and some received outside mail | 50 | 10 | 20 |
| 3 | Granted by an operator only (an organization that asks, a person we know) | 200 | 25 | 50 |

- A "new outside recipient" is an address the account has never received mail from and never sent to before.
- A message to several recipients counts once per recipient against the daily total.
- Limits are counted in Postgres (Mote's `limit` counts there across every back end), per account, in a rolling 24 hours.
- An organization's members share a further cap for the organization (the sum of its members' tiers, at most 500 a day), so one organization cannot be used to multiply accounts.
- **The whole of `os.email`** has a daily ceiling set below what Cloudflare allows us; when it is reached, outside mail queues until the next day and the sender is told.

**Strikes.** Any one of these suspends an account's outside sending at once, until an operator looks:

- a spam complaint about its mail (from feedback loops and DMARC reports, once we have them);
- more than 5% hard bounces over its last 40 outside messages;
- a message the spam check below scores as spam;
- tripping a tier's limit three days running.

A suspended account can still read, receive, and send to OS users. Its inviter gets a strike if two people they invited are suspended.

**The spam check.** Outside mail passes through the server in clear while it is sent (§3.9), so it can be checked there, as every mail provider does: the classifier's `promotional` and `pitch` scores, link and attachment counts, executable attachments (refused outright), and the sender's recent bounce rate. It runs in the same process that sends, keeps nothing, and logs only a score. Sealed mail to OS users is never checked, because the server cannot read it.

**Signing up** is by invitation only for as long as these limits matter, with a proof-of-work, so each account traces back to a person who vouched for it.

**What a person sees.** The compose window says, before sending, how many outside messages they have left today and why the limit exists, in one line. A refused send says which limit and when it resets. A suspended account is told plainly what happened and that mail to OS users still works.

**Loosening.** The numbers above change only by editing this table, after a month of clean sending data for `os.email`. Our own exchanger (phase 6) does not loosen them: a new sending address range has even less reputation than Cloudflare's.

### 7.3 The mailbox

The journal (§3.7) is the mailbox. Its ops:

| Op | Carries |
|---|---|
| `msg.add` | Message id, wrapped item key, the envelope with its label scores, the folder it lands in, which rule put it there. |
| `msg.flags` | Read, starred, answered, forwarded. |
| `msg.move`, `msg.label` | Folder; labels added or removed. |
| `msg.del` | A tombstone; the stored objects are deleted by a signed request. |
| `folder.*`, `label.*` | Create, rename, recolor, delete. |
| `draft.put`, `draft.del` | A draft's sealed body id. |
| `rule.*` | Compiled rules and per-sender corrections (§8). |
| `contact.*`, `settings.set` | Address book entries; signatures, defaults. |

- **Threads** are computed in the browser from `Message-ID`, `In-Reply-To` and `References` in the envelopes.
- **Folders** are exclusive (a message is in one); **labels** are not.
- **Spam** is a folder the arrival step's score chooses; moving a message in or out trains nothing on the server. A failed DMARC check always shows its warning, wherever the message sits.

### 7.4 On the device: cache and search

- **Cache.** Envelopes and recently used bodies are kept as ciphertext in the origin's private file system (`fs`) and decrypted on demand. The cache is bounded by `db.room()`, and the app asks the browser to keep it.
- **Search** runs entirely in the browser with Mote's BM25 `search` battery. The index covers subjects, addresses and body text, is built in a worker as messages are decrypted, and is stored in the private file system under the cache key. It is built in segments, so new mail adds a small segment and old ones are merged in the background; the searcher stays loaded in its own worker.
- A device with no cache yet can search only what it has pulled. The sidebar says how many messages are searchable on this device, and offers to pull the rest.
- **Nothing about a query leaves the device.**

### 7.5 Reading and writing

- **Reading.** The body is shown with Mote's `htmlframe`: it cleans the HTML itself in a worker, then builds the cleaned tree into a sandboxed frame element by element, so no text of the message is ever parsed there and nothing in it can run. The frame sizes itself to the message and reports link presses to the page. Remote images are off until asked for (`images="block"`, with a count of what was held back and how many looked like trackers), then fetched through our proxy so the sender does not learn the reader's address. A line under the subject says how the message came: "End-to-end encrypted", "Standard mail. Sender verified.", or "Sender could not be verified".
- **Writing** uses Mote's `richtext` editor, whose document is a value the page holds and which writes mail-safe HTML with a plain-text alternative, the same to the byte in a page, a worker and on the back end. It has bold, italic, lists, links, quotes, headings and inline pictures; no tables, colours or fonts. Pasted HTML is cleaned on the way in. The footer of the compose window says whether every recipient's copy is encrypted, or how many go by standard mail.
- **Attachments** over 256 KiB are stored as their own large objects, uploaded straight to the bucket by presigned address.
- **Not in the first version:** IMAP, POP and SMTP submission for other mail programs. Mail only a browser can decrypt needs a local bridge, which is its own project.

### 7.6 Addresses

`name@os.email` for individuals; any number of addresses and aliases on an organization's domains; catch-all; `name+tag`. Reserved names (`postmaster`, `abuse`, `admin`, `security`, and the like) cannot be claimed and are routed to the operator or the organization's owner.

## 8. Rules: sorting mail in plain words

A person writes a sentence, and mail sorts itself:

> put all uber eats and doordash orders in a `delivery` folder
>
> all shipping confirmations go to Parcels
>
> receipts over $200 get the label Expenses

Rules are a headline feature of the mail app, not a settings page. The design has three parts, and the split between them is the point:

| Part | What it is | When it runs | Where | Sees mail? |
|---|---|---|---|---|
| **The compiler** | A language model with structured output. It turns the sentence into a JSON rule: a tree of tests on senders, subjects, bodies, headers, attachments and labels, with regexes where needed. | Once, when a rule is written. | An outside API. | **No.** It sees the rule's sentence. |
| **The rule** | That JSON, run by a small interpreter of our own. | On every message. | On the device. | It is ours. |
| **The classifier** | A fastText model of our own, trained on about a dozen coarse, soft labels that are not exclusive: one message can be `person`, `asks-reply` and `urgent` at once. It gives rules a `label` test for judgments no pattern can make: is this a pitch, is it urgent, does it want a reply, is it unhappy. | On every message. | On the back end as outside mail arrives; on the device for everything else. | It is ours. |

So a rule is **compiled once** from a sentence into fixed logic, and then **run forever** by code that never leaves our system. No mail content goes to a third party unless the person presses a button that says so (§8.3). Rules work on sealed mail, on imported mail and on the whole history, instantly and for free.

**The two halves are independent, which matters for the schedule.** The compiler and the interpreter need no training data: senders, attachments, headers and patterns work on day one. The classifier adds the soft judgments, and can ship later; until it does, the schema simply offers no labels and the model falls back to patterns.

Two earlier designs are set aside. Jev judging every message sent mail to a third party. Jev and Clairic compiling the rule could only fill a fixed shape, because neither writes logic; a language model writes the whole tree. Jev keeps one job: labelling the classifier's training mail (§8.7).

### 8.1 The classifier

**What fastText is.** A linear classifier over a bag of words and word pairs: each token and n-gram is hashed to a row of an embedding table, the rows are averaged, and one matrix multiply gives a score per label. Trained with one-vs-all loss, every label gets its own independent yes/no, which is exactly the non-exclusive labelling wanted here. It is small, runs in microseconds on a phone, and is fully deterministic.

**The labels: few, coarse and soft.** The compiled rule already handles everything exact: who sent it, what it says, what is attached. The classifier is for what no pattern can say. So its label set is small, about a dozen, each a judgment and each independent of the others:

| Group | Labels | What a rule says with it |
|---|---|---|
| Who wrote it | `person` (written by a human to you), `automated` | "only mail from real people" |
| What kind | `transactional` (a record of something you did), `promotional`, `newsletter`, `notification` | Tells an order from an offer from the same sender, which is the usual way a sender rule goes wrong. |
| What it wants | `pitch` (someone you don't know selling, recruiting or asking a favour), `asks-reply` (expects an answer from you), `urgent` (time matters) | "archive cold pitches", "star anything that needs a reply today" |
| How it sounds | `negative` (a complaint, bad news, anger) | "flag unhappy customer mail" |

Fine kinds of mail (a food order, a shipping notice, a flight) are **not** labels. A named sender, a pattern, an attachment or the sender's own embedded markup identifies them better than a classifier would, with no training data and no taxonomy to maintain. A fine label is added only if the rule corpus shows patterns failing at something people keep asking for.

A dozen labels with plenty of examples each is a far easier training problem than hundreds with a long thin tail, and the list rarely needs to change.

**What the model is given.** Not just the body. Each message becomes a line of tokens:

- the sender's domain and display name, as prefixed tokens;
- the subject, as prefixed tokens (so "order" in a subject weighs differently from "order" in a body);
- the first 2,000 characters of text;
- structural tokens: has an unsubscribe header, is a list, has an `.ics` or `.pdf` attached, contains a currency amount, contains something shaped like a tracking number, carries schema.org markup of some type.

**Size and delivery.** One file of a megabyte or two after fastText's own pruning and quantization, fetched once and kept by the service worker. The same file runs on the back end and in the browser, so both give the same answer for the same message. Inference is small enough to write in plain Mote in a worker (a few hundred hash lookups, a 32- or 64-wide average, a dozen dot products), so it needs nothing new from Mote.

**Where it runs.**

| Mail | Classified | Result kept |
|---|---|---|
| Arriving from outside | On the back end, before sealing. | Label scores inside the sealed envelope. |
| Sealed mail from OS users | On the device, after opening. | In the journal. |
| Imported mail | On the device, as it is imported. | In the journal. |

Each result records the model's version. When a new model ships, a device re-labels the mail it has cached in the background, which takes seconds for a hundred thousand messages.

**Calibration.** One-vs-all scores are not probabilities out of the box. Each label ships with its own calibration and two thresholds, picked on held-out mail: a high one to act on, and a lower one to suggest on (§8.5).

### 8.2 What a compiled rule is

A rule is data, not a prompt. It is one JSON document that fits a published schema:

```json
{
  "name": "Delivery orders",
  "when": { "all": [
    { "any": [ { "from": { "brand": "Uber Eats" } }, { "from": { "brand": "DoorDash" } } ] },
    { "subject": { "regex": "(?i)\\b(order|receipt)\\b" } },
    { "not": { "label": "promotional" } }
  ] },
  "do": [ { "move": "delivery" } ],
  "tests": { "match": ["Your DoorDash order from Thai Basil"],
             "skip":  ["Get 50% off your next DoorDash order"] }
}
```

`when` is a tree of `all`, `any` and `not` over these tests:

| Test | Forms | Notes |
|---|---|---|
| `from`, `to`, `cc` | An address, a domain, a brand name, a contact group, a regex on the display name | A brand name is resolved on the device against the brand directory, never trusted as a domain the model made up. |
| `subject`, `body`, `header` | `contains`, or `regex` | `body` is the visible text. `header` names one header. |
| `attachment` | Any or none; by type or extension; a regex on the file name; a size range; a count | "invoices with a PDF attached", "anything with a calendar file". |
| `label` | One of the classifier's dozen soft labels, with an optional strictness | Only labels the shipped classifier has (§8.1). |
| `field` | `amount`, `date`, `tracking`, compared with a value | From the local extractors (§8.4). |
| `list`, `auth`, `size`, `thread` | Is a mailing list; passed or failed sender checks; size range; "I have replied", "I started it" | |
| `time` | Days of the week, hours, older than a duration | |

- **Regexes are Mote's `re`**, which is linear-time by construction: no backreferences, no lookaround, so a pattern cannot be written that hangs a device on a hostile message. Each is checked with `re.check` before a rule is accepted.
- **The brand directory** is a shipped list mapping a few thousand brands to their sending domains and display names. A brand not in it falls back to matching the display name.
- A rule is evaluated by a small interpreter. It gives the same answer every time, and it can **say why**: "Moved by *Delivery orders*: sender is DoorDash; subject says \"order\"; not promotional (0.03)".
- Rules live only in the journal. **The server never stores a rule**, only the label scores it computed itself for outside mail.

### 8.3 Writing a rule: the compile step

A language model with structured output turns the sentence into the JSON of §8.2. It is the only outside service involved, it is called once per rule, and what it is sent is the sentence.

1. **The sentence** is typed at the top of the Rules page.
2. **One call.** The request holds: the sentence; the schema, with the `label` test's allowed values set to the labels the shipped classifier actually has; a short guide to the regex dialect; and the instruction to prefer, in order, a sender, a label, an attachment or header test, and a regex only when nothing else will do. The answer is constrained to the schema, so there is nothing to parse and no free text to trust. The model also fills `tests`: a few subjects that should match and a few that should not.
3. **Checking, on the device.** The JSON is held to the schema again (`check`). Every regex is compiled. Every label must exist. Every action must be on the allowed list (§8.6). Brand names are resolved. The rule is run against its own `tests`; a rule that fails them is sent back once with the failure, then shown as it is with the problem marked.
4. **Confirming.** The JSON is drawn back as editable chips by our own code, not by the model: **When** `from Uber Eats or DoorDash` and `subject mentions an order` and not `Promotional`, **Do** `Move to delivery (new folder)`. What the person confirms is exactly what will run. A regex shows as "subject matches a pattern", with the pattern one tap away.
5. **Trying it, instantly.** The rule runs over the whole mailbox on the device, with no call to anyone, and the page shows what it matches and what it nearly matches.
6. **Fixing it.** "It also caught the promo mails" can be typed as a follow-up; the model gets the current JSON and that remark, and returns a revision. By default it is sent **no mail**. Two things can add some, each only when pressed: "Make a rule from this message" sends that message's sender, subject and attachment names; "Show it this mistake" does the same for one wrongly matched message.
7. **On.** The rule applies to new mail, and "Apply to mail already here" is one press and costs nothing.

- Existing folder and label names are matched on the device, so they are not sent.
- The same chips can be built **by hand**, so rules work with the model unreachable or switched off.
- Which model is a setting. One call per rule means a strong model costs nothing that matters; an organization can point it at its own.

### 8.4 Fields pulled from a message

Some rules need a value from the mail itself: "receipts over $200", "flights in the next week".

| Source | Covers | Where |
|---|---|---|
| schema.org markup that senders embed for inbox features (orders, parcels, flights, reservations, invoices) | Exact, where present: mostly large senders. | Local. |
| Patterns: currency amounts with the word nearest them ("total", "amount due"), dates, tracking numbers by carrier format | Good on amounts and tracking numbers, weaker on "which date is the delivery date". | Local. |
| Clairic on the message | The best extraction, and the only one that reads prose. | **Outside**: this would send mail content to a third party again. |

The plan is the first two, run locally by the back end at arrival and by the device. Running an outside extraction model on messages is left out, for the same reason judging messages with Jev was.

### 8.5 Acting on a match

| The rule's weakest label score | What happens |
|---|---|
| At or above that label's "act" threshold | The actions are applied. The message shows "Moved by: delivery orders" with why, and undo. |
| Between "suggest" and "act" | The message stays put and shows a suggestion: "Move to delivery?" One tap answers. |
| Below | Nothing. |

- A rule with no label in it (only senders, words, shape) is exact and simply applies.
- Rules run in the order listed; a move rule can be marked "and stop".
- **Corrections stay on the device.** Undoing a rule's action on a message, or accepting a suggestion, is remembered for that sender: after a few, the app offers "Always for this sender" or "Never for this sender", which adds an exact line to the rule. Nothing a person corrects is sent anywhere.

### 8.6 What a rule may do

| Allowed | Not allowed (first version) |
|---|---|
| Move to a folder, add a label, star, mark read, archive, mute its notification, mark as important. | Delete, forward, reply, send anything, mark as not-spam, or act on a message that failed its sender check. |

Everything allowed can be undone and harms nobody if a crafted message fools the classifier.

### 8.7 How well this can work

An assessment, with the parts that are estimates marked as such. None of it is measured yet; the measurements are made as phase 3 is built (§8.9).

**Where it should be strong**

- **The exact part, which is most of what people write rules about.** Orders, receipts, shipping, bills, newsletters from named senders: senders, patterns, attachments and markup handle these without any model at run time.
- **The coarse kind labels.** Telling transactional from promotional from newsletter is the easiest thing a linear text classifier does, because the vocabularies barely overlap. I expect precision in the high nineties.
- **Pitches.** Cold sales and recruiting mail is more formulaic than it likes to think ("quick question", "15 minutes", "circling back"), and usually comes from a sender you have never written to, which the rule can test separately. I expect this to work well.
- **Named companies, attachments, headers.** "Uber Eats and DoorDash" compiles to senders, "invoices with a PDF" to an attachment test: both exact.
- **Reading the sentence.** Turning a sentence into a tree of tests is something current language models do very well, including "unless", "except on weekends" and nested either-or, which the Jev and Clairic design could not express. Constrained output means the result always fits the schema.
- **It ships without the classifier.** Rules about senders, words, attachments and headers need no training data at all.
- **Everything around the model.** It is instant, free per message, works offline, works on sealed mail and on a twenty-year import, gives the same answer every time, and can explain itself. A model called over the network can do none of those.
- **Trying a rule.** Seeing every historic match the moment a rule is written is a better experience than any amount of model quality, and it is only possible because classification already happened.

**Where it will be weak**

- **The soft labels are only as good as surface wording.** fastText reads words and word pairs, not meaning. On plain sentiment benchmarks that is enough for the mid nineties, but mail is harder:
  - `urgent` will catch "ASAP", "by end of day", "overdue", "final notice". It will miss a calm message that is in fact urgent, and it will fire on marketing that shouts "last chance", which is why rules should pair it with `person` or a sender.
  - `negative` will catch open complaints and miss politeness with an edge.
  - `asks-reply` is the hardest: a question mark is weak evidence.
  So these labels are better at **suggesting** than at acting. A rule built on one should start in suggest mode (§8.5) and earn its way to acting through the person's own corrections.
- **"Urgent for me" is not in the text.** Who the sender is to you matters more than their wording. The classifier cannot know that; a rule can, by naming senders or contact groups.
- **A better small model might beat fastText on exactly these labels.** Soft judgments are where a small neural model pulls ahead of a bag of words. fastText is the baseline because it is tiny and trivially run in Mote; the gap is measured before we commit.
- **Languages.** Quality follows training data. English first; each further language needs its own mail. One model can hold several, but an untrained language will be poor, not merely worse.
- **New senders and changing templates.** A model that learned "Uber Eats means food order" has learned a domain, not a concept. Training has to hide the sender some of the time so the words carry the weight, and testing has to be on senders the model never saw. The model will also age as templates change, so it needs retraining on a schedule.
- **Patterns standing in for meaning.** Where no label exists, the model will reach for a regex: "shipping confirmations" becomes something like `shipped|on its way|tracking number`. That catches most and also catches a newsletter that says "tracking". Patterns are English unless told otherwise, and they age as senders reword. This is the gap the classifier exists to close, and a rule that leans on a pattern for a *kind* of mail is marked "approximate" in the list.
- **The model writes blind.** By default it never sees the person's mail, so it writes from what it knows of how such mail usually reads. For large senders that is a lot; for a local utility or a small shop it is a guess. The instant try-it list is what catches this, and "make a rule from this message" is the remedy.
- **Made-up specifics.** A model asked for DoorDash's sending domain may invent one. That is why brands resolve through our directory and why every rule is run against the mailbox before it is switched on: a rule that matches nothing is shown as matching nothing.
- **One rule, one outcome.** "If it's a receipt then Expenses, otherwise Shopping" is two rules; the compiler returns two.

**The two real risks**

1. **Training data, for the classifier only.** Rules ship without it; the `label` test does not. "A large amount of labels" has to come from somewhere, and it cannot be users' mail, which we cannot read and should not. The sources I see, in the order I would use them:
   - **Seed mailboxes:** accounts of our own signed up to thousands of services, shops, carriers, airlines and newsletters, across countries, collecting real template mail over time. This is the only source of current, real transactional mail, and it takes weeks to fill.
   - **The team's own mail,** with consent, for realistic mixes.
   - **Generated mail:** a large language model writing varied messages per label, per language. Good for filling thin labels; risky as the main source, because a classifier trained on generated text learns the generator.
   - **Labelling by Jev.** Jev is well suited to this: one request per training message with a yes/no question per candidate label gives soft, non-exclusive labels, at roughly a tenth of a cent per message at the price in its documentation. A few hundred thousand labelled messages is a few hundred dollars. The fastText model is then a distillation of Jev's judgments into something we can run ourselves.
   - **Donated corrections,** only ever opt-in, later.
2. **Rules that are subtly wrong.** A rule that compiles, passes its own tests and looks right in chips can still be too broad or too narrow, and a regex is hard for most people to judge. The defences are the try-it list over real mail, the "approximate" mark, a "why" line on every action, undo, and the per-sender corrections of §8.5. Whether those are enough is what the rule corpus measures.

**Compared with judging every message with Jev**

| | Classifier and compiled rules | Jev on every message |
|---|---|---|
| Mail content shown to a third party | None | An extract of every judged message |
| Works on sealed and imported mail, and on history | Yes, free | Only by sending it out |
| Rules the server must see | None | Each rule's questions |
| Cost per message | None | Small |
| Open-ended conditions ("sounds urgent") | No | Yes |
| New kind of mail | Needs a label and a retrain | Works at once |
| Explains itself | Yes | No |
| Our work | A schema, an interpreter, a compiler prompt; then a dozen labels, training data and a training pipeline | A proxy |

The trade is clear: tests that are exact but literal, and real work for the classifier, in exchange for privacy, speed and reach. For a product whose premise is that nobody reads your mail, I think it is the right trade.

**A way to keep the open-ended rules,** if wanted: a rule no test can express could be offered as a clearly marked "smart rule" that asks Jev about each message, off by default, with the disclosure the earlier design had. That is open decision 2.

### 8.8 How it is built

| Piece | What | Where |
|---|---|---|
| Labels | The dozen labels, each with a name and a one-line definition that is also the question Jev is asked when labelling training mail. Versioned and published. | `packages/rules/labels` |
| Training pipeline | Collect, de-duplicate by template, label with Jev, split by sender and by time, train with fastText (one-vs-all loss, word pairs, subwords), prune and quantize, calibrate, report. Ordinary offline tooling, not shipped product code. | `tools/train` |
| The model file | Embeddings, label matrix, per-label calibration and thresholds, version. | A hashed asset of the mail app and its back end |
| Inference | Tokenize, hash, average, multiply, calibrate. | `packages/rules/classify.mote`, in a worker |
| Field extractors | schema.org markup reader; amount, date and tracking-number patterns. | `packages/rules/fields.mote` |
| Brand directory | Brands to domains and display names. | `packages/rules/brands` |
| Rule schema and interpreter | §8.2: the shapes, `schema(Rule)` for the model, the tree walker, the "why" line. | `packages/rules/rule.mote` |
| Compiler | The request, the checks of §8.3, the retry, the chips. The call is one `server fn` in `apps/mail` (`compileRule(sentence, previous?, remark?, example?)`), holding the API key, limited per account per day. | `packages/rules/compile.mote` |

Mote needs nothing new: `schema(Shape)` writes the JSON Schema, `check` holds the answer to it, `re.check` vets each pattern, `net.send` with `secret()` makes the call (or the `ai` extension, which already does typed answers), and workers run the interpreter and the classifier.

### 8.9 What to measure, as it is built

| Experiment | Question | Pass |
|---|---|---|
| The classifier | The dozen labels of §8.1, several thousand messages each from seed and team mail, labelled by Jev and spot-checked by hand, tested on unseen senders. Compared against a small neural model on the same data. | Kind labels: precision at least 0.97 at recall 0.85. Soft labels: good enough to suggest (precision at least 0.8 at useful recall), and the gap to the neural model known. |
| Size against accuracy | What does pruning and quantizing to 0.5, 1 and 2 MB cost? | Little. |
| A corpus of rules | Three hundred sentences people would really write, collected from the team and friends, each with a set of real messages it should and should not catch. Compiled with two or three candidate models, with labels switched off and on. | At least 90 percent sort their messages correctly as compiled; at least 97 percent after one remark. Also: how much switching labels on improves the "kind of mail" rules, which says how much the classifier is worth. |
| Jev as a labeller | Agreement between Jev's labels and a person's on a thousand messages. | High enough that the classifier's ceiling is not the labels. |
| Field extraction | How often is schema.org markup present, and how good are the amount patterns, on seed mail? | Enough for "receipts over $200" to be worth offering. |
| Inference in Mote | Time per message in a worker on a mid-range phone. | Under a few milliseconds. |

The rule corpus comes first: it needs no training data, and its labels-off result is what could ship earliest. If the classifier experiment fails, rules still ship, on senders, attachments and patterns.

### 8.10 The screens

Not in the mockup yet: the Rules page (the sentence box, the list of rules with match counts and on/off), the confirm card with editable chips and the pattern behind a tap, the follow-up remark box, the try-it list, the "approximate" mark, the "Moved by … because …" line and the suggestion line on a message, "Make a rule from this" in the message menu, and the by-hand rule builder.

## 9. Import from Google and Proton

Import runs in the browser, because the dump is plaintext and the server must not see it.

| Source | What the dump is | What we read |
|---|---|---|
| Google Takeout | One or more `.zip` or `.tgz` archives holding `.mbox` files, the main one often tens of gigabytes. | Each message; labels from `X-Gmail-Labels`; threads from `X-GM-THRID`; read and starred state from the labels. |
| Proton | The export tool writes a folder with an `.eml` and a metadata `.json` per message, plus label definitions. | Each message; labels, folders and flags from the metadata. |

The exact layouts are fixed against a real dump of each kind at the start of phase 4.

1. The user picks the archive, or the folder. Files are read from disk in pieces, never whole.
2. A worker walks the archive, splits the mailbox into messages, parses each, and builds its envelope.
3. Each message is sealed and uploaded in batches straight to the bucket. The journal gets its labels and state. The search index grows as it goes.
4. Progress is saved after every batch (the byte offset, and a keyed hash of each message seen), so an import that stops resumes where it was and never duplicates.
5. The screen is kept awake while it runs. The page shows how many are done, the time left, and every message that could not be read, with the reason and a way to save it as it was.

- Gmail labels become labels; `Inbox`, `Sent`, `Drafts`, `Spam`, `Trash` become folders. Proton folders and labels map directly.
- Rules do not run on imported mail unless asked (§8.3).
- A dump too large for a tab to finish comfortably gets a second route later: the same Mote code built as a local program that runs on the user's machine with Bun.

## 10. Direct messages and calls

### 10.1 Who you can reach

- **A person's username is their mail address.** It is the name they sign in with, the name mail reaches them at, and the name whose handle record holds the keys messages are sealed to. Anyone who knows an address can start a sealed conversation with it.
- Inside an organization, people are found in its directory. Across organizations, by address, resolved as in §6.5.
- A first conversation says where the other person's key comes from. An organization's signature shows as "Keys verified by kestrel.works". A personal address shows "not yet verified" and offers the numbers to compare in person or on a call.

### 10.2 Messages

- A conversation has a symmetric **epoch key**, sealed to each member's chat receiving key. It is replaced whenever membership changes, and weekly.
- History is a journal (§3.7): a new device has it, the server cannot reorder it, a rollback is noticed.
- Messages are signed by the sender's chat signing key.
- There is no forward secrecy inside an epoch: someone who later obtains a member's keys can read that epoch. That is the price of history on every device with account-level keys. MLS is the upgrade path.
- Attachments are large objects. Typing and presence ride the open line (`emit`) and are not stored.
- Push notifications say "New message" and nothing else until the service worker can open a sealed preview (§15).

### 10.3 Calls

- Voice, video and screen sharing use Mote's `rtc`: a mesh, media going browser to browser. That fits about four people with video and eight with voice. Larger rooms need a forwarding server and frame encryption, later.
- Media is encrypted between browsers by WebRTC, but the signalling server could swap the keys' fingerprints and sit in the middle. Each side therefore authenticates the connection's fingerprints with the conversation's epoch key, and a peer that fails is dropped (Mote's `rtc.join(room, {verify: key})`). The call screen says "Encrypted, peers verified" only when that has passed.
- Ringing is a push with answer and decline.
- A setting forces all media through the TURN relay, for people who do not want peers to learn their address.
- Screen sharing is desktop only; phones do not offer it.

## 11. Docs and photos

Sketched only, so that earlier phases do not close doors.

- **Docs:** a document is a journal of encrypted edits merged without conflicts, with the same rich text editor mail uses. Sharing seals the document's key to each collaborator.
- **Photos:** originals as large objects, thumbnails and metadata made in the browser (`img`), albums as journals, sharing by sealed keys or by link (RSPM §8.2).
- Both reuse §3.5 to §3.7 unchanged. Neither needs new cryptography.

## 12. Design

Decided on the mockup, after two rejected directions (a stock component-kit look, then a themed "letters and wax seals" look). The interface is minimal and plain, and it does not perform its security.

### 12.1 Rules of the look

| | |
|---|---|
| Colour | Black on white, or the reverse. No accent colour: the accent is the text colour. Three signals only: green (verified), amber (caution), red (danger), used on a small icon or a line of text, never as a fill behind content. Mail labels keep small muted dots. |
| Type | One system sans (`-apple-system, Inter, Segoe UI`), three weights (400, 500, 600). 14px base; 22px for a page's title; 12.5px for secondary lines. Monospace only for codes, keys and DNS values. |
| Structure | Hairline rules and space, not cards. A selected row is a light grey fill. One level of rounding (7 to 8px). No shadows, no gradients. |
| People | Grey circles with initials. A small green dot for "here". |
| Unread | A small black dot and a heavier weight. No coloured counts. |
| Security status | One line of small text with an icon: "End-to-end encrypted", "Standard mail. Sender verified.", "Not yet verified". Never a badge, banner or colour wash, except a real warning (a failed sender check). |
| Words | Plain and short: "New message", "Sign in", "Organization", "Import mail". No metaphors. |
| Motion | Almost none: 120ms fades on hover and state. |

### 12.2 Layout

- **Desktop:** a 56px rail of icons (Mail, Chat, Vault, Docs, Photos; Organization and the account at the foot), then each app's own panes. Mail is three panes: mailboxes (208px), list (372px), message. Chat and the vault are two: list (320px), detail.
- **Phone:** one pane at a time, with a bar of four tabs at the foot (Mail, Chat, Vault, Account). Mailboxes open as a sheet from the left.
- Every pane head is 52px tall, so rules line up across panes.
- Reading widths: 680px for a message, 520px for a vault item, 600 to 720px for settings.
- Sign-in screens are a single 340px column with no card around it.
- The vault looks like every other app. Its separateness is said in a line ("Separate from your OS account"), and enforced by its origin.

### 12.3 Components

The mockup's `ui.mote` is the start of `packages/ui`: `Frame`, `Rail`, `TabBar`, `PaneHead`, `Page`, `Section`, `SetRow`, `Two`, `Note`, `Face`, `Field`, `Search`, `Tool`, and its own `Button` (which stands in for the kit's everywhere). Mote's kit supplies `Dialog`, `Sheet`, `Select`, `Checkbox`, `Switch`, which follow the same colour roles.

Still to design: the Rules screens (§8.9), the message menu and label picker, the compose editor's toolbar, the share dialog, empty and error states, onboarding after sign-up, and the installed-app update prompt.

### 12.4 Checked, and not

Every mocked screen was looked at on desktop (1440 wide) and phone (390 wide) in light, and mail, chat and the organization in dark, in headless Chrome. Not yet checked: Safari, Firefox, a real phone, keyboard-only use, a screen reader, right-to-left text.

## 13. Data and the back ends

### 13.1 What is stored where

| Store | Holds | Notes |
|---|---|---|
| Postgres (PlanetScale), one database per app | Everything below as Mote models. | SQLite on a developer's machine; `MOTE_SQL=postgres://…` in deployment, with no code change, once the PlanetScale check passes (§16). |
| S3-compatible bucket | Sealed messages, envelopes over the inline limit, attachments, checkpoints, files. | Versioned, replicated to a second region. Uploads and downloads by presigned address. |
| The device | Device records (IndexedDB); ciphertext cache and search index (private file system). | Per origin. |

### 13.2 Models, by app

| App | Model | Key fields |
|---|---|---|
| id | `Account` | account id, `login_id` (unique), `auth_pk`, primary address, organization, role, state. |
| id | `Passkey` | account, credential id, public key, counter, AAGUID, `prf_salt`, `wrap`. At most two per account. |
| id | `Keyring` | account, app, ciphertext. |
| id | `Address` | address (unique), account, kind (primary, alias, catch-all). |
| id | `Org`, `Domain`, `Invite` | name, policies; domain, state, record checks; invite hash, address, role, expiry. |
| id | `Record` | path (unique), bytes, verifier. The public `h/`, `d/`, `l/` store. Create-once. |
| id | `Grant` | one-time sign-in tokens for the hand-off, hashed, two minutes. |
| mail | `Arrival` | account, object ids, size class, arrived. What a device has not yet journaled. |
| mail | `Entry` | journal id, `n` (unique together), ciphertext. Create-once. |
| mail | `Outbound` | account, state, tries. The body is held only while queued. |
| mail | `Quota`, `Usage` | bytes stored; sends and rule compilations per day. |
| mail | `Sender` | account, tier, tier since, strikes, suspended (and why), outside recipients seen (hashed). |
| chat | `Conversation`, `Member`, `Entry` | members by account; journal as above. |
| vault | `Block` | path (unique), 4096 bytes, hour (for `e/`). No account. |

Rules on every model are the narrowest that work: a row is readable and writable only by its account, and `Record` and `Block` are public to read and create-once to write, exactly as their protocols say. `mote check --access` output is reviewed at each phase.

### 13.3 The server's calls, in outline

| App | Calls |
|---|---|
| id | `available`, `signupBegin`, `signupFinish`, `loginBegin`, `loginFinish`, `passkeyAddBegin/Finish`, `passkeyRemove`, `rewrap`, `grant`, `redeem` (peer only), `orgCreate`, `domainAdd`, `domainCheck`, `invite`, `inviteAccept`, `memberSign`, `policySet`; routes for `h/`, `d/`, `l/`. |
| mail | `challenge`, `signIn`, `arrivals` (live), `head` (live), `entries`, `append`, `presign`, `send`, `compileRule`, `imageProxy` (route). |
| mail (arrival) | Route `POST /in`, signed by the Worker. No session. |
| mx (phase 6) | No calls from pages. SMTP in, handing to the same arrival steps; `deliver` (peer only) for direct outbound. |
| chat | `challenge`, `signIn`, `conversations` (live), `head` (live), `entries`, `append`, `presign`; `server call` for rooms. |
| vault | Routes only: `GET`, `HEAD`, `PUT`, `DELETE /v1/{path}`, `GET /v1/pow`. |

## 14. Infrastructure and operations

| What | Where | Why |
|---|---|---|
| The apps | Bun processes behind TLS, one process per app to begin with. | Any host will do while Cloudflare carries the mail; port 25 matters only from phase 6. Sign-in limits and call rooms are per process unless Postgres holds them. |
| Database | Postgres on PlanetScale. | Managed backups and point-in-time recovery. |
| Blobs | An S3-compatible bucket, versioned, with a replica. | |
| Calls | coturn at `turn.os.software`, with Mote's time-limited credentials (`MOTE_TURN_SECRET`). | |
| Rules | A language model API, when a rule is written. | It sees rule sentences; mail only when a person sends one message as an example (§8.3). |
| Classifier training | Offline, on our own machines, from seed mailboxes. | The model file ships with the apps (§8.7, §8.8). |
| Mail in and out, at first | Cloudflare: Email Routing with a small Worker in, Email Service out, for `os.email` only. | No exchanger, certificates, reverse DNS or sending reputation to build before there is a product. |

- **Secrets** (each a Mote `secret()`): database URL, bucket keys, DKIM private keys, `MOTE_PEER_SECRET`, `MOTE_TURN_SECRET`, the fake-answer secret of §3.4, the rule compiler's API key, the Cloudflare sending token, the Worker's shared secret, VAPID keys.
- **DNS for `os.email`:** hosted at Cloudflare, which sets the MX, SPF and DKIM records its mail services need; we add DMARC `p=reject` and `_os` with the operator organization's fingerprint. MTA-STS, TLS-RPT, our own DKIM selectors and reverse DNS come with the exchanger.
- **Deliverability:** Cloudflare's to begin with. We still watch DMARC reports and keep a suppression list for hard bounces. Warm-up and postmaster tools matter from phase 6.
- **Backups** hold only ciphertext and public data. A leaked backup is the server compromise of §3.10, not worse. Restore is rehearsed before phase 3 is called done.
- **Monitoring:** Mote's JSON logs and `/healthz`; queue depth, delivery failures, classifier time, rule-compile failures and cost, store growth. No message content or addresses in logs: the arrival route logs an id and an outcome.
- **Abuse:** `abuse@` and `postmaster@` are read by a person; an account can be suspended (its sends refused, its mail still delivered) without anyone being able to read it.
- **Deploys:** reproducible builds from a tagged commit; each release's build hash committed to the repository, where the server cannot rewrite it; `update=ask` on every app.
- **Staging** runs on `*.localhost` or real HTTPS, since Mote pages need a secure context.

### 14.1 Open source, review and self-hosting

**Everything is public.** This repository (the apps, the packages, the protocol and threat model, the Worker, the deploy files, the classifier's labels and trained model, the brand directory), alongside Mote and RSPM, which already are. What stays out: secrets, and the mail used to train the classifier, which is other people's writing.

**Review replaces a commissioned audit.** There is no single paid audit to wait for. Instead:

| What | How |
|---|---|
| Open reading | Anyone can read the code and the spec, with whatever tools they like, including their own AI agents. `docs/PROTOCOL.md` and `docs/THREAT_MODEL.md` are written to be checked against the code, section by section. |
| Model-assisted review | Before each phase is opened to people outside the team, people we know run the strongest available models from Anthropic and OpenAI, including the restricted security-research ones, over that phase's code and its part of the spec, looking for flaws. |
| A fixed brief | Each review gets the same things: the threat model, the list of one-way decisions (§19.2), the claims the product makes (§3.9), and the instruction to break them. Reviewing against stated claims finds more than reviewing code cold. |
| Findings in public | `SECURITY.md` says how to report. Every finding is logged in the repository once fixed: what it was, who found it, what changed. An unfixed serious finding holds the release. |
| Kept honest | The landing page and the app say "open source and publicly reviewed", never "audited". |

What this does and does not buy, plainly. It is continuous, it covers every release rather than one snapshot, and it scales with how many people look. It is not a firm putting its name to a result, and model-assisted review is new enough that nobody can say how its miss rate compares with a specialist's. The parts where a miss is unrecoverable (the key derivation, the wrap, the sealing construction) are small, follow RSPM closely, and are the first thing every review is pointed at. If a commissioned review of just those parts ever looks worth it, nothing here prevents it.

**Self-hosting is a first-class path.** It is how a careful organization removes us from its trust entirely, and it is what federation (phase 7) connects.

- **Nothing is hard-wired to our domains.** The app domain (which is also the passkey relying party), the mail domain, the list of apps for the key hand-off, the bucket, the database, the mail carrier and the rule compiler's model are all settings read at build or start.
- **One command to stand up.** `deploy/` holds a compose file for the four back ends on Bun, Postgres, an S3-compatible store and coturn, with a `.env.example` that Mote generates and we annotate. A small deployment may run SQLite by leaving `MOTE_SQL` unset.
- **Mail for a self-hoster** is either their own Cloudflare account with our Worker, or, from phase 6, the exchanger on their own port 25.
- **Rules without an outside model:** the by-hand rule builder always works; the compiler is optional and takes any model with structured output, including one they run.
- **Updates** are tagged releases with a published build hash; a self-hoster builds from the tag and compares.
- `docs/SELF_HOSTING.md` is written and tested by standing up a second deployment from nothing, which is also phase 7's first step.

**Going public.** Not yet. When version 1 is ready it is squashed into one commit named `initial commit`, so the public history starts clean and holds no secret. The mockup's invented names and mail stay invented. After that, issues, the findings log and the roadmap live in the repository.

## 15. PWA

- Every app is installable and opens offline to its cached state. Writes made offline queue and send when the line returns.
- **Notifications.** Because content is sealed, a notification says only "New mail" or "New message", unless the app sets up a notification key: Mote's `on push.received` lets the service worker open a short preview sealed to a key it holds in IndexedDB. Honouring a rule's "mute" before a device has seen the message would mean telling the server which labels to stay quiet for; that is left out at first, so a muted message may still notify.
- **Phones:** safe-area layout, no input zoom, a share target ("share to Mail"), `mailto:` handling, a badge with the unread count, the camera for QR codes in the vault and at sign-in.
- **Limits to design around:** an installed iOS app has storage separate from Safari and a memory ceiling near the Argon2id cost (the reason RSPM chose 64 MiB); passkey PRF and the WebCrypto curves vary by browser and get a tested matrix at the start of phase 1; background work stops when the app is closed.
- **Updates:** the service worker keeps the installed build and asks before switching, showing the new build's hash.

## 16. What Mote has, and what it still needs

Everything asked of Mote in tiers 1 to 3 is on its `main` (`ea7d1e2`, 1 Dec), and the `mote` on this machine is built from it. All of it was tested in headless Chrome on one Mac, on Bun 1.2.20. **Run back ends on Bun 1.2.20** until Mote says otherwise: under 1.4.5 a few things differ (TLS with a given authority, a WebSocket close code, `HEAD`'s length). Mote's own account of what landed is in `~/husk/docs/plans/os-handoff/`. The requests are in [MOTE_PROMPT.md](MOTE_PROMPT.md).

| Area | State | What it gives OS | Not yet proven, or missing |
|---|---|---|---|
| Cryptography | On `main`. | `crypto.aes` (and non-extractable key handles), `x25519`, `ed25519`, `mlkem768`, `pow`, `randomBytes`, `argon2id` bytes, SHA-3, BLAKE2b; pages, workers, back end. `bytes.base32`. | Nothing stops key bytes landing in `persist` or a log; HKDF cannot give a key handle. Our own code review has to hold that line. |
| Passkeys | On `main`. | PRF with two salts, use with no back end, a cap per account, AAGUID. | Only Chrome's virtual authenticator. No attestation. |
| Fragment, routes, delivery, accounts | On `main`. | `route.takeFragment`, `HEAD`, `cors=`, reproducible builds, `policy=strict`, `update=ask`, `auth.create()`, `auth.limit`. | A back end with no page still answers unknown paths with 200; no `taken` failure kind; no body limit per route. All have workarounds. |
| Postgres | On `main`. | `MOTE_SQL=postgres://…` keeps models, jobs, answered calls, leases, accounts, sessions and the counts of `limit` and `auth.limit` in Postgres, with `MOTE_SQL_DIRECT` for use behind a transaction pooler. Turns are one at a time across back ends; `live` follows other processes' writes. No change to a program's code. | Tested against a PostgreSQL 17 the tests start, **never a hosted one or a real pooler**: PlanetScale is ours to try. Each statement is a round trip, so bulk writes belong in `addAll`. Push devices and the notify inbox are still SQLite. A model with a full-text index is refused (we have none). `mote test` always uses SQLite. |
| Listening | On `main`. | `server listen name(c) port=… cert=… key=…`: a block per accepted connection, TLS from the first byte or `c.startTls()`, certificates re-read when they change, `max=`, `maxIp=`, `timeout=`, `limit`. A program may be listeners only. | Never on port 25 on the internet. |
| The mail library | On `main`. | An SMTP server (`smtpServe`, with the program's `smtpRecipient` and `smtpMessage`; STARTTLS, SIZE, PIPELINING, 8BITMIME, SMTPUTF8, CHUNKING). A message parser that reads in one pass from a reader (MIME, encoded words, nested parts, legacy character sets), in a page and on the back end. An mbox reader with offsets. Addresses. DKIM verify and sign (RSA and Ed25519), SPF, DMARC with the organizational domain, ARC. `mailDeliver` to MX hosts with STARTTLS and MTA-STS, retried through a job, bounces parsed. | **Never exchanged mail with Gmail, Outlook or Fastmail.** Its docs give the exact check to run with a domain and a machine; that is now ours. |
| Mail content | On `main`. | `html.clean` and `html.text` (a real HTML tokenizer and tree builder, an allow-list, CSS by allow-list; 84 KB gzipped), run over DOMPurify's fixtures and OWASP's evasion list. `htmlframe` (§7.5), which works under `policy=strict`, so no second origin is needed. | Rendering fidelity on real newsletters beyond the test letters. Safari and Firefox. |
| Rich text | On `main`. | `richtext`: the document is the page's value; it emits operations a merging layer could consume later. | **No phone keyboard has been tried** (autocorrect, Gboard, dictation). No merging of simultaneous edits yet. |
| Large files | On `main`. | `fs.open` readers with `seek` and `find`, `fs.writer`, `zip.entries` and `zip.open` (zip64, inflated as read), `zip.gunzipStream`, `tar.entries`; `append`, `info`, `move` in a page; `screen.awake`. The docs' own example is a Takeout mbox read a thousand messages at a time with a saved offset. | A real multi-gigabyte Takeout on a real phone. |
| Search | On `main`. | Segments ranked together, merged, ids removed; weighted fields, phrases, prefixes; match positions for snippets; case and accents folded; CJK handled. A searcher kept loaded in its own worker: 500,000 short documents in 40 segments answer in 1 to 13 ms on this Mac. | A real phone (the bench only slows a desktop down four times). Memory: about the size of the segments, 105 MB for that half million, which is the figure to watch on iOS. |
| The service worker | On `main`. | `on push.received` in a `push.js` of the program's own, with `db` and `crypto`, so a sealed preview can be opened; notifications with buttons; a share target, `mailto:` and file handlers, shortcuts, a fixed id and scope. | Share target and handlers are Chrome-only by the platforms' own limits (no share target on iOS). Checked in Chrome. |
| Calls | On `main`. | `rtc.join(room, {verify: key})`: each side proves both DTLS fingerprints under the key before any media; `relay: true`; `call.ring(accounts)` with Answer and Decline pushed to devices. | Rooms are still one process's memory. Chrome only. |
| Other browsers | Not done. | | Mote's suite still drives Chrome alone. Safari, Firefox and real phones are checked by us, by hand, at the start of the phase that needs them. |
| Rules | Nothing was needed. | `schema`, `check`, `re.check`, `net.send`, workers. | |

**Facts from Mote's report that shape our code.**

- **One database holds one program's models, and its accounts.** Four apps are four databases, and accounts are not shared between them under Postgres (§4.5).
- **No tool moves SQLite data into Postgres.** Anything deployed starts on Postgres (§19.2).
- **The mail parser is byte-identical in a page, a worker and the back end**, except legacy Asian character sets (Shift_JIS, GBK, Big5, EUC-KR), which decode only in a browser. The arrival step's snippet for such a message may be garbled; the device, which parses it again, shows it right.
- **Mote's SMTP server spools a message to a file** as it arrives. That breaks "never on disk unsealed" in phase 6 unless the spool is memory-backed; noted for then.
- **A sealed push preview must fit in 2,000 bytes**, and the push handler cannot use the Argon2id or ML-KEM batteries, so previews are sealed to a symmetric notification key.
- **With `routes=paths`, each path has its own `db` store** and the service worker uses the root's. Device records and the notification key are kept at the root.
- **A picked file must be picked again after a reload**, so import copies the archive into the private file system first.
- **Mail is drawn on white** in `htmlframe`; a dark treatment is ours to add. So are the "show images" control and the image proxy.
- **Not built in Mote:** an encrypted local database (we use sealed segment files, as planned), call rooms across processes, a forwarding server for large calls.
- **A ring tells the caller whether the other person has the app open.** Acceptable inside an organization; for strangers, ringing is allowed only after the callee has replied once.

**What this changes.** Nothing is waiting on Mote. What remains is proving its work in the places it could not reach (a hosted Postgres, Cloudflare's mail services, the real mail network, Safari and Firefox, phones), and each of those is tried at the start of the phase that needs it (§19.3).

## 17. Repository layout

```
PLAN.md  MOTE_PROMPT.md  README.md  LICENSE  SECURITY.md  FINDINGS.md
docs/        PROTOCOL.md (os/v1), THREAT_MODEL.md, SELF_HOSTING.md
mockup/      the UI mockup: app.mote, ui.mote, data.mote, and a file per app
packages/    crypto/    os/v1 formats, key hierarchy, sealing, journals; rspm/v1 for the vault
             identity/  records, lookup, DNS checks, the key hand-off, app sign-in
             ui/        the shared frame and components (from mockup/ui.mote)
             mail/      message model, envelope, threading, import readers
             rules/     rule schema and interpreter, compiler, brand directory, field extractors, labels, classifier inference
tools/       train/     the classifier's training pipeline (offline)
apps/        id/  mail/  chat/  vault/  www/      (mx/ in phase 6; docs/ and photos/ later)
test/        vectors/     known answers for every os/v1 derivation and format
             from-mote/   Mote's RSPM conformance tests, to port into the packages
deploy/      compose file, annotated settings, DNS, runbooks; worker/, the Cloudflare Worker that hands arriving mail to apps/mail
```

Each app is a Mote project that takes the packages through `mote.toml`.

## 18. Testing

| Layer | How | Gate |
|---|---|---|
| Cryptography | Known-answer vectors run in a page, a worker and a `server fn` (the pattern in `test/from-mote/crypto`). RSPM's vectors for the vault; our own, generated once and frozen, for `os/v1`. | Every vector, every place. |
| Protocols | `mote test` blocks: sign-up, sign-in, wrong password, unknown `login_id` indistinguishable from known, rewrap, hand-off, journal create-once and rollback. | Phase exit. |
| Passkeys | Chrome's virtual authenticator with PRF in the suite; the real matrix by hand (below). | Start of phase 1, and before each release. |
| Vault conformance | RSPM's worker tests against our store; vaults opened both ways with the reference client. | Phase 1 exit. |
| Mail | A corpus of real, awkward messages through the parser; sanitizer bypass corpora with no script run and no request made; round trips with Gmail, Outlook and Fastmail. | Phase 3 exit. |
| Rules | The classifier on held-out senders, per label; the rule corpus through the compiler with recorded model answers; the interpreter as plain unit tests, including hostile patterns and inputs. | The bars of §8.9. |
| Pages | `mote test … page` for each flow; screenshots at desktop and phone, light and dark. | Each change to a screen. |
| Access | `mote check --access` reviewed for every app. | Phase exit. |
| Review | Model-assisted review of the phase against its claims (§14.1). | Before the phase is opened to anyone outside the team. |

**The device matrix (start of phase 1, and before each release):** Mote's tier 1 calls (X25519, Ed25519, passkey PRF with two salts, `policy=strict`, `route.takeFragment`) on Safari for iOS as an installed app, Safari and Firefox on desktop, Chrome on Android; with a YubiKey, a phone's platform passkey and a synced passkey. The vault is built first partly so that this is found first.

## 19. Phases

There is no preparatory phase. Building starts with the vault, and each check is done inside the phase that first depends on it, on the real thing. That is safe because of how the work is cut: the decisions that are hard to undo are few and named, and everything else sits behind a seam that lets it be swapped later.

### 19.1 Seams: what can be swapped without redoing anything

| Could change | The seam | Swapping it means |
|---|---|---|
| Who carries outside mail (Cloudflare now, our own exchanger later, anything else) | One function on each side: `arrive(raw, sender, recipient, spfResult?)` in, `deliver(message)` out. Nothing past them knows the carrier. | A new caller of `arrive`, a new body for `deliver`. |
| The database (SQLite on a laptop, Postgres deployed) | Mote models; `MOTE_SQL`. | A setting. But see the one-way list: real data starts on Postgres. |
| Where blobs live | `packages/store`: put, get, presign, delete by object id. | A new implementation. |
| The rule compiler's model | A setting; the contract is the rule's JSON schema. | A setting. |
| The classifier | Its version is stamped on every result; rules name labels, not a model. No classifier at all is a valid state. | Ship a new file; devices re-label in the background. |
| Every stored format | A version byte on every ciphertext, `v` in every journal entry, envelope, rule and record, and a `scheme` on every account, wrap and device record. | Readers accept old and new; writers move forward; nothing is rewritten in bulk. |
| Message and journal schemas | Unknown fields are kept when a record is rewritten (RSPM's rule). New ops are ignored by old clients, not refused. | Add fields and ops freely. |
| Whether apps share Mote's accounts table | Each app maps its own Mote account to the identity app's account id, and signs in by signature (§4.5). | Nothing: it works either way. |
| One process per app, or several | No state in memory that matters, except call rooms. | Mote's Postgres stores; rooms when Mote moves them. |
| Whose deployment it is | Domains, the app list, stores, carrier and models are settings, never constants (§14.1). | A self-hoster changes a file, not the code. |
| The look | `packages/ui` and colour roles. | Restyle in one place. |

### 19.2 One-way decisions: the short list to get right first

These cannot be changed later without every affected person doing something, so each is settled, with vectors, before the first real account or vault exists. They are small enough to settle inside the phase that needs them.

| Decision | Why it is one-way | Settled in |
|---|---|---|
| The passkey relying party, `os.software` (and `vault.os.software` for the vault) | A passkey is bound to it for life. | Phase 1 for the vault, phase 2 for accounts. |
| Account key derivation and the slot wrap (§3.3) | Changing it means every person re-enters their password and Account Key and touches every passkey. The `scheme` field makes that possible, not painless. | Phase 2. |
| The ciphertext and sealing formats (§3.6) | Old objects must stay readable forever. | Phase 2, used from phase 3. |
| The journal entry format and chain (§3.7) | Every device verifies the chain from its checkpoint. | Phase 3. |
| Public record formats: handle, domain, log (§6.1) | Other deployments and old clients read them. | Phase 2; frozen for outsiders only at phase 7. |
| The RSPM formats | Not ours to change. | Given. |
| Real data starts on Postgres | Mote has no tool to move SQLite data into Postgres. | The first deployed vault store, phase 1. |
| The primary domain names | Addresses and passkeys carry them. | Decided. |

Everything not on this list is allowed to be wrong the first time.

### 19.3 The phases

Each ends with something a person can use. Each begins by writing its part of `docs/PROTOCOL.md` and its vectors, and by trying its riskiest outside dependency on the real thing.

#### Phase 1: the vault

`packages/crypto` (porting [test/from-mote/](test/from-mote/)), the store, the vault document and generations, the vault UI from the mockup, shares, backup, device records. Deployed on Postgres from its first day.

- **Tried first, on real devices:** the cryptography calls and passkey PRF on an iPhone as an installed app, on Safari and Firefox on a desktop, and on Android, with a YubiKey, a phone's own passkey and a synced one. The vault is the smallest thing that exercises all of it, which is why it goes first: if iOS cannot do PRF, we learn it here, before accounts are designed around it.
- **Tried first, on the real service:** Mote's Postgres on PlanetScale, pooled and direct.

**Done when** RSPM's vectors pass, vaults open both ways with the reference client, and it works on the phones above.

#### Phase 2: accounts and organizations

`packages/identity`, `apps/id`: sign-up, sign-in, two passkeys, custom Account Key, Emergency Kit, trusted devices, the hand-off and app sign-in; organizations, domain claims with DNS checks from the browser, invitations, policies, the record store and log.

- **Settled first:** the one-way items of §19.2 that belong here, with frozen vectors.

**Done when** a second person can be invited and both can sign in on a new device and on a trusted one.

#### Phase 3: mail and rules

`apps/mail`, `packages/mail`, `packages/rules`, the Worker: receive through Cloudflare, seal, journal, read, write, send, cache, search, offline, push; rules from sentence to action on senders, attachments, headers and patterns; the classifier when it clears its bar. `os.email` addresses only.

- **Tried first:** one message in and one out through Cloudflare with the real Worker and Mote's real sending call; the editor on phone keyboards.
- **Measured as it is built:** the rule corpus and the classifier (§8.9). Seed mailboxes can start any time before this and cost nothing to leave running.

**Done when** the team has used it for its own mail for two weeks, with rules on.

*Before anyone outside the team is invited to any phase, that phase gets its model-assisted review (§14.1) and its serious findings are fixed.*

#### Phase 4: import

Takeout and Proton, resumable, with rules on request. The archive is copied into the private file system first, so a reload does not need it picked again.

- **Tried first:** one real Takeout archive and one real Proton export, to fix the layouts.

**Done when** a real 20 GB mailbox imports and is searchable.

#### Phase 5: messages and calls

`apps/chat`: conversations inside and across organizations, verification, attachments, calls with screen sharing, verified peers, relay and ringing.

- **Tried first:** a call between two phones on different networks through our TURN server.

**Done when** two organizations message and call each other.

#### Phase 6: our own exchanger, and custom domains

`apps/mx`: SMTP in on port 25, SPF checked by us, direct delivery out under our own DKIM keys with MTA-STS, bounces, a suppression list, warm-up. Mail switched on for organizations' domains (§6.2). `os.email` moves off Cloudflare when ours has proven itself, one direction at a time. All of it enters through the same `arrive` and `deliver`.

- **Tried first:** Mote's own check program on a machine with port 25 and a real domain, against Gmail, Outlook and Fastmail.

**Done when** an organization on its own domain sends and receives with those three, passing SPF, DKIM and DMARC both ways.

#### Phase 7: federation

A second deployment, server-to-server delivery, the record log audited from outside, RSPM identities. The public record formats are frozen here.

**Done when** two deployments exchange sealed mail with keys found through DNS.

#### Phase 8: docs and photos

Per §11. **Needs from Mote:** merging of simultaneous edits in `richtext`.

## 20. Decisions

### Decided

| When | Question | Decision | Where |
|---|---|---|---|
| 30 Nov | Losing both passkeys | No recovery. | §3.10 |
| 30 Nov | Organization recovery | Off by default; an owner may switch on a recovery key, disclosed to members. | §6.4 |
| 30 Nov | Trusted devices | After a first full sign-in, a passkey or YubiKey alone is enough on that device. Derived keys are saved, never the password. | §4.3 |
| 30 Nov | The sign-in name | The mail address, which is also the identity for sealed messages. | §3.2, §10.1 |
| 30 Nov | The vault's domain | `vault.os.software`, made safe by host-only session cookies and a sign-in per app. | §2, §4.5 |
| 30 Nov | Accounts before Postgres | Built on Mote models, which run on SQLite locally and Postgres in deployment by a setting. Nobody outside the team gets an account before Postgres is proven on PlanetScale. | §16 |
| 1 Dec | The look | Minimal and plain: monochrome, one typeface, hairlines, no theme or metaphor. | §12 |
| 1 Dec | Carrying mail, to begin with | Cloudflare receives and sends for `os.email` addresses only. Custom domains wait for our own exchanger (phase 6), which comes after chat. | §7.1, §7.2 |
| 1 Dec | Order of work | Chat before our own exchanger and custom domains. No preparatory phase: each outside dependency is tried at the start of the phase that needs it, and anything that might change sits behind a seam (§19.1). | §19 |
| 1 Dec | Open source | The whole project is public. Review is open reading plus model-assisted review by people we know, in place of a commissioned audit. Self-hosting is a supported path. | §14.1 |
| 1 Dec | Publishing and history | Nothing is published yet. Version 1 goes in as one squashed commit named `initial commit`. | Read this first |
| 1 Dec | Outside sending | Heavily restricted for a long time: tiers from zero, strikes, a domain-wide ceiling, invitation-only sign-up. | §7.2.1 |
| 1 Dec | Mail rules | Written in plain words; a key part of the product. | §8 |
| 1 Dec | How rules are judged | A language model compiles the sentence once into a JSON rule (senders, regexes, attachment tests, labels), which our own code runs. Labels come from our own fastText classifier: about a dozen coarse, soft, non-exclusive labels (pitch, urgent, asks a reply, negative, and the broad kinds of mail). No mail goes out unless a person sends one message as an example. | §8 |

### Open

Each has a recommendation; the plan above assumes it.

1. **Which model compiles rules, and through whom.** One call per rule, so quality matters and price does not. Recommended: pick from the rule corpus results; keep it a setting; require no-retention terms, since sentences and the occasional example message are personal.
2. **"Smart rules" for what no test can express.** A rule like "anything that sounds urgent" could be offered as a marked, off-by-default rule that asks Jev about each message. Recommended: not in the first version; decide after the rule corpus shows how often people want one.
3. **Where training mail comes from.** Recommended: seed mailboxes and the team's own mail, labelled by Jev, with generated mail only to fill thin labels (§8.7). This needs someone to run the seed accounts.
4. **Synced passkeys** (iCloud Keychain, Google Password Manager). Recommended: allowed for individuals; an organization may require hardware keys, which needs attestation.
5. **Shared accounts under Postgres.** Mote cannot share accounts between programs on Postgres. Recommended: keep the per-app mapping of §4.5, which needs nothing from Mote, and do not ask for more.
7. **Forward secrecy in messages.** Recommended: epoch keys now, MLS later.
8. **Where it runs.** Any host for now, and the bucket's vendor; a host with port 25 open both ways is needed only from phase 6. No recommendation yet; it depends on where you already have accounts.
9. **Who may take an `os.email` address at launch.** Recommended: by invitation, plus proof-of-work.
10. **Post-quantum signatures.** Recommended: Ed25519 now, a reserved field for ML-DSA-65 in every signed record.
11. **Domain records and RSPM.** Recommended: keep them in `os/v1` until used in anger, then propose them to RSPM.
13. **The licence.** Mote and RSPM are MIT. Recommended: MIT here too, for one simple story across all three. The alternative is AGPL, which would oblige anyone running a modified OS as a service to publish their changes; that protects users of other people's deployments, at the cost of putting some companies off self-hosting.
12. **Global `@name` handles.** Recommended: leave them out; the address is the username.

## 21. Risks

| Risk | Why it matters | What we do about it |
|---|---|---|
| iOS Safari lacks or mishandles passkey PRF, or the WebCrypto curves, in an installed app | The whole account design rests on PRF; phones are the main client. | The vault goes first and uses all of it; the device matrix is its first task. |
| Mote's work is proven only in Chrome on one Mac | Postgres has not met PlanetScale, the mail stack has not met the internet, the editor has not met a phone keyboard. Any can send work back to Mote. | Each is tried at the start of the phase that needs it, on the real thing, before the code that rests on it. |
| The classifier is not good enough, or its training data cannot be gathered | The soft-judgment rules rest on it. | Rules ship without it; it is measured against stated bars as it is built (§8.9). |
| The soft labels are shallow | "Urgent" and "needs a reply" judged from wording alone will disappoint if they act on their own. | They start as suggestions; rules pair them with senders; fastText is compared with a small neural model before we commit. |
| A compiled rule is subtly wrong, and a regex is hard to read | Mail quietly goes to the wrong place. | Model-written tests, the try-it list over real mail, the "approximate" mark, a "why" on every action, undo, per-sender corrections. |
| The rule compiler is an outside model | Writing a rule in words depends on it. | Used only at that moment; any model with structured output will do; rules can be built by hand; existing rules keep running. |
| Spam from our own users | Gets `os.email` blocked by the big providers, taking every honest user's mail with it. | Invitation-only sign-up, tiers starting at zero, strikes that suspend at once, a spam check on outside mail, a domain-wide ceiling (§7.2.1). |
| Deliverability, once we send ourselves | Mail that lands in spam is not a mail service. | Not a concern while Cloudflare sends. In phase 6: slow warm-up, strict DMARC, and `os.email` moved over only when ours is proven. |
| Cloudflare's mail services change, limit us, or lack something we assumed | Phase 3 rests on them, and what I know of them is from memory. | Tried first in phase 3; the carrier is behind one seam (§19.1), and our own exchanger is already written in Mote. |
| The served page is the trust root | A compromised deploy defeats everything. | §3.10; and it is said plainly to users. |
| No recovery | People will lose accounts. | Two passkeys pushed hard at sign-up; the Emergency Kit; organizations may opt in to a recovery key. |
| Self-implemented ML-KEM and Argon2id | Unaudited code under everything. | Official vectors and RSPM's; public source; first target of every review (§14.1). |
| Public review misses something a paid specialist would have caught | Nobody yet knows how model-assisted review compares. | The unrecoverable parts are small and RSPM-shaped; findings are public; a commissioned review of just those parts stays possible. |
| Being open before being ready | Others can see half-built security code and judge it, or deploy it. | The README and every app say what is and is not ready; nothing is called safe before its review. |
| One process per app | A restart drops calls and resets sign-in limits. | Acceptable to begin with; Mote's Postgres work moves both. |

## 22. Constants: every label, length and layout

These are exact. Strings are ASCII bytes with no terminator. Numbers are big-endian. "b32" is RFC 4648 base32, lower case, no padding. "b64u" is base64url, no padding.

### 22.1 Labels of `os/v1`

| Use | Call | Exact arguments |
|---|---|---|
| Salt | `trunc16(H(x))` | `x = "os/v1/salt" ‖ U` |
| Password key | `Argon2id` | memory 65536 KiB, time 3, parallelism 1, output 32 bytes |
| Locator key | `HKDF(ikm, salt, info, 32)` | `ikm = pw_key ‖ K`, `salt = "os/v1"`, `info = "loc"` |
| Sign-in seed | same | `info = "auth"` |
| Key-encryption key | same | `info = "kek"` |
| Login id | `b32(trunc16(H("os/v1/login" ‖ HMAC(loc_key, "account"))))` | 26 characters |
| Sign-in key pair | `crypto.ed25519.keyPair(auth_seed)` | `auth_pk` is its public half, 32 bytes |
| Slot key | `HKDF(kek ‖ prf_first, "os/v1", "slot", 32)` | |
| Slot wrap AAD | | `"os/v1/slot" ‖ account_id(16) ‖ credential_id` |
| App key | `HKDF(MK, "os/v1", "app/" ‖ app, 32)` | `app` is one of `id mail chat docs photos` |
| Journal key | `HKDF(AK_app, "os/v1", "journal/" ‖ journal_id(16), 32)` | |
| Cache key | `HKDF(AK_app, "os/v1", "cache/" ‖ device_id(16), 32)` | |
| Notification key | `HKDF(AK_app, "os/v1", "notify/" ‖ device_id(16), 32)` | |
| Hybrid secret | `HKDF(ss_x ‖ ss_k, "os/v1/hybrid", eph_pk ‖ H(ct_k) ‖ x_pk ‖ H(ek), 32)` | as RSPM §8.3.2 |
| Object key from a hybrid secret | `HKDF(s, "os/v1", kind, 32)` | `kind` as in §22.3 |
| Device record layers (the device key) | `lock(secret, info, label, data)` of RSPM §10.2 with `"os/v1"` and `aad = "os/v1/" ‖ label ‖ hex(salt)` | infos and labels unchanged: `device-wrap`/`device-key`, `device-escrow`/`device-escrow`, `device-secrets`/`device-secrets` |
| Sign-in transcript | Ed25519 over `"os/v1/login" ‖ c(32) ‖ H(authenticator_data ‖ H(client_data_json))` | |
| App sign-in | Ed25519 over `"os/v1/app-login" ‖ app ‖ 0x00 ‖ c(32)` | by the app signing key |
| Fingerprint | `trunc(H("os/v1/fp" ‖ identity_pk(32) ‖ mail_x(32) ‖ mail_ek(1184)), 20 bytes)` | shown as the decimal digits of each 2-byte group, zero-padded to 5, ten groups |
| Handle path | `"h/" ‖ b32(trunc16(H("os/v1/handle" ‖ U)))` | `U` normalized as the sign-in name |
| Domain path | `"d/" ‖ b32(trunc16(H("os/v1/domain" ‖ domain))) ‖ "/" ‖ n` | `domain` lower-case ASCII (punycode); `n` in decimal |
| Domain fingerprint (the `_os` record's `fp`) | `b32(trunc20(H("os/v1/domain-fp" ‖ body of domain entry 0)))` | 32 characters |
| Account Key check | `trunc(H("os/v1/akey" ‖ K), 2 bytes)` | shown as `"OS1-"` then upper-case b32 of `K ‖ check` (29 characters) in groups of 4 joined by `-` |
| A signed record | Ed25519 over `"os/v1/sig/" ‖ type ‖ 0x00 ‖ body` | `body` is the exact stored bytes; see §22.5 |
| Made-up sign-in answer | `f = HKDF(FAKE_SECRET, "os/v1", "fake/" ‖ login_id, 194)` | `login_id` as its 26 ASCII characters. Credentials: one if bit 0 of `f[192]` is 0, else two. Credential `i` (0 or 1): its length is `[16, 20, 32, 64][(f[193] >> 2i) & 3]`, its id the first that many bytes of `f[96i … 96i+64]`, its salt `f[96i+64 … 96i+96]` |
| Device escrow | `lock(kek, "device-escrow", "device-escrow", DK)` | the escrow that lets a new passkey join a record in an unlocked session is under `kek`, so a password change voids it with everything else |
| Device secrets | `lock(DK, "device-secrets", "device-secrets", K(16) ‖ loc_key(32) ‖ auth_seed(32) ‖ kek(32))` | always 112 bytes; a record has no password-only form |
| Grant request (§4.4) | `https://id.os.software/#grant1.{app}.{b32(a_pk)}.{state}` | `a_pk`: the app's one-time X25519 public key; `state`: 1 to 64 of `a-z 0-9 _ -` |
| Grant key | `HKDF(X25519(e_sk, a_pk), "os/v1", "grant/" ‖ app ‖ 0x00 ‖ a_pk ‖ e_pk, 32)` | `(e_sk, e_pk)`: the identity app's one-time X25519 pair |
| Grant answer | `{origin}/#take1.{b64u(e_pk(32) ‖ nonce(12) ‖ AES-256-GCM(grant_key, nonce, AK_app(32) ‖ token(32), aad))}` | `aad = "os/v1/grant" ‖ origin ‖ 0x00 ‖ state`; `origin` as `https://mail.os.software`, no trailing slash |

### 22.2 Sizes and ids

| Thing | Size | Made by |
|---|---|---|
| Account id, object id, device id, journal id, conversation id, rule id | 16 bytes, written as 26-character b32 | `crypto.randomBytes(16)` |
| `MK`, every item key, every AES key | 32 bytes | `crypto.randomBytes(32)` or a derivation above |
| AES-GCM nonce | 12 bytes, random, new for every encryption | `crypto.randomBytes(12)` |
| AES-GCM tag | 16 bytes, at the end of the ciphertext | |
| PRF salts | 32 bytes | The server's (`prf_salt`, one per passkey) and the device's (`dev_salt`, one per device record) |
| Sign-in challenge | 32 bytes, good for 300 seconds, used once | the server |
| Hand-off token | 32 bytes, stored hashed, good for 120 seconds, used once | the identity back end |
| Times | Whole milliseconds since 1970, as a number | `now()` |

In one passkey ceremony, **`first` is always the server's salt** (it opens the slot) and **`second` is always the device's salt** (it opens the device record).

### 22.3 Stored objects

**Small object** (at most 64 KiB after padding):

```
offset  size  field
0       1     0x01
1       12    nonce
13      n+16  AES-256-GCM(key, nonce, padded, aad)
```

**Large object:**

```
offset  size   field
0       1      0x02
1       1      flags: bit 0 set means a sealed header follows
2       1120   only if bit 0: eph_pk(32) ‖ ct_k(1088)
…       …      segments, each: nonce(12) ‖ AES-256-GCM of up to 65536 bytes of padded plaintext (so up to 65552 bytes)
```

- **AAD of a small object:** `"os/v1/" ‖ kind ‖ 0x00 ‖ id(16)`.
- **AAD of segment `i`:** the same, then `u32be(i) ‖ last`, where `last` is `0x01` for the final segment and `0x00` otherwise.
- **Padding:** `padded = u32be(len) ‖ plaintext ‖ zeros`, to a total of the smallest of 256, 512, 1024, …, 65536 that fits, or, past 65536, the next multiple of 65536. A reader checks that `len` fits and that every padding byte is zero.
- **A small object sealed to a public key** uses the large format with one segment.
- **Kinds:** `env`, `msg`, `att`, `j`, `ckpt`, `kr`, `slot`, `file`, `push`.

### 22.4 JSON that is encrypted

All are UTF-8 JSON. A reader keeps fields it does not know when it rewrites a record.

**Journal entry** (kind `j`, id is the first 16 bytes of `H("os/v1/entry" ‖ journal_id(16) ‖ u64be(n))`):

```json
{ "v": 1, "n": 42, "prev": "<b64u of H(the whole stored bytes of entry 41)>", "at": 1790000000000,
  "device": "<b32 device id>", "ops": [ { "op": "msg.flags", "id": "<b32>", "read": true } ] }
```

Entry 1 has `"prev": ""`. Two entries with the same `at` are ordered by `device`, compared as text.

**Envelope** (kind `env`):

```json
{ "v": 1, "id": "<b32>", "from": { "name": "Noor Haddad", "addr": "noor@kestrel.works" },
  "to": [ { "name": "", "addr": "ada@os.email" } ], "cc": [], "subject": "…", "date": 1790000000000,
  "snippet": "at most 200 characters of the text", "attach": [ { "name": "a.pdf", "type": "application/pdf", "size": 24012 } ],
  "msgid": "<…>", "inReplyTo": "<…>", "refs": [ "<…>" ], "list": { "id": "", "unsub": "" },
  "auth": { "spf": "pass", "dkim": "pass", "dmarc": "pass" }, "sealed": false, "spam": 0.02,
  "labels": { "transactional": 0.97, "promotional": 0.01 }, "labelsModel": "",
  "fields": { "amount": 4800, "currency": "EUR" }, "size": 81234 }
```

`auth` values are `pass`, `fail` or `none`. `sealed` is true only for mail sealed by the sender's browser. `labels` is empty and `labelsModel` is `""` when no classifier has run.

**Device record** (in `db`, key `device`, at the app root): as RSPM §10.2, plus `"scheme": "os/v1"`, `"device": "<b32>"`, `"devSalt": "<b64u>"`, `"account": "<b32>"`, `"address": "…"` (so the unlock screen can show whose it is).

**A rule:** the JSON of §8.2, with `"v": 1` and `"id"`.

### 22.5 Records that are signed

A signed record is stored as two things, and both are kept exactly: `body`, the UTF-8 JSON bytes that were signed, and `sig`, 64 bytes. **Never re-serialize a body to check or forward it**: verify the stored bytes, then parse them.

| Type | Body | Signed by |
|---|---|---|
| `handle` | `{ "v":1, "addr", "account", "identity": "<b64u 32>", "apps": { "mail": { "body": "<b64u of the appkeys body>", "sig": "<b64u 64>" }, "chat": {…} }, "noDevices": false, "at" }` | the organization's key, or for a personal `os.email` address the operator organization's key |
| `appkeys` | `{ "v":1, "account", "app", "x": "<b64u 32>", "ek": "<b64u 1184>", "sign": "<b64u 32>", "at" }` | the account's identity key |
| `domain` | `{ "v":1, "domain", "n", "keys": [ "<b64u 32>" ], "srv": "os.software", "prev": "<b64u H(body of n−1)>", "at" }` | a key listed in entry `n − 1` (entry 0: a key it lists) |
| `invite` | `{ "v":1, "org", "addr", "role", "exp" }` | an owner's or admin's identity key |
| `send` | `{ "v":1, "account", "object": "<b32>", "rcpt": [ "…" ], "at" }` | the account's mail signing key |

### 22.6 Words the interface uses, exactly

| Situation | Text |
|---|---|
| Mail sealed by the sender | End-to-end encrypted |
| Outside mail, checks passed | Standard mail. Sender verified. |
| Outside mail, checks failed or absent | Sender could not be verified |
| Any failed sign-in, whatever the cause | Couldn't sign in. Check your password and Account Key. |
| A conversation with an organization's signature | End-to-end encrypted. Keys verified by *domain*. |
| A conversation with no organization behind the key | End-to-end encrypted, not yet verified |
| A call that passed peer verification | Encrypted, peers verified |
| The vault's footer | Separate from your OS account |
| A rule acted | Moved by: *rule name* (and the reason) |
| A rule is unsure | Move to *folder*? |

Never use "audited", "military-grade", "unbreakable" or "zero-knowledge" anywhere.

## 23. Shapes and calls, written out

Types are Mote's. Binary values cross as `bytes`. Every call that can be made without a session starts with `auth.limit(…)`.

### 23.1 Identity back end (`apps/id`)

```mote
shape Cred
  id: bytes
  salt: bytes

shape LoginStart
  challenge: bytes
  creds: Cred[]

shape Wrap
  cred: bytes
  nonce: bytes
  ct: bytes

shape LoginDone
  account: string
  scheme: string
  wraps: Wrap[]
  keyring: bytes

server fn loginBegin(loginId: string): LoginStart requires anyone
server fn loginFinish(loginId: string, got: json, sig: bytes): LoginDone requires anyone
server fn signupBegin(name: string, pow: string): LoginStart requires anyone
server fn signupFinish(s: Signup): string requires anyone
server fn grant(app: string, eph: bytes): bytes requires signedIn
server fn redeem(token: bytes, app: string): string requires peer
```

- `loginBegin` never fails for an unknown id; it returns the made-up answer of §22.1.
- `loginFinish` fails with one kind, `signin`, and the one sentence of §22.6, for every cause: unknown id, bad assertion, bad signature, expired challenge. The log may say which; the caller may not learn it.
- `signupFinish` writes the account, the passkey, the keyring and the handle record in one `atomic` block, or none of them.
- `got` is what `passkey.get` returned, without its `prf` (which Mote leaves out by itself).

### 23.2 The models, as they would be declared

```mote
model Account
  id: id
  login: string unique hidden
  authPk: bytes hidden
  address: string unique
  org: string = ""
  role: string = "member"
  scheme: string = "os/v1"
  made: time = now

model Passkey
  cred: string key
  account: Account cascade
  publicKey: bytes hidden
  counter: number = 0
  aaguid: string = ""
  prfSalt: bytes hidden
  wrapNonce: bytes hidden
  wrapCt: bytes hidden
  check count(account) <= 2 else "an account has at most two passkeys"

model Entry
  journal: string
  n: number
  body: bytes
  unique journal, n
  read if owns(journal)
  add if owns(journal)
```

**This block is a sketch to show intent, and will not compile as written** (`owns(...)` and a counting `check` are not Mote). Write the real declarations from `~/mote/docs/models.md`. The limit on `Passkey` is enforced by counting in `signupFinish` and `passkeyAddFinish`, inside the same `atomic` block as the insert. No model has a `change` or `remove` rule unless §13 says the page may do that.

### 23.3 Mail back end (`apps/mail`)

| Call | Takes | Gives | Who |
|---|---|---|---|
| `challenge()` | | 32 bytes | anyone |
| `signIn(account, sig)` | account id, signature of §22.1 "App sign-in" | the Mote account | anyone |
| `head(journal)` (live) | journal id | the highest `n` | the journal's owner |
| `entries(journal, from, to)` | | up to 200 entries | the owner |
| `append(journal, n, body)` | | nothing; fails `taken` if `n` exists | the owner |
| `arrivals()` (live) | | rows not yet journaled | the owner |
| `presign(kind, id, size)` | | a URL to put or get one object | the owner |
| `send(body, sig, plain?)` | a `send` record; for outside recipients, the message | queue id | the owner |
| `compileRule(sentence, previous?, remark?, example?)` | | rule JSON | the owner, 30 a day |
| `POST /in` (route) | raw message, sender, recipient, signature | 200, or 550 with a reason | the carrier |

`arrive(raw, sender, recipient, spf)` and `deliver(message)` are plain fns in `packages/mail/carrier.mote`. `POST /in` is one caller of `arrive`; the Cloudflare sender is one body of `deliver`. Nothing else in the codebase may name Cloudflare.

## 24. Build order, step by step

Each step ends with something that can be run. Do them in order; do not start a step until the one before is done by the definition at the top of this plan.

### 24.1 Phase 1, the vault

**Status, 1 December.** Steps 1 to 4 and 6 to 10 done; step 5 passes on a real phone, with the full matrix still to record. Recipient shares (§8.3, sharing to a handle) wait for phase 2's handles.

| Step | State | Evidence |
|---|---|---|
| 1. Scaffold | done | `mote.toml`, `apps/vault/app.mote` with `policy=strict update=ask` |
| 2. `packages/ui` | done | The shared parts only; the mockup keeps its own rail and invented people. |
| 3. Encoding | done | `packages/crypto/encoding.mote`, tests in `encoding_tests.mote` |
| 4. RSPM core | done | `packages/crypto/rspm.mote`; `test/crypto/` runs every RSPM and RFC vector in a page, a worker and on the back end, all passing |
| 5. Device matrix | **mostly**: a real phone passes | `test/devices/` passes in Chrome with virtual authenticators, and on the owner's phone (reported 1 December). Still to record in `docs/DEVICES.md`: which phone and authenticator, and the iPhone-as-installed-app row, which §4.3 depends on |
| 6. The store | done | `apps/vault/store.mote`; `test/vault/store.mjs` (RSPM's worker cases) all as the protocol says; RSPM's own client works against it (`test/vault/reference-client.mjs`) |
| 7. Postgres | done | PlanetScale Postgres 18.7, 1 December: every case of `test/vault/store.mjs` gives the same answers on the direct endpoint (5432) and through the pooler (6432, with `MOTE_SQL_DIRECT` at 5432); the create-once race between two back ends, 20 pairs run twice on each, gave one 201 and one 409 every time with the winner's block kept. Nothing differed from SQLite or local PostgreSQL 17. Mote's own `tests/pg_models.real.mjs` was not run there: it stops its database and reads the server's statement log, which a managed service does not allow |
| 8. Vault document | done | `apps/vault/vault.mote`; `test/vault/interop.mjs`: our vaults open in RSPM's client and the reverse; a stale save merges |
| 9. Device record | done | `packages/crypto/device.mote` (with a protocol prefix, for os/v1 later); opens a record RSPM's code wrote |
| 10. Screens | done | Create, open, lock, auto-lock, items (login, two-factor code with real TOTP, note, env), edit, delete, QR scanning (camera on a phone, a picked image on a computer), passkeys, password-free unlock, link shares with burn and revoke (RSPM's reader opens ours), backup download and restore, rollback warning. `test/vault/flows.mjs` passes at desktop and phone size (`PHONE=1`); with `VAULT_DB` set to the server's SQLite file it also puts the server back to an old copy and checks the vault notices and goes read-only. `test/vault/shares.mjs` passes. Restore follows RSPM §6.6: an item deleted after the backup was made stays deleted, and the screen says how many items came back. |

1. **Scaffold.** `mote.toml` at the repository root with `[packages]` entries `crypto = "packages/crypto"` and `ui = "packages/ui"`. `apps/vault/app.mote` with `app "Vault" routes=paths policy=strict update=ask`. It shows one line of text and passes `mote check`.
2. **`packages/ui`.** Move `mockup/ui.mote` there unchanged. The mockup uses it through `use "pkg:ui/ui.mote"` and still looks the same.
3. **`packages/crypto/encoding.mote`.** `b32(bytes)`, `unb32(text)`, `b64u`, `u32be`, `u64be`, `concat`. Tests: RFC 4648's examples, lower case, no padding.
4. **`packages/crypto/rspm.mote`.** Port `test/from-mote/crypto/checks.mote`: key derivation, locators, blocks, shares, handles, the hybrid secret. Test: every entry of `test/from-mote/crypto/vectors/*.json`, in a page, an `off fn` and a `server fn`.
5. **Device matrix.** Deploy step 4's test page somewhere reachable by HTTPS and open it on the devices of §18. Record what passes in `docs/DEVICES.md`. **If passkey PRF fails on iOS, stop and report.**
6. **The store.** `apps/vault` routes for `/v1/…`, from `test/from-mote/store/app.mote`, with RSPM's real header names. Test: RSPM's worker cases (`~/rspm/test`) pass against it, except the unknown-path case.
7. **Postgres.** Run step 6 with `MOTE_SQL` on PlanetScale, pooled and direct. Run the create-once race twenty times. Report anything that differs from SQLite.
8. **Vault document.** Generations, the head search, save with retry on `409`, merge, rollback detection (RSPM §5 and §6). Test: `rspm.json`'s generation cases; two simulated devices saving at once never lose an item.
9. **Device record.** RSPM §10.2, from `test/from-mote/passkey/device.mote`. Test: the record RSPM's own code wrote still opens.
10. **Screens.** Create, unlock, list, item, edit, two-factor codes (real TOTP, RFC 6238), share, backup, settings, from `mockup/vault.mote`. Test: screenshots match; a vault made here opens in `~/rspm`'s app pointed at the same store, and the reverse.

### 24.2 Phase 2, accounts and organizations

**Status, 1 December.** Steps 1 and 2 done: `docs/PROTOCOL.md` §1 to §6; `test/vectors/os-v1.json` from `test/vectors/gen-os-v1.mjs` (plain JavaScript on WebCrypto with RSPM's Argon2id and ML-KEM; `--check` confirms the file is what it makes); `packages/crypto/os.mote` and `os_tests.mote`, whose two checks pass on a page, in a worker and on the back end (`test/crypto`, now sixteen checks) and as `mote test`. Writing the protocol settled four rows the plan had left loose (the made-up answer's length, the grant's layout, the device escrow key, a label on entry ids) and added the handle path, domain path and domain fingerprint; §22.1 has them.

Step 3 done: `apps/id` (`app.mote`, `accounts.mote`, `webauthn.mote`, `tests.mote`). `mote test apps/id/app.mote` passes five tests with a pretend Ed25519 authenticator: sign-up then sign-in, and the slot gives back `MK`; a wrong signature, a spent challenge, an expired one, no user verification, another origin, another passkey and a counter that went back all fail as `signin` with the one sentence; the sign-in limit; an unknown sign-in id gets an answer of the same shape, stable per id; a second passkey is taken and signs in, a third is refused; malformed, reserved and taken names, and a proof of work used twice, are refused. Differences from §23.1, on purpose: `loginFinish` returns only the wrap of the passkey that answered, and the address; `signupFinish` does not yet write the handle record (it needs step 8's records and the operator's signing key). Not tested: that an unknown id's answer takes the same time as a known one's. `webauthn.mote` is a port of Mote's passkey checks, to be replaced when MOTE_PROMPT item 14 lands. Steps 4 and 5 done: `apps/id/session.mote`, `screens.mote`, `kit.mote`; `test/id/flows.mjs` passes 14 checks in headless Chrome with two virtual PRF authenticators, at desktop and phone size: the name's availability as typed, the Account Key, the keys worked out in the worker, the first passkey making the account and a second on another authenticator, the kit saved as a PDF, Finish held until the box is ticked, signing out, then signing in on "a new device" with the address and Account Key read from a 300 dpi render of the kit's QR code, a wrong password refused with the one sentence, a typo in the Account Key caught, and nothing secret in the page's storage. `mote test` adds the kit's text check (six tests). The QR writer is Mote's, vendored as `packages/qr`. Two Mote problems found and worked around (MOTE_PROMPT item 15): a missing PRF output is not `none` to `!= none`, and a passkey result handed to a fn loses its PRF output; PRF outputs are read in the action with `??`. Step 6 done: trusted devices (PROTOCOL §4.3). Signing up on a device trusts it; signing in with "Trust this device" ticked does too. The record keeps the sign-in id in the clear (the server knows it, and one touch needs the challenge and salts first), and one passkey ceremony gives both PRF outputs: the server's salt opens the slot, the device's opens the record. `test/id/flows.mjs` now passes 20 checks at both sizes: after sign-up and after a trusted sign-in, a reload asks only for a passkey and one touch unlocks; untrusting removes the record. A device whose saved keys stop working (a password changed elsewhere) lets its record go and asks for the password; the test of that waits for the password change of step 10. Found on the way, MOTE_PROMPT item 16: Mote names a page's `db` store for the path it was first used on, so each route had its own store; `apps/id` and `apps/vault` make the first `db` call at "/" until Mote fixes it (marked SEAM). Step 7 done for an app's first sign-in on a device: `grant` and `redeem` (a `requires peer` fn) in `apps/id/accounts.mote`; the page's `takeGrant`/`giveGrant` in `session.mote`, with the apps' origins compiled in from `apps/id/origins.json` (its `development` list counts only while the identity page is itself on localhost); a throwaway app, `test/handoff/app.mote`, run as "mail" and as "chat". `test/id/handoff.mjs` passes 13 checks: each app's request leaves the identity app's address at once, comes back and opens, signs the app in through its own back end, leaves no fragment in the address or the history, deletes its one-time key, and has its token refused a second time; the two apps get different keys. `mote test` adds the token's rules (seven tests): refused for another app, another one-time key, a second time, after 120 seconds, and for the identity app itself. Waiting for step 8: "after that" sign-ins, where an app signs its back end's challenge with its certified signing key, need the handle records. Also found: MOTE_PROMPT item 17 (a page with no worker fails at load; one `off fn` works around it). Step 8 done: `packages/crypto/records.mote` (making and checking handles, `appkeys` records, domain chains and log lines, the same code for page and server) and `apps/id/records.mote` (the `Record`, `LogLine` and `AppKeyring` models; `putRecord`, which writes a record once and its log line in the caller's `atomic`; os.email's domain entry 0, made at the first start; `GET /v1/h/…`, `/v1/d/…/{n}`, `/v1/l/{n}` to any origin). Sign-up now makes the identity key and, for mail and chat, a receiving pair and a signing key, signed as `appkeys` records; each app's private keys go up sealed under that app's own key; the operator key (secret `OPERATOR_SEED`) signs the handle inside the sign-up's `atomic`. Writing it fixed the plan's handle format: each app's entry is its `appkeys` record whole (body and 64-byte signature), and `appkeys` carries the app's signing key (`sign`); PLAN §22.5 and PROTOCOL §6.1 say so. `mote test` adds a records test (eight tests): the handle checks out, and fails changed, under another key, or as another type; app keys signed by another identity refuse the sign-up; os.email's chain checks out, through a key change, and refuses a rollback, a forged entry, a skipped one and another domain; the log checks out and names the handle's hash, and refuses lines reordered or under another key. Both browser suites still pass. Still to come where it is needed: an app's later sign-ins with its signing key (phase 3, when the mail app fetches its keyring), and each client checking the log for its own handle when it syncs. Step 9 done, except the recovery key: `apps/id/orgs.mote` (back end) and `orgpage.mote` (pages). An owner's browser makes the organization's key, keeps it in their keyring (rewritten, sealed under AK_id, signed by the identity key), and signs entry 0 of the domain's chain; entry 0 is published only when the server finds the domain's `_os` TXT record naming it, so a domain cannot be squatted, and one domain has one verified organization. The page asks two DNS-over-HTTPS resolvers itself (`apps/id/resolvers.json`; the policy allows only those two). Invitations are signed by the inviter's identity key, their secret only in the link's fragment; the invited person's page checks the signature under the inviter's handle before offering to accept, and signs up with the address fixed. An invited member's handle waits until an owner's browser checks their app keys under their identity key and signs it with the organization's key. Policies: two passkeys (the handle is held back until the second), security keys only (a passkey that says it syncs is refused; this is the authenticator's word until attestation is checked, MOTE_PROMPT item 10), no trusted devices (the page writes no device record, the handle says `noDevices`). `mote test` adds the whole flow on the back end (nine tests), with DNS stubbed: a keyring under another key, the operator's domain, inviting before verifying, a missing record, an invitation for another domain or under a forged key, a second use of an invitation, a handle under another key or for another address, a member's call to change policy, a syncing passkey, and a handle held for a second passkey, are all refused. `test/id/orgs.mjs` passes 15 checks in two browsers (owner and member), with the back end's DNS stand-in (`DEV_FAKE_DNS=on`, read only under `mote dev`). Not built: the organization recovery key (opt-in, off by default; it needs owners' hybrid key pair and sealing each member's MK to it at sign-in), and asking the real resolvers, which only a deployment with a real domain can test. Step 10 done: `apps/id/account.mote` and `accountpage.mote`. The page shows the passkeys (add a second; remove one with the other's touch, never the last), this device (trusted or not, untrust), the password and Account Key (change either; every passkey is touched once over one challenge, each assertion signed by the old sign-in key and the new key proven; each slot rewrapped under the new kek; this device's record resealed with the new keys), the Emergency Kit again, the key fingerprint (from the published handle), the organizations, the sessions, and signing out everywhere. `mote test` adds the change's rules (ten tests): one passkey's touch, signatures by the new key in place of the old, and an unproven new key are refused; after the change the old password's sign-in id is nobody's, the new one opens the same MK; a passkey's own touch can't remove it, the other's can, the last can't go. `test/id/account.mjs` passes 13 checks, including the one step 6 left: a device's record from before the change no longer unlocks and is let go, with one message for both causes (the page cannot tell a changed password from a removed passkey: the server's made-up answer sees to that). Not built here: addresses and aliases (they belong to mail, phase 3), and signing the other apps out (there are no other apps yet; §4.5's signed call comes with the first).

**Phase 2 is done**, bar the organization recovery key and two checks only a real deployment can make (the real DNS-over-HTTPS resolvers; passkeys on real devices against id.os.software). Every identity suite passes together: `mote test apps/id/app.mote` (10 tests), `test/id/flows.mjs` (20 checks, desktop and phone), `handoff.mjs` (13), `orgs.mjs` (15), `account.mjs` (13). Next: phase 3, mail and rules (§24.3).

1. **`docs/PROTOCOL.md` §1 to §6** from §3, §4, §6 and §22 of this plan, and `test/vectors/os-v1.json` with one worked example of every row of §22.1, generated once by a script that is kept, then frozen.
2. **`packages/crypto/os.mote`.** Every row of §22.1 and the object formats of §22.3. Test: the frozen vectors, in three places; a changed byte anywhere in an object fails to open; a swapped id fails to open.
3. **`apps/id` back end.** The models of §23.2; `loginBegin`, `loginFinish`, `signupBegin`, `signupFinish`. Tests (`mote test`): a sign-up then a sign-in; a wrong signature; a replayed challenge; an expired challenge; an unknown `loginId` whose answer has the same shape and timing class as a known one; a third passkey refused.
4. **Sign-up and sign-in screens,** from `mockup/id.mote`, with Chrome's virtual authenticator in the browser test.
5. **Emergency Kit.** One page made with `pdf.make` in the page. Test: the PDF's text contains the address and the Account Key and nothing else secret.
6. **Trusted devices.** §4.3. Test: after trusting, a reload needs one passkey touch and no password; untrusting removes the record; a changed password invalidates other devices' records.
7. **Hand-off and app sign-in.** §4.4 and §4.5, with a throwaway second app. Test: the fragment is gone from the address bar and history after arrival; a token is refused the second time and after 120 seconds; a token for one app is refused by another.
8. **Records.** The `h/`, `d/` and `l/` store; signing and verifying of §22.5.
9. **Organizations.** Create, claim a domain (the `_os` record, checked by the server and by the page through two DNS-over-HTTPS resolvers), invite, accept, sign the member's handle, policies. Screens from `mockup/org.mote`.
10. **Account page,** from the mockup: passkeys, devices, password change (rewrap), fingerprint, sign out everywhere.

### 24.3 Phase 3, mail and rules

**Status, 1 December.** Steps 1 and 2 done. `docs/PROTOCOL.md` §7: journals (made once, chained, the device's mark against rollback, the order of ops, checkpoints), the mailbox journal and its ops, sealing at arrival, sending with a `send` record. `packages/crypto/journal.mote` (entries sealed and checked, runs checked against the mark, checkpoint parts) and `os.mote` gained `osSealToLarge` (a sealed object of any size) and `osSealedKey` (the object key a device keeps in its journal). `test/vectors/os-v1.json` adds a message sealed across two segments, three journal entries and a checkpoint part, made by the generator; the Mote side seals each entry again to the byte and opens all of it, on a page, in a worker and on the back end; and catches an entry dropped, reordered, given twice, from another journal, or rolled back. Step 3, as far as it goes without Cloudflare: `packages/mail/carrier.mote` (`arrive`: the recipient's mailbox from the program, a size limit, DKIM, DMARC and the carrier's SPF on the raw bytes with Mote's mail library, the envelope of §22.4, both sealed to the recipient's receiving keys, handed on; `deliver`: to the program's `mailCarry`). `test/carrier/app.mote` (a fake carrier, four tests): a message sealed with nothing of it kept in the clear and its envelope right (sender, subject, ids, a snippet from HTML with its style dropped, the attachment); refused for nobody and when too large; DKIM and DMARC passing for a message signed with an Ed25519 key (RFC 8463) and failing once it is changed; one leaving through the carrier. `deploy/cloudflare/email-worker.js` (the Worker, the one piece of JavaScript) and `wrangler.toml`. **Step 3 done, 1 December.** OS runs on the shop.work machine behind its Cloudflare tunnel, for now (`ops/README.md`; the target is Cloudflare Workers containers when Mote can run there): `https://id.os.software` and `https://mail.os.software`. A test account, `mailtest-1201@os.email`, made on the live identity app with a simulated passkey; then messages sent from `hello@os.email` through Cloudflare Email Service came back in through Email Routing, the Worker and `POST /in`, each taken (250) and sealed to the account's keys (two objects and a waiting row each), DKIM pass, DMARC pass. What the first messages taught: the Worker is not given the Received-SPF and Authentication-Results Cloudflare writes, so SPF is read from Cloudflare's ARC set instead, once the chain verifies and the sealer is `cloudflare-email.net` (`MAIL_ARC_TRUSTED`; carrier tests for a trusted sealer, an untrusted one, a forged Received-SPF and a broken chain). Cloudflare's own verdict for mail from its Email Service to its own routing is `spf=none`: the true answer for that path, not a fault; an outside sender's will show. Outbound through our own code is tested against a stand-in of the same endpoint; the real sends above called that endpoint directly, since nothing in the app sends until compose (step 7). Also found: the identity page did not name the relying party, so its passkeys were made for `id.os.software` and refused by a back end that expects `os.software`; every passkey call now says `os.software` (or `localhost` in development). The arrival log keeps the checks' verdicts only, never addresses or content.

Step 4 done, but for `presign` (with attachments, step 7): `apps/mail/mailbox.mote`. `POST /in` checks the carrier's signature (HMAC over the time, sender, recipient, SPF and the raw bytes; five minutes) and hands the message to `arrive`; `mailboxOf` reads the recipient's handle from the identity back end and checks it under the operator's key (`OPERATOR_PK`), `name+tag` reaching `name`; the sealed objects and a waiting row are kept together. The mailbox journal: `head` (live), `entries`, `append` (made once, and only next); `arrivals` (live), `arrivalsTaken`, `objGet`; the first sign-in through the identity app's token. `mote test apps/mail/app.mote` runs it end to end against a stand-in identity back end: mail refused for nobody and for another domain, taken for `ada+news@`, Ada signed in, her device opening the envelope with her private keys and writing `msg.add` into her journal, a second entry 1 and an entry out of turn refused, and another account refused her journal and her objects. Against the real identity back end, a signed `POST /in` (as the Worker signs it) is taken for an account made in the browser and for its `+tag`, refused for nobody (550), and refused for another key, a stale time and a changed body (400). 

Step 5 done (not yet deployed: `ops/README.md`). The mail page signs in through the identity app (§4.4), whose `redeem` now hands the mail back end that app's keyring, sealed under AK_mail, for the page to open (`apps/mail/session.mote`). The page follows its mailbox journal live, checks each run of entries against its mark, and folds them into state (`sync.mote`: `msg.add`, `msg.flags`, `msg.move`, `msg.label`, `msg.del`, `folder.*`); opens each arrival's envelope and message keys with the receiving key and writes them, with the envelope inline, as `msg.add` (twenty to an entry; a writer that loses an entry reads it and tries again); and keeps the folded state sealed in the site's private files under its cache key, so a reopened page shows its mailbox at once. `test/mail/sync.mjs` passes 11 checks, twice running: sign-in through the identity app with one touch; mail posted as the Worker posts it appearing by itself, as journal entries 1 and 2; the cache sealed (no subject or sender in it); a reopened page showing both messages from the cache, the journal still at 2, each message once. **Split on the way:** all plaintext mail, in and out, is now `apps/carrier`, a program with no page, which hands the mail back end only sealed objects (`keepArrival`) and sends what it is asked to (`sendOut`), both calls signed with MOTE_PEER_SECRET; the mail back end and page never include Mote's mail library. That was forced (Mote's mail library does not build into a program with a page: MOTE_PROMPT item 19) and is better for it: §7.1's "the only place plaintext mail is touched" is now a program boundary. `packages/mail` is `carrier-in.mote` and `carrier-out.mote`. Also: Mote's new key-bytes check (H460) went through the codebase (MOTE_PROMPT item 18): key material is joined with `bytes.join`, secrets are encoded with `b64uSecret`, and ciphertexts, signatures, public keys and what a page is meant to show (an Account Key, a share link, an opened vault) are said so with `crypto.reveal` where they are made. `test/id/handoff.mjs` ran its throwaway "mail" on 4883, now the real mail's port; the real mail's sign-in supersedes it for mail. 

Step 6 done (not yet deployed): `apps/mail/screens.mote` and `reader.mote`, from the mockup. Folders, the list (unread dot, attachment mark, star, sender, subject, snippet, time), the reader: the message's object fetched and opened on the device with the key its `msg.add` holds, read with Mote's mail parser in the page, the letter drawn with `htmlframe` (cleaned in a worker, drawn in a frame whose sandbox allows nothing to run); remote pictures held back with a count of them and of trackers, then, when asked for, fetched through the mail back end's `GET /img` (signed-in only, open internet only, pictures only, no SVG, 8 MB at most); the line under the subject in §22.6's words, and a DMARC failure's warning; attachments saved, decoded; reading marks read, and archive, delete, mark unread and star are journal entries (`writeOps`: after a sync, and once more if another device wrote that entry first). `test/mail/read.mjs` passes 16 checks, twice running. Found and fixed: the snippet kept a stray `>` after a `<script>` (now a carrier test). Not yet: threads (computed from `msgid`, `inReplyTo` and `refs`), labels and the folder sheet on a phone, a picture-tracker strip before proxying. 

Step 7 done (not yet deployed), but for attachments over 256 KiB as objects of their own with presigned addresses (attachments go inside the message for now, 20 MB at most): `apps/mail/write.mote`, `send.mote`, `packages/mail/compose.mote`. The compose window (`richtext`) looks each recipient up as it is typed: an OS address by its handle, checked in the page under the operator's key compiled into it (`apps/mail/keys.json`), so the server cannot hand over other keys; its footer says "Encrypted for every recipient", or how many go by standard mail and how many outside messages are left today. Sending: the message is written as MIME in the page; the sender's own copy is sealed to their own keys and goes into Sent through the journal; every request carries a `send` record signed by the account's mail signing key, checked on the back end under the key in the sender's handle (another key, a recipient not named, a stale time: refused); OS recipients' copies are sealed in the page to each one's keys and only placed (`sendSealed`); outside mail goes to `apps/carrier` (`sendOut`) within §7.2.1: tier 0 for a week (replies only, to someone who wrote first, 5 a day), tier 1 (3 a message, 10 a day, 5 new), tier 2 after 37 days without strikes, tier 3 by an operator; a domain-wide daily ceiling (`OUTSIDE_DAILY_CEILING`); executables refused. Who wrote first is known by hash only (`Known`: the carrier hands over H(account ‖ sender) with each arrival). Reply fills in the address, `Re:`, `In-Reply-To` and `References`. `mote test apps/mail/app.mote` adds the sending rules (2 tests); `test/mail/write.mjs` passes 12 checks with two people in two browsers: Ada's message to Bea sealed in her page, in her Sent, reaching Bea by itself and opening as end-to-end encrypted with its text; Bea's reply reaching Ada; a new account's mail to a stranger refused with the reason. Not yet: strikes from bounces and complaints (they need the carrier's feedback), the spam score on outside mail (it needs the classifier), an organization's shared cap. 

Step 8 done (not yet deployed): `apps/mail/search.mote`. Each batch of messages read is indexed (subject, sender, recipients, and the body, read from the message itself) as one segment of Mote's BM25 battery, sealed under the device's cache key in the site's private files; past twenty segments they are merged into one; a searcher holds them in its own worker, and the list searches as it is typed (the last word as a prefix; subject weighted 3, sender 2). The segments' names and the ids indexed are kept in the sealed cache, so a reopened page searches at once without indexing again. `test/mail/search.mjs` passes 12 checks: a word only in a body finds that message, a subject is found as it is typed, no word of the mail is in the segment files, a reopened page's index is as it was and finds the same, and 22 more messages one at a time took the segments from 20 to 1 and on to 3, all 22 found. Not yet: a "pull the rest" for a device that has not read every message, and removed ids on `msg.del`. 

Step 9 done but for a real device's push (not yet deployed): `apps/mail/device.mote`, and PROTOCOL §7.5. **Offline:** mail keeps a device record of its own (its keys sealed under a device key that each passkey's PRF output for this device's salt wraps: one touch to make, one to open), so a reopened page opens mail without the identity app, and with the server out of reach shows its mailbox from the sealed cache. When the old session has lapsed, the app signs in by itself (§4.5's "after that"): a challenge signed with the mail signing key, checked under the key in the account's handle (`appChallenge`, `signInSigned`). The identity back end tells an app's back end its account's passkey ids (`passkeyIdsOf`, peer only). **Push:** a device that turns notifications on makes a preview key pair of its own (X25519, kept in the browser's storage: a service worker can reach nothing better, and it opens previews only) and registers the public half; the carrier seals `{from, subject}` to each such device at arrival; the mail back end pushes each its own; `on push.received` opens it and shows it. Mail between OS users is pushed as "New mail" with nothing of it. `test/mail/offline.mjs` passes 6 checks (its own passkey unlock, the mailbox with the server blocked, the app's own sign-in after the cookies were cleared and new mail arriving); notifications are skipped there (no service worker under `mote dev`, no push service in headless Chrome) and listed for real devices in `docs/DEVICES.md`; the preview's sealing is a carrier test (the device opens it, another key does not, the subject is not in the clear). Step 10 done but for the rule corpus measurement: `packages/rules` (the rule, its checks in words, the interpreter with its "why", the brand directory `brands.json`, the amount nearest "total", chips, journal ops), `apps/mail/rulesmake.mote` (the compiler) and `rules.mote` (rules on the device, the Rules page). **The rule's form differs from §8.2 on purpose:** structured output takes no recursive schema, so `when` is a fixed normal form, clauses that must all hold, each true when any of its tests holds (or, with `not`, when none does); every rule §8.2 shows fits it. **The compiler** is Mote's AI extension (`pkg:ai`), not hand-written HTTP: `aiObject` with the rule schema (labels in the `field` enum only once the classifier ships), `effort: "low"`, Anthropic's `claude-opus-5-5` unsaid (`AI_MODEL`, `AI_PROVIDER` choose another; server-side fallbacks on), its key the secret `RULES_AI_KEY`; 30 a day for each account; the answer checked (fields, matches, actions, each pattern compiled, folder and label names) and run against its own example subjects (the subject part of the rule), sent back once with what was wrong, then shown with the problem. With no key set it says so and the rule is built by hand. **On the device:** `rule.put` and `rule.del` in the journal; rules run in order on what lands in the inbox, in the same entry as its `msg.add`, the first that moves a message winning; a rule's `msg.move` carries the rule, its name, why and where the message was, so the reader says "Moved by “…” to …, because …" with undo; a rule's new folder is made by a `folder.add` in the same entry, and the folder list shows the person's own folders. The Rules page: the sentence, chips drawn by our code (a pattern one tap away), "add by hand" (and, or, and not; actions), what it matches and nearly matches over the whole mailbox, a remark to fix it, save, turn off, edit, delete, "Apply to mail here" (the inbox, nothing sent). Rules read the envelope only (sender, recipients, subject, the snippet for the body, attachments' names and types, list, authentication); headers and whole bodies wait for the arrival-time fields of §8.4. `mote test test/rules/app.mote` passes 8 tests and `apps/mail` adds 3 (a sentence compiled against a stand-in answer; a rule failing its examples sent back once then shown with the problem; no model, and the day's limit); `test/mail/rules.mjs` passes 13 checks in headless Chrome. Not built: "Make a rule from this message" and "Show it this mistake" (§8.3 step 6), suggestions between thresholds (they need labels), corrections remembered per sender, "and stop", reordering. Not run: a real model (no Anthropic key here: set `RULES_AI_KEY`), and the corpus measurement (it needs real mail). Next: step 11, the classifier, which needs training data.

Conversations (2 December): `apps/mail/threads.mote`, worked out on the device from the folded mailbox. Messages are one conversation when one names another (Message-ID, In-Reply-To, References) or, failing that, when they share a subject without its "Re:"/"Fwd:" and someone other than this mailbox is on both (a reply to mail sent through Cloudflare names the Message-ID Cloudflare gave it, which this mailbox never saw). A list shows one row per conversation with a message in that folder (who is in it, how many, the newest message's subject and words); the reader shows the conversation oldest first, unread and newest messages whole and the rest a line each that opens when pressed. Moves act on the conversation's messages in the folder shown (elsewhere, on all but those sent); starring stars its newest; read and unread act on all. `test/mail/threads.mjs`. Compose is a drawer from the right on a desktop and the whole screen on a phone. Every app takes a waiting build as it opens and offers one that comes later with a "Reload" bar (`packages/ui`, `on app.update`).

Keyboard (2 December, asked for by the owner): `apps/mail/keys.mote`. j/k (and the arrows) move the list's cursor, or open the next message in the reader; Enter or o opens; Esc goes back, then clears a selection, then the search. e archives (in Archive, back to the inbox; Shift+E to the inbox anywhere), # and ⌘⌫ trash, ! spam, s stars, u read/unread (Shift+I, Shift+U), v moves to a folder (typed; a new name makes it), x selects, Shift+J/K select as they move, ⌘A selects all; a change to the open message moves the reader on to the next; z undoes the last change (a toast says what it was). r, a (reply all), f (forward: the text quoted, attachments not yet carried), c, ⌘↵ sends. / searches. g then i, e, t, s, !, #, r goes to Inbox, Archive, Sent, Starred (a view of starred mail), Spam, Trash, Rules. ⌘K finds any command by name; ? lists them. Nothing is heard while writing but ⌘↵ and Esc. `test/mail/keys.mjs` drives them with real key events.

1. `docs/PROTOCOL.md`: journals, envelopes, sealing at arrival, sending. Vectors.
2. `packages/crypto`: journals (append, chain check, rollback check, checkpoints). Test: a dropped, reordered or replayed entry is caught.
3. `packages/mail/carrier.mote`: `arrive` and `deliver` with a fake carrier. Then the Worker and Cloudflare sending as the real ones. Send one message each way before going further.
4. `apps/mail` back end: `POST /in` through sealing; `append`, `entries`, `head`, `arrivals`, `presign`.
5. The mailbox on the device: sync, folding the journal into state, the private-file cache.
6. The list and reader screens, with `htmlframe`, the image proxy, and the "how it came" line.
7. Compose with `richtext`, attachments, sealing to OS recipients, `send` for outside ones.
8. Search: segments built in a worker, sealed, merged past twenty.
9. Offline and push, with a sealed preview.
10. Rules: the schema and interpreter with unit tests; then the compiler; then the Rules screens; then the rule corpus measurement.
11. The classifier, when its training data exists: inference in Mote, labels in the envelope, the `label` test switched on.

### 24.4 Later phases

Phases 4 to 8 follow §19.3. Each gets its own numbered list in this section, written at the start of that phase by whoever builds it, before any of its code.

### 24.5 The OSID revision, chat and code (decided 2 December)

The reasoning is in [docs/SCOPE-2026-12-OSID.md](docs/SCOPE-2026-12-OSID.md). This section is the work, written to be followed literally. **Where it and an earlier section disagree, this one is right.** It replaces: §4's two-passkey cap and "a reload asks for a passkey"; §5 (the vault as RSPM v1 exactly); the `OS1-` text form of the key; `chat` meaning messaging between people (that is now `messenger`); and §6's organizations as built (an invited person signing up at the organization's address): every account is now personal, and a mailbox is a thing of its own (SCOPE §8).

**Test data is wiped whenever a format changes.** There is no cutover to plan for and nothing to migrate: no version fields kept for old data, no old forms still read, no data set aside. This ends when the owner says the first real account exists.

#### 24.5.0 Before any step

**Read first, in this order:** this section; SCOPE-2026-12-OSID.md; `docs/PROTOCOL.md` §2 to §4; `MOTE_PROMPT.md` items 12 to 22; `ops/README.md`.

**Rules that hold throughout** (beside §26):

1. No commit unless the owner asks. **Deploying is allowed as the work lands** (the owner said so on 2 December, for this revision): when a step's tests are all green and every built page parses, deploy the apps it changed as `ops/README.md` says, wiping an app's data on the machine (stop the unit, delete `/srv/os/<app>/data`, start it) whenever its stored formats changed, and say in the step's log line that test accounts were lost. Never touch shop.work's units, data or `/srv/mote`.
2. Protocol text and vectors before code. A formula below is copied into PROTOCOL.md first, the vector generator second, Mote third. If a formula below seems wrong, stop and say so; do not adjust it quietly.
3. Never weaken a check to pass a test. Never print a secret. A failed sign-in has one sentence for every cause.
4. One step at a time, each ending with its tests green. Keep `mote check` clean for every app after every edit of a shared package: `for a in id mail carrier vault; do mote check apps/$a/app.mote; done`.
5. When a step is done, add a paragraph to this section's log (24.5.9) saying what was built, what differs from this text and why, and what is not done.

**Mote: what has changed under you.** The Mote agent is fixing MOTE_PROMPT items 12 to 22. Before step 1, rebuild Mote (`cd ~/mote/compiler && cargo build --release`), read `~/husk/docs/plans/os-handoff/` for what landed, and for each item that is fixed remove its workaround, one at a time, running the tests after each:

| Item | Workaround to remove when fixed | Where |
|---|---|---|
| 16 (`db` named for the path) | the `go("/")` … `back()` around the first `db` call, marked `SEAM` | `apps/id/session.mote` `readIdDevice`, `apps/vault/session.mote` `readDevice`, `apps/mail/device.mote` `readMailDevice` |
| 17 (`WK` undefined) | the `off fn` that exists only to make a worker | `test/handoff/app.mote` |
| 20 (`await` inside `fail`) | the `let why = …` before `fail(why)` | `apps/id/session.mote` `signIn` (harmless to keep) |
| 21 (a broken build is never replaced) | nothing to remove; keep `packages/ui`'s `on app.update` | |
| 22 (`limit` on Postgres) | nothing to remove; it unblocks step A10 | |
| 14 (passkey checks as a library) | done 2 December: `apps/id/webauthn.mote` is now a wrapper over `pkg:passkey/check.mote` | |
| 23 (listening before the tables exist) | nothing to remove; requests in the first seconds on an empty database fail | |

If an item is not fixed, keep its workaround and carry on.

**Mote traps met so far** (each cost time once):

- A `fn` that catches a failure with `else err => …` compiles to an `await`; inside a non-async place (a `fail(…)` argument, a plain `fn` reached from markup) the page does not parse. After every `mote build`, run `ACORN=<path to acorn> node test/dev/parsepage.cjs build/<app>/index.html` (install acorn once: `npm i acorn` in any scratch folder). A page that does not parse must never be deployed.
- `mote dev` can stay stuck on a compile error it showed once: restart it (`sh test/dev/up.sh <app>`).
- A component's `watch` of its own prop does not fire. Watch page state (`route.path`) at the top of a file instead.
- A `watch` whose body writes what it watches is refused (H100). Do the work in the action that makes the change.
- `x?.[k]` is not Mote: write `(x ?? {})[k]`. No computed keys `{[k]: v}`: use `withKey(o, k, v)` (`apps/mail/write.mote`). No regex literals: `re.test(text, pattern, flags)`. No typed lambda parameters: make a named `fn`.
- A `json`-typed state loses `bytes`. Type the state (`OsKeys?`), or keep bytes as base64url text.
- `data x: json from "file"` cannot be read in a worker; a list a worker needs is a `fn` returning a literal (the BIP39 words).
- H460 (key bytes): join key material with `bytes.join`, never `cat`; `crypto.reveal(…)` at the one place a ciphertext, signature, public key or id leaves a fn that was handed a key. When H460 fires and the cause is not clear, reveal the arguments one at a time to find which.
- `given net` URLs in `mote test` must be string literals.
- A passkey's missing PRF output is `undefined`, not `none`: read it with `?? bytes.new(0)` and check `.length == 32`, inside the action (not through a fn).
- Chrome's virtual authenticators answer from the one added last. A test that wants the first removes the others (`test/id/flows.mjs`).

**Running things.**

| | |
|---|---|
| Dev servers | `sh test/dev/up.sh` (all), or `sh test/dev/up.sh mail id`. Ports: id 4877, mail 4883, carrier 4885 (its back end 4886), vault 4871. A back end is always the page's port plus one. Data in `test/dev/data/<app>` (delete a folder to start that app empty). Secrets in `test/dev/secrets.env` (development only). |
| Back-end tests | `mote test apps/<app>/app.mote`; `mote test test/crypto/app.mote`; `mote test test/rules/app.mote`; `mote test test/carrier/app.mote` |
| Browser tests | `node ~/mote/tests/real.mjs http://localhost:4877/signup test/<app>/<name>.mjs`; mail's need `IN_SECRET_FILE=test/dev/data/insecret`. Each prints `pass`/`FAIL` lines; none may fail. |
| A browser test that fails for no reason | restart the dev server it uses; wait a second between two clicks that each open a conversation |
| New ports | store 4881 (dev) and 4907 (machine); chat 4873 (dev) and 4905 (machine); code 4875 (dev) and 4906 (machine). Add each to `test/dev/up.sh` and `ops/README.md` when the app exists. |

#### 24.5.1 Part A, step 1: the protocol and its vectors

Edit `docs/PROTOCOL.md`. The rule for labels: **§2, §3 and §4 (the identity: credentials, slots, sign-in, app keys from `MK`, device records, the hand-off) say `osid/v1`. §5, §6 and §7 (objects, sealing, records, journals, mail), and every key derived *from* an app key (`journal/`, `cache/`, `notify/`), keep `os/v1`.** The version line of §1.2 names both.

**§2.2, the phrase.** `K` is 16 random bytes. Its only text form is twelve words: BIP39 with the English list, 128 bits of entropy and 4 bits of check (the first four bits of SHA-256(`K`)). A reader lower-cases, splits on any white space, wants exactly twelve words all on the list, and refuses a check that does not match, saying which (`osPhraseProblem`, already written). No `OS1-` form, no hex, no base32, no `RSPM1-`. BIP39's seed derivation (PBKDF2) is not used.

**§2.3, derivation.**

```
U         = bytes of NFKC(trim(address)), lower-cased          P = bytes of NFC(password)
salt      = trunc16(H("osid/v1/salt" ‖ U))
pw_key    = Argon2id(P, salt, memory 65536 KiB, time 3, parallelism 1, 32 bytes)
ikm       = pw_key ‖ K
loc_key   = HKDF(ikm, salt "osid/v1", info "loc", 32)
auth_seed = HKDF(ikm, salt "osid/v1", info "auth", 32)         (auth_sk, auth_pk) = Ed25519 from this seed
kek       = HKDF(ikm, salt "osid/v1", info "kek", 32)
login_id  = b32(trunc16(H("osid/v1/login" ‖ HMAC-SHA-256(loc_key, "account"))))
```

**§2.4, the master key and its slots.** `MK` is 32 random bytes made at sign-up. For passkey `i`, with `prf_i` its PRF output for `prf_salt_i` (32 random bytes kept by the server), `account` the 16-byte account id and `cred_i` the credential id's bytes:

```
k_in_i   = HKDF(prf_i, salt "osid/v1", info "slot-inner", 32)
k_out    = HKDF(kek,   salt "osid/v1", info "slot-outer", 32)
inner_i  = n_in ‖ AES-256-GCM(k_in_i, n_in, MK, aad "osid/v1/slot-inner" ‖ account ‖ cred_i)     12 + 48 = 60 bytes
slot_i   = { nonce: n_out,  ct: AES-256-GCM(k_out, n_out, inner_i, aad "osid/v1/slot-outer" ‖ account ‖ cred_i) }     ct is 76 bytes
```

`n_in` and `n_out` are 12 random bytes each, new every time that layer is made. To open: the outer layer with `k_out`, then the inner with `k_in_i`; either failing gives nothing and says nothing about which. **A password change** opens the outer layer of every slot with the old `k_out` and seals each `inner_i`, unchanged, under the new `k_out` with a new `n_out`. It needs no passkey's PRF output. The server stores for each passkey: credential id, public key, algorithm, counter, AAGUID, backup flag, a name, `prf_salt_i`, `slot_i.nonce` (12) and `slot_i.ct` (76).

Say in the text why two layers: with one key mixed from `kek` and `prf_i`, a password change needed every passkey present, which five passkeys make unworkable. Say what it does not change: opening `MK` needs the password, the phrase and a registered passkey.

**§3, signing in.** As it is, with labels: the login message is `"osid/v1/login" ‖ c ‖ H(authData ‖ H(clientDataJSON))`; an app's is `"osid/v1/app-login" ‖ app ‖ 0x00 ‖ c`; the made-up answer for an unknown id is `HKDF(FAKE_SECRET, "osid/v1", "fake/" ‖ login_id, 194)` cut as today (one or two credentials). `loginFinish` still returns only the slot of the passkey that answered.

**§4.1, app keys.** `AK_app = HKDF(MK, salt "osid/v1", info "app/" ‖ app, 32)`, app one of `id mail vault chat code messenger docs photos`. The table's other rows are unchanged (`os/v1`), except the journal key, which for a mailbox comes from the mailbox key (§7.2 below). At sign-up the page makes **the account's own keys for each app** (a receiving pair and a signing key, certified by the identity key as `appkeys` records) for: `mail`, `messenger`, `vault`, `code`. (`chat`, AI chat, needs none.) They are what the account signs in to that app's back end with and what things are handed to it sealed to: a mailbox's keys, later a shared vault's key. **They are not the keys mail is sealed to**: those are a mailbox's.

**§4.2, key handles and staying unlocked.** Replace the paragraph with:

> Keys held for a session are in the page's memory. So that a reload does not ask for a passkey, a page may keep them sealed on the device: it makes 32 random bytes, turns them at once into a WebCrypto AES-GCM key that cannot be read back (`crypto.aes.key`), lets the bytes go, stores the handle in IndexedDB, and stores beside it `{nonce, ct = AES-256-GCM(handle, nonce, secrets, aad "osid/v1/kept/" ‖ app ‖ 0x00 ‖ account), last, limit}`. `last` is when the keys were last used (written at most once a minute); `limit` is how long they may stand unused, in milliseconds (0: until signed out; absent or negative: never kept). On load, a record past its limit is deleted, handle and all. Signing out and "Lock" delete it. Nothing else of a secret is written to `localStorage`, a persisted state, a log, a failure message or an address, except the hand-off fragment of §4.4. The default limit is 12 hours.

**§4.3, device records.** Unchanged in shape; `"osid/v1"` in place of `"os/v1"` in every `lock`, and `"scheme": "osid/v1"`. The secrets are still `K ‖ loc_key ‖ auth_seed ‖ kek`, 112 bytes.

**§4.4, the hand-off.** Labels `osid/v1/grant` and `grant/` ‖ app under salt `osid/v1`. Apps that may ask: `mail vault chat code messenger docs photos`.

**§6, records: a person's handle and a mailbox.** The organization parts of §6.4 stay as text but are marked "Part D; not built". Two record types change:

```
mailbox  { v: 1, id: b32(16 random bytes), addr, kind: "personal" | "shared",
           x, ek, sign,                    the mailbox's X25519, ML-KEM-768 and Ed25519 public keys
           at }
         signed by: the owner account's identity key (personal), or an organization's key (Part D)

handle   { v: 2, addr, account, identity,  as today
           apps: { mail, messenger, vault, code: the account's `appkeys` records, each whole },
           mailbox: the personal `mailbox` record, whole (body and signature),
           noDevices, at }
         signed by: the operator's key
```

`GET /v1/h/{H(addr)}` answers a `handle` (a person's address) or, in Part D, a bare `mailbox` record (an organization's address). **To find where mail for an address goes:** a handle → check it under the operator's key, check its `mailbox` under its `identity`, check `mailbox.addr == addr`; use `mailbox.x`, `mailbox.ek`, `mailbox.sign` and `mailbox.id`. Add `osMailboxMake`, `osMailboxCheck(record, signerKeys, addr)` and `osMailboxOfHandle(handle)` to `packages/crypto/records.mote`; `osHandleValue` takes the mailbox record; `osHandleCheck` wants `v == 2`. The fingerprint of §6.3 is over the identity key and the personal mailbox's `x` and `ek`.

**§7.2, the mailbox.** A mailbox has a mailbox key `MBK`, 32 random bytes, made with it. Its journal: `journal_id = trunc16(H("os/v1/mailbox" ‖ mailbox_id))`, `journal_key = HKDF(MBK, salt "os/v1", info "journal/" ‖ journal_id, 32)`. Its **ring** is `{v: 1, mailbox, mbk, x, kem, sign}` (the private halves, base64url). A member holds the ring: for the personal mailbox it is inside the account's mail keyring, which becomes `{v: 2, x, kem, sign, mailboxes: [ring]}` (the account's own mail keys, then its mailboxes), sealed as kind `kr` under `AK_mail` as today; in Part D a ring is handed to a member with `osSealTo` to the account's mail keys. Arriving mail is sealed to the mailbox's `x` and `ek` (§7.3). A `send` record (§7.4) names the mailbox and is signed by the mailbox's signing key. A device's cache and search keys stay under `AK_mail` (they are the device's, not the mailbox's), with the mailbox id in each cache's path.

**§6.5, changing credentials.** One passkey's assertion over a `touch` challenge, signed by the old sign-in key; the same transcript signed by the new sign-in key; the new `login_id` and `auth_pk`; and for *every* passkey of the account a new outer layer `{cred, nonce (12), ct (76)}`. The server refuses unless there is exactly one new slot for each passkey it has.

**New §8, the vault.** Move the formats out of RSPM's document into ours, relabelled. The two keys:

```
VK    = HKDF(AK_vault, salt "osid/v1", info "vault/personal", 32)      the personal vault's key
v_loc = HKDF(VK, salt "osid/v1", info "vault/loc", 32)      block addresses and delete tokens
v_enc = HKDF(VK, salt "osid/v1", info "vault/enc", 32)      the vault's AES-256-GCM key
```

**A vault is its `VK`.** Nothing below the first line knows whose vault it is. This is so that a vault shared in an organization (SCOPE §9, not built) is the same formats with a random `VK` handed to its members. For the same reason, say in the block format's text: a reader passes over a block whose type it does not know (a signed head will be a new type); and keep, with a vector, the *move* of a vault to a new `VK` (every item copied into a vault under the new key, read back, then every block of the old one deleted).

Then, each copied from `~/rspm/docs/PROTOCOL.md` with `rspm/v1` replaced by `osid/v1` and nothing else changed: object paths, locators and delete tokens (§4.1, §4.2); the 4096-byte block (§4.3); the vault document, serialization and padding (§5); generations, saving, rollback detection, finding the latest, merge (§6); link shares (§8.1, §8.2); the store's routes, proof of work and validity checks (§9.1, §9.2, §9.4, §9.5), with the headers named `osid-pow` and `osid-tag`; the backup file (§10.1). Left out: credentials and credential changes (§3, §7: the account's now), recipient shares and RSPM handles (§8.3: Part D uses OS handles), passkey records (§10.2: §4.3 here), the client tag if nothing checks it. State in the section's first paragraph that this was RSPM v1 and is no longer compatible with it.

**Vectors.** `test/vectors/gen-os-v1.mjs` becomes `gen-osid-v1.mjs`, writing `test/vectors/osid-v1.json`: every vector it has, with the new labels; new ones for the phrase (BIP39's four 16-byte vectors), the derivation (address, password, phrase → every key and `login_id`), a slot (given `kek`, `prf`, `account`, `cred`, both nonces, `MK` → `inner` and `ct`; and the same slot after a rewrap with a given new `kek` and nonce), `AK_app` for each app, the two vault keys, one vault block, one link share. Delete `test/vectors/rspm/` uses that the new vectors replace; keep the primitive vectors (Argon2id, BLAKE2b, SHA-3, ML-KEM, the RFCs'). The generator is plain Node with no dependency of ours, so it is an independent second implementation: do not port Mote code into it line for line; write it from PROTOCOL.md.

**Done when:** PROTOCOL.md reads straight through with no `rspm` and no `OS1-`; the generator runs; nothing else has changed yet.

#### 24.5.2 Part A, step 2: `packages/crypto`

| File | Becomes |
|---|---|
| `os.mote` | Keeps §5 to §7's fns only: kinds, padding, `osAad`, small and large objects, `osSealTo` and its family, `osSigned`/`osSign`/`osVerify`, paths, fingerprints, `osUnder` and the three keys under an app key, `osEntryId`, notify previews. Everything else (credentials, the phrase, slots, the made-up answer, app keys from `MK`, device secrets, the hand-off) moves to `osid.mote`. |
| `osid.mote` (new) | The identity: `osidUser`, `osidPassword`, the phrase (`osidPhraseShown`, `osidPhraseRead`, `osidPhraseProblem`, `osidLooksLikePhrase`, `bip39Words`), `osidSalt`, `osidDerive` → `OsidKeys {loc, authSeed, authPk, kek, loginId}`, `osidLoginMessage`, `osidAppLoginMessage`, slots (`osidSlotMake(kek, prf, account, cred, mk)`, `osidSlotOpen(kek, prf, account, cred, slot)`, `osidSlotOuterOpen(kek, account, cred, slot) → inner`, `osidSlotOuterSeal(kek, account, cred, inner) → slot`), `osidFakeAnswer`, `osidApps`, `osidAppKey`, device secrets (`osidDeviceSeal`, `osidDeviceOpen`), the hand-off (`osidGrantRequest`, `osidGrantRead`, `osidGrantAnswer`, `osidGrantOpen`). |
| `vaultfmt.mote` (new, from `rspm.mote`) | `osidVaultPersonal(akVault) → VK`, `osidVaultKeys(vk) → {loc, enc}`, then `rspm.mote`'s §4 to §9 fns renamed `vault…` with the new labels: `vaultLocate`, `vaultLocatorOfToken`, `vaultSealBlock`, `vaultOpenBlock`, labels, `vaultBlockCount`, `vaultChunks`, `vaultRetained`, share keys and labels, the proof-of-work prefix, zeros check and header. Dropped: `rspmUser`, `rspmPassword`, `rspmAkeyShown`, `rspmAkeyRead`, `rspmSalt`, `rspmDerive`, handles, `rspmHybridSecret`, `rspmFingerprint`, `rspmKeyBlockName`, the tag fns if the store no longer checks a tag. |
| `rspm.mote`, `os_tests.mote`'s RSPM parts, `device_tests.mote`'s RSPM record test | Deleted. |
| `device.mote` | Unchanged (it takes the protocol name as a parameter); callers pass `"osid/v1"`. |
| `records.mote`, `journal.mote`, `encoding.mote`, `totp.mote` | Unchanged. |

Rename by search, file by file, checking after each: `osDerive`→`osidDerive`, `OsKeys`→`OsidKeys`, `osLoginMessage`→`osidLoginMessage`, `osAppLoginMessage`→`osidAppLoginMessage`, `osAppKey`→`osidAppKey`, `osApps`→`osidApps`, `osGrant*`→`osidGrant*`, `osFakeAnswer`→`osidFakeAnswer`, `osDeviceSeal/Open`→`osidDeviceSeal/Open`, `osPhrase*`→`osidPhrase*`. `osAkeyShown`, `osAkeyRead`, `osAkeyCheck`, `osSlotKey`, `osSlotWrap`, `osSlotOpen`, `osSalt`, `osSubkey(s)` are deleted, not renamed. Every app's `app.mote` adds `use "pkg:crypto/osid.mote"`; the vault adds `vaultfmt.mote` and drops `rspm.mote`.

`test/crypto/app.mote`: the RSPM checks go; `osVectors` reads `osid-v1.json`; new checks for the slot (opens with both; fails with a wrong `kek`, a wrong `prf`, another account, another credential, one changed byte of either layer; after a rewrap the old `kek` no longer opens it and the new one does, with the same passkey) and the vault keys. Keep the three places each check runs (page, worker, `server fn`).

**Done when:** `mote test test/crypto/app.mote` is all ok, and `mote check` passes for the four apps (their callers updated just enough to compile; behaviour comes in the next steps).

#### 24.5.3 Part A, step 3: `packages/session`

One package for what every app does to sign in and stay signed in, so chat and code do not copy mail's. Three files.

**`keep.mote` (page): staying unlocked.**

```
shape Kept            // what IndexedDB holds under "kept:" + app
  handle: json        // the WebCrypto key, as db gives it back
  nonce: string       // base64url, 12 bytes
  ct: string          // base64url
  account: string
  last: number        // ms
  limit: number       // ms unused; 0 = until signed out

fn keepLimit(): number                       // this device's setting: db "kept-limit"; 43200000 (12 hours) when unset
action keepSetLimit(ms: number)              // -1 = never keep: deletes every "kept:" record too
fn keepSave(app: string, account: string, secrets: bytes): bool      // makes the handle, seals, stores; false when the limit is -1
shape KeptOpen
  account: string
  secrets: bytes

fn keepOpen(app: string): KeptOpen?          // none when absent, past its limit (then deleted), or not opening (then deleted)
action keepTouch(app: string)                // sets `last` to now, at most once a minute
action keepDrop(app: string)                 // Lock, sign out
```

- `secrets` is a JSON text of base64url fields, built with `b64uSecret`, different for each app: id keeps `{mk, akey, loc, authSeed, kek, address}`; mail `{ak, x, kem, sign, address}`; the vault `{ak, address}`; chat `{ak, address}`. Opened with `JSON.parse`, each field back through `unb64u`.
- The 32 random bytes go into `crypto.aes.key(raw)` in the same statement that makes them; no name is given to the raw bytes. Under H460 the stored record is a ciphertext, a nonce and a handle: `crypto.reveal` the record once, at `db.set`.
- AAD: `"osid/v1/kept/" ‖ app ‖ 0x00 ‖ account`.
- Every app calls `keepTouch` from one `every 60000` block that runs only while it is unlocked and `screen.visible`.
- An organization's "no trusted devices" (the handle's `noDevices`) makes `keepSave` return false for that account, as it already stops device records.

**`signin.mote` (page): an app's sign-in through the identity app**, lifted from `apps/mail/session.mote` (`signInWithOs`, `arriveFromId`) with the app's name as a parameter: `sessionAsk(app)` goes to the identity app with a one-time key; `sessionArrive(app) → {ak, token, pk}?` takes the fragment on the way back. The app's own code then calls its back end and opens its keyring, as mail does now.

**`appdevice.mote` (page): an app's own device record**, lifted from `apps/mail/device.mote` (`trustMail`, `unlockMail`, `readMailDevice`, `forgetMailDevice`) with the app's name and the secrets as parameters. It is what lets one passkey touch open an app with the identity app out of reach. Proto `"osid/v1"`.

**Order of opening, the same in every app's start-up task:** `keepOpen(app)` (no touch) → else the app's device record (one touch) → else "Sign in with OS" (the hand-off). After any of the last two succeeds, `keepSave`.

Tests: `test/session/app.mote`, a throwaway page like `test/handoff/app.mote`, and `test/session/keep.mjs` in a browser: saved, a reload opens with no prompt; the stored record's JSON holds none of the secret's base64url and no key bytes (read IndexedDB from the test and search it); with the clock moved past the limit (`page.send("Emulation.setVirtualTimePolicy"…)` or by writing an old `last` into IndexedDB from the test) the next load finds nothing and the record is gone; `keepDrop` deletes; limit −1 never writes.

**Done when** those pass and mail's own tests still pass with `apps/mail/session.mote` and `device.mote` rewritten as thin callers of the package (do this before touching any other app, with `test/mail/sync.mjs`, `offline.mjs` and `keys.mjs` as the guard).

#### 24.5.4 Part A, steps 4 and 5: the identity app

**Back end (`apps/id`).**

| Change | Detail |
|---|---|
| `model Passkey` | add `name: string = ""`; `wrapCt` is now 76 bytes (check `== 76` wherever 48 was checked: `signupFinish`, `passkeyAddFinish`, `credChange`) |
| The cap | `>= 2` becomes `>= 5` in `passkeyAddBegin` and `passkeyAddFinish`; the words become "This account has five passkeys already." |
| `passkeyAddFinish` | takes `name` (trimmed, 1 to 40 characters; empty → "Passkey 2" by count) |
| `server fn passkeyRename(cred: bytes, name: string): bool requires signedIn limit 30 per hour` | only a passkey of `mine()` |
| `server fn slotsAll(got: WaGot, sig: bytes): Wrap[] requires signedIn limit 10 per hour` | every passkey's `{cred, nonce, ct}`, after one passkey's assertion over a `touch` challenge signed by the sign-in key (`touchedBy`). The page needs them to rewrap. |
| `credChange` | `gots`/`sigs` become one `got` and one `sig`; `wraps` must have exactly one entry for each passkey the account has (same set of credential ids, each nonce 12 and ct 76), else `kind: "invalid"`. The "every passkey must be touched" checks go. The rest stays (the new key's signature over the same transcript; the unique `login`; one `atomic`). |
| `AccountSeen`, `PasskeyLine` | carry `name`; `myAccount` returns them in the order made |
| `Account.scheme` | default `"osid/v1"` |
| App keys at sign-up | `signupFinish` wants `appkeys` for exactly `mail`, `messenger`, `vault`, `code` (today: any set that includes `mail`), and one `appRings` entry for each |
| `grant` | apps allowed: `osidApps()` without `id` |
| `apps/id/origins.json` | add `vault`, `chat`, `code`, `messenger` for production (`https://<app>.os.software`) and development (`vault` 4871, `chat` 4873, `code` 4875) |

**Organizations come out.** Every account is personal. Move `apps/id/orgs.mote`, `orgpage.mote` and `test/id/orgs.mjs` to `parked/orgs/` (not used by any program; Part D takes from them the domain proof, the DNS check, invitations' signing and the domain chain), and remove from the identity app: the `Org`, `OrgMember`, `Invite`, `PendingHandle` and `DevDns` models and their routes; `Account.org` and `Account.role`; `Signup.invite` and everything `signupFinish` does for an invited person (`inviteFor`, `orgSignHandle`, the held-back handle, `keysOnly`, the two-passkey hold); the `/org/:id` and `/invite` routes; `suInvite`, `suInvitedAddr`, `OrgList`; the identity keyring's `orgs`. The domain entry 0 for `os.email` and the `/v1/d/…` and `/v1/l/…` routes stay (`records.mote`). `noDevices` stays in the handle, always false for now. A name is always `{name}@{OS_MAIL_DOMAIN}`.

**The personal mailbox is made at sign-up.** `makeKeys` also makes: a mailbox id (16 random bytes), the mailbox's X25519 pair, ML-KEM pair and signing seed, `MBK`, the `mailbox` record (kind `personal`, signed by the identity key), and puts the ring in the mail keyring (PROTOCOL §7.2 above). `Signup` gains `mailbox: OsRecord`; `signupFinish` checks it with `osMailboxCheck(s.mailbox, [s.identityPk], address)` and puts it in the handle.

**Page.**

- `session.mote`: `suKey` is shown only through `osidPhraseShown`; `suWords`, `suOwn`'s hex and base32 forms, `osAkeyShown` and `kitWords` go. "Use my own phrase" stays as a checkbox whose field takes twelve words and is checked with `osidPhraseProblem`.
- `makeKeys` loops over `["mail", "messenger", "vault", "code"]`.
- `suFirstPasskey`, `addSecondPasskey` (rename `addPasskey`, any count up to five), `signIn`, `unlockHere`: slots through `osidSlotMake` and `osidSlotOpen`.
- `changeCreds` (`accountpage.mote`): derive the new keys; one `passkey.get` over `touchBegin()` (any of the account's passkeys); `slotsAll`; for each slot `osidSlotOuterOpen(oldKek, …)` then `osidSlotOuterSeal(newKek, …)`; `credChange`. If any outer layer does not open, stop before `credChange` with "Your keys didn't open with the current password." Then reseal this device's record and the kept session with the new keys, as today.
- Start-up: `keepOpen("id")` first; then the device record; then the forms. After sign-in, unlock or sign-up: `keepSave("id", …)`. `signOutHere`, `signOutAll` and a new **Lock** button: `keepDrop("id")` and clear the states.
- Sign-up step 3 is "Your phrase": twelve numbered words in a three-column grid (the markup exists), Copy, "Make another". Step names: Address, Password, Phrase, Passkeys, Emergency Kit.
- Sign-in: fields Address, Password, "Phrase" (one field; twelve words; the kit can be scanned). The one sentence becomes "Couldn't sign in. Check your password and phrase." (`signinWords`, `signinFailed`, PLAN §22.6). A phrase with a word off the list or a failed check is said before anything is sent, as now.
- The kit (`kit.mote`): address, the twelve numbered words, the password blank, where to sign in. The QR text is `OSID1 {address} {the twelve words}`; `kitRead` takes that only.
- Account page: the passkeys as a list of up to five (name, kind, added, last used; Rename; Remove with another's touch; "Add a passkey" while fewer than five, asking for a name); "Stay unlocked on this device" (a select: until I sign out, 30 days, 12 hours, 1 hour, never; writes `keepSetLimit`); Lock; the rest as it is.
- Wording everywhere: "phrase", never "Account Key". Search the repository for "Account Key" when done; only PROTOCOL's history note may keep it.

**Tests.** `apps/id/tests.mote`: the organization tests move to `parked/orgs/` with the code; a sign-up's handle carries a mailbox record that checks under its identity key, and one signed by another key, or for another address, is refused; a sixth passkey refused; names kept and renamed; `slotsAll` refused without a touch and to another account; a password change with one passkey of three touched, after which each of the three opens `MK` with the new password and none with the old; `credChange` refused with a slot missing, a slot for a passkey of another account, a 48-byte ct. Browser: `test/id/handoff.mjs` still passes; `test/id/flows.mjs` (words throughout, no reload prompt after sign-up: the page reloads straight into the account), `phrase.mjs` folded into it, `account.mjs` (three passkeys on three virtual authenticators, a password change touching one, each then signing in), a new `test/id/kept.mjs` (reload stays in; Lock asks again; the setting "never" asks again after a reload).

#### 24.5.5 Part A, steps 6 to 8: the vault, and mail

**`packages/vault`.** Move from `apps/vault`: `vault.mote` (the store client, references, find latest, load, write, cleanup, prune, merge, put, remove, open, create, save) and `share.mote` (link shares). Add `vaultMove(store, fromKeys, toKeys)`: open the old, create the new with the same document, read it back and compare, then delete every block of the old; with a `mote test` (after it the old keys find nothing and the new ones find every item). Nothing calls it yet (SCOPE §9, hook 3). They already take `loc` and `enc`; nothing in them may mention a username or a password afterwards. `vaultSeenKey`'s IndexedDB key becomes `vault-seen-…`. The document's `identity` field and `shares` to people go from `vaultEmpty()`.

**`apps/store` (new): the block store on an origin of its own, `store.os.software`.** The vault page now signs in (it has a session cookie at `vault.os.software`), and a store on that same origin would be sent that cookie with every block: the operator could then tie blocks to an account by reading it, which is exactly what the store is built not to allow. So `store.mote` moves, whole, to a program with no page, no accounts and no cookies: `app "Store"`, its routes and `Block` model, `cors` for the vault's origin only (`APP_ORIGINS`). Labels through `vaultfmt.mote`; headers `osid-pow` and `osid-tag`. Its tests (refusals, proof of work, create-once) move with it. Dev port 4881 (back end 4882), machine port 4907, unit `os-store`, a tunnel line and DNS for `store.os.software`, added to `test/dev/up.sh` and `ops/README.md`. What remains linkable is what always was: the network address and the time.

**`apps/vault`.**

- No store here any more. The page's `policy=strict` gets `connect="https://store.os.software"` (development: `http://localhost:4882`, from a small JSON beside the entry read only on localhost, as `id-origins.json` is), and `vaultApi()` gives that address. Requests to the store are sent without credentials (check what `net.send` does across origins and say `credentials: "omit"` or its Mote equivalent if it has one).
- A small back end, as mail has: `model Member`, `signInWith(token, appPk)` (redeems at the identity back end and returns the account and address), `myPasskeys`, `appChallenge`, `signInSigned`, `whoAmI`. It never sees a block or a locator.
- `session.mote`: `openWith` and `createWith` (username, password, key) go. Opening is the order of 24.5.3: kept → the vault's device record → "Sign in with OS". The page keeps **the vault open** as one value, `vVault: {name, vk}` (today always `{name: "Personal", vk: osidVaultPersonal(AK_vault)}`), and everything below takes its keys from that, never from the account directly (SCOPE §9, hook 5). With it in hand: `osidVaultKeys(vk)`, then `vaultOpen`; if no head exists yet, `vaultCreate` with `vaultEmpty()` (a new account's first visit). `vUser` becomes the address. The vault's own passkey code (`addDevicePasskey`, `setQuick`, `removeDevicePasskey`, `unlockWithPasskey`, the `VaultDevice` shape) is replaced by `packages/session/appdevice.mote`; passkeys are the account's (`rpId` `os.software`, or `localhost` in development).
- Auto-lock: the `autolock` setting and its timer go; the shared stay-unlocked setting applies. Add one vault setting, off by default: "Also lock the vault after 15 minutes unused" (a `store` flag read by the vault's `every` block, which then calls `keepDrop("vault")` and clears the states).
- `screens.mote`: the open and create forms become one screen: the address when known, "Unlock with passkey" when this device has a record, "Sign in with OS" otherwise, and the line "Your vault opens with your OS account. Its contents are stored so that not even OS can tell they are yours." Settings loses "Account Key" and the passkey list (they are on the account page; link there).
- The backup file: sealed under `v_enc` as today. Its screen says it restores only into this account. (An export that opens anywhere is Part D.)
- Link shares: unchanged; the fragment `#l1.…` and the hand-off's `#take1.…` are both read by the one start-up task (`route.takeFragment()` once, then by prefix).
- `APP_ORIGINS` (the store's CORS): the vault's origin only.

**Mail: keyed by mailbox.** Already on `packages/session` after step 3. Here, besides `osidAppKey` and `"osid/v1"` for the identity's parts and `keepSave("mail", …)` after each kind of unlock:

| Where | Today | Becomes |
|---|---|---|
| `mailbox.mote` models | `Member {account key, user, address, keyring}`; `Obj`, `Waiting`, `Known` by `account`; a journal checked as "this account's" | `Member {account key, user, address, keyring}` stays (who may sign in). New `Mailbox {id key, addr unique, kind, made}` and `MailboxMember {key "mailbox/account", mailbox, account, role = "owner"}` (`index account`, `index mailbox`). `Obj`, `Waiting`, `Known` gain `mailbox` and are found by it. |
| Who may touch what | the signed-in account's own | a `fn memberOf(mailbox): MailboxMember` that fails `refused` unless the signed-in account has a row; every call that took the account's journal or objects takes a mailbox id and calls it first: `head`, `entries`, `append`, `arrivals`, `arrivalsTaken`, `objGet`, `keepOwn`, `sendSealed`, `sendOutside` |
| `signInWith` | makes the `Member` row | also, in the same `atomic`: fetches the account's handle from the identity back end, checks it under `OPERATOR_PK`, and makes the `Mailbox` and `MailboxMember` rows for its personal mailbox if they are not there |
| `server fn myMailboxes(): MailboxSeen[] requires signedIn` | (new) | `{id, addr, kind, role}` for each row of the account |
| `keepArrival` (from the carrier) | by account; makes nothing | by mailbox id; makes the `Mailbox` row if mail arrives before the first sign-in (the carrier has just checked the record), and tells every member's devices |
| `apps/carrier` `mailboxOf(address)` | the handle's `mail` app keys | `osMailboxOfHandle`: the mailbox's id and keys |
| `send.mote` | a `send` record under the account's mail signing key | under the mailbox's signing key, checked against the mailbox record; limits still counted for the account |
| The page (`session.mote`, `sync.mote`, …) | `mAccount`, and `mX`, `mKem`, `mSign` (one set) | `mAccount`; the account's own keys for sign-in (`aSign`); `mailboxes: MailboxRing[]` from the keyring; `mMailbox` (the one open: the first, until Part D adds a switcher); `mX`, `mKem`, `mSign`, `mMbk` are that mailbox's. `journalId()` and `journalKey()` come from `mMailbox` and `mMbk`. The cache file and the search segments' paths carry the mailbox id. |
| `appChallenge` / `signInSigned` | the account's mail signing key from the handle | unchanged in meaning: the *account's* `mail` app key, not a mailbox's |

No screen changes: with one mailbox nothing is shown. Do not build a switcher, "send as", or shared inboxes here.

**Tests.** `mote test apps/mail/app.mote` with the mailbox in every call: another account's mailbox id is refused by each of `head`, `entries`, `append`, `arrivals`, `objGet`; mail that arrives before the first sign-in is there after it. `test/carrier` with the mailbox record. `mote test apps/vault/app.mote`; `test/vault/flows.mjs` rewritten: sign up at the identity app → open the vault (one click, no form) → add an item with a TOTP secret → reload (still open) → Lock → unlock with one passkey touch → a second browser context signs in with address, password and phrase and sees the item → a link share opened in a signed-out context → backup and restore. Mail's eight browser suites unchanged and passing.

#### 24.5.6 Part A, steps 9 and 10: the whole checked together, and Postgres

9. Everything green at once (each step has been deployed as it landed; this is the whole of Part A checked together): `mote test` for `apps/id`, `apps/mail`, `apps/vault`, `apps/store`, `apps/carrier`, `test/crypto`, `test/rules`, `test/carrier`, `test/session`; every browser suite under `test/id`, `test/mail`, `test/vault`, `test/session`; `mote build` of id, mail, vault, store, carrier and www with every page parsed (`test/dev/parsepage.cjs`). Update `docs/DEVICES.md` with what a real phone must be asked to do again (sign up, the phrase, five passkeys, reload stays in, the vault through the identity app). Search the tree for `rspm`, `RSPM`, `OS1-`, `Account Key`, `os/v1/login`, `"os/v1"` passed to a device fn: none may remain outside history notes.
10. **Postgres, when Mote's `limit` works there** (MOTE_PROMPT item 22; try `mote test` of a `limit 30 per minute` call against the empty `os_vault` database with the rebuilt Mote). Nothing is moved: for each app, stop the unit, put its `MOTE_SQL` line from `/etc/os/<app>.pg` into `/etc/os/<app>.env`, drop and recreate its database (and make `os_store`), start it empty. Run `prod-smoke` (sign up, open mail, open the vault, receive a message). Until then the apps run on SQLite, wiped as rule 1 says.

#### 24.5.7 Part B: chat.os.software

11. **Prove the one unknown first.** A scratch page under `policy=strict` with `connect="https://openrouter.ai"` that streams `POST https://openrouter.ai/api/v1/chat/completions` (`stream: true`, `Authorization: Bearer <key>`, `HTTP-Referer` and `X-Title` as OpenRouter asks) with `net.stream`, showing tokens as they come, and lists `GET /api/v1/models`. Read OpenRouter's current API reference for the request and the streamed chunk shapes (including where usage and cost arrive); do not write them from memory. In Chrome, then on the owner's phone. If `net.stream` in a page cannot do it, stop and write the Mote request.
12. **`packages/journal`.** Lift from `apps/mail`: the back end's `model Entry`, `head` (live), `entries`, `append` (`mailbox.mote`), generalized by a journal id the caller derives and an ownership check the app supplies (a `wants fn journalOwner(journal: string): bool`); and the page's sync (`sync.mote`: the mark, `lastStored`, the checked fold loop, the sealed cache, `writeOps` with its one retry) with the fold fn and the app's name as parameters. Mail becomes its first user; all of mail's suites must pass before chat uses it. The journal id for an app other than mail: `trunc16(H("os/v1/journal" ‖ app ‖ 0x00 ‖ account ‖ 0x00 ‖ name))` (add to PROTOCOL §7.1 with a vector); mail keeps `osMailboxId`.
13. **`apps/chat`.** `app "Chat" … routes=paths policy=strict update=ask connect="https://openrouter.ai"`.
    - Back end: `Member`, `signInWith`, `whoAmI` (as the vault's), the journal, and `model Obj` for attachments (sealed, as mail's). Nothing that takes a prompt, an answer or a key.
    - The key: typed once in Settings; kept on the device as `{nonce, ct}` under `HKDF(AK_chat, "os/v1", "device-secret/" ‖ device_id)` in IndexedDB, so it survives a lock and opens whenever the app is unlocked; shown only as its last four characters. "Use this key on my other devices" (off): the same sealed under `osUnder(AK_chat, "secret", account)` in a one-row-an-account model on the back end. Never sent to our back end in the clear; a test greps every request body and header to `localhost:4874` for the key.
    - Journal ops: `conv.add {id, title, model, system, at}`, `conv.set {id, title?, model?, system?, folder?, pinned?}`, `conv.del {id}`, `msg.add {conv, id, parent, role, text, model, usage, files, at}`, `msg.del {conv, id}`. A message's `parent` makes edits and retries branches of one tree; the conversation shows one path and offers the others (`‹ 2/3 ›`). An answer is written when it ends or is stopped, not as it streams.
    - The page: the list of conversations (search, pin, folders), the conversation (Markdown and code with the kit's parts; copy; retry; edit; stop), the composer (model picker with favourites and a default, attachments as images or text, ⌘↵ sends), Settings (the key, the default model, the system prompt for new conversations). Keys as mail's: ⌘K, j/k in the list, `c` new, `/` search, `?`.
    - Titles: the first user message's first six words; a model is not called for a title unless the person asks ("Name it").
    - Cost: from the usage OpenRouter returns, summed in the conversation's head.
14. Tests: `mote test` (the journal's ownership; another account refused); a stand-in for OpenRouter (a Node script on a local port that streams a fixed answer in OpenRouter's chunk format; the page's `connect` and base address taken from a development setting only while on localhost, as `id-origins.json` does); browser: set a key, send, see it stream, stop mid-stream keeps what came, retry makes a branch, a second context signed in to the same account sees the conversation, the key in no request to our servers. Unit `os-chat` on 4905, tunnel line, DNS, `ops/README.md`.

#### 24.5.8 Part C: code.os.software

15. **Protocol first** (PROTOCOL §9, with vectors; show the owner before writing code, since it is new):
    - *A daemon's keys:* an Ed25519 signing pair and an X25519 pair, made on the machine, kept in a file mode 0600 (`~/.os/daemon/keys`).
    - *Linking.* `os-daemon link` makes a pairing secret `s` (10 random bytes, shown as 16 base32 characters in fours) and posts `{id: trunc16(H("os/v1/daemon-pair" ‖ s)), sign_pk, x_pk, name, tag: HMAC-SHA-256(s, "os/v1/daemon-pair" ‖ sign_pk ‖ x_pk ‖ name)}` to the relay, which keeps it ten minutes. The person types the code into the signed-in page; the page fetches the record by id, checks the tag (so the relay cannot swap the keys), and signs a record of type `daemon` (§6.1's layout) with the account's `code` signing key: `{v: 1, account, daemon: trunc16(H(sign_pk)), sign: sign_pk, x: x_pk, name, at}`. The relay stores it and passes it to the daemon, which checks the chain before trusting it: the record under the `code` key, that key under the identity key in the account's handle, the handle under the operator key it was installed with. Unlinking is a `daemon-revoke` record.
    - *A connection.* Each side sends one hello: a fresh X25519 public key and a signature over `"os/v1/daemon-hello" ‖ role ‖ daemon id ‖ its fresh key ‖ the relay's connection nonce`, by the `code` key (browser) or the daemon's key. Both check the other's signature against the linked record. Keys: `HKDF(X25519(fresh, fresh), salt "os/v1", info "daemon-frames" ‖ both fresh keys in role order, 64)`, cut in two, one for each direction. Frames: AES-256-GCM, nonce a 96-bit counter from zero for each direction, AAD the daemon id; a frame out of order ends the connection. This is a signed ephemeral exchange, nothing more; it is written out here because it is new to this protocol, and it gets vectors like everything else.
16. **`daemon/`.** Copy from `~/codo`: `apps/server` (→ `daemon/server`), `packages/protocol` (→ `daemon/protocol`), `liaison` (→ `daemon/liaison`); leave its web app and its infrastructure behind. Rename `conmigo` → `os` in names a person sees: the worktree folder `<repo>/.os/wt/<id>`, branches `os/<slug>-<id>`, `~/.os/`. Take out: the master password and token (`auth.ts`), the YubiKey arming (`webauthn.ts`, `arm.ts`), per-request P-256 signatures, the listening HTTP server and the tunnel. Put in: `link` (above), and a connector that dials the relay, does the hello, and hands each opened frame to the router that the HTTP and WebSocket handlers were behind, so a frame is either `{t: "req", id, method, path, body}` → `{t: "res", id, status, body}` or one of the existing WebSocket messages (`packages/protocol/src/index.ts`) unchanged. **Keep untouched:** `llm/gateway.ts` and its redactor (every model call still goes through it), `optchat/`, `conversations/` (worktrees, Land, Push, terminal bridging), `agent/`, approvals, the cost ledger, `liaison`. The OpenRouter key: the daemon's own environment as today, or one frame `{t: "key"}` from the browser, kept in memory only. Its existing tests keep passing (`bun test`).
17. **`apps/code` back end, the relay.** Models: `Daemon {id key, account, record bytes, name, seen}`, `Pair {id key, body, until}`. Calls: `pairPut` (anyone, rate-limited, proof of work as sign-up's), `pairGet` and `daemonLink` (signed in), `daemons()` (live), and the two ends of a connection. A daemon is not a Mote page: read `~/mote/docs/back-end.md` for what a non-page client can hold open (a `server route` that streams events out, with frames posted in; or an inbound WebSocket if Mote has one by then) and use the simplest that streams both ways; the browser's end is the page's own live channel. The relay keeps no frame: it passes them, and counts bytes for a per-account limit. `mote test`: a frame for a daemon of another account is refused; a pair expires; a daemon whose record does not check is not listed.
18. **`apps/code` page.** Stage 1: link a daemon (the code box), the conversation list, one conversation (entries by kind, Markdown, tool cards, live output, the steering composer, Stop), the model select. Stage 2: "New project" (the daemon's folder picker), the diff with Land and Push, the terminal (Mote's `terminal` with `pty_*` frames), files (Mote's `editor`), approvals, the phone layout, push. The page holds no project state of its own: it shows what the daemon says.
19. Tests: `daemon` run from the repository against `mote dev`; a browser test that links it with the printed code, opens a conversation in a scratch git repository made by the test, runs `echo` through the agent with a stand-in model (the daemon's gateway pointed at the OpenRouter stand-in of step 14), sees the output, lands a one-line change and finds it on the base branch; a test that the relay's log and database hold no byte of the frames.

#### 24.5.8b Part D, first: messenger.os.software (begun 2 December, on the owner's word)

The protocol is PROTOCOL §7.6. Personal accounts; organizations later.

20. **Crypto.** `packages/crypto/messenger.mote`: `osConvJournalId(c, e)`, `osConvKeyMessage`, `osConvKeySeal(sender, recipient keys, …)` / `osConvKeyOpen` (kind `ck`, the signature checked against the sender's handle), `osMessageSig` / `osMessageCheck`. Vectors in `gen-osid-v1.mjs`'s companion (`osid-v1.json` `conversation`), from the protocol text.
21. **`apps/messenger` back end.** `packages/session/member.mote` (with the account's app keyring kept and given back: `myKeyring`), `relay.mote`, the journal store with `journalOwner` = the account's own `messenger` journal, or a conversation journal of a conversation it is a member of (`ConvJournal {jid key, conv}`, `ConvMember {key, conv, account}`). `convMake(conv, members, sealed keys, journals)` (signed in; the maker among the members; at most 32 members), `myInvites()` (live: the sealed keys for the account), `inviteTaken(conv)`, `handleOf(address)` (as mail's), `headsOf(journals)`.
22. **The page.** Sign-in by `appsignin.mote`; the keyring opened under `AK_messenger`; the own journal by `follow.mote`; each open conversation's epoch journal read and checked as §7.1 says (the package's single journal is the own list); invites opened, checked and written into the own journal as `conv.join`; messages signed and checked; handles fetched and checked once a session. Screens: the list (newest first, unread dot), "New conversation" (addresses), the conversation with the kit's chat parts, the composer (`PromptInput`), each person's key fingerprint to compare ("Not yet verified").
23. **Tests and deploy.** `mote test`: a non-member refused every conversation call; a sealed key only to its account; a forged message signature refused by the page's check. Browser: two accounts in two browsers; one starts a conversation by address and writes; the other sees it, answers; both see both, in order; a third account cannot read it. Unit `os-messenger` on 4908 (dev 4897), `os_messenger`, tunnel, DNS.

**Later:** new epochs (adding and removing people, weekly), attachments, typing and presence (`emit`), push ("New message"), calls (PLAN §10.3, `rtc.join(room, {verify})`).

#### 24.5.9 Part D, and the log

**Part D (not started by this section; each needs its own numbered list here before its code):**

- **Organizations** (SCOPE §8.3): a verified domain and its members (personal accounts that accepted an invitation); a member's address and shared inboxes as mailboxes the organization makes and hands over (`osSealTo` to the account's mail keys; to the recovery key where that is on); the mailbox list and "send as" in mail; roles; policies as conditions of a membership. From `parked/orgs/`: the domain proof, the DNS check, the domain chain, invitation signing.
- **Organization vaults** (SCOPE §9): shared vaults with a random `VK` handed to members, signed versions checked against an access list, groups, removal by moving the vault, the recovery key, an activity journal. Part A leaves the five hooks SCOPE §9 lists; check each is there before starting.
- `messenger.os.software`; vault shares to a person (the handle's `vault` keys exist); a vault export that opens outside the account; mail's leftovers (attachments over 256 KiB as objects of their own, labels, spam scoring, the classifier).

**Log.** (One paragraph a step, added as each is finished.)

*2 December, steps 1 to 8, in one pass (Mote as it was that morning; none of items 16 to 22 fixed yet, so every workaround stays).*

- **Step 1.** PROTOCOL.md rewritten as above: §1 to §4 `osid/v1`, §5 to §7 `os/v1`, §6 with the `mailbox` record, handle v2 and `send` naming the mailbox, §7.1 named journals, §7.2 the mailbox (id, keys, MBK, ring, members), and a new §8 for the vault (relabelled from RSPM; the client tag dropped, since it was no security; handle records and recipient shares dropped). `test/vectors/gen-osid-v1.mjs` writes `osid-v1.json`, written from the protocol text with no code of ours; `bip39-english.txt` is kept beside it and checked against its published SHA-256. RSPM's own `rspm.json` deleted; the primitives' vectors kept.
- **Step 2.** `packages/crypto/osid.mote` (identity), `vaultfmt.mote` (the vault's formats), `os.mote` cut to §5 to §7, `records.mote` with `osMailboxMake`, `osMailboxCheck`, handle v2 and `osHandleApp`, `journal.mote` with `osMailboxJournalId`, `osNamedJournalId`, `osMailboxJournalKey`; `rspm.mote` deleted; `leadingZeros` moved to `encoding.mote`; a test helper `handle_tests.mote` (`testHandle`) that signs a whole v2 handle. `mote test test/crypto/app.mote`: 8 tests, every vector the same as the generator's. **Differs:** `osidSlotMake` and `osidSlotOuterSeal` reveal their output (H460, item 18).
- **Step 3 (partly).** `packages/session/keep.mote` as specified, used by id, mail and vault. **Not done:** `signin.mote` and `appdevice.mote` (the hand-off and an app's own device record lifted into the package): mail's and the vault's are two copies of the same code for now. Lift them when chat needs them (step 13), and make mail and vault use them then.
- **Steps 4 and 5.** As specified, and: organizations parked in `parked/orgs/` (with their test as `tests-org.mote.txt`); `Account.org`/`role` and the five organization models dropped (`mote migrate --drop`); sign-up makes the personal mailbox and the four keyed apps; `slotsAll`, `credChange` with one touch, `passkeyRename`, cap 5; the page keeps its session (Lock on the account page); the phrase is the only form; the kit's QR is `OSID1 address words`. Found and fixed on the way: a grant request that arrives when the identity page is already unlocked from a kept session was never answered (`takeGrant` now answers at once). `apps/id/origins.json` lists vault, chat, code and messenger. `mote test apps/id/app.mote`: 9 tests. `test/id/flows.mjs` 23 checks, `test/id/account.mjs` 18 (`phrase.mjs` folded in). **Not checked in a browser:** that each of several passkeys signs in after a one-touch password change: Chrome's virtual authenticators answer only from the one added last, and stop answering reliably once one is removed. `apps/id/tests.mote` checks it on the back end (three passkeys, one touched, each opens `MK`, none with the old password).
- **Steps 6 and 7.** `apps/store` (page-less, `osid-pow`, no tag, no handles; 4 tests), `packages/vault` (`vault.mote` with `vaultMove`, `share.mote`), and the vault app rewritten: a small back end (`signInWith`, `myPasskeys`, `whoAmI`), the hand-off, its own device record, a kept session, the strict 15-minute lock as a setting, one door ("Sign in with OS", or one touch). The store is reached cross-origin without credentials (`connect=` names `https://store.os.software` and the development port). `test/vault/flows.mjs` 17 checks. **Not tested:** `vaultMove` (nothing calls it; it needs a store, so its test belongs with the first caller); the rollback warning (the old test rolled the server's SQLite back by hand; to bring back with the store's own data folder).
- **Step 8.** Mail keyed by mailbox throughout (back end: `Mailbox`, `MailboxMember`, `memberOf`, every call; carrier: `MailboxKeys` and `Arrival` with the mailbox; page: the keyring v2's ring, `mMailbox`, `mMbk`, `aSign`), sends signed by the mailbox's key and checked against its record, Lock in mail. Found and fixed: `writeOps` gave up when a sync was already running (it returned early and wrote at a stale number); it now waits for it. `mote test apps/mail/app.mote` 6, `apps/carrier` 2, `test/carrier` 7. Browser: sync 11, read 15, write 12, search 12, keys 27, threads 11, rules 13, offline 6 (push skipped as before).
- **Also:** the landing page's copy (the phrase, five passkeys, the vault).

*2 December, later: Mote at 8e9f3a5 (items 12, 14 to 18 and 20 to 22 fixed).*

- **Workarounds taken out.** The SEAM copies of a device record (item 16: `db` is now the app's root's; the compiler had to be rebuilt by force to take the new runtime in), the handoff test's item 17 shim. `mote test`: id 9, mail 6, carrier 2, store 4, vault 7, `test/crypto` 8, `test/carrier` 7, `test/rules` 8. Found and fixed: the identity page, holding a kept session whose server session was gone (in development every localhost port shares the cookie), refused a grant and left the app waiting; it now drops the kept keys, asks for a passkey (`idStale`), and answers the grant after.
- **Step 9.** Every browser suite on the new compiler: id flows 24, account 18; mail sync 11, read 16, write 12, search 12, keys 27, threads 11, rules 13, offline 6 (push skipped); vault 16. Every page built and parsed. The search for old names finds only history notes and the right `os/v1` labels. RSPM's interop tests (`test/vault/interop.mjs`, `reference-client.mjs`, `shares.mjs`, `app.mote`) deleted: the fork is not RSPM's format any more. Its HTTP cases became `test/store/http.mjs` against `apps/store` (52 checks: made once, twelve PUTs at once, HEAD, not-ciphertext, the work bound to method, path and body, expiry, no handle paths, CORS without credentials); it passes in development and against store.os.software.
- **Step 10.** Every app on PlanetScale, from empty databases (`os_id`, `os_mail`, `os_carrier`, `os_vault`, `os_store`); the SQLite folders moved aside as `data.sqlite-20261202-021850`. Six fresh builds deployed. Production smoke (sign up with the phrase, mail, rules, the vault) and `test/vault/flows.mjs` with production origins pass. Found: on an empty database a back end listens before its tables exist, and one request in that gap failed (MOTE_PROMPT item 23); harmless after the first seconds.
- **Mote item 14 taken.** `apps/id/webauthn.mote` keeps only this app's settings (`ID_RP_ID`, `ID_ORIGINS`), the challenge lookup and the log of a refusal's cause; the checks are `passkeyCheckCreate`/`passkeyCheckGet` (now also checking that the passkey that answered is the one looked up). `osidLoginMessageOf` takes the client data's hash, which is what the checks give back (same bytes; vectors unchanged). Identity tests 9, crypto 8, browser flows, account, handoff 11, vault and mail sign-in pass; deployed, production smoke passes.
- **`test/store/http.mjs`** added to the browser-tests row: `node test/store/http.mjs [base] [bits] [origin]`.
- **Step 11, proved in Chrome.** OpenRouter's API read from its own pages on 1 December (the shapes are in `test/chat/openrouter-standin.mjs`'s header and code): usage now comes on every answer, on the last chunk before `data: [DONE]` (`usage: {include: true}` is gone); `max_completion_tokens` over `max_tokens`; the title header is `X-OpenRouter-Title` (`X-Title` still taken); a mid-stream error is a chunk with `error` and `finish_reason: "error"` under status 200; aborting the request stops billing only for some providers. Its CORS, checked by hand: `Access-Control-Allow-Origin: *`, and every header we send allowed. `test/chat/probe/app.mote` (a page under `policy=strict`, `connect="https://openrouter.ai …"`) with `test/chat/probe.mjs`: 14 checks, the answer shown as it streams, Stop lets go of the request (the stand-in sees it go after 11 of 400 chunks), the real model list (469) and a real 401 from openrouter.ai, another origin refused. **Not yet:** a real streamed answer (no OpenRouter key on this machine: the owner types one into the probe, base `https://openrouter.ai/api/v1`), and the owner's phone.
- **Step 12.** `packages/journal`: `store.mote` (the back end's `Entry`, `head`, `entries`, `append`, with `wants fn journalOwner`) and `follow.mote` (the page's `folded` state, mark, last entry, `journalBegin`/`journalSync`/`journalTryWrite`/`journalWrite`/`journalEnd`, the sealed cache, `journalDeviceId`; `wants fn journalFold`, `journalEmpty`, `journalOn`, `journalSealKey`). **Differs:** the package does not watch `journalHead` itself; the app does, and syncs in an action of its own that does what follows a sync (mail: the cache, the open thread, the index, arrivals). Mote rightly refuses a watch whose work may write the journal (H100): opening a thread marks it read. Mail is its first user (`box` is now `folded`; the cache is version 2, so a device reads its journal once again). Mail's `mote test` 6 and every browser suite pass; deployed.
- **Step 3, finished for the vault and chat.** `packages/session/member.mote` (the back end: `Member`, `signInWith`, `me`, `myPasskeys`, `whoAmI`, with `wants fn memberApp`) and `appsignin.mote` (the page: the hand-off, the device record, one touch, the kept session; the app opens on `appArrived`). The vault uses both; `test/vault/flows.mjs` 16 (its `body()` now reads again during a navigation, which made it throw now and then). **Not mail:** mail's record also seals its keyring, and its sign-in opens mailboxes and has an offline path; it keeps its own copy.
- **Steps 13 and 14.** `apps/chat`: `back.mote` (member sign-in, the account's one journal `osNamedJournalId("chat", account, "chat")`, `SyncedKey`), `session.mote` (AK_chat, the journal, the OpenRouter key sealed on the device under `osUnder(AK_chat, "device-secret", device)` and, if asked, for other devices under `osUnder(AK_chat, "secret", account)`), `fold.mote` (the ops above plus `msg.more` for a long answer and `prefs.set` for the defaults and favourites), `talk.mote` (streaming, Stop, retry and edit as branches, models, cost), `screens.mote` (the door, the list and conversation with Markdown, the composer, Settings; keys c, /, j, k, ⌘↵, Esc, ?). Found and fixed in `packages/journal`: a sync asked for while another ran returned at once, so an answer could be asked before its question was folded in; `journalSync` now waits for the running one. `mote test apps/chat/app.mote` 2; `test/chat/flows.mjs` 18 (stream, Stop lets go of the request, a branch, reload, the key in none of 92 requests to our servers, a new device has the conversation and the synced key). Mail's suites again after the change: all pass. **Deployed:** `os-chat` on 4905 with `os_chat` on PlanetScale, the tunnel route and DNS; production smoke opens it. **Not yet:** attachments (images, files), "Name it", folders; a real OpenRouter answer (the owner's key); the phone.
- **From the owner's first use (2 December).** (1) Sign-up's proof of work is stamped with the server's minute (`signupPowAsk`), and its refusal is shown in the server's words. (2) A security key's first touch names its transports. (3) A trusted device's record grows: a passkey added on the device gets a layer of it, a full sign-in on it adds the passkey touched (its key recovered from the escrow under `kek`), and "Unlock with passkey" offers every passkey of the account and says so in words when one is new to the device (`test/id/devicekeys.mjs`, 7). (4) An installed app's sign-in (PROTOCOL §4.4 step 5, new): the answer names its state (`take1.{state}.…`; vectors regenerated); a window of the app's origin that holds no key for an answer posts it, still sealed, to the app's back end (`packages/session/relay.mote`), and the app's window, still open, takes it or a session kept in shared storage; the state is 16 random bytes. `test/vault/relay.mjs` (5) passes in development and against production. (5) `test/id/flows.mjs` swaps two words the phrase's 4-bit checksum can catch (one swap in sixteen cannot be caught by any check).
- **Later the same night.** Every value-drawn icon had become a dashed box (Mote dropped the uncalled `glyphs()` fns that named them: MOTE_PROMPT item 25; each app now keeps them with `state glyphsNamed`). Safari's push was refused although allowed (Mote's `notify.enable` asked twice: item 24, patched in Mote's runtime, uncommitted). Chat's screens moved onto the kit's chat parts (`Chat`, `Message`, `Bubble`, `MessageResponse`, `PromptInput`, `ModelSelector`); `test/chat/flows.mjs` 18. Mail's "Unlock with a passkey here" fits its column.
- **Steps 20 to 23 (the messenger).** PROTOCOL §7.6 and `packages/crypto/messenger.mote` (the epoch's journal, the key sealed as kind `ck` and signed, each message signed), with vectors from the generator (`conversation`) and a round trip that refuses a changed key, signer, member list or recipient (`test/crypto` 9). `member.mote` keeps the account's app keyring (`myKeyring`). `apps/messenger`: back end (`Conversation`, `ConvPerson`, `ConvJournal`, `SealedKey`; `convMake`, `myInvites`, `inviteTaken`, `sealedKeyOf`, `membersOf`, `headsOf`, `handleOf`; `mote test` 1, every outsider refused), page (keys from the keyring, the own list by `follow.mote`, invites opened and their signatures checked, each conversation's journal read and every message's signature checked against the sender's handle, unread dots, fingerprints to compare). `test/messenger/flows.mjs` 13 (two people in two browsers): passes in development and against production. Deployed: `os-messenger` on 4908, `os_messenger`, tunnel, DNS. **Not yet:** new epochs (adding people later, weekly keys), attachments, typing, push, calls; the double `passkeyAddBegin` call per press on the account page.


## 25. Glossary

| Word | Means here |
|---|---|
| Account Key (`K`) | 16 random bytes made at sign-up, shown once, printed on the Emergency Kit. Not the password. |
| Master key (`MK`) | 32 random bytes per account from which every app key is derived. Only the identity app ever holds it. |
| Slot | One passkey's wrapped copy of `MK`. An account has one or two. |
| Wrap | To encrypt a key with another key. |
| Seal | To encrypt something so that only one recipient's private key opens it (§3.6). "Sealed mail" was sealed by the sender's browser; mail "sealed at arrival" was sealed by the server after it came in clear. |
| Outside mail | Mail from or to an address that is not on OS or a federated deployment. It crosses the internet unencrypted by us. |
| Envelope | The small encrypted summary of a message that a list view needs. Not the SMTP envelope. |
| Journal | An append-only, hash-chained list of encrypted entries holding one mailbox's or conversation's changeable state. |
| Checkpoint | A snapshot of a journal's folded state, so a new device need not replay everything. |
| Device record | What a browser keeps so that a passkey touch alone can unlock it. Always passkey-wrapped. |
| Trusted device | A device whose record also holds the keys made from the password, so the password is not asked for again there. |
| Hand-off | How an app gets its key from the identity app, through a URL fragment (§4.4). |
| Handle record | The public, signed record of an address's keys. |
| Identity key | An account's long-lived signing key. |
| App key (`AK_app`) | The key one app holds, derived from `MK`. |
| Carrier | Whatever moves outside mail in and out: Cloudflare at first, our own exchanger later. |
| Exchanger | Our own SMTP server (`apps/mx`), from phase 6. |
| Label | One of the classifier's dozen soft judgments about a message. Not a user's label; those are "labels" in the interface and `label.*` ops in the journal. In code, the classifier's are always called `scores`. |
| Rule | A JSON document of tests and actions, compiled once from a sentence. |
| The vault | The RSPM password manager. Unrelated to the account in keys, storage and sign-in. |

## 26. Invariants: things that must never happen

Each is a rule with no exceptions. Each should have a test. If a task seems to require breaking one, stop and ask.

**Keys and secrets**

1. A password, an Account Key, a PRF output, `MK`, an app key or any private key never leaves the browser, in any form, except sealed or wrapped as §3 describes.
2. None of those is ever written to `persist`, `store`, a log, a failure message or a URL, except a hand-off fragment.
3. `MK` exists only in the identity app. No other origin ever receives it.
4. A device record is never written without at least one passkey wrap.
5. An account never has more than two passkeys, and a passkey without PRF is never registered.
6. Nonces are never reused: every encryption draws 12 fresh random bytes.

**What the server may do**

7. The server never stores outside mail unsealed, on disk or in a database, and never logs any of its content or addresses.
8. The server never stores a rule, a folder name, a label name, a search query or a contact.
9. No mail content is sent to any outside service except: the carrier, which already has it; and one message's sender, subject and attachment names to the rule compiler when the person presses the button that says so.
10. `loginBegin` gives an unknown id an answer indistinguishable from a known one.
11. Every sign-in failure shows the same sentence.

12a. No outside message is sent beyond its account's tier, its organization's cap or the domain's daily ceiling, and no account in tier 0 or suspended sends outside mail other than the allowed replies. The limits are enforced on the server, never only in the page.

**Integrity**

12. A ciphertext is never accepted unless its AAD matches the kind and id it was fetched as.
13. A journal entry is never accepted unless `prev` matches the entry before it, and never written if the journal is shorter than this device has seen.
14. A signed record is verified against its stored bytes before any field of it is used.
15. A key from a handle record is never used unless its chain to an organization key, and that key's fingerprint in DNS, have been checked on this device, or the person has been told it is unverified.
16. A rule action never runs on a message whose sender check failed, and a rule can never delete, forward, send or mark as not-spam.

**Origins and content**

17. No message's HTML is ever inserted into an app's own page. It is shown only through `htmlframe`.
18. Nothing fetched because of a message (an image, a link preview) goes straight from the device to the sender's server.
19. No app sets a cookie with a `Domain`, and no route trusts a cookie without checking `Origin`.
20. The vault and the account share no key, no storage, no cookie and no request.

**The project**

21. No JavaScript is written by hand, except the Cloudflare Worker in `deploy/worker/`.
22. No domain name, bucket, model name or provider is a constant in code; each is a setting.
23. Nothing is published or pushed until told.
