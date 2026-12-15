# osid/v1 and os/v1: the OS protocol

Status: draft, revised 2 December 2026 (PLAN.md §24.5). Sections 1 to 8: the identity, keys, objects, records, journals, mail and the vault.

This document is the authority. `packages/crypto/osid.mote` implements §2 to §4, `packages/crypto/os.mote` and `records.mote` §5 to §7, `packages/crypto/vaultfmt.mote` §8. `test/vectors/osid-v1.json` holds known answers for every construction here, written by `test/vectors/gen-osid-v1.mjs`, which shares no code with the implementation. Where the code and this document disagree, this document is right and the code has a bug.

**History.** Until 2 December the vault implemented RSPM v1 exactly and had credentials of its own. It is now part of this protocol (§8): forked from RSPM, relabelled, and opened by the account's master key. Nothing here is compatible with RSPM any more.

## 1. Conventions

### 1.1 Notation

| Notation | Meaning |
|---|---|
| `a ‖ b` | Byte strings end to end. |
| `"text"` | The ASCII bytes of the text, with no terminator. |
| `0x00` | One byte. |
| `H(x)` | SHA-256. |
| `HMAC(k, x)` | HMAC-SHA-256. |
| `HKDF(ikm, salt, info, L)` | HKDF-SHA-256 (RFC 5869), `L` bytes. |
| `AES-256-GCM(k, nonce, p, aad)` | The ciphertext followed by the 16-byte tag. Nonces are 12 random bytes, new for every encryption. |
| `trunc16(x)`, `trunc20(x)` | The first 16 or 20 bytes. |
| `u16be(n)`, `u32be(n)`, `u64be(n)` | Big-endian unsigned integers of 2, 4 and 8 bytes. |
| `b32(x)` | RFC 4648 base32, lower case, no padding. |
| `b64u(x)` | RFC 4648 base64url, no padding. |
| `hex(x)` | Lower-case hexadecimal. |

### 1.2 Versions

Two families of labels:

- **`osid/v1`**: the identity. Credentials, the phrase, slots, signing in, app keys from the master key, device records, staying unlocked, the hand-off, and the vault (§2 to §4, §8).
- **`os/v1`**: the apps' formats. Objects, sealing, signed records, journals, mail, push previews (§5 to §7), and every key derived *from* an app key (`journal/`, `cache/`, `notify/`).

While no real account exists (the owner says when one does), constructions are edited in place and the vectors regenerated. After that, a change to a construction is a new version with new labels, and the vectors file is frozen. An account records its version in `scheme`: `osid/v1`.

### 1.3 Ids

Account, mailbox, object, device, journal, conversation and rule ids are 16 random bytes, written as 26 characters of `b32`. Times are whole milliseconds since 1970.

## 2. Credentials and keys

### 2.1 What the person holds

| Secret | Form |
|---|---|
| Sign-in name `U` | The account's address, for example `ada@os.email`. Public. |
| Password `P` | Chosen by the person. Never stored, never sent. |
| Phrase `K` | 16 bytes, made by the page at sign-up (or typed by the person: twelve words they made themselves). Shown as twelve words. |
| Passkeys | One to five. Each must return the WebAuthn PRF extension's output. |

`U` is trimmed, normalized to NFKC and lower-cased; `P` is normalized to NFC. Both are then UTF-8.

### 2.2 The phrase

`K`'s only text form is twelve words: BIP39's encoding of 128 bits of entropy with its English word list (2048 words; SHA-256 of the list as published, `2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda`):

```
bits  = the 128 bits of K, then the first 4 bits of H(K)          132 bits
words = for i in 0 .. 11: list[ the 11 bits of `bits` from 11·i, as a number ]
shown = the twelve words joined by single spaces
```

A reader lower-cases, splits on any white space, and wants exactly twelve words, each on the list, whose last four bits match the check. It refuses otherwise, saying which: the count, the first word not on the list, or "the check doesn't hold". BIP39's seed derivation (PBKDF2) is not used: the words are only a way of writing `K`. There is no other text form.

### 2.3 Derivation

```
salt      = trunc16(H("osid/v1/salt" ‖ U))
pw_key    = Argon2id(P, salt, memory 65536 KiB, time 3, parallelism 1, 32 bytes)
ikm       = pw_key ‖ K
loc_key   = HKDF(ikm, "osid/v1", "loc", 32)
auth_seed = HKDF(ikm, "osid/v1", "auth", 32)
kek       = HKDF(ikm, "osid/v1", "kek", 32)
(auth_sk, auth_pk) = Ed25519 key pair whose seed is auth_seed
login_id  = b32(trunc16(H("osid/v1/login" ‖ HMAC(loc_key, "account"))))      26 characters
```

The address is public, so the salt adds no secrecy. The 128 bits of `K` carry that weight: a guess at the password cannot be tested without `K`, and `MK` (below) cannot be opened without a registered passkey as well.

### 2.4 The master key and its slots

Each account has a master key `MK`, 32 random bytes, made at sign-up. A password change does not change it. Each registered passkey `i` has a slot of two layers:

```
prf_i    = the passkey's PRF output for prf_salt_i        prf_salt_i: 32 random bytes, kept by the server
cred_i   = the passkey's credential id, as bytes
k_in_i   = HKDF(prf_i, "osid/v1", "slot-inner", 32)
k_out    = HKDF(kek,   "osid/v1", "slot-outer", 32)
inner_i  = n_in ‖ AES-256-GCM(k_in_i, n_in, MK, "osid/v1/slot-inner" ‖ account_id(16) ‖ cred_i)          60 bytes
slot_i   = { nonce: n_out,
             ct: AES-256-GCM(k_out, n_out, inner_i, "osid/v1/slot-outer" ‖ account_id(16) ‖ cred_i) }   ct: 76 bytes
```

