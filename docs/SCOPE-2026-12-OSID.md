# OSID, sessions, passkeys, chat and code: the decided plan

2 December 2026. Decided with the owner; the build order is PLAN.md §24.5. This file is the
reasoning and the design. Where it and `docs/PROTOCOL.md` disagree once the protocol is revised,
the protocol is right.

## 0. Decisions

| Question | Decision |
|---|---|
| RSPM compatibility | **Fork.** The identity and its vault are `osid/v1`. No RSPM client, label or vector is kept. |
| Does the vault need a passkey | **Yes, as mail does.** The vault's keys come from the master key (§2.2). |
| Stay unlocked | **12 hours unused** by default; a setting per device. |
| Where code runs | **A daemon on the person's own machine,** built from conmigo (its redactor, gateway, liaison, optchat). |
| Names | `chat.os.software` is AI chat. Messaging between people is `messenger.os.software`. |
| The key as text | Twelve words, the only form shown. |
| Passkeys | Up to five. A password change needs one of them present. |
| Postgres | Every app, as soon as Mote's `limit` works there (MOTE_PROMPT item 22). Staged; see §7. |
| Test data | **Wiped whenever a format changes.** No cutover is planned for; each step is deployed as it lands. This ends at the first real account. |
| Accounts and organizations | **Every account is personal** (`*@os.email`). An organization only ever adds mailboxes to accounts: one for a member's address at its domain, and shared inboxes. No account belongs to an organization. |
| Organization mailboxes | Have keys of their own, recoverable by the organization where it turns that on. Personal mail and the vault are recoverable by nobody. |
| Organization vaults | Planned, not built (§9). The formats chosen now must not rule them out. |

## 1. Can the fork give the vault the security mail has? Yes.

What mail has: its content key comes from the master key `MK`; `MK` opens only with the password,
the phrase and a registered passkey together; the server keeps ciphertext only.

Under RSPM the vault could not have that. Its keys came straight from the password and Account
Key, so those two alone opened it, from anywhere, with no passkey and no server in the way. That
was the price of being an RSPM vault.

With the fork the vault's keys come from `MK` instead (§2.2). So:

| | Mail | Vault after the fork |
|---|---|---|
| Opens with | password + phrase + a passkey | the same |
| A stolen Emergency Kit and password | not enough | not enough |
| The server holds | ciphertext | ciphertext |
| The server knows whose it is | yes (it must deliver mail) | **no**: blocks stay anonymous |
| A password change | rewraps `MK`'s slots | the same; the vault does not move |

Two differences from mail remain, neither a weakness in who can read it:

- Vault blocks are fetched by an unguessable address (128 bits, derived from `MK`) rather than
  behind a signed-in session. Whoever cannot derive the address cannot fetch a block, and could not
  open one if they did.
- The store is guarded against abuse by proof of work rather than by an account's quota, since it
  does not know accounts.

What is given up: opening the vault in an RSPM client; opening it with no passkey when every
passkey is lost (the same rule as the rest of the account: keep two); vaults that belong to no OS
account.

## 2. OSID

### 2.1 What a person holds

