# All-in-One OS Daemon (`os-daemon`) Setup Guide

`os-daemon` is the unified background service for **all OS apps** on your Mac or Linux workstation:

- **[mail.os.software](https://mail.os.software)** — zero-knowledge local TLS **IMAPS/SMTPS** for Gmail & IMAP providers (your Gmail App Password never leaves your Mac).
- **[chat.os.software](https://chat.os.software)** — sandboxed local **Python, Bun/TypeScript, and Shell** code execution with fail-closed secret scrubbing.
- **[code.os.software](https://code.os.software)** — multi-folder coding agents, jailed file I/O, and OptChat v3.
- **[climb.os.software](https://climb.os.software)** — autonomous hill-climbing studio, folder inspector, and compute connectors.

It connects **outbound-only over HTTPS** to all four OS relays simultaneously using a single Ed25519 + X25519 identity (`~/.os-daemon/identity.json`, mode `0600`), with zero open ports and full end-to-end encryption (`PROTOCOL §9`).

---

## 1. Quick Start (macOS Background Service)

Install and start `os-daemon` as a native macOS `launchd` LaunchAgent (`~/Library/LaunchAgents/software.os.daemon.plist`) and install the `os-daemon` CLI wrapper in `~/.bun/bin/os-daemon`:

```bash
cd /path/to/os/daemon
bun run src/index.ts service install
```

Check status or view live logs anytime:

```bash
os-daemon service status
os-daemon service logs
os-daemon service restart
os-daemon service uninstall
```

---

## 2. Link Your Mac to Mail, Chat, Code & Climb (One Code!)

Run `os-daemon link` once to publish a **single 16-character Pair Code** (valid 10 minutes) across all four OS relays:

```bash
os-daemon link --name my-mac
```

Paste that Pair Code into the **Link machine** modal in:
- **[mail.os.software/accounts](https://mail.os.software/accounts)** → enables local Mac IMAPS/SMTPS for Gmail sync & sending.
- **[chat.os.software](https://chat.os.software)** → enables local Python / Bun / Shell code execution tools in AI Chat.
- **[code.os.software](https://code.os.software)** → enables multi-folder coding workspaces.
- **[climb.os.software](https://climb.os.software)** → enables Climb Architect & autonomous hill climbing.

The background service automatically activates each relay as soon as you link it (unlinked relays quietly back off to a 30s check with no log spam).

To link a single app or local dev server instead:

```bash
os-daemon link --relay http://localhost:4875 --name dev-mac
```

---

## 3. Running Manually (Foreground)

```bash
# Poll all configured relays in ~/.os-daemon/config.json:
os-daemon run

# Or specific relay(s):
os-daemon run --relays https://mail.os.software,https://chat.os.software
```

---

## 4. Security & Zero-Knowledge Guarantees

- **Local Gmail IMAPS/SMTPS**: Gmail App Passwords arrive only over E2EE frames (`X25519 + AES-256-GCM`), connect directly from your Mac to `imap.gmail.com:993` / `smtp.gmail.com:465` over TLS, and are never persisted or logged by the daemon.
- **Sandboxed Code Execution (`exec.*`)**: `python3`, `bun`, and `/bin/zsh` runs use a stripped safe environment (no ambient `.env` keys leaked), hard wall-clock timeouts (`default 30s`, `max 120s`), output byte caps, and **fail-closed 7-boundary Scrub Guard redaction** on all `stdout` and `stderr` before returning to any LLM.
- **API Keys**: OpenRouter, Firecrawl, and Exa keys from [id.os.software/integrations](https://id.os.software/integrations) sync in memory over E2EE and are immediately armed in the redactor.

---

## 5. Run Daemon Tests

```bash
bun test src/daemon.test.ts
```