`n_in` and `n_out` are 12 random bytes, new every time their layer is made. To open: the outer layer with `k_out`, then the inner layer with `k_in_i`; if either fails, nothing is opened and the caller is not told which.

Opening `MK` needs all of: the password and `K` (for `kek`), and a touch of a registered passkey (for `prf_i`). The server stores per passkey its credential id, public key, algorithm, signature counter, AAGUID, backup flag, a name, `prf_salt_i` and `slot_i`; per account `login_id` and `auth_pk`. None of it allows an offline guess without `K`.

**Why two layers.** A password change gives a new `kek`. It opens the outer layer of every slot with the old `k_out` and seals each `inner_i`, unchanged, under the new `k_out` with a new `n_out` (§6.5). No passkey's PRF output is needed for that, so a password change needs one passkey present (to prove who asks), not all of them: with up to five, some are in a drawer.

## 3. Signing in

### 3.1 The exchange

1. The page derives the keys of §2.3, or opens them from its device record (§4.3) or a kept session (§4.2).
2. `loginBegin(login_id)`. The server answers with a challenge `c` (32 random bytes, good for 300 seconds, used once), and the credential ids and PRF salts of the account's passkeys.
3. The page makes one WebAuthn assertion: user verification required, challenge `c`, the PRF extension evaluated per credential. In each ceremony the `first` PRF salt is always the server's `prf_salt_i`, and the `second` is always the device record's salt (§4.3) when there is one.
4. The page signs, with `auth_sk`:

   ```
   "osid/v1/login" ‖ c ‖ H(authenticator_data ‖ H(client_data_json))
   ```

5. `loginFinish(login_id, assertion, signature)`. The server checks the assertion (origin, relying party id hash, user verification, counter, signature) and the Ed25519 signature under `auth_pk`, signs the session in, and returns the account id and the slot of the passkey that answered. The page opens `MK` from it.

`loginFinish` fails in one way for every cause (unknown id, bad assertion, bad signature, expired or reused challenge): the kind `signin`, and the words "Couldn't sign in. Check your password and phrase." The server's log may say which cause; the caller may not learn it.

### 3.2 Unknown sign-in names

`loginBegin` never fails for an unknown `login_id`. Otherwise it would tell someone who holds a stolen `K` whether a password guess was right, without any passkey. It answers with credentials made up from a deployment secret `FAKE_SECRET` (32 random bytes, kept only in the server's environment):

```
f = HKDF(FAKE_SECRET, "osid/v1", "fake/" ‖ login_id, 194)          login_id as its 26 ASCII characters
count = 1 if (f[192] & 1) == 0, else 2
for i in 0 .. count − 1:
  length_i = [16, 20, 32, 64][(f[193] >> 2i) & 3]
  id_i     = the first length_i bytes of f[96i .. 96i + 64]
  salt_i   = f[96i + 64 .. 96i + 96]
```

The answer is the same each time for the same id, and a real challenge is issued with it.

### 3.3 Signing in to an app

Each app has the account's own signing key for it (§4.1). After its first sign-in on a device (§4.4), an app signs its own back end's 32-byte challenge:

```
"osid/v1/app-login" ‖ app ‖ 0x00 ‖ c
```

The back end checks the signature against that app's `sign` key in the account's handle (§6.1).

### 3.4 Actions a cookie cannot do

A session cookie lets its holder fetch ciphertext and nothing more. Actions with effects beyond that (sending mail, changing keys, changing rules the server runs) carry a signature from one of the account's or a mailbox's keys, as a signed record of §6.

## 4. Keys under the master key

### 4.1 App keys

```
AK_app = HKDF(MK, "osid/v1", "app/" ‖ app, 32)       app is one of: id mail vault chat code messenger docs photos
```

| Key | Made as | Used for |
|---|---|---|
| Identity signing key | Ed25519, random, kept in the `id` keyring | Signing the account's `appkeys` records and its personal `mailbox` record. |
| The account's keys for an app | X25519 and ML-KEM-768 (receiving) and Ed25519 (signing), random, for each of `mail`, `messenger`, `vault`, `code` | Signing in to that app (§3.3); what things meant for the account in that app are sealed to (a mailbox's keys; later a shared vault's key). Certified by the identity key as `appkeys` records. **Not** what mail is sealed to: that is a mailbox's keys (§7.2). |
| Journal key | `HKDF(AK_app, "os/v1", "journal/" ‖ journal_id(16), 32)` for an app's own journals; for a mailbox, from its `MBK` (§7.2) | One journal's entries. |
| Cache key | `HKDF(AK_app, "os/v1", "cache/" ‖ device_id(16), 32)` | One device's local cache and search index. |
| Notification key | `HKDF(AK_app, "os/v1", "notify/" ‖ device_id(16), 32)` | Push notification payloads for one device. |
| Item key | 32 random bytes | One message, attachment or file. |

The identity key is kept in the `id` keyring, an object of kind `kr` (§5) under `AK_id`: `{v: 1, identity}`. Each app's private keys are kept in that app's keyring under its `AK_app`: `{v: 1, x, kem, sign}` (base64url of the X25519 private key, the ML-KEM seed, the Ed25519 seed), except mail's, which also holds the account's mailboxes (§7.2). A flaw in one app exposes that app's keys and not `MK` or another app's. `chat` (AI chat) has no keys of its own beyond `AK_chat`.

### 4.2 Keys held by a page, and staying unlocked

Keys held for a session are in the page's memory. So that a reload does not ask for a passkey, a page may keep them sealed on the device:

```
h      = a WebCrypto AES-GCM key made from 32 random bytes, not extractable; the bytes are let go at once
record = { handle: h, nonce: 12 random bytes,
           ct: AES-256-GCM(h, nonce, secrets, "osid/v1/kept/" ‖ app ‖ 0x00 ‖ account(26 ASCII characters)),
           account, last, limit }
```

kept in IndexedDB under `kept:` ‖ app. `secrets` is the app's own (UTF-8 JSON of base64url fields). `last` is when the keys were last used (written at most once a minute); `limit` is how long they may stand unused, in milliseconds (0: until signed out). On load, a record past its limit is deleted, handle and all, and so is one that does not open. Signing out and "Lock" delete it. A device's limit is its own setting (`kept-limit` in IndexedDB): 12 hours unless the person chose until signed out, 30 days, 1 hour, or never (no record is written). An account whose handle says `noDevices` keeps none.

**What it costs.** Someone using the unlocked browser profile within the limit needs no passkey. The key's bytes cannot be copied out of the browser, so a copy of the profile's files is no help.

Nothing else of a secret is written to `localStorage`, a persisted state, a log, a failure message or an address, except the hand-off fragment of §4.4, which the receiving page removes before anything else runs.

### 4.3 Device records

A trusted device keeps a record that lets one passkey touch stand in for the password and `K`:

```
lock(secret, info, label, data) = { nonce: 12 random bytes,
                                    ct: AES-256-GCM(HKDF(secret, "osid/v1", info, 32), nonce, data,
                                                    aad = "osid/v1/" ‖ label ‖ hex(dev_salt)) }
```

| Layer | Call |
|---|---|
| The device key, per passkey | `lock(prf_second, "device-wrap", "device-key", DK)` |
| The escrow | `lock(kek, "device-escrow", "device-escrow", DK)` |
| The secrets | `lock(DK, "device-secrets", "device-secrets", K ‖ loc_key ‖ auth_seed ‖ kek)`, 112 bytes |

- `DK` is 32 random bytes. `dev_salt` is 32 random bytes, one per record, and `prf_second` is a passkey's PRF output for it.
- The password itself is never kept, only keys derived from it.
- The escrow lets another passkey join the record while the account is unlocked. It is under `kek`, so a password change voids it along with everything else.
- The record is kept in IndexedDB under the key `device`, at the app's root, as JSON: `{prfSalt, passkeys: [{id, kind, created, lock}], dk, sealed, quick}` plus `"scheme": "osid/v1"`, `"device"` (b32), `"devSalt"` (b64u), `"account"` (b32) and `"address"`.
- An app other than the identity app may keep a record of its own of the same shape, sealing that app's secrets (for mail: `AK_mail` and its keyring's contents) in place of `K ‖ loc_key ‖ auth_seed ‖ kek`, with its escrow under `AK_app`. It is what lets the app open with one touch when the identity app cannot be reached.
- Untrusting a device deletes its record. An account whose handle says `noDevices` keeps none.

