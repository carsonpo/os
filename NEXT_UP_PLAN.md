# OS: Next-Up Architecture & Product Plan

**Date:** 2026-12-14  
**Scope:** Platform reliability (eliminating session/UI jank), ID OS global encrypted API keys, shared OpenRouter explorer & provider switcher, Mail two-way Gmail/Google Workspace sync & full filtering rules, OptChat v3 (cache-optimal, zero-bottleneck handoffs, cost modeling), `climb.os.software` (generalized autonomous hill-climbing), `code.os.software` (multi-folder remote coding agents), `chat.os.software` UX overhaul, shared OS/Mote UI architecture, and upstream Mote improvements.  
**Sources inspected:** `~/os` (`PLAN.md`, `docs/PROTOCOL.md`, `docs/SCOPE-2026-12-OSID.md`, `apps/*`, `packages/*`, `MOTE_PROMPT.md`), `~/mote` (`kit/*`, `docs/*`), `~/megaclimb` (`PLAN.md`, `HANDOFF-2026-12-13.md`, `src/*`, `app.mote`), `~/codo` (conmigo: `optchat.md`, `apps/server/src/*`), and `~/optchat_feedback.md`.

---

## Executive Summary & Architectural Thesis

OS has already proven its core cryptographic and architectural foundations: `osid/v1` (passkey PRF + two-layer slots + 12-word phrase), per-app derived keys (`AK_app`), hash-chained encrypted journals (`packages/journal`), and zero-knowledge apps running on Mote + PlanetScale Postgres.

The next stage turns these working primitives into a **daily-driver, cohesive personal computing suite** across six connected pillars:

1. **Zero-Jank Core (`packages/session`, `packages/journal`, `apps/id`, `apps/mail`)**: Fix silent cookie-expiry blank screens, unify automatic Ed25519 challenge-sign session recovery across *every* app, add visibility/reconnect refreshes, sync device preferences across origins, and replace placeholder mobile controls with real sheets.
2. **Encrypted Global AI & API Layer (`apps/id`, `packages/openrouter`)**: Store the user's OpenRouter, Firecrawl, Exa.ai, and custom API keys **once** in ID OS—encrypted end-to-end and projected per-app under `AK_app`—paired with a flagship **Shared OpenRouter Explorer & Provider Whitelist Modal** enriched with Artificial Analysis Intelligence Index scores and live workload cost simulation.
3. **Production-Grade Mail (`apps/mail`, `packages/rules`)**: Two-way Gmail / Google Workspace sync using **user-owned credentials** (zero global OAuth audit, zero plaintext on OS servers) plus full completion of `PLAN.md §8` filtering rules (client-side OpenRouter compilation, full-body & `schema.org` field extractors, DMARC safety fix, local 10-label fastText classifier, suggestion thresholds, and per-sender corrections).
4. **OptChat v3 (`packages/optchat`)**: Integrate every insight from `~/optchat_feedback.md`, eliminate the destructive 20-minute wall-clock rollover, introduce **Token-Budget Rolling + Frozen-Prefix Compaction + Working-Set Carry-Forward** to preserve 70–85% KV prompt-cache hits across rollovers with zero prose-handoff pause, and ship a live **Expected Cost-per-Request Calculator** for Main, Subagent, and Compactor roles.
5. **Unified Remote Agent Platform (`os-daemon` + `code.os.software` + `climb.os.software`)**: Consolidate Conmigo (`~/codo`) and Megaclimb (`~/megaclimb`) onto **one E2EE OSID-linked daemon** (`os-daemon` + Rust `liaison`). Prune Conmigo's non-coding bloat and add **multi-folder/multi-repo workspaces** for `code.os.software`. Generalize Megaclimb into **`climb.os.software`**—supporting arbitrary optimization objectives, pluggable cloud compute connectors, custom tools/MCP servers, multi-tier budgets, and an **LLM-Assisted Climb Architect** setup wizard.
6. **Visual Continuity & Mote Kit Alignment (`packages/ui`, `apps/chat`, `~/mote`)**: Remove `packages/ui` component name collisions with Mote's built-in kit (`Tool`, `Field`, `Empty`, `Button`), introduce a shared `OsShell` app rail/tab bar, and completely rebuild `chat.os.software` on Mote's rich AI/Chat kit components.

```
                         ┌─────────────────────────────────────┐
                         │         id.os.software (MK)         │
                         │  OSID · Passkeys · Global API Keys  │
                         │  (OpenRouter, Firecrawl, Exa, AA)   │
                         │  & OpenRouter Model/Provider Prefs  │
                         └──────────────────┬──────────────────┘
                                            │ Scoped AK_app + Sealed Integration Projections
           ┌────────────────┬───────────────┼───────────────┬────────────────┐
           ▼                ▼               ▼               ▼                ▼
    mail.os.software  chat.os.software  vault / msg   code.os.software  climb.os.software
    · Gmail 2-way     · Mote AI Kit     · E2EE Vault  · Multi-folder    · Arbitrary Climb
    · Full Rules +    · OR Explorer     · E2EE DM     · OptChat v3      · Climb Architect
      Local Classifier· Firecrawl/Exa                 · Diff/Land/PTY   · Ladder + Fleet
                      · Optional OptChat                     │                 │
                                                             └────────┬────────┘
                                                                      ▼ E2EE X25519+AES-GCM Relay
                                                      ┌───────────────────────────────┐
                                                      │   os-daemon + Rust liaison    │
                                                      │  OptChat v3 · Redact Gateway  │
                                                      │  MCP · Fleet · Worktrees · PTY│
                                                      │  (Optional Gmail BG Sync)     │
                                                      └───────────────────────────────┘
```

---

## 1. Platform Reliability: Eliminating Session & UI Jank

### 1.1 Exact Root Causes Found in the Codebase

Direct inspection of `apps/mail`, `apps/id`, `apps/chat`, `apps/vault`, `packages/session`, and `packages/journal` revealed **seven concrete bugs** causing the "blank UI on login timeout" and "ID OS only updates after refresh" behavior:

| # | Symptom | Exact Code Location | Root Cause |
|---|---|---|---|
| 1 | **Blank inbox / blank chat when HTTP session cookie expires** | `packages/journal/follow.mote:77,119`; `apps/mail/sync.mote:78,125-126` | `entries(...) else err => []`, `head(...) else 0`, `arrivals(...) else []`, and `objGet(...) else err => none` **swallow HTTP 401/auth errors identically to empty data**. When `keepOpen()` restores client keys from IndexedDB (12h TTL) after the server cookie expired or server restarted, `mailSignedIn()` is `true` while every server call silently returns `[]` → UI renders `"Nothing here"`. |
| 2 | **Race condition on Mail reload** | `apps/mail/session.mote:119-125` | `openKeptMail()` calls `startMailbox()` (which fires `syncJournal()`) **before** `ensureSession()` re-authenticates the server cookie. The initial sync runs unauthenticated and silently fails. |
| 3 | **Zero automatic re-auth in `chat`, `vault`, `messenger`** | `packages/session/member.mote`, `packages/session/appsignin.mote` | `member.mote` lacks `appChallenge` / `signInSigned` entirely! Only `apps/mail` implements signed challenge re-auth. If a cookie expires in Chat, Vault, or Messenger while client keys are kept, the app silently breaks until manual lock + full ID handoff. |
| 4 | **No mid-session wake-up / focus recovery** | All apps | `ensureSession()` only runs once at page boot. Leaving a tab open overnight, waking a Mac from sleep, or switching back to an iOS PWA after cookie expiry never re-checks session health or reconnects `live` streams. |
| 5 | **ID OS shows blank/stale account until manual refresh** | `apps/id/accountpage.mote:16-18,141-143`; `apps/id/session.mote:170-180,529-535` | `loadAccount()` only runs once when `idMk` changes; it does not catch auth failure to set `idStale = true` (only `giveGrant()` sets `idStale`). When `openKeptId()` restores `idMk` with an expired server cookie, `myAccount()` fails, leaving `acct = none` (empty passkeys/sessions). Also, `acct` is a one-shot `state`, not `live` and never refreshed on focus/visibility. |
| 6 | **"Stay unlocked" setting doesn't apply to other apps** | `packages/session/keep.mote:25-36` | `keepSetLimit` writes `kept-limit` into `id.os.software`'s IndexedDB. Because IndexedDB is origin-scoped, `mail`, `chat`, `vault`, and `messenger` never see the user's chosen limit and stay hardcoded at 12 hours. |
| 7 | **Broken mobile Mailboxes button & missing loading state** | `apps/mail/screens.mote:116,122-123` | On phones, the hamburger icon runs `folder = folder == "inbox" ? "archive" : "inbox"` instead of opening a folder/navigation sheet. And `"Nothing here"` displays while `journalSyncing` is still loading initial mail. |

### 1.2 Architecture Fix: Unified Session Lifecycle & Sync State Machine