An address, a password, a phrase of twelve words (128 random bits, BIP39's encoding), and one to
five passkeys. Together they are the **OSID**.

### 2.2 Keys (`osid/v1`; replaces PROTOCOL §2.3, §2.4 and RSPM §3)

```
U, P        the address and the password, normalized as today
K           16 bytes; shown as twelve words
salt      = trunc16(H("osid/v1/salt" ‖ U))
pw_key    = Argon2id(P, salt, 64 MiB, t 3, p 1, 32 bytes)          one run
ikm       = pw_key ‖ K
auth_seed = HKDF(ikm, "osid/v1", "auth")       the sign-in key pair
kek       = HKDF(ikm, "osid/v1", "kek")        wraps the slots' outer layer
loc_key   = HKDF(ikm, "osid/v1", "loc")        the sign-in id, as today

MK          32 random bytes, made at sign-up; never changes with the password
slot_i    = AES-GCM(HKDF(kek, "osid/v1", "slot-outer"),
                    AES-GCM(HKDF(prf_i, "osid/v1", "slot-inner"), MK))      one per passkey

AK_app    = HKDF(MK, "osid/v1", "app/" ‖ app)      app: id, mail, vault, chat, code, messenger, docs, photos
vault:  VK    = HKDF(AK_vault, "osid/v1", "vault/personal")     the personal vault's key (§9: a shared vault's is random)
        v_loc = HKDF(VK, "osid/v1", "vault/loc")     block addresses and delete tokens
        v_enc = HKDF(VK, "osid/v1", "vault/enc")     the vault's AES-256-GCM key
```

- Everything that named `os/v1` or `rspm/v1` for credentials, slots, device records, app keys and
  the vault names `osid/v1`. Sealed objects, journals and signed records (PROTOCOL §5 to §7) keep
  `os/v1`: they are the apps' formats, not the identity's.
- **The two-layer slot** is what lets five passkeys work. Opening `MK` needs the password and
  phrase (outer) and that passkey (inner). A password change takes the outer layer off every slot
  and puts the new one on, with one passkey touched to prove who asks; the others can be in a
  drawer. Each layer has its own nonce and names the account and the credential in its AAD.
- The vault's format is the one built (4096-byte blocks, the document and its padding,
  generations, create-once heads, rollback detection, merge, link shares, the backup file, the
  store's proof of work), with its labels renamed and its two keys taken from `AK_vault`.
- **The store moves to an origin of its own, `store.os.software`.** The vault page now has a
  session cookie; a store on the same origin would be sent it with every block, and the operator
  could tie blocks to an account by reading it. On its own origin, with no cookies and no
  accounts, the store sees what it always saw: an address and a time.
- Shares to a person use the recipient's OS handle: a vault receiving key pair is added to the
  handle's app keys, as mail's is. RSPM's own handle records go.

### 2.3 What changes for a person

- Sign up once. The vault is there, empty. Nothing separate to create, remember or lose.
- `vault.os.software` signs in through the identity app, as mail does, and may keep a device
  record of its own so one passkey touch opens it offline.
- Changing the password no longer touches the vault.
- The Emergency Kit: the address and the twelve numbered words.

## 3. A refresh does not sign you out

- When keys are unlocked, the page makes a random key, keeps it as a WebCrypto handle that cannot
  be read back, stores the handle in IndexedDB, and seals the session's keys under it, with the
  time it was last used.
- A reload within the limit opens them with no touch. Past the limit, or after "Lock" or signing
  out, the handle is deleted and a passkey (or the password) is asked for.
- **Default: 12 hours unused.** Choices on the account page, per device: until I sign out, 30
  days unused, 12 hours unused, 1 hour unused, never (ask each time). An organization that forbids
  trusted devices forces "never".
- One package (`packages/session`) used by every app, so each behaves the same.
- What it changes: someone using the unlocked browser profile within the limit needs no passkey.
  The key's bytes still cannot be copied out. PROTOCOL §4.2 is amended to say so.

## 4. Passkeys

- Up to five. Each has a name the person can edit, its kind (this device, security key, synced),
  when it was added and last used.
- Adding one needs the account unlocked and a touch of the new passkey. Removing one needs
  another's touch. The last cannot be removed.
- Changing the password: one passkey's touch, the old sign-in key's signature, the new key proven.

## 5. chat.os.software (AI chat)

- **The key** to OpenRouter is typed once, sealed on the device, and sent only to `openrouter.ai`
  from the page. Optional, off by default: kept in the account's sealed keyring for the person's
  other devices.
- **Conversations** are a sealed journal under `AK_chat`, as the mailbox is: every device has
  them, the server has ciphertext.
- **First version:** conversations and folders, streaming, Markdown and code, the model picker
  (OpenRouter's list, favourites, a default), a system prompt per conversation, images and files
  in, stop, retry, edit and branch, search on the device, ⌘K and the list keys from mail, the cost
  of each conversation.
- **Then:** optchat's endless conversation as a kind of conversation (§6.3), tools, sharing by
  link.
- Our servers see no key, prompt or answer. The page's policy allows `openrouter.ai` and nothing
  else outside.

## 6. code.os.software

### 6.1 Shape

```
  browser (code.os.software)  ⇄  relay (our back end)  ⇄  the daemon (the person's machine)
        the workspace             passes sealed frames      repositories, worktrees, terminals,
                                  it cannot open            the agent loop, optchat, the key
```

- **The daemon** is conmigo, repackaged: its Bun server (the agent loop, optchat, the model
  gateway with its redactor that scrubs secrets from what is sent to a model, worktrees, Land and
  Push, the cost ledger, approvals) and `liaison` (commands, files, real terminals, sealed secrets
  to further machines). It runs where the code is and dials out; nothing listens on the machine.
- **Linking** replaces conmigo's master password and daily YubiKey arming. The daemon makes a key
  pair and shows a code; the person's signed-in browser signs the daemon into their account as a
  device of the `code` app. After that, browser and daemon seal every frame to each other, and the
  relay sees sizes and timing only.
- **The relay** (Mote back end): which daemons are up, sealed frames both ways, push when a run
  ends or asks for approval.
- **The page** (Mote, rewritten from conmigo's React app): projects and conversations; the
  conversation (messages, tool cards, live output, steering, stop); a model per conversation; the
  diff with Land and Push; files (`editor`); a real terminal (`terminal` over the daemon's PTY);
  approvals; a phone layout.
- **The OpenRouter key** is chat's: sent to the daemon sealed, or the daemon's own from its
  machine, as conmigo does today.

### 6.2 What is kept from conmigo, and what is not

| Kept as it is | Changed | Dropped |
|---|---|---|
| optchat (the log, the tree, the view, `zoom`), the agent loop, the gateway and redactor, worktrees (`<repo>/.os/wt/<id>`, branch `os/<slug>-<id>`), Land and Push, `liaison`, the WebSocket message set | Sign-in and transport (OSID, sealed frames through the relay); the page (Mote) | The password and YubiKey arming, the Cloudflare tunnel, the single-user assumptions |

### 6.3 optchat

As `~/codo/optchat.md` specifies: every message kept whole and append-only; a binary tree of
one-line summaries made in the background by a cheap model; each turn a fresh model call that sees
the summary view and can `zoom` to any stretch verbatim. Nothing is dropped; old history only
gets coarser. In the daemon for code. The same engine, in the page, for chat's endless
conversation later.

### 6.4 Stages

1. The daemon links to an OSID; sealed frames through the relay; one conversation that runs
   commands and streams.
2. Worktrees, models, diff, Land and Push, terminal, files, approvals, phone, push.
3. optchat in chat, subagents, more than one machine, costs.

## 7. Postgres

- Tried 1 December, and taken back: on Postgres, Mote's `limit` fails for a fractional rate
  (`30 per minute`), which breaks sign-in (MOTE_PROMPT item 22).
- The move itself works: four databases on PlanetScale (PostgreSQL 18.7), every table copied and
  matched. The switch is staged (`ops/README.md`) and takes minutes once Mote is fixed.
- Test data is wiped freely now, so there is nothing to move: once Mote is fixed, each app is
  started on Postgres empty.
- Measured: about 28 ms a round trip from the Nebius machine to PlanetScale (us-east-1).

## 8. Accounts, mailboxes and organizations

Built in Part A: the first two headings. Built later (Part D): the rest. The formats are chosen
now so that the rest needs no change to what exists.

### 8.1 An account is a person's, always

One OSID, one personal address at the deployment's own domain, one vault. Nothing an organization
does can recover it, read it, set its password rules or take it away. What was built before
(an invited person signing up *as* `name@company.com`, the organization's key signing their
handle, policies on the account) is removed.

### 8.2 A mailbox is its own thing

Until now the formats assumed one account = one address = one set of mail keys = one journal.
That cannot express a second address or a shared inbox, so it changes now:

- A **mailbox** has an id, an address, receiving keys (X25519 and ML-KEM-768), a signing key, and
  a mailbox key `MBK` from which its journal's key comes. Mail is sealed to the mailbox's keys and
  kept in the mailbox's journal.
- A mailbox has **members**: the accounts that hold its keys. A personal mailbox has one.
- An address resolves to a mailbox's keys, certified one of two ways: by a person's identity key
  inside their handle (a personal mailbox), or by an organization's key (its mailboxes).
- An account keeps, apart from any mailbox, its own keys for each app (to sign in, and to be
  handed things: a mailbox's keys now, a shared vault's key later).

In Part A every account has exactly one mailbox, the personal one, and the mail app shows no
switcher. But the back end is keyed by mailbox, the page by "the mailbox open", and the records
by address → mailbox, so adding a second is adding rows.

### 8.3 Organizations (Part D)

- A verified custom domain (the DNS proof and the signed domain chain exist) plus a list of
  members, each a personal account that accepted an invitation sent to its address.
- **A member's address** (`ada@company.com`) is a mailbox the organization makes and gives to
  Ada: its keys are sealed to her account's mail keys, and, where the organization has turned
  recovery on, to the organization's recovery key as well. When Ada leaves, her membership is
  revoked and the mailbox stays the organization's.
- **A shared inbox** (`support@company.com`) is the same thing with several members.
- In the mail app: one sign-in, a list of mailboxes, "send as" by choosing one.
- Policies (two passkeys, security keys only, no staying unlocked) are conditions of holding a
  membership: checked by the owner's device before it hands over a mailbox's keys, and enforced
  by the member's device for that mailbox. They cannot be absolute, since the account is the
  person's.
- Roles: owner, admin, member, for the organization; for each mailbox, who may read and who may
  send.
- Still open: billing; what a removed member keeps (proposed: nothing); retention rules.

## 9. Organization vaults (planned, built later)

The aim: what a team password manager gives. Vaults that belong to the organization, grouped
however it likes (by team, by system), with each member allowed to read some, change some, and
administer some; access taken away when someone leaves; a record of who did what.

**How it would work**

- **A vault is a key.** Everything in a vault comes from one 32-byte vault key `VK`. A personal
  vault's `VK` comes from the account. A shared vault's `VK` is random and is handed to each
  member sealed to their account's vault keys, exactly as a mailbox's keys are handed over. So
  *who can read* is *who was handed the key*: enforced by cryptography, not by a server rule.
- **Read-only members** hold `VK` but may not write. The store is anonymous and cannot tell them
  apart, so this is enforced by the readers: each new version of the vault is signed by its
  writer, and every client ignores a version signed by someone the vault's access list does not
  allow to write. The access list is itself a record signed by the organization's admins.
- **Removing someone** means a new `VK`: the vault is copied under a new key and the old one
  deleted (the "move" that RSPM used for a password change). Secrets they could already read are
  marked for rotation, as any honest password manager says.
- **Groups** are a level of indirection: a group has a key, vaults are handed to groups, members
  to groups.
- **Recovery and audit:** the organization's recovery key holds every shared `VK`; an activity
  log is a journal the members' devices append signed entries to.

**What is done now so none of this is ruled out** (all small, all in Part A):

1. A vault's two keys come from a `VK`, and the personal vault's `VK` comes from the account,
   rather than deriving the two keys from the account directly. A shared vault is then the same
   code with a different `VK`.
2. Every account gets vault receiving and signing keys in its handle at sign-up, so a vault can
   be handed to it, and its writes can be signed, without changing the handle later.
3. The vault "move" (copy under a new key, check, delete the old) is kept in the vault package
   with a test, though the personal vault no longer needs it.
4. The block format keeps its type byte, and the protocol says that unknown types are passed
   over, so a signed head can be a new type beside the unsigned one.
5. The vault app keeps "the vault open" as a value rather than assuming there is one.

**Why not now:** the write rule (signed versions checked against an access list), groups,
revocation that copies vaults, and the screens to manage it are several weeks, and they sit on
organizations, which sit on Part A. Nothing above is hard to reach from where Part A leaves off.