### 4.4 How an app gets its key

An app never sees `MK`. The identity app (`id.os.software`) hands it `AK_app` through the address fragment, which never reaches a server.

1. The app makes a one-time X25519 pair `(a_sk, a_pk)` and a `state` of 1 to 64 characters of `a-z 0-9 _ -`, and sends the person to:

   ```
   https://id.os.software/#grant1.{app}.{b32(a_pk)}.{state}
   ```

2. The identity app, once unlocked, finds the app's origin in a list compiled into its build (for example `mail` → `https://mail.os.software`). An app not in the list is refused, and so is `id`. It asks its back end for a sign-in token for that app: 32 bytes, stored hashed, good for 120 seconds, used once.
3. It makes a one-time X25519 pair `(e_sk, e_pk)` and answers:

   ```
   grant_key = HKDF(X25519(e_sk, a_pk), "osid/v1", "grant/" ‖ app ‖ 0x00 ‖ a_pk ‖ e_pk, 32)
   aad       = "osid/v1/grant" ‖ origin ‖ 0x00 ‖ state                 origin as "https://mail.os.software"
   ct        = AES-256-GCM(grant_key, nonce, AK_app(32) ‖ token(32), aad)
   go to       {origin}/#take1.{state}.{b64u(e_pk ‖ nonce ‖ ct)}
   ```

   The state is named in the clear (it is the app's own random value, sent in the clear in step 1) so that a window of the app's origin that does not hold `a_sk` can tell which waiting window the answer is for (step 5).

4. The app takes the fragment out of the address and history before anything else runs, opens it with `a_sk`, redeems the token with its own back end (which checks it with the identity back end), and keeps its keys as §4.2 and §4.3 say.
5. **An installed app.** An installed app's window may send the person to the identity app in another window, often the system's browser, which shares nothing with it, and the answer then arrives in that window. A window of the app's origin that gets an answer it holds no `a_sk` for posts it, still sealed, to the app's back end under its state; the window that asked (still open, holding `a_sk`) takes it from there, once. The back end keeps it two minutes at most and cannot open it. An app that relays this way makes its `state` 16 random bytes (`b32`, 26 characters), so that it cannot be guessed.

The return address comes only from the compiled list, so the grant cannot be redirected. A grant opens only for the app, origin and state it was made for. Apps that may ask: `mail vault chat code messenger docs photos`.

## 5. Stored objects

### 5.1 Kinds

`env` (a message's envelope), `msg` (a raw message), `att` (an attachment stored apart), `j` (a journal entry), `ckpt` (a checkpoint), `kr` (a keyring), `slot`, `file`, `push`, `ck` (a conversation key, §7.6).

### 5.2 Padding

```
padded = u32be(len) ‖ plaintext ‖ zeros
```

The total is the smallest of 256, 512, 1024, … 65536 that holds `len + 4` bytes, or past 65536, the next multiple of 65536. A reader checks that `len` fits and that every padding byte is zero, and refuses the object otherwise.

### 5.3 Layouts

**Small object** (at most 65536 bytes padded):

```
offset  size   field
0       1      0x01
1       12     nonce
13      n+16   AES-256-GCM(key, nonce, padded, aad)
aad = "os/v1/" ‖ kind ‖ 0x00 ‖ id(16)
```

**Large object:**

```
offset  size   field
0       1      0x02
1       1      flags: bit 0 set means a sealed header follows
2       1120   only if bit 0: eph_pk(32) ‖ ct_k(1088)
…              segments: nonce(12) ‖ AES-256-GCM of 65536 bytes of the padded plaintext (65552 bytes)
aad of segment i = "os/v1/" ‖ kind ‖ 0x00 ‖ id(16) ‖ u32be(i) ‖ last         last: 0x01 for the final segment, else 0x00
```

The padded plaintext is a whole number of 65536-byte segments, except an object padded to less than 65536, which has one shorter segment. Because the kind, id, index and final flag are in every segment's AAD, a server cannot swap objects, reorder segments or cut an object short unnoticed. A large object can be read by range: segment `i` starts at `start + i × 65564`, where `start` is 2, or 1122 with a sealed header.

Every object has its own key, so nonce reuse across objects is not a concern.

### 5.4 Sealing to a public key

Inbound mail, a first message, a mailbox handed to a member, and a share are sealed to the recipient's receiving keys: an X25519 public key `x_pk` and an ML-KEM-768 encapsulation key `ek`:

```
(eph_sk, eph_pk) = a one-time X25519 pair;   ss_x = X25519(eph_sk, x_pk)
(ct_k, ss_k)     = ML-KEM-768.Encaps(ek)
s                = HKDF(ss_x ‖ ss_k, "os/v1/hybrid", eph_pk ‖ H(ct_k) ‖ x_pk ‖ H(ek), 32)
object_key       = HKDF(s, "os/v1", kind, 32)
```

The object is a large object with the sealed header `eph_pk ‖ ct_k`, under `object_key`. A small one is a large object of one segment. Opening it needs both private keys: breaking it needs X25519 and ML-KEM both broken.

### 5.5 Journal entries

Mutable state (read state, labels, folders, drafts, contacts, rules, settings) is kept in journals: append-only sequences of entries, each an object of kind `j` under the journal's key.

```
id of entry n = trunc16(H("os/v1/entry" ‖ journal_id(16) ‖ u64be(n)))
plaintext     = { "v": 1, "n": n, "prev": b64u(H(the stored bytes of entry n − 1)), "at": time,
                  "device": b32(device_id), "ops": [ … ] }
```

- Entry 1 has `"prev": ""`.
- Entry `n` is made once: the store refuses a second write of `(journal_id, n)`. A writer that loses fetches, merges and tries `n + 1`.
- Each device remembers the highest `n` it has checked and that entry's hash. A journal that comes back shorter, or whose chain does not hold, is a rollback: the page says so and refuses to write.
- Two entries with the same `at` are ordered by `device`, compared as text. Ops are per item, the last writer wins, with tombstones; replaying an op twice changes nothing.

The ops themselves, checkpoints and sync are defined with mail, in section 7.

### 5.6 Encrypted JSON

All is UTF-8 JSON. A reader that rewrites a record keeps fields it does not know.

## 6. Records and mailboxes

### 6.1 Signed records

A signed record is kept as two things, both exactly as made: `body`, the UTF-8 JSON bytes that were signed, and `sig`, 64 bytes:

```
sig = Ed25519(signing key, "os/v1/sig/" ‖ type ‖ 0x00 ‖ body)
```

**Never re-serialize a body** to check or forward it: verify the stored bytes, then parse them. Because the type is signed, a record of one type cannot be passed off as another. Where a record carries another whole, it is `{ "body": b64u(the body's bytes), "sig": b64u(64) }`.

| Type | Body | Signed by |
|---|---|---|
| `handle` | `{ "v":2, "addr", "account", "identity": b64u(32), "apps": { "mail", "messenger", "vault", "code": each that app's `appkeys` record, whole }, "mailbox": the personal `mailbox` record, whole, "noDevices": false, "at" }` | the operator's key (the `os.email` domain's) |
| `appkeys` | `{ "v":1, "account", "app", "x": b64u(32), "ek": b64u(1184), "sign": b64u(32), "at" }` | the account's identity key |
| `mailbox` | `{ "v":1, "id": b32(16), "addr", "kind": "personal" or "shared", "x": b64u(32), "ek": b64u(1184), "sign": b64u(32), "at" }` | for a personal mailbox, the owner's identity key; for an organization's (not built), the organization's key |
| `domain` | `{ "v":1, "domain", "n", "keys": [ b64u(32) ], "srv": "os.software", "prev": b64u(H(body of entry n − 1)), "at" }` | a key listed in entry `n − 1`; entry 0 by a key it lists itself |
| `send` | `{ "v":1, "account", "mailbox": b32, "object": b32, "rcpt": [ … ], "at" }` | the mailbox's signing key |

**Reading a handle.** Check it under the operator's key and `v == 2`. Then each `appkeys` record under the handle's `identity`, wanting its `account` and `app` to match; and the `mailbox` record under the same `identity`, wanting `kind == "personal"` and `addr` equal to the handle's. An app's or the mailbox's keys are used only when every check holds.

**Where mail for an address goes.** The handle at its path (§6.2), read as above; the mail goes to its mailbox: sealed to `mailbox.x` and `mailbox.ek` (§5.4), into the mailbox `mailbox.id`. An organization's address (not built) will answer with a bare `mailbox` record signed by the organization's key, checked through the domain chain.

### 6.2 Where records live

| Record | Path | Notes |
|---|---|---|
| Handle | `h/{b32(trunc16(H("os/v1/handle" ‖ address)))}` | The address normalized as `U` in §2.1, then UTF-8. |
| Domain | `d/{b32(trunc16(H("os/v1/domain" ‖ domain)))}/{n}` | The domain lower-cased, in its ASCII (punycode) form; `n` in decimal. A chain. A key change appends an entry; nothing is rewritten. A client remembers the highest `n` it has seen per domain and refuses a shorter chain. |
| Log | `l/{n}` | One line per record change: path, `H(body)`, time. Hash-chained. A client checks, when it syncs, that the log's entry for its own handle is the record it wrote. |

A deployment serves its records to any origin, as JSON `{"type", "body": b64u, "sig": b64u}`: `GET /v1/h/{id}`, `GET /v1/d/{id}/{n}`, `GET /v1/l/{n}`, where `{id}` is the 26 characters of the path above. A record that does not exist is `404`. Log lines are signed by the deployment's key, type `log`, with body `{ "v":1, "n", "path", "hash": b64u(H(the record's body)), "prev": b64u(H(the body of line n − 1)), "at" }`.

### 6.3 Fingerprints

```
fp    = trunc20(H("os/v1/fp" ‖ identity_pk(32) ‖ mailbox_x(32) ‖ mailbox_ek(1184)))       the personal mailbox's keys
shown = ten groups: each two bytes of fp as a big-endian number, in decimal, zero-padded to five digits, joined by spaces
```

Example: `25174 20356 01308 56778 37759 38013 29127 12760 58928 45741`. Two people compare it aloud.

### 6.4 Domains and organizations

`os.email` is a domain like any other, owned by the operator: its chain's entry 0 lists the operator's key, its fingerprint `b32(trunc20(H("os/v1/domain-fp" ‖ body of entry 0)))` is in DNS (`_os.os.email TXT "v=os1; fp=…; srv=os.software"`) and in each app's build, and it signs every personal handle.

**Organizations are not built** (PLAN.md §24.5.9; SCOPE §8.3). When they are: an organization is a verified domain and a list of members, each a personal account. A member's address and a shared inbox are mailboxes the organization makes: their `mailbox` records signed by the organization's key, their rings sealed (§5.4) to each member's `mail` keys, and, where the organization turns recovery on, to its recovery key. The domain proof, the DNS check and invitations were built once and are kept in `parked/orgs/`.

### 6.5 Changing credentials

| Change | What happens |
|---|---|
| Password or phrase | In an unlocked session: new `kek`, `login_id` and `auth_pk`; one passkey's assertion over a `touch` challenge, signed by the old sign-in key; the same transcript signed by the new sign-in key; and for every passkey of the account, its slot's outer layer opened with the old `k_out` and made again under the new (§2.4). The server refuses unless there is exactly one new slot for each of the account's passkeys, each `ct` 76 bytes. Other devices' records and kept sessions stop opening; they sign in in full once. |
| Address | The address is the salt: the same as a password change. |
| Add a passkey | A new slot, from the unlocked session. At most five. |
| Remove a passkey | Its slot and its device-record layers are deleted. Needs a touch of another one. The last cannot be removed. |
| App key rotation | New receiving and signing keys, certified and published; the old receiving key is kept to open what was sealed to it. |
| Full rotation | New `MK`, new app keys, every item key rewrapped. |

Someone who copied the old slots, and later learns the old password and `K` and holds an old passkey, can open what they copied.

## 7. Journals and mail

### 7.1 Journals

A journal is an append-only run of entries, numbered from 1, under one key: for a mailbox's journal, from its `MBK` (§7.2); for another app's journal, `HKDF(AK_app, "os/v1", "journal/" ‖ journal_id, 32)` (§4.1), with `journal_id = trunc16(H("os/v1/journal" ‖ app ‖ 0x00 ‖ account_id(16) ‖ 0x00 ‖ name))` for a journal the app names (chat's conversations: `name` is `"chat"`). Each entry is a small object (§5.3) of kind `j` with the id of §5.5, whose plaintext is UTF-8 JSON:

```
{ "v": 1, "n": n, "prev": "" for entry 1, else b64u(H(the stored bytes of entry n − 1)),
  "at": time, "device": b32(device_id), "ops": [ … ] }
