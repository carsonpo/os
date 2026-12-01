# OS: plan

Draft 0, 2026-11-30. Nothing here is built. This is the plan to agree on before any code.

OS is a self-hosted, end-to-end encrypted workspace written in [Mote](../mote): mail first, then direct messages and calls, then docs and photos, with an RSPM password and two-factor manager beside them. Its security design is taken from [RSPM](../rspm/docs/PROTOCOL.md) and extended where a mail system needs things a password vault does not.

Companion file: [MOTE_PROMPT.md](MOTE_PROMPT.md) lists what Mote lacks today for this plan, written for the Mote agent. The plan assumes no `extern js` anywhere.

## Contents

1. [What we are building](#1-what-we-are-building)
2. [Domains and apps](#2-domains-and-apps)
3. [Security design](#3-security-design)
4. [The vault: RSPM v1, exactly](#4-the-vault-rspm-v1-exactly)
5. [Organizations, domains and federation](#5-organizations-domains-and-federation)
6. [Mail](#6-mail)
7. [Import from Google and Proton](#7-import-from-google-and-proton)
8. [Direct messages and calls](#8-direct-messages-and-calls)
9. [Docs and photos](#9-docs-and-photos)
10. [Storage and infrastructure](#10-storage-and-infrastructure)
11. [PWA](#11-pwa)
12. [What Mote needs](#12-what-mote-needs)
13. [Repository layout](#13-repository-layout)
14. [Phases](#14-phases)
15. [Decisions that are yours](#15-decisions-that-are-yours)

## 1. What we are building

| Product | What it is | When |
|---|---|---|
| Accounts | Sign-up and sign-in with a private sign-in name, a password, a 128-bit Account Key and one or two passkeys. No recovery by the operator. | Phase 2 |
| Vault | A password and two-factor manager that implements RSPM v1 byte for byte. Its credentials and storage are separate from the account system. | Phase 1 |
| Mail | `example@os.email` and custom domains. Encrypted at rest; search runs in the browser. | Phase 3 |
| Import | Bulk import of a Google Takeout dump and a Proton export, done in the browser. | Phase 4 |
| Organizations | An owner claims a domain, invites members, sets policy. Every member makes their account the same way the owner did. | Phases 2 and 6 |
| Messages and calls | Direct messages by claimed username, inside an organization and across organizations; voice, video and screen sharing over WebRTC. | Phase 5 |
| Federation | Other deployments and other domains find each other's keys through public records and DNS. | Phase 6 |
| Docs, Photos | Later. No sheets or slides. | Phase 7 |

Principles, in the order they win when they conflict:

1. **The server never holds a key that decrypts stored data.** It holds ciphertext, public keys and the routing data it cannot work without.
2. **The plan says plainly what the server does see.** Mail that arrives from or leaves to the outside world passes through the server in the clear for a moment. Section 3.9 lists everything.
3. **No recovery by the operator.** Losing the credentials loses the data, as in RSPM.
4. **The passkey is a cryptographic factor, not only a login check.** Stored data cannot be decrypted without a registered authenticator.
5. **Everything is Mote.** Where Mote cannot do something, Mote grows; we do not reach for JavaScript.
6. **The spec comes before the code.** `docs/PROTOCOL.md` and known-answer vectors exist before each feature is built, as in RSPM.

## 2. Domains and apps

`os.email` is for mail addresses. `os.software` is for the apps. Each app is its own origin, its own Mote program and its own installable PWA.

| Host | What it serves |
|---|---|
| `os.software` | Landing page and app launcher. |
| `id.os.software` | Accounts: sign-up, sign-in, passkeys, Emergency Kit, devices, organizations, domains, invitations. The only origin that ever holds the master key. |
| `mail.os.software` | Mail. |
| `chat.os.software` | Direct messages and calls. |
| `vault.os.software` | The RSPM vault and its block store (`/v1/…`). No cookies, no accounts. |
| `docs.os.software`, `photos.os.software` | Later. |
| `turn.os.software` | A TURN relay for calls (coturn). The one piece that is not Mote, besides the databases. |
| `os.email` | A landing page, `/.well-known/` files, and the MTA-STS policy at `mta-sts.os.email`. |
| `mx1.os.email`, `mx2.os.email` | The mail exchangers for `os.email` and for every custom domain. |

Three rules follow from this layout:

- **No user-controlled content is ever served from an `os.software` origin.** Passkeys are registered for `os.software` so that one key works in every app, which means any subdomain can ask for an assertion. Mail HTML is shown only inside a sandboxed `iframe srcdoc`, and attachments are opened from `blob:` addresses.
- **An organization's own domain is for mail addresses only.** `alice@acme.com` signs in at `id.os.software` like everyone else. This keeps the passkey's relying party fixed.
- **Each app holds only its own key.** Section 3.5 says how an app gets it.

## 3. Security design

This section becomes `docs/PROTOCOL.md` (version string `os/v1`) and `docs/THREAT_MODEL.md`. Notation is RSPM's (PROTOCOL §2.3): `‖`, `H`, `HMAC`, `HKDF(ikm, salt, info, L)`, `b32`, `trunc16`.

### 3.1 What is kept from RSPM, and what changes

| RSPM | OS |
|---|---|
| Username, password and a 128-bit Account Key together open the vault (§3). | Kept. The same three secrets, the same normalization, the same Argon2id parameters. |
| The Account Key is generated. | Generated by default, or supplied by the user (§3.2 here). |
| A passkey protects the Account Key a device remembers (§10.2). It is optional and local. | Kept for device records, and made mandatory. The passkey's PRF output is also mixed into the key that unwraps the account, and the server checks an assertion at sign-in. |
| Storage is a public bucket of unlinkable 4096-byte blocks. | Dropped for mail. A mail server must know which mailbox a message is for. Storage is per account, behind a session. The vault keeps the public bucket. |
| No accounts; proof-of-work limits abuse. | Accounts and quotas. Proof-of-work is kept for sign-up and for the vault's store. |
| Create-once heads, generations and rollback detection (§6). | Kept as the model for all mutable state: a hash-chained journal whose next entry is created once (§3.7 here). |
| The locator is bound into the AAD of every block (§4.3). | Kept: every ciphertext's AAD names its kind and its id. |
| Hybrid X25519 + ML-KEM-768 for sharing (§8.3.2). | Kept, with the same construction, for inbound mail, messages and sharing. |
| Public handle records, first come first served, fingerprints checked out of band (§8.3.1). | Kept, and strengthened: a handle in an organization is signed by the organization's key, which DNS anchors (§5). |
| Changing credentials makes a new vault (§7). | Changed: credentials wrap a master key, so a change rewraps it. A full rotation is offered separately (§3.8). |
| The one trusted component is the HTML (THREAT_MODEL A4). | The same limit. Mitigations in §3.10. |

### 3.2 Credentials

| Secret | Chosen by | Notes |
|---|---|---|
| Sign-in name `U` | user | Private. Not the mail address, though nothing stops a user from choosing it. Normalized as RSPM §3.1. |
| Password `P` | user | Always required to sign in. Never stored, never sent. |
| Account Key `K` | generated, or supplied | 16 bytes. Shown once on the Emergency Kit. Encoded as RSPM §3.2 with the prefix `OS1-` and the checksum label `os/v1/akey`. |
| Passkeys | user | One required, two allowed, never more. Each must support the WebAuthn PRF extension. |

**A custom Account Key.** At sign-up the user may paste 16 bytes of their own (hex, base32, or an encoded `OS1-…` or `RSPM1-…` key) instead of taking a generated one. The client checks length and checksum, and warns that the whole design rests on these 128 bits being random. It cannot measure randomness and does not pretend to.

**Two passkeys.** The limit is two so that the set of things that can open an account stays small enough to reason about. An account with one passkey is marked as having no spare until a second is added. Registration refuses an authenticator that has no PRF support, because such a key could pass the server's check but could not decrypt anything.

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

Each account has a random 32-byte master key `MK`, made at sign-up and never changed by a password change. Each passkey has a slot:

```
prf_i      = PRF(credential_i, prf_salt_i)                 // prf_salt_i: 32 random bytes, kept by the server
slot_key_i = HKDF(kek ‖ prf_i, "os/v1", "slot", 32)
wrap_i     = AES-256-GCM(slot_key_i, nonce, MK, aad = "os/v1/slot" ‖ account_id ‖ credential_id_i)
```

So `MK` needs all of: the sign-in name, the password, the Account Key, and a touch of a registered authenticator. A stolen Emergency Kit and a known password are not enough (RSPM's A2 case), and neither is a stolen YubiKey.

The server stores `login_id`, `auth_pk`, and for each passkey its credential id, public key, counter, `prf_salt_i` and `wrap_i`. None of it helps an attacker who lacks `K`: there is nothing to brute-force offline, because every guess needs the 128-bit key. This is why the design needs no password-authenticated key exchange.

### 3.4 Signing in

1. The client derives the keys of §3.3 from what the user typed.
2. `begin(login_id)`: the server answers with a one-time challenge `c`, the credential ids and their PRF salts. An unknown `login_id` gets a plausible made-up answer, so the call reveals nothing.
3. One WebAuthn assertion with user verification required, challenge `c`, and `prf.eval` set to the salts. The PRF output stays in the browser.
4. The client signs `"os/v1/login" ‖ c ‖ H(authenticator data ‖ client data hash)` with `auth_sk`, which ties both factors into one transcript.
5. `finish`: the server checks the assertion and the signature, opens a session, and returns the wraps. The client unwraps `MK`.

A session cookie authorizes fetching ciphertext and nothing more. Actions that matter beyond that (sending mail, changing keys, inviting a member) carry a signature from one of the account's keys, so a stolen cookie cannot perform them.

### 3.5 Keys under the master key

```
AK_app = HKDF(MK, "os/v1", "app/" ‖ app, 32)        // app: "id", "mail", "chat", "docs", "photos"
```

- The identity app holds the account's **identity keys**: a signing key (Ed25519, with room reserved for ML-DSA-65) and the keyring, encrypted under `AK_id`.
- Each other app has its own key pairs (a hybrid X25519 + ML-KEM-768 pair for receiving, an Ed25519 pair for signing), each certified by the identity signing key. Their private halves are stored encrypted under that app's `AK_app`.
- A cross-site scripting bug in one app therefore exposes that app's key, not the master key or another app's.

**How an app gets its key.** The app makes a one-time X25519 key pair and sends the user to `id.os.software` with the public half in the URL fragment. The identity app, once unlocked, looks the app up in a list compiled into its build, seals `AK_app` to that public key, and sends the user back to that app's fixed address with the result in the fragment. Fragments never reach a server, and the app clears it at once. The app then keeps its key in a device record of its own.

**Device records** are RSPM §10.2 with `os/v1` labels: a random device key `DK`, wrapped once per registered passkey by that passkey's PRF output, sealing what the device remembers. A record is always passkey-wrapped; there is no unprotected form. After an auto-lock, one touch reopens the app. Whether that touch is enough without the password is decision 3 in §15.

### 3.6 Ciphertext format

Every stored ciphertext is one of two shapes:

```
small:  0x01 ‖ nonce(12) ‖ AES-256-GCM(key, nonce, pad(plaintext), aad = "os/v1/" ‖ kind ‖ id)
large:  0x02 ‖ header ‖ segments of 64 KiB, each AES-256-GCM under its own nonce,
        aad = "os/v1/" ‖ kind ‖ id ‖ u32be(index) ‖ last_flag
```

- Every object has its own random 256-bit key, so nonce limits are never a concern.
- Binding kind, id, index and the last-segment flag into the AAD means the server cannot swap, reorder or truncate anything unnoticed.
- Plaintext is padded to a size class before encryption (powers of two up to 64 KiB, then multiples of 64 KiB), so the server learns a size class and not a size.
- Large objects can be decrypted as they stream and read by range, which attachments, photos and video need.

**Sealing to a public key** (inbound mail, a message to someone new, a share) is RSPM §8.3.2 with the label `os/v1/hybrid`: X25519 and ML-KEM-768 together give a secret `s`, and the object's key is derived from `s`.

### 3.7 Mutable state: journals

Read state, labels, folders, drafts, contacts, filters, settings and conversation history are **journals**: append-only sequences of encrypted entries, one journal per mailbox or conversation.

- Entry `n` is created once. Two devices that both try to write entry `n` cannot both succeed; the loser fetches, merges and retries. This is RSPM's head rule (§6.3).
- Each entry's plaintext includes the hash of the entry before it. The server cannot drop or reorder entries without breaking the chain.
- Each device remembers the highest entry it has verified and its hash. A journal that comes back shorter is a rollback: the client warns and refuses to write, as RSPM §6.4. A brand-new device cannot detect one (RSPM R6); the same limit holds here.
- Entries are merged per item with last-writer-wins and tombstones (RSPM §6.6). Checkpoints compact old entries.

### 3.8 Changing and rotating credentials

- **Password or Account Key change:** new `kek`, new `login_id`, new `auth_pk`, new wraps. Each passkey must be touched once to rewrap its slot. Nothing else is re-encrypted.
- **Removing a passkey** deletes its slot and device wraps.
- **Full rotation:** a new `MK`, new app keys, and every item key rewrapped (bodies are not re-encrypted; they stay under their own keys). This is the answer to a suspected compromise.
- The residual risk is RSPM's R4: someone who copied the old wraps and later learns the old credentials and holds the old authenticator can still open what they copied.

### 3.9 What the server sees

| The server sees | The server never sees |
|---|---|
| Which account each stored object belongs to, its size class, and when it arrived. | Passwords, sign-in names, Account Keys, PRF outputs, `MK`, any private key. |
| Mail arriving from outside, in the clear, until it is sealed and the plaintext dropped. | Stored mail, drafts, read state, labels, folders, contacts, search queries, the search index. |
| Mail leaving to outside recipients, in the clear, while it is sent. | Mail between OS users, and between federated deployments. It is sealed in the sender's browser. |
| Mail addresses, organization membership, public keys, public records. | Direct messages, call media, files, the vault's contents. |
| Network metadata: addresses, timing, who fetches what. | Which vault blocks belong together, or to whom. |

Two limits to state without softening. A server operator who turns hostile, or is compelled, can keep copies of external mail from that moment on; the design cannot prevent that, and neither can any mail system that speaks SMTP. And the operator can deny service or delete data.

### 3.10 Threat model changes from RSPM

- **A4, malicious app delivery, is unchanged and is the hard limit.** Mitigations: deterministic builds whose hash the app shows, a strict Content Security Policy, a service worker that pins the installed build and asks before taking a new one, hardware keys and signed commits on every deploy account. Organizations that need more run their own deployment.
- **Key substitution** (RSPM R7) is the main new attack surface, because OS users send each other sealed mail without first meeting. Organization-signed handle records anchored in DNS (§5) and a public append-only log of record changes reduce it; fingerprints remain checkable by hand.
- **Phishing** (RSPM R9) is improved: a passkey answers only for its own site.
- **A stolen session cookie** yields ciphertext only (§3.4).
- **Spam and abuse** of free `os.email` addresses: sign-up requires a proof-of-work (RSPM §9.2) and, at first, an invitation.
- **Self-implemented cryptography** (RSPM R11) applies: ML-KEM and Argon2id are not in WebCrypto. They live in Mote batteries, tested against the official vectors and RSPM's differential vectors. An outside audit comes before anyone is told to rely on this.

## 4. The vault: RSPM v1, exactly

`vault.os.software` implements [RSPM PROTOCOL.md](../rspm/docs/PROTOCOL.md) with no deviations: credentials and derivation (§3), 4096-byte blocks (§4), the vault document and padding (§5), generations, head search, rollback detection and merge (§6), credential changes (§7), link and recipient shares and handles (§8), the store's API with proof-of-work, the client tag and the validity checks (§9), the backup file and passkey-protected device records (§10).

- **Proof of conformance:** every vector in `~/rspm/test/vectors` passes, and a vault written by this app opens in the reference client pointed at the same store, and the reverse.
- **The store** is our own implementation of §9 as Mote server routes, with blocks in Postgres: a conditional insert is the atomic create-once `PUT`. Reads are public, as the protocol requires. The reference worker's CORS rule admits only its own app, so the vault uses our store, not `api.rspm.me`.
- **Distinct from the account system:** the vault has its own sign-in name, password and Account Key, sets no cookies, and its origin shares nothing with the account's. The server cannot tie a vault to an OS account except by network address. Its passkeys are registered for `vault.os.software`, so they are separate credentials even on the same physical key.
- **In the UI:** the vault is in the app launcher and shares the look of the other apps. Two-factor codes, QR scanning from the camera or a screenshot, and copy from the list work as in RSPM.
- **Custom Account Key:** the vault accepts a supplied 16-byte key at creation, which is within the protocol (it only says how a generated one is encoded).
- The protocol is still a draft. We track it; if it changes before its first release, the vault changes with it.

## 5. Organizations, domains and federation

### 5.1 Identity records

Public records live in a public, create-once store shaped like RSPM's `h/` prefix. They are an OS extension (`os/v1`); section 15 asks whether to propose them to RSPM as a later version.

| Record | Path | Holds | Signed by |
|---|---|---|---|
| Handle | `h/{locator of name@domain}` | The account's identity signing key, its certified app keys, a fingerprint. | The organization's key. |
| Global handle | `h/{locator of @name}` | The same, for a username claimed across all organizations. First come, first served. | The account's own key. |
| Domain | `d/{locator of domain}/{n}` | The organization's signing keys and the address of its deployment. | Entry `n` is signed by the key in entry `n − 1`; entry 0 by itself. |

- Domain records form a chain. A key change appends an entry; nothing is rewritten. Clients remember the highest entry they have seen for each domain and refuse a shorter chain, which is the rollback rule again.
- Every change to any record is also appended to a public log that anyone can audit, so a substituted key is visible to the party it was substituted for.

### 5.2 Claiming a domain

1. The owner, signed in, creates an organization. Their browser makes the organization's signing key, stores its private half in their keyring, and writes domain record 0.
2. The owner publishes DNS records for the domain:

| Record | Purpose |
|---|---|
| `_os.acme.com TXT "v=os1; fp=<fingerprint of record 0>; srv=os.software"` | Binds the domain to the organization's key and names its deployment. |
| `MX` to `mx1.os.email`, `mx2.os.email` | Inbound mail. |
| `TXT` for SPF, DKIM selector records, a DMARC policy | Outbound mail is accepted by others. |

3. The server checks the records to switch on mail for the domain. **Clients check them too**, through DNS-over-HTTPS from more than one resolver, so the server's word is not the only evidence. The fingerprint in DNS is what makes the domain record trustworthy to a stranger.

`os.email` is an organization like any other, owned by the operator, with its fingerprint in DNS and in the app's build.

### 5.3 Inviting members

- The owner's browser signs an invitation (organization, intended address, role, expiry) and puts it behind a link whose secret is in the fragment, as an RSPM link share (§8.2).
- The invited person **makes an account by the full protocol of §3**: sign-in name, password, Account Key, at least one passkey, Emergency Kit. There is no lighter path into an organization.
- Their browser sends the new identity's public keys to the owner. The owner's browser checks them against the invitation and signs the member's handle record. The organization's signature is what makes `alice@acme.com` Alice.
- Roles: owner, admin, member. Policies an owner can set: hardware keys only, two passkeys required, password needed at every unlock.
- **An organization cannot read a member's mail by default.** Whether it may opt in to a recovery key is decision 2 in §15.

### 5.4 Federation

- **Finding keys.** For any address, a client resolves `_os.<domain>`, fetches the domain chain from the deployment it names, checks the fingerprint against DNS, then fetches and checks the handle record. No central directory is involved.
- **Delivery.** Between two OS deployments, mail and messages are sealed by the sender's browser and passed server to server over HTTPS. To a domain with no `_os` record, mail falls back to ordinary SMTP.
- **An RSPM identity as a federated identity.** An RSPM vault's `identity` (a handle and its X25519 and ML-KEM keys) has no signing key, but possession can be proved: the verifier seals a random value to the handle's public keys, and only the holder can return it. With that, an RSPM handle can be linked to an OS account, named as the owner of an organization, or used to prove who someone is to another deployment. This uses RSPM v1 as it stands.

## 6. Mail

### 6.1 Inbound

1. The exchanger (`apps/mx`, a Mote back end with no page) accepts SMTP on port 25 with STARTTLS.
2. It checks SPF, DKIM, DMARC and ARC, scores for spam, and records the results in a header. This is the only moment filtering can happen.
3. It seals the message to the recipient's mail public key (§3.6): one large object for the raw message, and one small object, the **envelope**, with what a list view needs (sender, recipients, subject, date, a snippet, whether there are attachments, the check results, thread hints).
4. It stores both, adds a row saying only "account, object ids, size class, arrival time", sends a push, and drops the plaintext. Nothing is logged but the queue id and the outcome.

The first device to sync a message opens it with the private key and writes a journal entry holding the message's key wrapped under the mailbox's symmetric key. Later reads skip the public-key step, and rotating the mail key pair strands nothing.

### 6.2 Outbound

- **To OS addresses and federated domains:** the browser looks up the recipient's keys (§5.4) and seals the message. The server relays ciphertext.
- **To everyone else:** the browser hands the server the message with a signature from the account's mail signing key. The server signs it with the domain's DKIM key, queues it, delivers it over SMTP with TLS where the other side offers it (MTA-STS enforced), and drops it once delivered or bounced.
- The sender's own copy is sealed in the browser before anything is sent.
- At first, outside mail goes through an established relay under our own DKIM keys, because a new address range has no reputation. Direct delivery follows once the domains have history.

### 6.3 The mailbox in the browser

- **The journal** (§3.7) is the mailbox: folders, labels, read and starred state, threads, drafts, filters, signatures, contacts.
- **The cache.** Envelopes and recently used bodies are kept as ciphertext in the origin's private file system and decrypted on demand. The cache is bounded by what the browser says is left, and the app asks the browser to keep it.
- **Search** runs entirely in the browser with Mote's BM25 `search` battery. The index covers subjects, addresses and body text, is built in a worker as messages are decrypted, and is stored in the private file system encrypted under a key derived from `AK_mail`. The index is built in segments so that new mail does not rebuild it. A device with no cache yet can search only what it has pulled; the app shows how far back that is and offers to pull everything.
- **Showing a message.** HTML mail is parsed and sanitized in the browser, then shown in a sandboxed frame with no scripts. Remote pictures are off until the reader asks, and are then fetched through a proxy so the sender does not learn the reader's address.
- **Writing a message** needs a rich text editor that produces mail-safe HTML with a plain-text alternative.
- **Not in the first version:** IMAP, POP and SMTP submission for other mail programs. They cannot work with mail that only a browser can decrypt without a local bridge, which is its own project.

### 6.4 Addresses

`name@os.email` for individuals, any number of addresses and aliases on an organization's domains, catch-all addresses, and `name+tag` handling. Reserved names (`postmaster`, `abuse`, `admin` and the like) cannot be claimed.

## 7. Import from Google and Proton

Import runs in the browser, because the dump is plaintext and the server must not see it.

| Source | What the dump is | What we read |
|---|---|---|
| Google Takeout | One or more `.zip` or `.tgz` archives holding `.mbox` files, the main one often tens of gigabytes. | Each message; labels from `X-Gmail-Labels`; threads from `X-GM-THRID`; read and starred state from the labels. |
| Proton | The Proton export tool writes a folder with an `.eml` and a metadata `.json` per message, plus label definitions. | Each message; labels, folders and flags from the metadata. |

The exact layouts are to be confirmed against real dumps of each kind in phase 0.

How it works:

1. The user picks the archive, or the folder. Files are read from disk in pieces, never whole.
2. A worker walks the archive, splits the mailbox into messages, parses each, and builds its envelope.
3. Each message is sealed and uploaded in batches. The journal gets its labels and state. The search index grows as it goes.
4. Progress is saved after every batch (the byte offset and a keyed hash of each message seen), so an import that stops resumes where it was and never duplicates.
5. The screen is kept awake while it runs. The page shows counts, rate, time left and every message that could not be read, with the reason.

A dump too large for a browser tab to finish comfortably gets a second route later: the same Mote code built as a local program that runs on the user's machine with Bun and does the same sealing there.

## 8. Direct messages and calls

### 8.1 Usernames

- Inside an organization, people find each other in its directory by address.
- Across organizations, by address (`alice@acme.com`), resolved as in §5.4, or by a **global handle** (`@alice`) claimed in the app. Global handles are first come, first served.
- The first message to someone new shows their fingerprint and where their key's authority comes from (the organization and its DNS record, or a bare global claim).

### 8.2 Messages

- A conversation has a symmetric **epoch key**. It is sealed to each member's chat public key. It is replaced whenever membership changes, and on a schedule.
- History is a journal (§3.7), so a new device has it, the server cannot reorder it, and a rollback is noticed.
- Messages are signed by the sender's chat signing key.
- This gives no forward secrecy inside an epoch: someone who later obtains a member's keys can read that epoch. That is the price of history on every device with account-level keys. A ratcheting protocol (MLS) is the upgrade path; see decision 7.
- Attachments are large objects (§3.6). Typing and presence ride the open line and are not stored.

### 8.3 Calls

- Voice, video and screen sharing use Mote's `rtc`: a mesh, with media going browser to browser and never through the back end. That fits calls of up to about four with video and eight with voice. Larger rooms need a forwarding server and frame-level encryption, which is later work.
- Media is already encrypted between browsers by WebRTC, but the signalling server could put itself in the middle by swapping the keys' fingerprints. So each side authenticates the connection's fingerprints with the conversation's epoch key, and a peer that fails is dropped.
- Ringing is a push notification with answer and decline actions.
- A setting forces all media through the TURN relay for people who do not want peers to learn their address.
- Screen sharing is desktop only; phones do not offer it.

## 9. Docs and photos

Sketched only, so that earlier phases do not close doors.

- **Docs:** a document is a journal of encrypted edits merged without conflicts, with the same rich text editor mail uses. Sharing seals the document's key to each collaborator.
- **Photos:** originals as large objects, thumbnails and metadata made in the browser, albums as journals, sharing by sealed keys or by link (RSPM §8.2).
- Both reuse §3.5 to §3.7 unchanged. Neither needs new cryptography.

## 10. Storage and infrastructure

| What | Where | Why |
|---|---|---|
| Accounts, credentials, organizations, public records, journals, message rows, queues, vault blocks | Postgres on PlanetScale | Managed backups and point-in-time recovery. SQLite is deliberately not the system of record. |
| Ciphertext bodies and attachments | An S3-compatible bucket with versioning and a replica in a second region | Too large for the database; presigned uploads go straight from the browser. |
| Sessions, job leases and other things that may be lost | Mote's own stores | Losing them signs people out and nothing more, until Mote keeps them in Postgres too (§12). |
| The apps | Bun processes on machines we control, behind TLS | Port 25 must be open in and out, which rules out most serverless hosts. |
| Calls | coturn | |

- Each app is one Mote build and one process. The exchanger is separate from the web apps, because it is the only process that touches plaintext mail, and it has no page.
- Backups hold only ciphertext and public data. A leaked backup is the server compromise of §3.9, not worse.
- Mote's Postgres extension has, by its own account, never been run against a real server. Proving it against PlanetScale (direct and pooled connections) is a phase 0 task.

## 11. PWA

- Every app is installable and opens offline to its cached state. Writes made offline queue and send when the line returns.
- Push notifications for new mail, messages and calls. Because content is sealed, a notification either says only "New mail", or carries a short preview sealed to a notification key that the service worker holds. The second needs Mote work (§12).
- Phones: safe-area layout, no input zoom, a share target ("share to Mail"), `mailto:` handling, a badge with the unread count, the camera for QR codes in the vault.
- Limits to design around: an installed iOS app has storage separate from Safari and a memory ceiling near the Argon2id cost (the reason RSPM chose 64 MiB); passkey PRF support varies by browser and authenticator and gets a tested matrix in phase 0; background work stops when the app is closed.
- Updates: the service worker keeps the installed build and asks before switching to a new one, showing its hash (§3.10).

## 12. What Mote needs

Read from Mote's docs at commit `98f375e`. The full list, with proposed shapes and how to check each, is in [MOTE_PROMPT.md](MOTE_PROMPT.md).

| Area | Today | Needed |
|---|---|---|
| Cryptography in the page | Hash, HMAC, HKDF, PBKDF2, Argon2id, random. AES sealing and key pairs are back-end only. | Raw AES-256-GCM, X25519, Ed25519 and ML-KEM-768 on both sides and in workers. |
| Passkeys | Create and get, checked on the back end. PRF is explicitly left out. | The PRF extension, use without a back end, authenticator details. |
| Postgres | A wire-protocol extension. Models, accounts, sessions and jobs are SQLite only. | Models and the runtime's own stores in Postgres. |
| Receiving mail | Sending by SMTP exists. The back end cannot accept a TCP connection. | A listening socket with TLS, an SMTP server, a MIME parser, DKIM, SPF, DMARC, ARC. |
| Mail content | An `iframe` with `sandbox` and `srcdoc`. No HTML sanitizer, no rich text editor. | Both. |
| Large files in the page | A picked file is read whole. Zip is in memory. | Reading by range, streaming archives, a fuller private file system. |
| Search | BM25, rebuilt whole to add a document. | Segments, fields, snippets. |
| The service worker | Fixed: shows what a push carries. | A push handler of the program's own, update control, share target, more of the manifest. |
| Calls | Mesh calls, screen sharing, TURN. | Peer verification, relay-only, ringing. |
| Delivery | A frame rule and `nosniff`. | A strict policy, reproducible builds, the build's hash. |

Until each lands, the phase that needs it does not start; there is no JavaScript fallback. The one exception is inbound mail, which can run through an inbound relay and Mote's existing webhook checks if the listening socket is late.

## 13. Repository layout

```
PLAN.md  MOTE_PROMPT.md
docs/        PROTOCOL.md (os/v1), THREAT_MODEL.md
packages/    crypto/   os/v1 formats, key hierarchy, journals; rspm/v1 for the vault
             identity/ records, lookup, DNS checks, the key hand-off
             ui/       the shared shell, launcher and components
             mail/     message model, import readers
apps/        id/  mail/  chat/  vault/  mx/  www/      (docs/ and photos/ later)
test/        vectors/  known answers for every derivation and format
deploy/      settings, DNS, runbooks
```

Each app is a Mote project that takes the packages through `mote.toml`. Back-end tests are `mote test`; protocol tests run the vectors in the page and on the back end.

## 14. Phases

Each phase ends with something a person can use, and none starts until the Mote work it depends on has landed.

| Phase | Delivers | Needs from Mote | Done when |
|---|---|---|---|
| 0. Foundations | `docs/PROTOCOL.md` and `THREAT_MODEL.md` for `os/v1`; vectors; the passkey PRF matrix across browsers and keys; the PlanetScale proof; real Google and Proton dumps examined. | Nothing new. | The spec is reviewed and the vectors are fixed. |
| 1. Vault | `vault.os.software`: RSPM v1 complete, with its store. | Page cryptography, passkey PRF, delivery hardening. | RSPM's vectors pass and vaults open both ways with the reference client. |
| 2. Accounts and organizations | `id.os.software`: sign-up, sign-in, two passkeys, custom Account Key, Emergency Kit, devices, the key hand-off; organizations, domain claims, invitations. | Postgres for models. | A second person can be invited and both can sign in on a new device. |
| 3. Mail | Receive, read, write, send, search, offline, push. `os.email` and one custom domain. | The mail stack, the sanitizer, the editor, search segments, the service worker. | The team uses it for its own mail for two weeks. |
| 4. Import | Takeout and Proton, resumable. | Large files in the page. | A real 20 GB mailbox imports and is searchable. |
| 5. Messages and calls | `chat.os.software`: handles, conversations inside and across organizations, calls with screen sharing. | Calls work. | Two organizations message and call each other. |
| 6. Federation | Public record log, a second deployment, server-to-server delivery, RSPM identities, own direct outbound delivery. | Nothing new expected. | Two deployments exchange sealed mail with keys found through DNS. |
| 7. Docs and photos | Per §9. | An editor that merges edits. | |

An outside security audit sits between phases 3 and 4, before anyone outside the team is invited.

## 15. Decisions that are yours

Each has a recommendation; the plan above assumes it.

1. **Losing both passkeys.** Recommended: no recovery, as in RSPM; two keys are the redundancy. The alternative is an optional printed recovery secret that stands in for a passkey, which returns the account to RSPM's "kit plus password" exposure.
2. **Organization recovery.** Recommended: off by default. An owner may switch on a recovery key that every new member's master key is also sealed to, shown plainly to the member when they join. Without it, a departed employee's mail is unreadable to the company.
3. **Reopening a locked session.** Recommended: one passkey touch, with an organization policy to require the password as well. Signing in on a device always needs the password.
4. **Synced passkeys** (iCloud Keychain, Google Password Manager). Recommended: allowed for individuals; an organization may require hardware keys, which needs attestation.
5. **Inbound mail before Mote can listen.** Recommended: wait for the listening socket if it is close; otherwise bridge through an inbound relay, accepting a third party in the path for that period.
6. **Outbound mail.** Recommended: an established relay first, direct delivery in phase 6.
7. **Forward secrecy in messages.** Recommended: epoch keys now, MLS later.
8. **Where it runs.** A host for the Bun processes with port 25 open both ways, and the bucket's vendor. No recommendation yet; it depends on where you already have accounts.
9. **Who may take an `os.email` address at launch.** Recommended: by invitation, plus proof-of-work.
10. **Post-quantum signatures.** Recommended: Ed25519 now, with a reserved field for ML-DSA-65 in every signed record.
11. **Domain records and RSPM.** Recommended: keep them in `os/v1` until they have been used in anger, then propose them to RSPM as a new prefix.
12. **The sign-in name.** Recommended: keep it private and separate from the mail address, as RSPM does. It is one more thing to remember; the Emergency Kit has a line for it.