#### A. Promote Signed App Re-Auth into `packages/session` (All Apps)
Every keyed app (`mail`, `chat`, `vault`, `messenger`, `code`, `climb`) must support silent, zero-touch cookie re-authentication using its certified app signing key (`aSign` in the app's keyring) whenever client keys are unlocked:

1. **Add `"chat"` and `"climb"` to `osidKeyedApps()`** in `packages/crypto/osid.mote` (alongside `mail`, `messenger`, `vault`, `code`), so every app gets a certified Ed25519 app signing key in the user's handle and app keyring at sign-up (with lazy one-time migration/provisioning from `id.os.software` for existing accounts).
2. **Move `appChallenge(account)` and `signInSigned(account, challenge, sig)` into `packages/session/member.mote`**, verified against the account's signed handle record fetched from `ID_BACKEND`.
3. **Add `sessionEnsure()` to `packages/session/appsignin.mote`** (and share it with `apps/mail` so Mail stops carrying duplicate session code):
   - Always runs **before** the first `journalSync()` on `openKept` / `appUnlock` (while still showing the local encrypted cache immediately for instant 0ms perceived boot!).
   - Deduplicated via an in-flight mutex (`sessionChecking`) so concurrent failed calls trigger exactly **one** challenge-sign round-trip.
   - Automatically triggered on:
     - Boot (`openKept` / `appUnlock`),
     - Any `server fn` failing with `err.kind == "signin"` / `"auth"` (HTTP 401),
     - `screen.visible` returning to `true` after >60s hidden, or browser `online` event,
     - A periodic 5-minute heartbeat while visible.
   - If `signInSigned` fails because the account was explicitly signed out everywhere or keys were rotated: **never clear the screen silently**. Transition cleanly to `sessionState = "reauth_needed"` and show a clear non-destructive banner + modal: *"Your session ended. Touch your passkey to reconnect"* (keeping cached mail/chats readable read-only if offline, or locking cleanly if explicitly revoked).

#### B. Strict Error Classification in `packages/journal/follow.mote`
Eliminate blanket `else err => []` error swallowing everywhere:

```
state syncStatus: "idle" | "booting" | "syncing" | "ready" | "reauth" | "offline" | "error"
```

- When `entries()`, `head()`, `append()`, or `arrivals()` fails:
  - Inspect `err.kind`:
    - `"signin"` / `"auth"` → set `syncStatus = "reauth"`, invoke `sessionEnsure()`, and **automatically retry** the sync once the cookie is refreshed.
    - `"offline"` / network failure → set `syncStatus = "offline"`, keep displaying the local sealed cache, show subtle non-blocking `"Offline · showing cached data"` pill, auto-retry on `online`.
    - `"server"` / other → set `syncStatus = "error"`, surface explicit retry button (`"Couldn't sync right now · Retry"`).
- **Never render `"Nothing here"` while `syncStatus` is `"booting"` or `"syncing"`**: show a crisp 4-row `Skeleton` loader when cache is empty, or show cached items with a subtle top-bar sync indicator when cache is present.

#### C. Fixing `apps/id` Staleness & Cross-Origin Settings
1. **Live Account State (`apps/id`)**:
   - Add `live myAccountLive: AccountSeen?` (or a `live accountRev: number` revision counter bumped on passkey add/rename/remove, session sign-in/out, credential change, or API key update) so `id.os.software` updates **instantaneously without page refresh** across all open tabs and devices.
   - On `openKeptId()` and on `screen.visible` becoming `true`: call `whoAmI()` / `myAccount()`. If it returns `signin`/`auth` failure:
     - **If `suKeys` is in memory (kept session)**: Can `id.os.software` silently re-authenticate? No—by protocol design (`PROTOCOL §3.1`), `id.os.software` login requires a passkey assertion because `id` holds `MK`. Therefore, immediately set `idStale = true`, show a crisp, non-janky `"Session timed out — touch your passkey to continue"` screen (one-tap `unlockHere` button focused and ready!), and upon unlock immediately resume the exact route or pending grant.
2. **Cross-Origin `keptLimit` Propagation**:
   - Store `keptLimitMs` inside the account's encrypted **User Preferences** payload (see Section 2) sealed per-app under `AK_app`, AND include it in the `osidGrantAnswer` payload. When any app boots or syncs its encrypted settings, it updates its local `kept-limit` automatically.

#### D. Fixing Mobile Mail UX Jank
- Replace the hardcoded `inbox ↔ archive` toggle in `apps/mail/screens.mote:116` with Mote kit's `Sheet side="left"` containing the full `Folders` list (including custom rule folders, unified/per-mailbox switcher, Rules, Gmail sync status, Search index status, and Lock).
- Add pull-to-refresh / explicit Refresh button in the pane header, toast confirmations on archive/delete/undo, and clear empty-state vs loading-state separation.

---

## 2. ID OS Global Encrypted API Keys & Integrations

### 2.1 Goal & Security Invariants

Users should enter their **OpenRouter**, **Firecrawl**, **Exa.ai**, **Artificial Analysis** (optional), and custom API keys **once** in `id.os.software`—and every authorized OS app (`chat`, `mail`, `code`, `climb`) should use them seamlessly on every device **without OS servers ever seeing a single plaintext key**.

**Invariants (preserving `PLAN.md §26`):**
1. No API key ever leaves a browser unencrypted to any OS server (`id`, `mail`, `chat`, `code`, `climb`).
2. `id.os.software` remains the sole origin holding `MK` and editing the master credential store.
3. **Least-privilege blast radius**: Each app only receives the keys explicitly scoped to it. An XSS in `mail.os.software` cannot decrypt `climb`'s cloud keys or `code`'s SSH/API tokens.
4. **Zero extra passkey prompts**: Updating a key in `id.os.software` propagates automatically to all signed-in apps and devices on their next sync / `live` tick.

### 2.2 Cryptographic Design (`osid/v1` Scoped Secret Projections)

Instead of putting a single shared key across all apps (which breaks origin isolation), `id.os.software` acts as an **encrypted fan-out hub** using keys it already has (`MK` → `AK_app`):

1. **Master Integrations Document (owned by `id.os.software`)**:
   - Stored on `apps/id` back end in a new model `AccountSecrets { account: string key, rev: number, ct: bytes, at: time }`.
   - Encrypted client-side in `id.os.software` using `osSealSmall` / `osSealLarge` under `HKDF(AK_id, "osid/v1", "integrations-master", 32)` with AAD `"osid/v1/integrations/master" ‖ account`.
   - Plaintext JSON schema:
     ```json
     {
       "v": 1,
       "prefs": {
         "keptLimitMs": 43200000,
         "theme": "system"
       },
       "keys": {
         "openrouter": {
           "key": "sk-or-v1-...",
           "label": "Personal OpenRouter",
           "apps": ["chat", "mail", "code", "climb"],
           "updatedAt": 1797260000000
         },
         "firecrawl": {
           "key": "fc-...",
           "apps": ["chat", "code", "climb"],
           "updatedAt": 1797260000000
         },
         "exa": {
           "key": "exa-...",
           "apps": ["chat", "code", "climb"],
           "updatedAt": 1797260000000
         },
         "artificial_analysis": {
           "key": "aa-...",
           "apps": ["id", "chat", "code", "climb"],
           "updatedAt": 1797260000000
         }
       },
       "openrouterConfig": {
         "defaultChatModel": "anthropic/claude-sonnet-4.5",
         "defaultRuleModel": "google/gemini-2.5-flash",
         "favorites": ["anthropic/claude-sonnet-4.5", "deepseek/deepseek-v4.1-flash-1017"],
         "providerRules": {
           "deepseek/deepseek-v4.1-flash-1017": {
             "only": ["modal", "fireworks", "together"],
             "order": ["modal", "fireworks", "together"],
             "allowFallbacks": false,
             "zdrOnly": false
           }
         },
         "globalZdrOnly": false,
         "globalIgnoreProviders": []
       },
       "custom": [
         {
           "id": "k_01...",
           "name": "NEBIUS_TOKEN",
           "value": "...",
           "apps": ["climb", "code"]
         }
       ]
     }
     ```

2. **Per-App Scoped Projections (`AppSecrets` model on `apps/id`)**:
   - Model on `apps/id`: `AppSecrets { key: string key /* account/app */, rev: number, ct: bytes, at: time }`.
   - Whenever the user saves changes in `id.os.software`:
     - The `id.os.software` page builds a filtered JSON projection for each app (`chat`, `mail`, `code`, `climb`, `vault`, `messenger`) containing **only** the `prefs`, `openrouterConfig` (if relevant), and `keys`/`custom` entries whose `apps` array includes that app.
     - It seals each projection under `K_proj = HKDF(AK_app, "osid/v1", "integrations", 32)` with AAD `"osid/v1/integrations/app/" ‖ app ‖ 0x00 ‖ account`.
     - It submits `{ masterCt, projections: [{app, ct}] }` in one atomic `server fn secretsSave(...)` call (requiring signed-in session + Ed25519 signature over `H(masterCt ‖ projections)` per `PROTOCOL §3.4`).

3. **Consuming Secrets in Every App (`packages/session/integrations.mote`)**:
   - Each app's back end exposes `server fn myIntegrations(): {rev: number, ct: bytes}? requires signedIn` backed by a peer call (`extern server fn appSecretsOf(account, app) at env("ID_BACKEND")`) + a `live integrationsRev` trigger when `id` pushes invalidation (or polled on focus/sync).
   - The app page decrypts `ct` locally using `HKDF(AK_app, "osid/v1", "integrations", 32)` into memory (and caches the ciphertext locally under `deviceSecretKey` for offline use).
   - **Browser-direct API calls**: `chat` and `mail` call `https://openrouter.ai`, `https://api.firecrawl.dev`, and `https://api.exa.ai` directly from the browser (`policy=strict` `connect=` allowlist) with the decrypted key in memory.
   - **Daemon-based apps (`code`, `climb`)**: When the browser opens an E2EE session with the user's linked `os-daemon`, it sends an encrypted frame `{t: "secrets_sync", rev, keys: {openrouter, firecrawl, exa, ...}, openrouterConfig}` which the daemon holds in **memory only** (and registers immediately in its redactor corpus so the key can never leak to logs, terminals, or model prompts!). Local daemon `.env` remains an optional override.
   - **Migration of `apps/chat`'s existing `SyncedKey`**: Deprecate per-app OpenRouter key entry in `apps/chat` in favor of reading from ID OS (with a 1-click "Import existing key into ID OS" banner if a local key exists, plus a link straight to `id.os.software/integrations`).

### 2.3 ID OS UI: "AI & Integrations" Page (`/integrations`)

Add a clean navigation strip in `id.os.software` (`Account` · `AI & Keys` · `Apps`):
- **OpenRouter Section**:
  - Key input (masked, live "Test Key" button calling `GET https://openrouter.ai/api/v1/auth/key` directly from browser to display account credit balance, rate limit tier, and key label!).
  - **"Explore Models & Providers"** button → launches the **Shared OpenRouter Explorer Modal** (Section 3) to configure global defaults, favorites, and per-model provider whitelists!
  - Per-app permission checkboxes (`Chat`, `Mail Rules`, `Code`, `Climb`).
- **Search & Web Extraction APIs**:
  - **Firecrawl** (`fc-...`) — live test button, description ("Page scraping & markdown extraction for Chat, Code, and Climb researchers"), per-app toggles.
  - **Exa.ai** (`exa-...`) — live test button, description ("Neural & code search for deep research, docs lookup, and Climb researchers"), per-app toggles.
  - **Artificial Analysis** (optional) — key input if user wants direct refresh beyond OS's cached leaderboard snapshot.
- **Custom Secrets (for Code & Climb)**:
  - Key/value rows with app scoping (`Code`, `Climb`) for MCP bearer tokens or cloud provider tokens (synced E2EE to the user's daemon and auto-registered in the daemon's redactor).

---

## 3. Shared OpenRouter Explorer, Provider Whitelisting & Cost Simulator

### 3.1 Architecture & Data Sources (`packages/openrouter/`)

Build a reusable Mote package `packages/openrouter/` used across `id`, `chat`, `mail`, `code`, and `climb`:

1. **OpenRouter Catalog (`GET https://openrouter.ai/api/v1/models`)** — fetched directly by the browser, cached in IndexedDB for 30 minutes:
   - Extracts `id`, `name`, `description`, `context_length`, `architecture` (modalities: text/image/audio/file), `pricing` (`prompt`, `completion`, `input_cache_read`, `input_cache_write`, `request`), `supported_parameters` (`tools`, `structured_outputs`, `reasoning`, `include_reasoning`), `top_provider`.
2. **Per-Model Provider Endpoints (`GET https://openrouter.ai/api/v1/models/{author}/{slug}/endpoints`)** — lazy-fetched when a user selects/inspects a model (cached 15 min in memory/IDB):
   - Extracts every hosting provider endpoint: `provider_name` / slug (e.g., `anthropic`, `google-vertex`, `google-ai-studio`, `modal`, `fireworks`, `together`, `bedrock`, `deepinfra`), `context_length`, `max_completion_tokens`, `quantization` (`bf16`, `fp8`, `int4`, etc.), `pricing` (exact per-provider input/output/cache-read/cache-write), `supported_parameters`, `status` (uptime/latency/throughput when present), and ZDR / data-retention flags.
3. **Artificial Analysis Intelligence Index**:
   - Artificial Analysis serves `GET https://artificialanalysis.ai/api/v2/language/models` (requires `x-api-key`).
   - **Data delivery without exposing user identity**:
     - `apps/id` runs a small scheduled `server at` job (every 6 hours) fetching the public benchmark table using a single operator AA API key (or reading a committed fallback snapshot when offline) and serves it at a public, cacheable, unauthenticated JSON route `GET https://id.os.software/v1/aa-index` (with CORS for `*.os.software`).
     - Includes a curated + fuzzy **Model ID Mapper** (`packages/openrouter/aa-map.json`) mapping AA model slugs to OpenRouter model IDs (handling version suffixes like `-20250929`, `:thinking`, etc.).
     - Exposes: `intelligenceIndex` (composite score + version), `codingIndex`, `mathIndex`, `reasoningIndex`, `medianTokPerSec`, `medianTtftSec`, `updatedAt`.
     - If the user provides their own AA key in ID OS, the client can optionally refresh directly.

### 3.2 Workload Pricing Simulator

Pricing per million tokens is hard to intuit—especially when prompt caching changes effective cost by 5–10×! The modal includes an interactive **Workload Bar** right at the top:

| Workload Preset | Input Tokens | Cache Hit % | Output Tokens | Reasoning Tokens | Why It Matters |
|---|---|---|---|---|---|
| **Quick Chat** | 2,000 | 0% | 600 | 0 | Everyday Q&A in `chat.os.software` |
| **Long Context / Doc** | 40,000 | 50% | 1,500 | 500 | Multi-turn doc analysis in Chat |
| **Coding Agent (OptChat)** | 64,000 | 85% | 1,200 | 1,500 | Typical cached step in `code` / `climb` |
| **Compactor / Summarizer** | 48,000 | 92% | 250 | 400 | OptChat background tree compaction |
| **Custom** | Slider (1k–200k) | Slider (0–98%) | Slider (100–16k) | Slider (0–16k) | Live what-if analysis |

For every model (and every individual provider endpoint inside the detail pane!), compute:

$$\text{EstCost} = \frac{T_{\text{in}}(1 - h) \cdot P_{\text{cw/in}} + T_{\text{in}} \cdot h \cdot P_{\text{cr}} + (T_{\text{out}} + T_{\text{reason}}) \cdot P_{\text{out}}}{10^6}$$

*(Where $P_{\text{cr}} = P_{\text{in}}$ if the provider does not support prompt caching, visually flagged with an amber `"No cache"` badge so users immediately see why a "cheap" provider without caching costs 4× more for agents!)*

### 3.3 Modal UX: Desktop & Mobile Specification

Built on Mote's `Dialog` (desktop, `min(1040px, 94vw)` × `min(760px, 88vh)`) and full-height `Sheet side="bottom"` (phone, `<640px`), adhering strictly to OS's monochrome quiet aesthetic (`PLAN.md §12`):

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│  Models & Providers                              [Workload: Coding Agent ▾]  [✕] │
│  [ 🔍 Search 450+ models… ]  [★ Favs] [Tools] [Vision] [Reasoning] [Cache] [ZDR] │
│  Sort: [Intelligence Index ↓ ▾]                  Showing 84 models · AA Index v5 │
├────────────────────────────────────────┬─────────────────────────────────────────┤
│ MODEL LIST (fast filtered scroll)      │ MODEL INSPECTOR: Claude Sonnet 4.5      │
│                                        │ anthropic/claude-sonnet-4.5 · ★         │
│ ★ Claude Sonnet 4.5        IQ 74       │                                         │
│   200k · Cache · Tools    $0.031/req   │  IQ Index   Coding    Math    Speed     │
│ ────────────────────────────────────── │    74        79        71     82 t/s    │
│ ★ Gemini 4 Neon            IQ 78       │                                         │
│   1M · Cache · Vision     $0.019/req   │  WORKLOAD COST (Coding Agent: 64k/85%)  │
│ ────────────────────────────────────── │  Selected providers avg: $0.031 / req   │
│   DeepSeek V4.1 Flash      IQ 66       │  Base: $3.00 in · $0.30 cache · $15 out │
│   128k · Cache · Open     $0.004/req   │                                         │
│ ────────────────────────────────────── │  PROVIDERS (Whitelist & Priority Order) │
│   GPT-5.2                  IQ 76       │  [✓] Restrict to checked only (only[])  │
│   256k · Cache · Tools    $0.028/req   │  [ ] Allow fallback if unavailable      │
│   ...                                  │  ┌────────────────────────────────────┐ │
│                                        │  │ ☑ 1. Anthropic  BF16 · Cache · ZDR │ │
│                                        │  │      $0.031/req · 85 t/s · 0.6s    │ │
│                                        │  │ ☑ 2. Bedrock    BF16 · Cache · ZDR │ │
│                                        │  │      $0.031/req · 72 t/s · 0.8s    │ │
│                                        │  │ ☐ 3. Vertex     BF16 · Cache       │ │
│                                        │  │      $0.034/req · 68 t/s · 0.9s    │ │
│                                        │  └────────────────────────────────────┘ │
│                                        │  [Use for this chat] [Set global default]│
└────────────────────────────────────────┴─────────────────────────────────────────┘
```

- **Mobile (<640px)**:
  - Opens as a full-height `Sheet` showing the Search + Filter chips + Workload pill + Compact Model Cards (Name, IQ badge, Workload `$/req`, Cache/Tools icons).
  - Tapping a model's `"Providers / Details"` chevron pushes a slide-over detail view inside the sheet with the IQ breakdown, Workload sliders, and touch-friendly Provider Whitelist toggles + Reorder arrows, with a sticky footer CTA (`"Select Model"`).
- **Wire Enforcement**:
  - Whenever a model with saved provider preferences is called via OpenRouter (in `chat`, `mail`, `code`, or `climb`), the request payload automatically injects:
    ```json
    "provider": {
      "only": ["modal", "fireworks"],
      "order": ["modal", "fireworks"],
      "allow_fallbacks": false,
      "data_collection": "deny" // when ZDR-only enabled
    }
    ```
  - **Cache-Stickiness Guardrail**: When selecting providers for an OptChat role (`code`/`climb`), if the user checks >1 provider without pinning `order` or selects a provider lacking prompt caching, the modal displays a subtle inline note explaining cache-affinity impact.

---

## 4. Mail OS: Two-Way Gmail & Google Workspace Sync (BYO Credentials)

### 4.1 Strategic Design: Why BYO Credentials (No Global OAuth Provider)

Obtaining Google's Restricted Scope verification (`gmail.modify`, `gmail.send`) for a global multi-tenant OAuth app requires annual CASA Tier 2/3 security audits ($15k–$75k/yr) and forces OS to act as an OAuth intermediary. Instead, OS uses **User-Owned Credentials**—aligning with OS's self-hosted, zero-trust ethos:

- **Primary Track — BYO Google Cloud OAuth Client (Gmail REST API v1)**:
  - **Google Workspace users**: Create an **"Internal"** OAuth client in their own GCP project (takes ~3 minutes, **zero Google verification**, **permanent non-expiring refresh tokens**, full Gmail labels, threads, `history.list` incremental sync, send-as, and drafts).
  - **Personal `@gmail.com` users**: Create an **"External" OAuth client in Testing mode** (adding only their own Gmail address as a Test User—**zero verification**!).
    - *Known Google limitation & clean UX handling*: Google expires Testing-mode refresh tokens after **7 days**. Mail OS detects `invalid_grant` cleanly and displays a 1-click **"Reconnect Gmail (2 seconds)"** banner in the mailbox header (since the `client_id`/`client_secret` are already saved encrypted, re-consent takes 2 clicks and resumes from the exact `historyId` with zero data loss!).
- **Secondary Track (Optional Fallback for Personal Gmail / Non-Google) — IMAP/SMTP with App Password (via `os-daemon`)**:
  - For personal Gmail users who don't want a 7-day re-consent (and for Fastmail/iCloud/Proton Bridge/arbitrary IMAP accounts), Google App Passwords never expire. Because browsers cannot open raw TCP/IMAP sockets, IMAP/SMTP sync runs via the user's optional `os-daemon mail-sync` process, sealing messages directly into their OS mailbox.

### 4.2 Zero-Knowledge Sync Architecture: Browser-Direct + Optional Local Daemon

A huge win: **`https://gmail.googleapis.com` and `https://oauth2.googleapis.com/token` support browser CORS!**

This lets us offer **two complementary execution modes** with the exact same sync engine and **zero plaintext ever touching OS servers**:

1. **Mode A: Browser-Direct Sync (Zero Setup Beyond Credentials, Pure Zero-Knowledge)**
   - Add `https://gmail.googleapis.com https://oauth2.googleapis.com` to `apps/mail`'s `policy=strict` `connect=` allowlist.
   - User's Gmail connection config `{email, clientId, clientSecret, refreshToken, historyId, syncCursor}` is sealed under `HKDF(MBK, "os/v1", "gmail-conn", 32)` and stored inside the external mailbox's encrypted journal/settings—**`apps/mail` servers never see the OAuth secret, tokens, or Gmail bodies**.
   - **OAuth Redirect Handling without Server Seeing the Code**:
     - Redirect URI: `https://mail.os.software/gmail/callback` (served purely as a static client route!).
     - PKCE (`code_verifier` + `S256` challenge) + random `state` kept in `db` for the round trip.
     - On callback, the **browser page** reads `?code=...&state=...`, strips the query string from history immediately, and exchanges the code directly against `https://oauth2.googleapis.com/token` from the browser!
     - *(Fallback check: verify during implementation whether Google's Web OAuth token endpoint returns CORS headers for all client types; if Google blocks `client_secret` CORS on certain accounts, fall back cleanly to `os-daemon` local loopback redirect `http://127.0.0.1:<port>/callback` so OS servers STILL never touch tokens!)*
   - While Mail is open, a background worker polls `history.list` every 30–60s (and immediately on window focus / manual refresh).

2. **Mode B: Always-On Background Sync (`os-daemon mail-sync`)**
   - When the browser is closed, browser tabs cannot poll Gmail or trigger push notifications.
   - Users already running `os-daemon` (for `code` or `climb`, or standalone) can toggle **"Background Gmail Sync"**:
     - Browser sends the sealed Gmail credentials + the Gmail mailbox's public receiving keys (`x_pk`, `mlkem_ek`) + `MBK` over E2EE to `os-daemon`.
     - `os-daemon` polls `history.list` (every 30s) or subscribes to user-configured Gmail Pub/Sub, seals new arrivals to the mailbox's hybrid public key, computes local classifier scores, and submits sealed `Arrival` objects + sealed push previews to `mail.os.software`—giving **instant iOS push notifications for Gmail with zero server plaintext!**

### 4.3 Two-Way Sync Protocol & Conflict Semantics

Each connected Gmail account becomes a first-class **`Mailbox`** (leveraging the multi-mailbox schema already built in `apps/mail/mailbox.mote` during `PLAN §24.5.5`!):

- **Mailbox Metadata**: `kind: "gmail"`, `addr: "alice@gmail.com"`, own `MBK`, own journal, own local search index segments.
- **Inbound Sync (`Gmail → OS`)**:
  1. **Initial Backfill**: Fetch newest 500 threads first (so the inbox is immediately usable in <15 seconds!), then backfill older history in background batches (configurable window: 30 days / 1 year / All Mail) with persisted `pageToken` checkpoint so reloads resume seamlessly.
  2. **Incremental Delta**: Call `users/me/history?startHistoryId=<last>` handling `messagesAdded`, `messagesDeleted`, `labelsAdded`, `labelsRemoved`. On HTTP 404 (expired `historyId` > ~7 days old), automatically run a reconciliation window over the last 14 days of message IDs.
  3. **Idempotent Deduplication**: Every imported message records `extId: "gmail:<gmailMsgId>"` and `extThreadId: "gmail:<gmailThreadId>"` in `msg.add`. Duplicate arrivals are skipped deterministically.
  4. **Label & Folder Mapping**:
     - `INBOX` → `inbox`, `SENT` → `sent`, `SPAM` → `spam`, `TRASH` → `trash`, `DRAFT` → `drafts`, no system folder → `archive`.
     - `UNREAD` → `flags.read = false`, `STARRED` → `flags.starred = true`.
     - Custom Gmail labels (`Work/Receipts`) → OS labels (or folders if user opts into Gmail-folder mapping).
  5. **Local Classification & Rules**: Newly arrived Gmail messages in `INBOX` run through the local fastText classifier and OS filtering rules (Section 5)! Any move/label applied by an OS rule **propagates back to Gmail** so Gmail and OS stay in lockstep!
- **Outbound Sync (`OS → Gmail`)**:
  - Journal maintains a local `outbox` of pending Gmail mutations `{opId, gmailId, action, payload, createdAt}`:
    - Read/Unread → `messages.modify({removeLabelIds/addLabelIds: ["UNREAD"]})`
    - Star/Unstar → `STARRED`
    - Archive → `removeLabelIds: ["INBOX"]`
    - Trash → `messages.trash`
    - Move to OS custom folder → ensures matching Gmail label exists (`labels.create`), applies it, and removes `INBOX`
    - Label add/remove → maps to Gmail label ID
  - **Send Mail**: Composing/replying with `From: alice@gmail.com` builds the RFC 5322 MIME message locally (`packages/osmail/compose.mote`), encodes base64url, and posts to `POST gmail/v1/users/me/messages/send` (passing `threadId` on replies!), then seals and appends to the OS Sent journal.
  - **Echo Suppression**: Track `recentPushedOps` (ring buffer of `(gmailId, labelDelta, ts)`) so when the next `history.list` echoes back our own mutation, we don't re-write redundant journal ops.
- **Multi-Mailbox UI (`apps/mail`)**:
  - Left sidebar gains **Unified Inbox** at top, followed by collapsible per-mailbox sections (`you@os.email`, `you@gmail.com`, `you@company.com`) with subtle sync-status dots (`Synced 12s ago` / `Syncing 142/500…` / `Reconnect`).
  - Compose window gains a `From:` selector defaulting to the currently active mailbox (or the recipient address of the message being replied to).
- **Guided BYO Setup Wizard**:
  - Interactive 5-step drawer inside Mail Settings → Accounts → `"Connect Gmail / Google Workspace"`:
    1. Choose account type (**Google Workspace** vs **Personal Gmail**) — explains the exact difference honestly upfront.
    2. Direct deep-link to Google Cloud Console + copyable instructions: Enable Gmail API → Configure Consent Screen → Create Web OAuth Client → Copy exact Redirect URI (`https://mail.os.software/gmail/callback`).
    3. Paste `Client ID` & `Client Secret` (client-side format validation).
    4. Click **"Authorize with Google"** → PKCE consent → instant test fetch of profile + label count.
    5. Choose backfill depth (`Last 90 days` / `1 year` / `All mail`) & whether to run OS Rules on newly synced Gmail mail.

---

## 5. Mail OS: Completing Filtering Rules Properly

### 5.1 Gaps in the Current Implementation vs `PLAN.md §8`

Inspecting `packages/rules/rule.mote`, `apps/mail/rules.mote`, `apps/mail/rulesmake.mote`, and `apps/mail/sync.mote` reveals that rules are currently a minimal prototype:

1. **Broken DMARC Safety Invariant**: `apps/mail/sync.mote:136` runs rules on every inbox arrival **without checking `env.auth.dmarc != "fail"`**, violating `PLAN.md §26 #16`.
2. **Body & Header Tests Don't Actually Work**: `apps/mail/rules.mote:12` passes `factsOfEnvelope(env, "", {})` — so `body` only sees the ~150-char snippet, and `header` tests ALWAYS fail because `headers` is `{}`!
3. **No Local Classifier**: `ruleLabels()` returns `[]`, so none of the 10 soft labels (`person`, `automated`, `transactional`, `promotional`, `newsletter`, `notification`, `pitch`, `asks-reply`, `urgent`, `negative`) exist.
4. **Hardcoded Server AI Key**: `apps/mail/rulesmake.mote` uses server-side `RULES_AI_KEY` + Anthropic instead of the user's OpenRouter key from ID OS.
5. **Missing Field Extractors**: No `schema.org` JSON-LD/Microdata parser, no carrier tracking number extractor, no date extractor, and `amountOf` only scans the 150-char snippet.
6. **Missing Rule Capabilities & UX**: No rule reordering, no `"and stop"` flag, no `mute` notification action, no `time`/`size`/`thread`/`attachment count & size` tests, no suggestion mode (`suggest` vs `act`), no per-sender corrections ("Always/Never for this sender"), no `"Make a rule from this message"` / `"Show it this mistake"`, no `"Approximate"` badge, `toggleNot` exists in code but isn't wired to UI, `brands.json` only has ~25 brands, and `ruleMisses` ignores non-subject clauses.

### 5.2 Complete Implementation Plan

#### A. Client-Side Rule Compiler Using User's OpenRouter Key
- Move compilation from server `compileRule` to **browser-direct OpenRouter structured output** using the user's OpenRouter key from ID OS (with optional fallback to operator server key if configured and user hasn't set OpenRouter).
- Send **only** the natural-language sentence + JSON schema + currently loaded classifier label enum + regex guide (never mail content!).
- Support **multi-rule output** (`rules: Rule[]`) so `"If it's a receipt → Expenses, otherwise → Shopping"` compiles cleanly into two rules (`PLAN §8.7`).
- Add **"Make a rule from this message"** and **"Show it this mistake"** in the message reader overflow menu: opens a transparent consent preview showing the *exact* fields to be shared (`From`, `Subject`, `Attachment filenames`, `List-Id` — never body!) before invoking OpenRouter.

#### B. Full-Message Extraction & Rich Envelope (`packages/rules/fields.mote`)
At arrival (`apps/carrier`), import, and Gmail sync time (inside the browser worker), compute and embed a compact structured `extracted` object inside the encrypted envelope (`env`):
- `headers`: normalized allow-list of rule-relevant headers (`list-id`, `list-unsubscribe`, `auto-submitted`, `reply-to`, `x-mailer`, `x-github-reason`, `precedence`, `feedback-id`).
- `schema`: parsed `schema.org` types & key values from `<script type="application/ld+json">` and microdata (`Order`, `ParcelDelivery`, `FlightReservation`, `EventReservation`, `Invoice` → merchant, orderNumber, totalPrice, currency, trackingNumber, startDate).
- `amounts`: extracted currency amounts with proximity weighting (`total`, `amount due`, `subtotal`, `paid`) over the **full plain-text body** (not just snippet!).
- `tracking`: carrier-validated tracking numbers (UPS `1Z...`, FedEx, USPS, DHL, Amazon TBA).
- `dates`: extracted key dates (delivery/flight/due date).
- `bodyHash` + full body access when running dry-run `"Try it"` or background rule application over cached decrypted bodies!

#### C. Complete Rule Interpreter & Safety Enforcement (`packages/rules/rule.mote`)
- **Enforce `PLAN §26 #16` unconditionally**: In `rulesOn()`, if `env.auth.dmarc == "fail"` (or `auth == "fail"`), immediately return `[]` and skip all rules (add explicit unit + browser test).
- Add missing test types:
  - `field`: `amount` (`gt`, `lt`), `tracking` (`any`, `carrier`), `date` (`within_days`), `schema_type` (`is`).
  - `attachment`: `count_gt`, `size_gt` alongside `any`, `none`, `type`, `ext`, `name_regex`.
  - `thread`: `i_replied`, `i_started`.
  - `time`: `weekday`, `hour_range`, `older_than_days`.
  - `size`: `gt_kb`, `lt_kb`.
- Add missing actions & flags:
  - `mute` (suppresses push notification for this message).
  - `stop: bool` per rule (`"Stop processing more rules when this matches"`).
- **Expand `brands.json`** from ~25 entries to **1,500+ curated brands** (grouped by category: delivery, airlines, shipping, banks, SaaS, retailers, utilities, social) with a small offline script to validate domain syntax and dedupe.
- **Fix `ruleMisses` self-testing**: Have the compiler emit structured test cases `{from, subject, snippet, attachments, labels}` for `match` and `skip`, so the device verifies the *entire* rule tree, not just subject clauses!

#### D. The Local 10-Label Classifier (`packages/rules/classify.mote` + `tools/train/`)
Implement `PLAN §8.1` as a clean, deterministic, ~1.5 MB quantized model running identically on `apps/carrier` (for outside arrivals) and in a browser Web Worker (for E2EE mail, Gmail sync, and imports):
- **Labels (10 independent one-vs-all probabilities)**:
  - Authorship: `person`, `automated`
  - Kind: `transactional`, `promotional`, `newsletter`, `notification`
  - Intent: `pitch`, `asks-reply`, `urgent`
  - Tone: `negative`
- **Features**: Prefixed tokens (`from_dom:`, `from_name:`, `subj:`, `body:` first 2,000 chars, word unigrams + bigrams + character 3–5 subwords) + structural tokens (`has_unsub`, `is_list`, `has_pdf`, `has_ics`, `has_amount`, `has_tracking`, `schema:<type>`).
- **Model binary**: Pruned & int8-quantized fastText matrix + per-label Platt/isotonic calibration table + dual thresholds (`act` ≥ high precision, `suggest` ≥ recall sweet spot) + `modelVersion`. Served as a hashed immutable asset cached by the Service Worker.
- **Offline training pipeline (`tools/train/`)**: Seed mailbox collector + template deduplicator + LLM/Jev weak-labeling + strict **unseen-sender holdout split** + fastText vs tiny 2-layer MLP benchmark (`PLAN §8.9` pass bar: kind labels ≥0.97 precision @ 0.85 recall; soft labels ≥0.80 precision for suggest).
- **Background re-labeling**: When `modelVersion` bumps, browser worker re-scores cached messages at ~500 msgs/sec without network traffic.

#### E. Suggestion Mode, Per-Sender Corrections & Polished Rules UI
- **Dual-Threshold Execution**:
  - Score ≥ `act` (or exact rule with no `label` test): executes automatically; message header displays `"Moved by Delivery orders (sender is DoorDash; not promotional 0.04) · [Undo] [Edit rule]"`.
  - `suggest` ≤ Score < `act`: stays in Inbox; message shows calm suggestion bar: `"Suggested by Delivery orders: Move to Delivery? [Move] [Dismiss]"`.
- **Per-Sender Corrections (`sender.override` journal ops)**:
  - Undoing a rule or dismissing/accepting a suggestion records `{ruleId, senderAddr, verdict: "allow" | "deny"}` in the journal.
  - After 2 corrections for the same sender (or via immediate inline button), offer `"Always apply for <sender>"` / `"Never apply for <sender>"`, adding an exact sender override directly onto the rule.
- **Rules Page Upgrades**:
  - Click any chip to edit in place or toggle `NOT` (wiring `toggleNot`).
  - Reorder rules via up/down arrows (and drag handles on desktop).
  - `"Approximate"` badge on rules relying on body/subject regexes for mail kinds.
  - Multi-folder dry-run & `"Apply to existing mail"` selector (Inbox / Archive / Specific Folder / All Mail).
  - Live match count badge per rule + expandable match/near-miss preview list with click-to-inspect.

---

## 6. OptChat v3: Feedback Integration, Zero-Bottleneck Caching & Cost Modeling

### 6.1 Diagnosis: What Is Broken in `codo` and `megaclimb` Today

Comparing `~/codo/optchat.md` (the original spec), `~/optchat_feedback.md` (real agent feedback on a 416-message view), `~/codo/apps/server/src/conversations/runtime.ts`, and `~/megaclimb/src/optchat.mote` + `loop.mote` exposes **four fundamental flaws**:

1. **Time-Based Rollover (`20 min`) Is the Wrong Axis**:
   - Both `codo` (`ROLLOVER_MS = 20 min`) and `megaclimb` (`loopRollMs = 20 min`) force a rollover on wall-clock time. Note that **`~/codo/optchat.md` NEVER specified a time-based rollover**—it was bolted on for autonomous loops that run without user turns.
   - Consequence: A turn waiting 18 min on a build gets forcibly interrupted with only 12k tokens in context, while a dense tool burst can hit 180k tokens in 3 minutes!
2. **Handoffs Destroy Prompt Prefix Caching (0% Cache Hit!)**:
   - In `megaclimb/src/loop.mote:72-73`: `pieces = [head + "\n\n", ...ocPieces(ocRender(view, nodes))]` puts `head = notebook + orders` **at index 0 before `<chat>`**. Every new verdict or new user message mutates byte 0, **invalidating 100% of the `<chat>` KV cache**!
   - In `megaclimb/src/loop.mote:113`: The handoff call **omits `tools`** from `gwChat`, busting the entire prompt cache on the most expensive step of the turn!
   - Between turns/rollovers, `ocFit()` merges pairs in the middle/start of `<chat>`, shifting every byte after the merge and causing cache misses across fixed char-offset marks `[37500, 60000, 75000]`.
3. **Handoffs Are a Clunky, High-Latency Bottleneck**:
   - The agent is interrupted to write a prose handoff note (wasting a full LLM turn), then stalls waiting on `settle()` (up to 60s), then wakes up cold and spends 2–3 `zoom()` calls rediscovering what it was just looking at!
4. **Incomplete Integration of `~/optchat_feedback.md` in Megaclimb**:
   - `loopOrders` caps at 8,000 bytes and drops *all* orders if one message is oversized (`HANDOFF-2026-12-13.md` §6).
   - `ocRun` only collapses 3+ consecutive calls with identical `sig`, failing completely on alternating poll cycles like `sleep 90 → ps → cat log → sleep 90 → ps → cat log`!
   - `compactPrevious` only checks `m.i - 1`, missing deltas when polling cycles have 2–3 alternating commands.
   - `ocRender` still allows mid-word cuts in compactor retries (`cut = bytes(line).slice(0, limit)` slices mid-word!).

### 6.2 OptChat v3: Complete Integration of `~/optchat_feedback.md`

| Feedback Issue | OptChat v3 Solution (Cleaner Than Megaclimb v2) |
|---|---|
| **1. Duplicated memories mis-tagged as `user`** | Strict code-enforced `kind` enum: `user` (human keystrokes ONLY), `talk`, `tool`, `echo`, `work` (subagent/worker reports), `sys` (harness events), `note` (imported/project memories). Cross-chat/project memories are NEVER re-injected into the message log; they live in a deduplicated `<project-memory>` tool/block. Output validator rejects any compactor summary that prefixes a non-`user` message with `user:`. |
| **2. Real user messages buried in tool/echo blobs** | (a) `user` messages are **never merged** with `tool`/`echo` nodes in levels 0..5 (up to span 64): they always render on their own visually unmistakable line: `202+1\|USER [12-14 18:33Z]: <verbatim or clean summary>`. (b) Recent verbatim user directives (`<recent-orders>`, capped cleanly per-message at 1,500 chars with `[zoom(i, 1) for full]` so one huge paste never drops prior orders!) are placed **AFTER `<chat>`** (in the volatile/semi-volatile tail), **never before `<chat>`**, so typing a user message NEVER busts the `<chat>` cache! |
| **3. Polling loops explode into 50 lines** | (a) **Prevention**: Async tools + job completion events (`wait_job` suspends turn at 0 tokens; no `sleep` tool). (b) **Cycle-Aware Poll Collapse**: Detect repeating cycles of length 1–3 (`[A]×k`, `[A,B]×k`, `[A,B,C]×k`) or consecutive read-only checks whose deltas are `(no change)` and render one compact span: `363–414\|polled build 9× (18:10Z→18:34Z): no change; 366: draft.ptx emitted`. (c) **Lookback Delta Compaction**: `compactPrevious` searches back up to 24 messages for the last `echo` of the same tool `sig` (not just `m.i - 1`), prompting the compactor to emit delta-only summaries. |
| **4. Hard mid-word truncation** | Never slice mid-token. Both retry limit markers (`cutAtClauseBoundary(line, NODE)`) and display clipping break at sentence/clause/word boundaries. Keep the shortest *complete* try even if a few bytes over `NODE` (the view measures actual bytes anyway). |
| **5. Missing timestamps** | Cache-safe immutable timestamps: `[MM-DD HH:MMZ]` on `USER` lines + `── MM-DD HH:00Z ──` hour dividers inside `<chat>`, plus a volatile `[status]` footer at the very end of the final message (`now`, `last msg age`, `active node deadlines`, `running jobs`, `spend`). |
| **6. Verbose repeated +1 tool JSON** | Every `tool` call logs a semantic 1-liner (`tool: bash[h100-8a49] "check build log"`). Exact repeat of an earlier `sig` in view renders `(same as #351)`. `zoom(id, 1)` always returns full raw JSON. |

### 6.3 Eliminating Handoffs as a Bottleneck & Achieving 70–85% Cross-Rollover Prefix Caching

This is the single highest-leverage engineering upgrade for both `code.os.software` and `climb.os.software`:

#### 1. Monotonic Cache-Stability Request Layout
Every LLM request is laid out strictly from **most-immutable → most-volatile**:

```
┌─────────────────────────────────────────────────────────────────────────┐
│ 1. tools[]                 (100% constant across all calls & rollovers) │
│ 2. system prompt           (100% constant: MASTER + VIEW_DOC + static)  │
│ 3. <chat> Frozen Prefix    [BP 1] [BP 2]  ← FROZEN during warm session! │
│ 4. <chat> Mutable Tail     [BP 3]         ← Appends new compacted turns │
│ 5. <notebook> (Climb only) (or after Frozen Prefix if rarely mutated)   │
│ 6. <recent-orders> + [status] + new message / carried working steps     │
│ 7. Active turn steps (assistant + tool results)                [BP 4]   │
└─────────────────────────────────────────────────────────────────────────┘
```
*(BP = explicit `cache_control: {type: "ephemeral"}` on Anthropic; implicit prefix caching on Gemini, OpenAI, and DeepSeek—all benefit identically from monotonic stability!)*

- **Rule**: `tools[]` and `system` are NEVER mutated—even on wrap-up/summary steps (use `tool_choice: "none"` if needed, never omit `tools`).

#### 2. Epoch-Frozen Prefix Compaction ("Pin-the-Prefix")
Why did every rollover previously miss cache? Because `ocFit()` merged pairs deep inside `<chat>`, mutating bytes early in the prefix.

**OptChat v3 introduces a two-zone view with a `freezeIndex`**:
- **Frozen Prefix Zone** (`view[0 .. freezeIdx)`): Up to ~75% of `VIEW_SOFT` (e.g., ~72 KB of a 96 KB view). While the session is active, **`ocFit()` is forbidden from merging any pair inside `view[0 .. freezeIdx)`**. Every byte in this zone stays **100% identical across consecutive turns and rollovers** → guaranteed KV cache hit!
- **Mutable Tail Zone** (`view[freezeIdx .. end)`): New messages append here and `ocFit()` may merge adjacent siblings *within the tail zone only*, allowing total view size to breathe smoothly between `VIEW_SOFT` (e.g., 96 KB) and `VIEW_HARD` (e.g., 128 KB).
- **Periodic Defragment / Rebalance**: Only when the Mutable Tail cannot fit within `VIEW_HARD - FrozenBytes` (happens roughly once every **6–10 rollovers / several hours** of continuous work—or automatically after a >5 min Anthropic / >30 min OpenAI idle gap when the provider cache has already expired anyway!), run a full unconstrained `ocFit()` down to `VIEW_SOFT`, and lock a new `freezeIdx` at ~75% of the freshly balanced view!
- **Result**: Instead of paying a full 64k-token cold cache miss on *every* rollover, 75%+ of the view stays cached across 6–10 consecutive rollovers!

#### 3. Token-Budget Sliding Fold + Working-Set Carry-Forward (Zero Prose Handoff!)
Replace the 20-minute wall-clock timer with **Token-Pressure Folding**:

- Track actual `usage.prompt_tokens` from OpenRouter on every step:
  - `baseTokens` = tokens of `[tools + system + view]` at turn start.
  - `workingTailTokens` = `last_prompt_tokens - baseTokens`.
- **Trigger**: Fold when `workingTailTokens >= WORKING_TAIL_BUDGET` (user-configurable, default **48k tokens**, or when `last_prompt_tokens >= 0.72 * model_context_limit`). Never trigger on elapsed minutes!
- **Continuous Background Compaction**: Because every `talk`/`tool`/`echo` is appended to the OptChat log as each step completes, the background compactor (`pump()`) is **already compacting steps 1..(N-3) while the agent runs step N**!
- **Seamless Carry-Forward Fold (No "Write a Handoff Note" Stall!)**:
  - When `workingTailTokens` crosses the trigger at a clean tool-result boundary:
    1. Keep the **last $K$ turns verbatim** (default: last 2 assistant+tool exchanges, capped at ~8k tokens) as the **Working-Set Carry-Forward**.
    2. Settle only the nodes *before* the carried window (which are already ~95% compacted in the background → takes ~0–2 seconds!).
    3. Build the next request: `[tools][system][Frozen Prefix (CACHED!)][Updated Mutable Tail (now includes compacted steps 1..N-K)][Carried Last K Steps verbatim]`.
    4. Continue the loop seamlessly!
  - **What this achieves**:
    - **No interrupted train of thought** (no wasted LLM turn writing a handoff note).
    - **No 30–60s `settle()` stall** (background compaction stays ahead of the carry window).
    - **No post-handoff `zoom()` thrash** (the files/errors the agent was *just* inspecting are still verbatim in the carried window!).
    - **75%+ KV cache hit** across the fold boundary!
    - **True constant-size memory**: working context oscillates cleanly between `base + 8k` and `base + 48k` forever!

### 6.4 Configurable OptChat Parameters & Live Expected Cost-per-Request Calculator

Expose a clean **OptChat & Cost Control Panel** in both `code.os.software` and `climb.os.software` (linked directly to the Shared OpenRouter Explorer):

| Setting | Default | Range / Options | Effect |
|---|---|---|---|
| **Main Agent Model** | User's choice (OR Explorer) | Any OpenRouter model + provider whitelist | Primary reasoning/coding calls |
| **Subagent Model** | Same as Main (or cheaper fast model) | Any OpenRouter model + provider whitelist | Parallel workers / research subagents |
| **Compactor Model** | `deepseek/deepseek-v4.1-flash` (or user pick) | Any cheap/fast OpenRouter model + whitelist | Background tree compression (~1.3 calls/msg) |
| **OptChat View Budget (`VIEW_SOFT`)** | 96 KB (~32k–48k tok) | 32 KB / 64 KB / 96 KB / 128 KB / 192 KB | Controls how much history stays high-res |
| **Working Tail Budget** | 48k tokens | 16k / 32k / 48k / 64k / 96k | Controls when seamless sliding fold triggers |
| **Carry-Forward Window** | 2 exchanges (~8k tok) | 0 (pure fresh) / 1 / 2 / 3 | Continuity vs context tightness |
| **Node Line Budget (`NODE`)** | 1,024 bytes | 512 B / 1,024 B | Density of each summary line |
| **Reasoning Effort** | Medium (Main) / Low (Compactor) | None / Low / Medium / High | Direct impact on output token cost |

**Live Expected Cost Calculator** (computed in real time from OpenRouter provider pricing):
- **Main Step (in-turn cached)**: `(Sys + View + AvgTail) * P_cache_read + NewToolDelta * P_cache_write + (Out + Reason) * P_out`
- **Main Fold / Turn Start**: `(Sys + 0.78*View) * P_cache_read + (0.22*View + NewMsg) * P_cache_write + (Out + Reason) * P_out`
- **Subagent (per 10-step task)**: Explicitly computes BOTH cases:
  - *Same model & provider as Main*: inherits Frozen Prefix cache!
  - *Different cheaper model*: pays 1 cold read of View, then cached steps—displaying the exact **breakeven step count** where a cheaper subagent beats cache-sharing!
- **Compactor Overhead**: `~1.3 calls/msg` over cached bare `<chat>` view (accounting for ~35% free short nodes).
- **Session Forecast**: Displays `"Est. cost per step ($0.014) · Est. 10-step task ($0.19) · Est. 1-hr autonomous climb worker ($3.40)"` and compares **Live Actual Cost vs Predicted Cost** once running (flagging unexpected cache misses automatically!).

---

## 7. `climb.os.software`: General-Purpose Autonomous Hill-Climbing Platform

### 7.1 Product Vision & Generalization from `megaclimb`

`megaclimb` proved that an autonomous multi-agent hill-climbing loop can produce real systems engineering breakthroughs—when anchored by a **hard deterministic measurement ladder**, an **append-only evidence ledger**, **strict secret redaction**, and **human-only merge gates**.

`climb.os.software` turns that bespoke engine into a **general-purpose Autonomous Optimization Studio** where any user can hill-climb any measurable target: GPU kernels, LLM training runs, Rust/C++ compilers, database query engines, trading/routing algorithms, retrieval/eval pipelines, or web performance.

### 7.2 Core Domain Architecture: `ClimbSpec` (`climb.toml`)

Every Climb is defined by a clean, version-controlled declarative spec (`climb.toml` in the climb's section directory on the user's daemon, mirrored as encrypted state for the UI):

1. **Objective & Series (`[objective]`)**:
   - `name`: e.g., `"DeepSeek-V4.1-Flash AgentX $/Mtok"` or `"SQLite OLAP Query p99"`
   - `primary_metric`: `{ key, label, unit, direction: "up" | "down", format }`
   - `constraints[]`: hard pass/fail service floors (e.g., `correctness == 1.0`, `p90_ttft_ms <= 400`, `tests_failed == 0`).
   - `secondary_metrics[]`: charted alongside primary (throughput, latency, memory, cache hit).
   - `series_fingerprint`: hash of harness + dataset + hardware spec; changing any starts a new series so charts never mix apples and oranges.
   - `lanes[]`: named workstreams (`["kernels", "scheduler", "memory", "compiler"]`) used for parallelism, collision avoidance, and spend-by-lane attribution.

2. **Target Repositories & Protected Paths (`[repos]`)**:
   - Supports **1 to N repos** per climb (trunk pairs/tuples, e.g., `megalang` + `tokendelivery`).
   - Isolated `climb/trunk` and per-experiment worktrees `wt/E0042/<repo>` on branches `climb/E0042`.
   - `protected_paths[]`: harness scripts, golden files, datasets, and evaluator code are mounted/checked read-only to workers and verified from a pinned commit by the gate.
   - **Human-Only Merge Gate**: No agent has a tool to push to `main` or open external PRs. Merging/PRing happens exclusively in the Merge screen with fresh passkey confirmation.

3. **Measurement Ladder (`[[rungs]]`)**:
   - User-defined ordered rungs `L0 .. Ln` (from 3-second static checks to multi-hour authoritative benchmarks):
     - `id`, `name`, `role` (`"sanity" | "directional" | "candidate" | "authoritative"`),
     - `runner` (`"local" | "hub" | "fleet:<profile>"`), `exclusive: bool`, `timeout_sec`,
     - `command` (or MCP tool call), `parser` (JSON stdout schema / regex / custom script returning `{passed, primary, metrics, artifacts[]}`),
     - `controls`: optional automatic A/A noise-band calibration + periodic no-op & known-regression control checks (`megaclimb PLAN §3.4`),
     - **Predicted vs Actual Calibration**: Automatically tracks whether cheap directional rungs agree in sign & magnitude with the authoritative rung and alerts the user + master if directional rungs drift!

4. **Pluggable Cloud & Compute Connectors (`[fleet]`)**:
   - A uniform **Connector Interface** (implemented either as built-in daemon adapters OR as an external MCP/CLI adapter):
     - `list_offers()` → GPU/CPU shapes, regions, live `$/hr`, availability.
     - `create(shape, region, preemptible, deadline_utc, init_script)` → returns node ID + IP + pins Rust `liaison` host key.
     - `list()` → active climb-prefixed nodes (`climb-*` strict namespace isolation so unrelated cloud machines are never touched!).
     - `extend(node_id, new_deadline_utc)` → extends TTL (requires approval if exceeding policy).
     - `destroy(node_id)` → clean teardown.
   - **Built-in Connectors (Tiered rollout)**:
     1. **Local Machine / Static SSH+Liaison Pool** (works on day 1 with zero cloud accounts!).
     2. **Nebius** (ported from `megaclimb/src/fleet.mote`).
     3. **SF Compute** (ported from `megaclimb/src/fleet_sfc.mote` with grid-aligned top-up fix).
     4. **Modal / RunPod / Lambda / Vast.ai / AWS EC2 / GCP / Hetzner** via modular adapter templates + **Custom CLI/MCP Connector** so users can plug in *any* internal cluster, Slurm queue, or cloud!
   - **Mandatory 3-Layer Runaway-Cost Protection**:
     1. Harness hard deadline reaper,
     2. On-node self-destruct timer (`shutdown` / cloud self-delete),
     3. Idle reaper (destroys nodes idle > N minutes, default 15 min).

5. **Custom Tools & MCP Server Registry (`[tools]` & `[[mcp]]`)**:
   - **Core Built-in Tools**:
     - OptChat (`zoom`, `date`), Notebook (`nb_search`, `nb_zoom`, `card`, `verdict`), Experiment Board (`propose`, `revise`, `dispatch`, `tell`, `stop`, `board`, `budget`), Files (`read`, `edit`, `write`, `grep`, `glob`), Async Shell (`bash` with mandatory `title`, background job eventing), Web Research (`Firecrawl` search/fetch + `Exa.ai` neural/code search!).
   - **Custom Declarative CLI Tools** (zero-code tool creation!):
     - User (or the Climb Architect!) defines a tool in `climb.toml`:
       ```toml
       [[tools]]
       name = "flamegraph"
       description = "Profile a benchmark run and return an SVG/PNG flamegraph"
       roles = ["worker"]
       async = true
       runner = "fleet:gpu"
       command = "./scripts/profile.sh --kernel {{kernel}} --out {{artifact_dir}}"
       params = { kernel = { type = "string", required = true } }
       returns_images = ["*.png"]
       ```
     - Any PNG/image returned by a custom tool is **automatically attached as a vision content block** for the agent AND saved to the Experiment Card evidence gallery for the user!
   - **Arbitrary MCP Servers**:
     - Connect Streamable HTTP MCP servers (using Mote's `pkg:mcp/client.mote` or daemon MCP client, e.g., `https://ptx.poole.ai/mcp`, Datadog MCP, GitHub MCP, internal bench MCP) OR local stdio MCP servers on the daemon.
     - Per-role tool allowlist (`master`, `worker`, `reviewer`, `researcher`), automatic secret redaction on every MCP request/response, and optional human-approval gate on mutating MCP tools!

6. **LLM Roles, Multi-Tier Budgets & Governance (`[agents]`, `[budget]`)**:
   - Independent OpenRouter model + provider whitelist + OptChat settings per role: **Master**, **Worker** (up to $N$ parallel), **Cold Reviewer** (sees ONLY diff + card + measurements, never worker chat), **Shallow/Deep Researchers**, **Compactor**, **Optional Judge** (duplicate detection, destructive command check, progress stall check—configurable to *any* fast cheap OpenRouter model, not hardcoded to Jev!).
   - **Granular Budgets (hard-enforced in daemon code)**:
     - Separate & combined caps: `llm_per_exp`, `llm_per_day`, `llm_total`, `compute_per_exp`, `compute_per_day`, `compute_total`, `max_concurrent_nodes`, `max_hourly_burn`.
     - **80% warning push notification**, **100% graceful pause** (finishes active authoritative gates, reaps idle nodes, pauses new dispatches).
     - **Approval Policy**: Configurable switches for what requires 1-tap approval (on-demand nodes, extending node TTL, granting a new secret to a node, exceeding experiment cap, merging to `main`).

### 7.3 The LLM-Assisted Climb Architect (Onboarding & Setup Wizard — PM Deep Dive)

**PM Problem Statement**: Configuring a multi-agent hill-climbing system (North Star, measurement ladder, noise calibration, protected paths, cloud connectors, custom profiler tools, MCP servers, budgets) normally takes days of brittle scripting. If setup feels like writing a 400-line config file, nobody will use `climb.os.software` for new projects.

**PM Solution — The "Climb Architect" Interactive Studio**:
Instead of a blank config form OR an unstructured chat box, the Setup Guide combines a **conversational Architect Agent** (left/top) with a **Live Blueprint & Verification Checklist** (right/bottom), powered by Mote's `Questionnaire`, `Plan`, `Tool`, and `SchemaDisplay` kit components!

#### 5-Stage Guided Flow (~10 Minutes from Zero to Climbing):
1. **Stage 1: Connect Compute & Point at Code**
   - Pick an already-linked `os-daemon` (or pair a new one with a 16-char code).
   - Browse & attach 1+ repos/folders (or start from a template: *GPU Kernel/Inference*, *ML Training/Eval*, *Rust/C++ Performance*, *Prompt/Agent Eval*, *Blank Custom*).
2. **Stage 2: Repo Scan + Structured Interview**
   - Architect runs read-only inspection (`glob`, `read` on README/build files/existing bench scripts) and presents concise interactive `Questionnaire` cards:
     - *North Star*: "I found `benches/throughput.rs` and `scripts/eval.py`. Is your North Star maximizing `tokens/sec` or minimizing `p99_ms`, and what must stay exact?"
     - *Compute*: "Should experiments run locally on `mac-studio`, on an SSH box, or spin up ephemeral cloud GPUs (Nebius / Modal / AWS / etc.)?"
     - *Diagnostic Utilities*: "Your repo has `cargo flamegraph` and `mega trace`. Want me to wrap these as visual worker tools so agents can inspect bottlenecks?"
     - *External Knowledge / MCP*: "Want to attach MCP servers (e.g., PTX ISA docs, docs server) or enable Firecrawl + Exa.ai research?"
3. **Stage 3: Co-Design Ladder, Tools & Protected Paths**
   - Architect generates `climb.toml`, wrapper scripts (`harness/l0_check.sh`, `harness/l1_bench.sh`, `harness/l2_eval.sh`), custom tool definitions, and protected path rules—showing a clean visual diagram of the **Measurement Ladder** and **Agent Role Graph** (`kit/flow.mote`!).
   - User can tweak any rung, click to add an MCP server (live ping + tool discovery checklist), or ask in plain English: *"Also add a memory-usage ceiling of 24 GB and a custom tool to dump assembly."*
4. **Stage 4: Live Flight-Check (Real Dry Run!)**
   - Before spending a dime on autonomous agents, the Architect runs an automated **Flight-Check** right in the wizard:
     - `[✓] L0 Sanity Check` (ran in 4.2s, passed)
     - `[✓] Authoritative Baseline Run` (recorded `P0001`: 142.3 tok/s)
     - `[✓] A/A Noise Calibration` (2 runs matched within ±0.8% → noise band set to 1.2%)
     - `[✓] Custom Tools & MCP Smoke Test` (tested `flamegraph` → preview PNG shown!)
     - `[✓] Cloud Connector Dry-Run` (verified API auth & `climb-*` prefix isolation)
     - `[✓] Protected Paths & Redactor Verified` (simulated write blocked; dummy secret scrubbed)
5. **Stage 5: Model Selection, Cost Forecast & Launch**
   - Embeds the **Shared OpenRouter Explorer** + **OptChat Cost Estimator** per role (Master / Worker / Reviewer / Compactor).
   - Interactive **Budget Slider**: `"Daily Cap: $50 (LLM $20 + Compute $30) · Est. ~18 experiments/day"`.
   - Click **"Arm Push Alerts & Start Climb"** → transitions straight into the live Climb Command Center!

**Re-entrant Tuning**: Anytime mid-climb, the user can click **"Tune Setup with Architect"** to add a new custom tool, attach an MCP server, tighten a service floor, or start a new hardware series cleanly.

### 7.4 Product Manager UX Design: Monitoring & Steering (Desktop, Foldable & Mobile)

**Core Design Principle**: **Glance in 5 seconds → Diagnose in 30 seconds → Steer in 1 sentence → Approve/Merge with total confidence.**

#### Visual Hierarchy & Screen Architecture
- **Persistent Top Command Bar** (always 1 compact strip):
  - Climb Switcher dropdown (`DeepSeek B200` / `Compiler Speed` / `+ New Climb`)
  - **North Star Hero Metric**: `142.3 → 189.4 tok/s (+33.1%)`
  - **Pulse Pill**: `3/4 workers · 1 gate queued · $48/$200 today`
  - **Approval Badge** (amber pulse when >0 approvals wait) + **Pause / Resume** button.
- **Desktop Layout (≥1024px) — 3-Pane Command Center inside `OsShell`**:
  1. **Left Pane (280px) — Experiment Board & Lanes**:
     - Filter chips (`Running`, `Candidate`, `Review`, `Accepted`, `Rejected`, `Valleys`) + Lane filter.
     - Compact cards showing ID (`E0042`), title, lane dot, state pill, delta badge (`+3.4%`), and live spend (`$2.14`).
  2. **Center Pane (Fluid) — Telemetry & Deep Inspector** (tabbed):
     - **Climb Chart** (`kit/charts.mote`): Stepped authoritative trunk line, open-circle directional probes, baseline/reference horizontal lines, toggle `Over Time` vs `By Experiment` vs `Predicted vs Actual Calibration` scatter, metric selector pills.
     - **Experiment Inspector** (opens when any card is clicked): Hypothesis, Prediction vs Measured table, Inline Evidence Gallery (profiler PNGs / flamegraphs / trace comparisons!), Diff viewer, Cost breakdown, Worker's OptChat feed, and direct actions (`Tell Worker`, `Stop`, `Re-queue`, `Promote to Gate`).
     - **Notebook**: Searchable, filterable by `Worked / Failed / Don't Retry`, click any entry to zoom to full card + evidence.
     - **Fleet & Spend**: Active nodes (`$/hr`, countdown timer, GPU utilization, 1-click Extend/Kill), Burn-rate chart (LLM vs Compute), `$/+1% North Star gained`, Spend by Lane & Role.
     - **Merge Center**: Side-by-side comparison of mergeable options (*Whole Trunk*, *Up to Round N*, *Cherry-pick Stack*) vs `main` with passkey-confirmed **Rebase+Verify+Merge** or **Open PR**.
  3. **Right Pane (360px) — Master Feed & Universal Steering**:
     - Clean Master dialogue (user orders pinned visually, verdicts formatted as rich cards, tool loops collapsed to 1-line `Trace` chips).
     - Switcher at top to peek into any Worker's live OptChat feed or inspect its OptChat `<chat>` view.
     - Sticky **Universal Steering Composer**: natural language steering + smart quick-chips (`idea:`, `pause`, `stop E…`, `sync main`).
- **Foldable / Tablet Layout (640–1023px)**:
  - 2-pane split: Left = Chart + Board; Right = Selected Inspector or Master Feed + Composer.
- **Mobile Layout (<640px — Thumb-First PWA)**:
  - Top bar: Climb name + North Star delta + Pause toggle.
  - Bottom 5-tab bar: **Climb** (Chart + Approval Banner + Live Digest) · **Board** (Cards → tap opens Detail `Sheet`) · **Feed** (Master + Composer) · **Fleet/$** (Nodes + Caps) · **More** (Notebook, Merge, Architect/Settings).
  - **Actionable Approval Cards** pinned at the top of *every* tab when waiting (showing exact cost impact, e.g., `"Extend climb-h100-8x-ab12 +2h ($19.40)" → [Approve] [Deny]`).
- **Surgical Web Push Notifications**:
  - Push ONLY on: Approval needed, New Trunk Breakthrough (`> noise band`), Budget 80%/100%, Control/Sanity Failure, Secret Redaction Alert, Climb Paused/Stalled. Never spam on routine worker steps.

---

## 8. `code.os.software`: Remote Coding Agents on the Unified Daemon

### 8.1 Unified Daemon Architecture (`os-daemon`) — Shared with `climb.os.software`

Instead of duplicating Conmigo (`~/codo`) and Megaclimb (`~/megaclimb`), extract a **single modular daemon (`daemon/`)** paired to the user's OSID via `PLAN.md §24.5.8` (16-char pairing code, signed `daemon` record, E2EE X25519+AES-GCM frames over the Mote relay `apps/code` & `apps/climb`—zero plaintext on OS relays):

| Shared Module (`daemon/`) | Origin | Used By |
|---|---|---|
| `link` + `relay-client` (E2EE frames) | New (`PROTOCOL §9`) | `code`, `climb`, optional `mail-sync` |
| `optchat/` (OptChat v3 engine) | Upgraded from `codo` + `megaclimb` | `code`, `climb` |
| `gateway/` (OpenRouter + Redactor + Firecrawl + Exa + MCP) | Merged from `codo/llm` + `megaclimb/gateway,redact` | `code`, `climb` |
| `liaison/` (Rust SSH/exec/fs/pty/fwd + source redaction) | `codo/liaison` + `megaclimb` additions | `code`, `climb` |
| `fleet/` (Pluggable Cloud Connectors + 3-layer reaper) | `codo/fleet` + `megaclimb/fleet*` | `code`, `climb` |
| `git/` (Multi-folder worktrees, Diff, Land, Push) | Upgraded from `codo/conversations/land.ts` | `code`, `climb` |
| `policy/` (Risk rules, optional Judge, Approvals) | `codo/agent/policy.ts` + `approvals.ts` | `code`, `climb` |
| `costs/` (Unified LLM + Compute Ledger) | `codo/costs` + `megaclimb/ledger` | `code`, `climb` |
| `climb/` (Experiment Board, Ladder, Notebook, Architect) | Generalized from `megaclimb/src/*` | `climb` only |

### 8.2 Pruning Conmigo Bloat

When migrating `~/codo/apps/server` into `daemon/`, **permanently drop** all legacy auxiliary features that do not belong in a focused coding agent:
- **Removed**: Regular non-coding chats (`kind: "chat"`, `seed/chat.ts` — handled by `chat.os.software`), `calendar.ts`, `reminders.ts`, `briefings.ts`, standalone `research.ts` UI, `browser.ts` cruft, custom master-password auth (`auth.ts`, `auth-routes.ts`), daily YubiKey arming (`arm.ts`, `webauthn.ts`), local HTTP listener/Cloudflare tunnel management, and single-user assumptions.
- **Kept & Upgraded**: Coding agent loop, OptChat v3, 7-boundary secret redactor, Firecrawl + Exa web/docs lookup tools, Liaison remote execution & PTY, Fleet GPU/CPU provisioning for code tasks, worktrees/Diff/Land/Push, approvals, and cost ledger.

### 8.3 Multi-Folder & Multi-Repo Workspaces

Conmigo currently ties each thread to a single `repo_path` string. Real engineering routinely spans multiple repositories (e.g., `~/os` + `~/mote`, or `megalang` + `tokendelivery`, or `frontend` + `backend`).

**New Workspace & Thread Model**:
- **Workspace (`Workspace`)**: Named project containing **1 to N attached folders** (`folders: WorkspaceFolder[]`), where each folder specifies `{ id, alias, host: "local" | "<node>", path, isGit, role: "primary" | "companion" | "readonly" }`.
  - Reads `SECTION.toml` if present on a host to auto-suggest multi-repo groupings.
  - Users can create a Workspace by browsing local + remote Liaison hosts and checking multiple directories (or clicking `+ Attach Folder` inside an existing workspace/thread!).
- **Thread (`CodeThread`)**:
  - Belongs to a Workspace (or ad-hoc set of folders).
  - **Worktree Mode (default for git repos)** vs **In-Place Mode**:
    - In Worktree Mode, creates a **coordinated worktree set** across all writable git folders: `<repo>/.os/wt/<thread-id>` on branch `os/<slug>-<id>`. Read-only companion folders (e.g., reference repos or docs) are accessible directly without worktrees!
    - Non-git folders are supported cleanly in In-Place Mode.
  - **Agent Tool Scoping**:
    - File tools (`read`, `edit`, `write`, `grep`, `glob`) accept an optional `folder` alias (e.g., `folder: "mote", path: "kit/chat.mote"`) or unambiguous prefixed paths (`mote/kit/chat.mote`), strictly jailed to the thread's attached folder roots!
    - `bash` runs in the primary folder by default with `cwd` selectable per attached folder or remote node (`node: "h100-1"`).
  - **Coordinated Multi-Repo Diff, Land & Push**:
    - The Diff panel groups changed files by folder/repo (`os (4 files)` · `mote (2 files)`).
    - **Land** lets the user land all repos together or cherry-pick per repo (checking clean working trees, rebasing/merging onto each repo's base branch, running optional per-repo checks before landing).

### 8.4 Product Manager UX Design for `code.os.software` (Desktop & Mobile)

**Core PM Goal**: Feel as immediate and calm as a native IDE agent on desktop, and as effortless as messaging a senior engineer on mobile—with zero context rot and full transparency into cost & cache efficiency.

#### Desktop Layout (3-Zone Command Workspace inside `OsShell`)
1. **Left Sidebar (264px, collapsible)**:
   - **Machines Pill**: Connected daemons (`mac-studio ●`, `hub ●`, `+ Link Machine`) + active ephemeral cloud nodes if any.
   - **Workspaces & Threads**: Grouped by Workspace (showing folder pills like `os + mote`), threads sorted by recency with crisp status indicators:
     - Pulsing dot = Agent running
     - Amber dot = Waiting on your approval
     - Green check = Diff ready to land
   - **`+ New Thread`** CTA → fast modal: pick Workspace (or multi-select folders), toggle `Isolated Worktree` vs `In-Place`, choose **OptChat/Model Preset** (with live `$/step` estimate!).
2. **Center Pane — Live Coding Stream**:
   - **Compact Header (52px)**: Thread title, attached folder chips (`os` `mote`), branch chip (`os/gmail-sync`), **Model & OptChat Pill** (shows `Sonnet 4.5 · 86% cached · $0.42` — click opens **Shared OpenRouter Explorer + OptChat Cost & Context Config**!), `Ask / Auto` policy toggle, `Pause / Stop`.
   - **Conversation Stream** (built 100% on Mote's `kit/chat.mote` & `kit/code.mote`):
     - User messages & mid-run steering notes clearly separated.
     - Collapsible `Reasoning` blocks (live streaming duration).
     - Structured `Tool` cards (`edit`, `bash`, `grep`, `web_search`, `mcp`) showing 1-line summary (`bash[os] "mote check apps/mail" · 0.8s ✓`) expandable to full output/diff.
     - **Live Background Job Cards** (builds/tests running async with live log tail + `[Kill]` button).
     - **Subagent Activity Tree**: Parallel subagents shown as compact live status rows (`[sub-a] Auditing mail/sync.mote · 4 steps · $0.06 · running`)—tap to expand full subagent trace without cluttering the main feed!
     - **Inline Approval Cards** (`kit/chat.mote` `Confirmation`): Shows exact command, target folder/host, risk reason, and `[Allow Once] [Allow for Thread] [Deny + Tell Why]`.
   - **Sticky Composer (`PromptInput`)**:
     - `@` autocomplete for files & folders across ALL attached folders.
     - Image/screenshot drop & paste (e.g., paste a UI bug screenshot straight to the coding agent!).
     - While agent is running, placeholder switches cleanly to `"Steer agent at next tool step…"` with a visible **Queued Steering Pill** (`Queue` component) that you can edit/cancel before pickup.
     - Voice-to-text button (`speech.listen`) for fast mobile/desk steering.
3. **Right Workbench Pane (Resizable, 4 Tabs — toggleable)**:
   - **Diff & Land**: Multi-repo changed files tree + syntax-highlighted unified/split diff (`Highlight` with `marks`) + per-repo `[Land]` / `[Push]` / `[Discard]`.
   - **Files**: Multi-folder `FileTree` + Mote `editor` widget (quick manual edits or inspecting agent changes).
   - **Terminal**: Real PTY (`terminal` widget over Liaison), switchable across attached folders & cloud nodes.
   - **Memory & Cost**: Live **OptChat Tree Inspector** (see the exact `<chat>` view, Frozen Prefix boundary, click any `id+n` line to zoom!), live **Cache Hit %** chart, and **Actual vs Expected Cost** breakdown (Main / Subagents / Compactor).

#### Mobile Layout (<640px)
- Bottom tabs: **Threads** · **Chat** · **Diff [count]** · **Approvals [badge]** · **Term/Files**.
- Sticky top approval banner whenever a command needs sign-off; 1-tap approve directly from push notification or top bar.
- Long tool outputs stay collapsed by default with a tap-to-open `Sheet` so scrolling never gets hijacked.

---

## 9. Visual Continuity, Mote UI Kit Alignment & Upgrading `chat.os.software`

### 9.1 Resolving `packages/ui` vs Mote Built-In Kit Collisions

Inspection of `packages/ui/ui.mote` and `mote/docs/kit.md` uncovered a critical architectural snag: Mote resolves capitalized component names locally before falling back to `~/mote/kit/`, and **local components override kit components globally inside the app** (even inside other kit components!).

Currently, `packages/ui/ui.mote` defines:
- `component Tool(glyph, label, press)` → **collides with `kit/chat.mote`'s `Tool(open, defaultOpen, state)`** (AI tool call card)!
- `component Field(value, placeholder, type, code)` → **collides with `kit/more.mote`'s `Field`**!
- `component Empty(words)` → **collides with `kit/more.mote`'s `Empty`**!
- `component Button(...)` → overrides `kit/kit.mote`'s `Button` (missing `size="icon-sm"`, `variant="secondary"`, `variant="link"` that kit components expect!).

**Refactor Plan (`packages/ui/`):**
1. **Stop shadowing Mote Kit primitives**:
   - Rename `packages/ui`'s icon button `Tool` → `IconBtn` (or use kit `Button variant="ghost" size="icon-sm"`).
   - Rename `Field` → `OsField` (or adopt kit `Input` directly, styled via OS root tokens).
   - Rename `Empty` → `OsEmpty` (or adopt kit `Empty`).
   - Either align `Button` props 100% with `kit/kit.mote`'s `Button` (variants `default | secondary | outline | ghost | destructive | link`, sizes `xs | sm | md | lg | icon | icon-xs | icon-sm | icon-lg`) OR drop the custom `Button` and theme Mote's kit `Button` via CSS variables!
2. **Build the Missing Shared Shell & Cross-App Components (`packages/ui/`)**:
   - **`OsShell`**: Implements `PLAN.md §12.2` consistently across *every* OS app!
     - **Desktop**: Slim `56px` left icon rail linking `Mail`, `Chat`, `Code`, `Climb`, `Vault`, `Messenger`, and `ID/Account` at the foot (with active highlight, unread/approval dots, and keyboard shortcut `⌘1..⌘7`).
     - **Phone**: Unified adaptive bottom navigation or top app-switcher pill so switching between Mail, Chat, Code, Climb, and ID feels like one OS, not disconnected web pages.
   - **`OsStatusPill` / `OsReauthBanner`**: Shared status indicator for `Syncing`, `Offline (cached)`, `Session expired — Unlock`, and `Update available`.
   - **`OsDoor`**: Unified sign-in / passkey-unlock screen shared across `mail`, `chat`, `vault`, `messenger`, `code`, `climb` (eliminating 6 slightly different Door screens!).
   - **`OsShortcutsDialog`**: Unified `⌘K` Command Palette (`kit/base.mote` `Command`) + `?` Shortcuts help modal.

### 9.2 Rebuilding `chat.os.software` into a First-Class AI Chat Product

Currently, `apps/chat` has a barebones flat model dropdown, rejects all attachments, drops reasoning tokens, lacks web search, has no folders/sidebar polish, and forces users to re-enter their OpenRouter key separately.

**Upgraded `chat.os.software` Feature Set (powered by Mote Kit + Shared OS Packages):**
1. **Zero-Config Keys & Shared OpenRouter Explorer**:
   - Reads OpenRouter, Firecrawl, and Exa.ai keys + favorite models + provider whitelists automatically from **ID OS Shared Credentials** (Section 2).
   - Replaces the flat `ModelSelector` with the **Shared OpenRouter Explorer Modal** (Section 3)—showing Intelligence Index, workload cost, and provider whitelisting right from the composer pill!
2. **Full Mote AI Kit Presentation (`kit/chat.mote` + `kit/ai.mote` + `kit/code.mote`)**:
   - **Streaming Reasoning**: Parse OpenRouter `delta.reasoning` / `reasoning_details` and stream inside `Reasoning` / `ReasoningTrigger` / `ReasoningContent` with live elapsed timer and auto-collapse when final answer begins.
   - **Attachments & Multimodal**: Enable `Attachments` / `AttachmentPreview` in `PromptInput` (images, PDFs, code/text files, paste screenshots). Store blobs encrypted in `apps/chat`'s `Obj` store (under per-attachment random key wrapped in journal `msg.add`) and send inline to multimodal OpenRouter models!
   - **Built-in Web Search & Page Fetch Toggle**: Optional `[🌐 Search]` pill in composer (available whenever user has Firecrawl or Exa.ai configured in ID OS). Runs a clean browser-side tool loop (OpenRouter tool-calling → direct browser call to Exa/Firecrawl → citations rendered via Mote Kit's `Sources`, `SourcesTrigger`, `Source`, and `InlineCitation`!).
   - **Rich Code & Artifact Side-Panel**: Render fenced code blocks with `CodeBlock` (language header, syntax highlighting, 1-click copy, wrap toggle) and offer a 1-click `"Open in Artifact"` preview (`kit/ai.mote` `Artifact` + `HtmlPreview` / sandboxed preview) for HTML/SVG/Markdown/Mermaid outputs.
   - **Context & Cost Meter**: Display `kit/chat.mote` `Context` ring/popover in the header showing prompt tokens, cached tokens (with green cache-hit %), completion tokens, model context limit fill, and exact session cost.
   - **Prompt Suggestions & Quick Starters**: Empty new-chat state uses `Suggestions` chips + quick model cards from user's Favorites.
3. **Organization, Navigation & Optional Endless OptChat Mode**:
   - **Folders, Pinning & Client-Side BM25 Search**: Wire up folders (`conv.set {folder}` already planned in `PLAN §24.5.7`), drag/menu to organize, `Sidebar` on desktop / `Sheet` on mobile, full-text local encrypted BM25 search (reusing `apps/mail/search.mote`'s pattern!), and `⌘K` quick switcher.
   - **"Name it" Auto-Title**: Optional 1-click (or auto-setting) concise title generation using the user's cheap compactor model.
   - **Optional "Endless OptChat" Mode**: Per-conversation toggle (`Standard Tree` vs `Endless OptChat`) running OptChat v3's browser-side engine over the encrypted journal—for long-running personal/research threads that never hit context rot!
   - **Reasoning Effort & System Prompt Drawer**: Quick popover in composer to adjust reasoning effort (`None / Low / Medium / High`), temperature, and per-conversation system prompt without leaving the chat.

---

## 10. Upstream Mote (`~/mote`) Improvements

As part of making OS rock-solid, the following targeted improvements in `~/mote` will eliminate workarounds across all apps and unlock the new capabilities cleanly (no `extern js`):

| Priority | Area | What to Add / Fix in `~/mote` | Why OS Needs It |
|---|---|---|---|
| **P0** | **Runtime (`live` & lifecycle)** | Expose `live` error/status state (distinguishing `auth` vs `offline` vs `server`), auto-reconnect on `online` / tab wake, and add `on screen.visible` + `on net.online` lifecycle hooks. | Eliminates silent blank screens on cookie timeout & laptop wake across all apps (Section 1). |
| **P0** | **Production bugs (`MOTE_PROMPT.md`)** | Land items **21** (`update=ask` auto-fallback if broken build fails to boot), **23** (delay `listening` until Postgres migrations finish), **24** (Safari `notify.enable()` double-ask fix), **25** (preserve `icon("...")` names in uncalled fns), **26** (Bun 1.2.20 TLS plain-socket leak fix). | Directly fixes production CPU spin, Safari push failures, dashed-box icons, and deploy startup errors. |
| **P1** | **Back end (Inbound WebSocket)** | Support `server socket "/path"` (bidirectional binary/text WebSocket frames on Mote back ends). | Clean, low-latency relay for `apps/code` and `apps/climb` connecting browsers to `os-daemon` without SSE+POST workarounds (`PLAN §24.5.8` step 17). |
| **P1** | **Kit (`kit/base.mote`, `kit/chat.mote`, `kit/charts.mote`)** | (a) Fast virtualized/windowed list or lightweight row rendering for 500+ items (OpenRouter explorer, large Mail inboxes). (b) Verify `Sheet` / `Drawer` / `Dialog` scroll-lock and keyboard navigation on iOS Safari. (c) Add stepped-line + scatter overlay support in `kit/charts.mote` for Climb charts & Predicted-vs-Actual calibration. | Smooth 60fps OpenRouter modal, Mail list, and Climb dashboard on both desktop and iPhone. |
| **P1** | **Compiler & Worker ergonomics** | Land `MOTE_PROMPT` items **12** (`re`/`url` usable inside `off fn` workers) and **18** (per-call H460 taint precision + naming offending argument). | Enables running Mail rule regexes, `schema.org` extractors, and Gmail sync inside Web Workers cleanly without string-hacking workarounds. |
| **P2** | **MCP Client (`extensions/mcp`)** | Support image/binary content blocks in `McpResult` and optional progress streaming to UI. | Lets Climb/Code agents receive profiler PNGs directly from MCP servers. |
| **P2** | **Browser Test Matrix** | Add WebKit (Safari) & Firefox runners to `tests/all.sh` (`MOTE_PROMPT` item 2), especially for WebAuthn PRF, `htmlframe`, `richtext`, and `Sheet`/`Dialog` mobile layouts. | OS's primary mobile client is iOS Safari PWA. |

---

## 11. Phased Execution Roadmap, Verification & Open Decisions

### Phased Build Order (Confirmed 2026-12-14 — Code, Climb & Chat Before Mail Features)

| Phase | Focus | Key Deliverables | Verification / Exit Gate |
|---|---|---|---|
| **Phase 0** | **Mote P0 Fixes & Reliability Foundation** | Land Mote items 21, 23, 24, 25, 26; `live` status/auth error propagation + `on screen.visible` / `on net.online`; `packages/ui` collision refactor (`Tool`→`IconBtn`, kit alignment) + `OsShell` & `OsDoor`. | `mote test` & `tests/all.sh` green; all existing OS apps compile cleanly against refactored `packages/ui` with zero component collisions. |
| **Phase 1** | **Quick Jank Fixes across ID, Mail, Chat, Vault, Messenger** | Add `chat`/`climb` to `osidKeyedApps()`; move `appChallenge`/`signInSigned` into `packages/session/member.mote`; add `sessionEnsure()` + 401 auto-recovery + visibility re-check to `appsignin.mote` and `mail`; fix `openKeptMail` boot order; fix `follow.mote` error state machine; add `live` account refresh & `idStale` handling in `apps/id`; add mobile Mailboxes `Sheet`. | `mote check` + `mote test` pass for all apps; expired server cookie triggers automatic Ed25519 re-auth with no blank UI; ID OS shows immediate passkey prompt and updates live across tabs without refresh. |
| **Phase 2** | **ID OS Global Encrypted Keys + Shared OpenRouter Explorer** | `AccountSecrets` + per-app sealed `AppSecrets` projections in `apps/id` (`PROTOCOL` update + crypto vectors); `/integrations` UI (OpenRouter, Firecrawl, Exa, AA, custom secrets) with live key verification; `GET /v1/aa-index` cached endpoint on `apps/id`; `packages/openrouter/` shared Explorer Modal (AA IQ, workload cost simulator, per-provider whitelist/order/ZDR) responsive on desktop + 390px phone. | Crypto vectors pass; zero plaintext API keys in any request to OS servers; Mail cannot decrypt Climb's custom secrets; OpenRouter modal verified at 1440px & 390px light/dark. |
| **Phase 3** | **Chat OS Overhaul** | Upgrade `apps/chat` onto `OsShell` + Mote Kit (`Reasoning`, `Attachments`, `Sources`, `Context`, `CodeBlock`, `Artifact`, `Suggestions`, `Sidebar`/`Sheet`); wire ID OS global OpenRouter/Firecrawl/Exa keys + Shared OpenRouter Explorer; add folders, client-side BM25 search, web search tool loop, and reasoning effort controls. | `test/chat/flows.mjs` extended: streams reasoning + markdown, uploads encrypted image attachment, runs Firecrawl/Exa web search with citations, enforces provider whitelist in outgoing OpenRouter payload, works cleanly on phone viewport. |
| **Phase 4** | **OptChat v3 Engine & Unified `os-daemon`** | Implement OptChat v3 (`packages/optchat` spec + golden vectors + TypeScript daemon engine + Mote page engine): all 5 `optchat_feedback.md` fixes, token-budget sliding fold, **Epoch-Frozen Prefix Compaction**, working-set carry-forward (no prose handoff, no 20m timer), and live Expected Cost Calculator. Build unified `os-daemon` (`PROTOCOL §9` E2EE pairing & relay frames, 7-boundary redactor, liaison bridge, Firecrawl/Exa/MCP gateway, multi-folder worktrees). | Replay benchmark over 400+ message real traces verifies **≥75% cross-rollover prefix cache hit**, zero mid-word cuts, zero duplicate notes, clean poll-cycle collapse, and <2s fold latency. Relay DB/log inspection confirms zero plaintext frame leakage. |
| **Phase 5** | **`code.os.software` (Multi-Folder Remote Coding)** | Build `apps/code` relay + Mote SPA on `OsShell` & Mote Kit: daemon linking, multi-folder Workspaces & coordinated worktrees, OptChat v3 live stream + View Inspector + Cost Estimator, Shared OpenRouter Explorer, inline Approvals, Subagent Activity Tree, Multi-Repo Diff/Land/Push, FileTree/Editor, real PTY Terminal, and mobile layout + Web Push. | Full integration test: link daemon, create 2-folder workspace (`repoA + repoB`), run coding task with stand-in model, approve command, inspect OptChat view & cache hit %, land coordinated diff to both repos, verify mobile layout at 390px. |
| **Phase 6** | **`climb.os.software` (Generalized Hill-Climbing + Climb Architect)** | Build `apps/climb` relay + Mote SPA + `daemon/climb` engine: declarative `climb.toml`, generic Measurement Ladder (`L0..Ln`, controls, calibration, protected paths), pluggable Compute Connectors (Local/SSH, Nebius, SFCompute, Modal, RunPod/AWS EC2, Custom CLI/MCP) with 3-layer runaway-cost guards, Custom CLI Tool & MCP Server Registry, multi-tier Budget & ROI dashboard, passkey-gated Merge Center, **LLM-Assisted Climb Architect Wizard** with live Flight-Check, and mobile/foldable/desktop Command Center. | End-to-end test: use Climb Architect on a sample benchmark repo to generate `climb.toml` + custom profiler tool, pass live Flight-Check, run 2 parallel workers, enforce budget pause at 100%, reject a control slowdown automatically, accept a winning candidate, verify passkey-gated merge. |
| **Phase 7** | **Mail OS: Filtering Rules Done Properly + Two-Way Gmail Sync** | **7A (Rules)**: Enforce DMARC safety invariant; client-side OpenRouter rule compiler; `fields.mote` (`schema.org`, full-body amounts, tracking, headers); expand `brands.json` (1,500+); editable chips, reorder, `mute`, `stop`, `"Make a rule from this"`, per-sender overrides; local 10-label fastText classifier (`tools/train` + `classify.mote` worker) with `suggest`/`act` thresholds.<br>**7B (Gmail Sync)**: Multi-mailbox UI (Unified Inbox + per-mailbox switcher + From picker); BYO Google OAuth setup wizard; browser-direct two-way Gmail REST sync (`history.list`, backfill, label/folder/read/star/trash/send sync, conflict & echo suppression); OS rules on incoming Gmail.<br>**7C (Optional Daemon IMAP)**: `os-daemon mail-sync` for non-expiring personal Gmail App Password & Fastmail/iCloud background sync + iOS push. | Rules: DMARC-fail safety test passes; full-body/header/amount/schema.org/classifier tests pass.<br>Gmail: End-to-end test against Gmail API stand-in (backfill, incremental `history.list`, send reply, two-way read/archive sync, expired `historyId` recovery, zero tokens sent to OS servers). |

### Security & Protocol Invariants (Non-Negotiable Across All Phases)
- **Zero-knowledge preserved**: OS servers never receive plaintext API keys (OpenRouter, Firecrawl, Exa, Gmail OAuth, cloud keys), plaintext Gmail messages, plaintext coding/climb conversations, or daemon E2EE frames.
- **Fail-closed redaction**: `os-daemon` scrubs all registered secrets (including keys synced from ID OS) across all 7 boundaries (model egress, MCP egress, logs, user messages, live UI stream, background job logs, and on-node Liaison output).
- **Deterministic gates & human-only merges**: No LLM can certify a benchmark win, modify protected harness paths, exceed hard spend caps, or push/merge to `main`.
- **Reproducible builds & strict CSP**: Every app ships with `policy=strict`, `update=ask`, explicit minimal `connect=` allowlists, and no hand-written `extern js`.

### Confirmed Decisions (2026-12-14)

1. **Gmail Sync rollout**: **Approved.** Ship BYO Gmail REST API (browser-direct) first, with optional `os-daemon` IMAP/App-Password sync as Phase 7C.
2. **Artificial Analysis Leaderboard Cache on `apps/id`**: **Approved.** Serve a public, non-user-specific cached JSON snapshot at `https://id.os.software/v1/aa-index` (refreshed every 6h).
3. **Unified `os-daemon`**: **Approved.** One OSID-paired daemon per machine serving `code.os.software`, `climb.os.software`, and optional background `mail-sync`.
4. **OptChat v3 Defaults**: **Approved.** Retire the 20-minute wall-clock rollover; default `VIEW_SOFT = 96 KB`, `VIEW_HARD = 128 KB`, `WORKING_TAIL_BUDGET = 48k tokens`, `CARRY_EXCHANGES = 2`.
5. **Climb Cloud Connectors**: **Approved.** Start with Local/SSH, Nebius, SF Compute, Modal, RunPod, AWS EC2, plus the generic Custom CLI/MCP Connector interface.
6. **Execution Priority**: **Confirmed.** Fix quick small jank first (Phases 0–1), then ID OS global keys + OpenRouter Explorer + Chat overhaul (Phases 2–3), then OptChat v3 + `code.os.software` + `climb.os.software` (Phases 4–6), followed by Mail rules & Gmail sync (Phase 7).