```

- **Made once.** The store keeps each `(journal_id, n)` once; a second write of it is refused, and a writer that loses reads what won, merges, and writes `n + 1`.
- **Checked whole.** A reader opens each entry at its number and checks that it names the one before. So an entry dropped, reordered, given twice, or taken from another journal is caught.
- **Rollback.** A device remembers the highest `n` it has checked and that entry's hash (`b64u(H(stored bytes))`). A journal that ends before it, or whose entry `n` is another, is a rollback: the page says so and writes nothing until it catches up. A device that has never seen the journal cannot tell.
- **Size.** An entry's plaintext is at most 65532 bytes (one small object). A writer with more ops writes more entries.
- **Order of ops.** Entries are applied in number order. Where two devices' ops touch one item, the later `at` wins, and between equal `at`s the greater `device` as text. Ops are written so that applying one twice changes nothing.
- **Checkpoints.** After every 500 entries a device may write a checkpoint: the state folded up to entry `upTo`, as large objects of kind `ckpt` under the journal key, one per part (for a mailbox, one per month, part `"YYYY-MM"`), each with id `trunc16(H("os/v1/ckpt" ‖ journal_id ‖ u64be(upTo) ‖ part))`. An entry names them with the op `{ "op": "ckpt", "upTo", "parts": [ { "part", "id": b32, "hash": b64u(H(stored bytes)) } ] }`. A reader takes a part only if its bytes have that hash. A new device reads the newest checkpoint and the entries after it, and older parts only when it needs them.

### 7.2 The mailbox

A **mailbox** is where mail for one address goes. It has an id (16 random bytes), an address, a `mailbox` record (§6.1), receiving keys (X25519, ML-KEM-768), a signing key (Ed25519), and a mailbox key `MBK` (32 random bytes). All of these are made together, by the browser that makes the mailbox: at sign-up, the account's personal mailbox.

```
journal_id  = trunc16(H("os/v1/mailbox" ‖ mailbox_id(16)))
journal_key = HKDF(MBK, "os/v1", "journal/" ‖ journal_id, 32)
ring        = { "v": 1, "mailbox": b32(id), "addr", "mbk", "x", "kem", "sign" }      private halves, b64u
```

A mailbox's **members** are the accounts that hold its ring. The account's `mail` keyring (§4.1) holds its rings: `{ "v": 2, "x", "kem", "sign", "mailboxes": [ ring, … ] }`, the account's own `mail` keys first. A personal mailbox has one member and its ring is put there at sign-up. (A ring for someone else, when organizations exist, is sealed to their `mail` keys with §5.4, kind `kr`, and placed by the mail back end.)

The mail back end knows each mailbox's id, address and members, and serves a mailbox's journal, arrivals and objects only to a signed-in member. A device's cache and search index stay under the account's `AK_mail` (§4.1: they are the device's), each named with the mailbox id.

The journal's ops:

| Op | Fields | Means |
|---|---|---|
| `msg.add` | `id` (b32 of the message object's id), `env` (b32 of the envelope's id), `envKey`, `msgKey` (b64u of each object's key), `size`, `folder`, `labels`, `rule` | A message is in the mailbox. The keys let any member's device open both objects without the receiving key again. |
| `msg.flags` | `id`, any of `read`, `starred`, `answered`, `forwarded` (true or false) | |
| `msg.move` | `id`, `folder`; from a rule also `rule`, `ruleName`, `why` | Folders are exclusive. |
| `msg.label` | `id`, `add`, `remove` (lists) | Labels are not. |
| `msg.del` | `id` | A tombstone. The stored objects are deleted by a signed request. |
| `folder.add`, `folder.set`, `folder.del` | `id`, `name` | |
| `label.add`, `label.set`, `label.del` | `id`, `name`, `color` | |
| `draft.put`, `draft.del` | `id`, `object`, `key` | A draft's sealed body. |
| `rule.put`, `rule.del` | `id`, `rule`, `order`, `on` | PLAN.md §8. |
| `contact.put`, `contact.del` | `id`, `name`, `addrs` | |
| `settings.set` | `key`, `value` | |
| `ckpt` | as §7.1 | |

A reader keeps ops it does not know and passes them over.

### 7.3 Sealing at arrival

A message from outside reaches the mail back end in the clear (from the carrier, PLAN.md §7.1). The back end, holding it in memory only:

1. builds the envelope (PLAN.md §22.4), with the checks' results and the classifier's labels;
2. seals the envelope to the recipient mailbox's receiving keys (from the `mailbox` record the address resolves to, §6.1) as a small object sealed to a public key (§5.4): kind `env`, a random id;
3. seals the raw message the same way as a large object: kind `msg`, a random id;
4. stores both, records an arrival (mailbox, the two ids, the size class, the time), and lets the plaintext go.

The first member's device to sync an arrival opens the envelope's and the message's object keys with the receiving key's private halves, writes `msg.add` with them, and from then on opens both directly. Rotating the receiving key strands nothing that a journal names.

### 7.4 Sending

The sender's own copy is sealed in their browser to the sending mailbox's receiving keys and added to its journal before anything is sent.

- **To an OS address:** the browser checks the recipient's handle (§6.1), seals the envelope and the message to the recipient mailbox's keys as §7.3, and hands the server the sealed objects. The server only places them as arrivals for that mailbox.
- **To anyone else:** the browser hands the server the message itself, which the server sends and then lets go (PLAN.md §7.2, with its limits).
- **Either way**, the request carries a `send` record (§6.1) signed by the sending mailbox's signing key: `{ "v": 1, "account", "mailbox", "object": b32 of the sender's copy's message id, "rcpt": [ addresses ], "at" }`. The server checks it under the `sign` key of that mailbox's record, and that the signed-in account is a member, so a stolen cookie cannot send. Limits are counted for the account.

### 7.5 Push previews

A device that turns notifications on makes an X25519 key pair of its own and registers the public half with the mail back end. When outside mail arrives, the carrier seals a preview (`{ "from", "subject" }`, the subject cut to 120 characters) to each registered device of each of the mailbox's members:

```
(eph_sk, eph_pk) = a one-time X25519 pair;   shared = X25519(eph_sk, device_pk)
key    = HKDF(shared, "os/v1", "notify-preview" ‖ eph_pk ‖ device_pk, 32)
sealed = "pn1." ‖ b64u(eph_pk ‖ nonce(12) ‖ AES-256-GCM(key, nonce, JSON, aad = "os/v1/notify"))
```

The push carries only `sealed`; its title and body say nothing. The device's service worker opens it with the private half and shows it. Mail between OS users is pushed with no preview, since no server can read it.

**What this costs.** A service worker cannot use ML-KEM or a passkey, so the preview key is classical (X25519 alone) and its private half is kept in the browser's storage on that device, in the clear. It reaches previews only: never a message, a journal or another key. A device that does not turn notifications on has none.


### 7.6 Conversations (the messenger)

People write to each other at `messenger.os.software` by address. A conversation has members (accounts, by their addresses), and for each **epoch** a 32-byte random **conversation key** `CK`. Version 1 has one epoch, 0, made with the conversation; a new epoch, on a change of members or weekly, is later work and is said here when it lands.

- **Ids.** A conversation id `c` is 16 random bytes. Epoch `e`'s journal: `conv_journal = trunc16(H("os/v1/conversation" ‖ c ‖ u32be(e)))`, keyed `HKDF(CK, "os/v1", "journal/" ‖ conv_journal, 32)` (as §7.1 with `CK` for `AK_app`). Its entries are §7.1's.
- **The key, to each member.** The one who makes the epoch seals, to each member's `messenger` receiving keys from their checked handle (§6.3), an object of kind `ck` with id `c` (§5.4), whose plaintext is UTF-8 JSON:

  ```
  { "v": 1, "conv": b32(c), "epoch": e, "ck": b64u(CK), "members": [ { "account", "addr" } … ],
    "from": { "account", "addr" }, "to": account, "at": time, "sig": b64u(Ed25519(sign_from, m)) }
  m = "os/v1/conversation-key" ‖ c ‖ u32be(e) ‖ H(CK) ‖ H(members as written) ‖ to ‖ 0x00 ‖ at
  ```

  `sign_from` is the sender's `messenger` signing key. The member opens it with their receiving keys and takes it only if the signature holds under the `sign` key of the sender's checked handle, the sender is among `members`, `to` is their own account, and they are too. (Sealing to keys says who may read; the signature says who made it.)
- **A message.** An op in the epoch's journal:

  ```
  { "op": "msg", "id": b32(16 random), "from": account, "text", "at", "sig": b64u(Ed25519(sign_from, m)) }
  m = "os/v1/message" ‖ c ‖ u32be(e) ‖ b32(id) ‖ 0x00 ‖ from ‖ 0x00 ‖ H(UTF-8 text) ‖ u64be(at)
  ```

  A reader shows it only if `from` is a member and the signature holds under the `sign` key of `from`'s checked handle; otherwise it says that a message did not check out. Any member holding `CK` can write an entry; only the signature says who wrote a message.
- **One's own list.** Each account keeps its conversations in its own `messenger` journal (§7.1, name `"messenger"`, under `AK_messenger`): `conv.join { conv, epoch, ck, members, at }` (the key, once opened, so the account's other devices need not open the sealed object again), `conv.read { conv, n }`, `conv.hide { conv }`.
- **What the back end knows.** Who is in which conversation (to let them read and write its journals and to hand each member their sealed key), when entries were written, and their sizes. Not the keys, the messages, or what anyone said.
- **No forward secrecy inside an epoch**, as PLAN §10.2 says: whoever later holds a member's keys reads that epoch.

## 8. The vault

Passwords, two-factor secrets, environment variables and notes, kept as one document in an anonymous store of identical 4096-byte blocks. The formats were RSPM v1's and are relabelled here; nothing is compatible with RSPM any more.

### 8.1 A vault is its key

```
VK    = HKDF(AK_vault, "osid/v1", "vault/personal", 32)          the account's own vault
v_loc = HKDF(VK, "osid/v1", "vault/loc", 32)                     locators and delete tokens
v_enc = HKDF(VK, "osid/v1", "vault/enc", 32)                     the blocks' AES-256-GCM key
```

Nothing below `VK` knows whose vault it is. So a vault opens with what opens `MK`: the password, the phrase and a passkey, as mail does. A vault shared in an organization (not built) is the same formats with a random `VK` handed to its members sealed to their `vault` keys (§4.1).

The store has no accounts and sets no cookies. It is on an origin of its own (`store.os.software`), so the browser sends it nothing that names the person: it sees a network address and a time.

### 8.2 Objects and paths

| Prefix | Contents | Mutable? |
|---|---|---|
| `b/{locator}` | vault blocks | create-once, delete-by-token |
| `e/{hour}/{locator}` | share blocks, expiring | create-once, delete-by-token, deleted after `hour` |

`{locator}` is 26 characters (`b32` of 16 bytes). `{hour}` is a decimal Unix hour (`floor(unix_seconds / 3600)`).

Every object has a **label** (bytes, defined per use below) and is found through a token:

```
t       = HMAC(key, label)                          32 bytes: the delete token
locator = b32(trunc16(H("osid/v1/locator" ‖ t)))
```

Reading needs only the locator. Deleting needs `t`; the store checks that it hashes to the locator. Neither reveals the key, the label, or anything about other objects.

### 8.3 The block

Every object is exactly 4096 bytes:

```
offset  size   field
0       1      0x01
1       12     nonce
13      4083   AES-256-GCM(key, nonce, plaintext(4067), aad = "osid/v1/block" ‖ locator(16 raw bytes))
```

The plaintext: `type(1) ‖ u16be(len) ‖ payload(len ≤ 4064) ‖ zeros`.

| type | meaning |
|---|---|
| `0x01` | vault head |
| `0x02` | vault data chunk |
| `0x11` | share head |
| `0x12` | share data chunk |

A reader passes over a block whose type it does not know. (A head signed by its writer, for shared vaults, will be a new type beside `0x01`.)

### 8.4 The document

UTF-8 JSON:

```
{ "v": 1,
  "items": [ { "id": b32(16), "type": "login" | "totp" | "env" | "note", "name", "updated": unix seconds, … } ],
  "tombstones": { "<item id>": unix seconds },
  "shares": [ { "s": b32(32), "hour", "n", "created" } ] }
```

`login` has `url`, `username`, `password`, `notes`; `totp` has `otpauth`; `env` has `vars` (name to value); `note` has `body`. A client keeps fields it does not know when it rewrites an item.

**Serialized:** `raw = deflate-raw(UTF-8(JSON))`, cut into 4064-byte chunks, padded with empty chunks to `max(8, the next power of two)`. Every vault is 8, 16, 32, … blocks, so an observer learns only its size class.

### 8.5 Generations

The vault is never changed in place. Each save writes a whole new generation `G` (1, 2, 3, …), then deletes the previous one. Labels, under `v_loc`; blocks under `v_enc`:

```
label_head(G)       = "head" ‖ u64be(G)
label_data(G, w, i) = "data" ‖ u64be(G) ‖ w ‖ u32be(i)        w: 16 random bytes for each write attempt
```

The head (type `0x01`) holds `{ "v": 1, "gen": G, "w": b32(w), "n": chunks, "len": bytes of raw, "ts": unix seconds }`. A reader checks that `gen` is the `G` it fetched.

**Saving from `G`:** choose `w`; create every `data(G+1, w, i)`; create `head(G+1)`: the commit, which the store makes once, so two devices cannot both win. If it already exists: delete your data blocks, fetch the winner, merge (below), and try again. On success, delete the data of `G` and every head in `R(G) \ R(G+1)`. Deletes are best-effort; a crash leaves a stale generation the next save cleans up.

**Finding the latest.** The store cannot be listed. Writers keep the heads `R(G) = { G with its low j bits cleared : j = 0..63 } ∪ { 2^k : 2^k ≤ G }`. To find `G`: if `head(1)` does not exist, there is no vault; else find the largest `k` with `head(2^k)`, set `g = 2^k`, and for `j` from `k − 1` down to 0, add `2^j` to `g` if `head(g + 2^j)` exists. Existence checks must not be cached.

**Rollback.** A client keeps, for each vault, the highest `gen` it has checked (IndexedDB, `vault-seen-` ‖ the first ten characters of `head(1)`'s locator). A lower one later is a rollback: the client says so, shows it read-only, and writes nothing until it finds one at or above the kept number.

**Merge**, per item by `id`: the higher `updated` wins; a tombstone wins over an item whose `updated` is at most the tombstone's. Tombstones older than 90 days may be dropped.

**Moving a vault to a new key** (for a shared vault when a member is removed): read it whole; write it as generation 1 under the new key; read that back and compare; then delete every block of the old one. The personal vault does not move: a password change leaves `MK`, and so `VK`, as it was.

### 8.6 Link shares

A share is under a 32-byte secret `s`, in the `e/` prefix, and is deleted by the store after its `hour` (between now + 1 and now + 720):

```
share_loc = HKDF(s, "osid/v1", "share/loc", 32)
share_enc = HKDF(s, "osid/v1", "share/enc", 32)
label_share(i) = "share" ‖ u32be(i)          i = 0 is the head
```

Block 0 (type `0x11`) holds `{ "v": 1, "n", "len", "exp": hour, "burn": bool, "from": null }`; blocks 1 to `n` (type `0x12`) hold `deflate-raw(JSON(item))`, chunked and padded as the vault is, at least one block. The link is `https://vault.os.software/#l1.{hour}.{b32(s)}`: the secret only in the fragment. The sender keeps `s` in the document's `shares` to revoke early. **Burn after reading** is cooperative: the reader's client deletes the share after it opens it; the store cannot enforce one view.

### 8.7 The store

| Method | Path | Body | Success | Errors |
|---|---|---|---|---|
| `GET` | `/v1/pow` | | `200 {"d": bits, "now": unix seconds}` | |
| `GET`, `HEAD` | `/v1/{path}` | | `200` and the object | `404` |
| `PUT` | `/v1/{path}` | 4096 bytes | `201` | `400` size or path, `403` proof of work, `409` exists, `429` |
| `DELETE` | `/v1/{path}` | the 32-byte token | `204` | `403` bad token, `404`, `429` |

- Reads need nothing. `PUT` creates only, atomically (never a check then a write). `DELETE` checks `trunc16(H("osid/v1/locator" ‖ token)) == locator`. `PUT` on `e/` checks the hour's bounds.
- **Proof of work** on `PUT` and `DELETE`, header `osid-pow: {ts}.{b32(nonce)}`: `H("osid/v1/pow" ‖ ts as ASCII ‖ " " ‖ method ‖ " " ‖ path ‖ H(body) ‖ nonce)` has at least `d` leading zero bits, and `ts` is within 300 seconds of now. `d` is the deployment's (18 unless set).
- **Checks on every `PUT`**, on the region `R = body[1..4096]`: `len(body) == 4096` and `body[0] == 0x01`; the path is `b/[a-z2-7]{26}` or `e/\d+/[a-z2-7]{26}`; `deflate-raw(R)` is at least 98% of `R`'s length; the χ² of `R`'s byte histogram (255 degrees of freedom) is at most 400. Honest ciphertext fails these with odds far below 10⁻⁹; they stop casual misuse, and the proof of work makes deliberate misuse slow. Neither makes it impossible.
- CORS: the vault's origin only, and no credentials. Rate limits per network address on `PUT` and `DELETE`. Expired `e/` hours are deleted hourly. The store logs nothing of an object.

### 8.8 The backup file

An export only the same vault can restore:

```
backup_key = HKDF(v_enc, "osid/v1", "backup", 32)
file       = { "osid_backup": 1, "nonce": b64(12 random bytes),
               "ct": b64(AES-256-GCM(backup_key, nonce, UTF-8(JSON(document)), aad = "osid/v1/backup")) }
```

Restoring merges it into the current document by §8.5's rule.
