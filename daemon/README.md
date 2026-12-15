# OS Daemon (`os-daemon`) Setup Guide

`os-daemon` is the unified local/remote runner for **[code.os.software](https://code.os.software)** (multi-folder coding agents) and **[climb.os.software](https://climb.os.software)** (autonomous hill-climbing studio).

It runs on any Mac or Linux machine (laptop, workstation, or cloud CPU/GPU hub), connects **outbound-only over HTTPS** to the OS relay (no open ports, no VPN, no port forwarding), and encrypts all prompts, files, diffs, terminal output, and synced API keys end-to-end (`PROTOCOL §9`).

---

## 1. Prerequisites

- **[Bun](https://bun.sh) ≥ 1.2** (`bun --version`)
- **`git`** (for multi-folder workspaces, isolated worktrees, and `climb/trunk` branches)
- An **OS account** at [id.os.software](https://id.os.software) with your **OpenRouter API key** configured under **AI & Keys** (`/integrations`). *(Optional: Firecrawl, Exa.ai, or cloud provider keys.)*

Install Bun if you don't have it yet:

```bash
curl -fsSL https://bun.sh/install | bash
```

---

## 2. Install `os-daemon`

From a checkout of `os`:

```bash
cd /path/to/os/daemon
bun install
```

Verify the CLI works:

```bash
bun run src/index.ts status
```

This creates a persistent Ed25519 + X25519 daemon identity in `~/.os-daemon/identity.json` (mode `0600`). Override the directory with `OS_DAEMON_HOME=/custom/path` if needed.

---

## 3. Link Your Machine

### For `code.os.software`

1. Run the pairing command on the machine where your repositories live:

   ```bash
   bun run src/index.ts link --relay https://code.os.software --name my-mac
   ```

   It prints a **16-character one-time pairing code** (valid for 10 minutes), e.g.:

   ```text
   OS Daemon Pairing
     Machine:   my-mac
     Daemon ID: 7k4m2p9x...
     Relay:     https://code.os.software (published)
     Pair Code: abcd-efgh-ijkl-mnop
     Pair ID:   q3v8...
   ```

2. Open **[code.os.software](https://code.os.software)**, click **Link machine** (link icon in the top-left sidebar), paste `abcd-efgh-ijkl-mnop`, and click **Link machine**.
   - Your browser fetches the pairing bundle by `Pair ID`, verifies the HMAC tag using the 16-character secret code, and binds your machine's Ed25519/X25519 public keys to your OS account.

### For `climb.os.software`

Run the same command pointed at the Climb relay (e.g., on your workstation or CPU/GPU hub):

```bash
bun run src/index.ts link --relay https://climb.os.software --name gpu-hub
```

Then open **[climb.os.software](https://climb.os.software)**, click **Link machine**, and paste the pairing code.

> **Local development relays:** If testing locally with `sh test/dev/up.sh id code climb`, pass `--relay http://localhost:4875` (Code) or `--relay http://localhost:4879` (Climb).

---

## 4. Start the Daemon

### Foreground (quickest way to test)

```bash
# For code.os.software:
bun run src/index.ts run --relay https://code.os.software

# Or for climb.os.software:
bun run src/index.ts run --relay https://climb.os.software
```

You can also pass the relay URL via `OS_RELAY_URL`:

```bash
OS_RELAY_URL=https://code.os.software bun run src/index.ts run
```

---

## 5. Run in the Background (Always-On)

### macOS (`launchd` user agent)

Create `~/Library/LaunchAgents/software.os.daemon.plist` (replace `/Users/YOU` and `/path/to/os/daemon` with your paths):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>software.os.daemon</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Users/YOU/.bun/bin/bun</string>
    <string>run</string>
    <string>/path/to/os/daemon/src/index.ts</string>
    <string>run</string>
    <string>--relay</string>
    <string>https://code.os.software</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/Users/YOU/.os-daemon/daemon.log</string>
  <key>StandardErrorPath</key>
  <string>/Users/YOU/.os-daemon/daemon.err</string>
</dict>
</plist>
```

Load and start it:

```bash
launchctl load -w ~/Library/LaunchAgents/software.os.daemon.plist
tail -f ~/.os-daemon/daemon.log
```

To stop or unload:

```bash
launchctl unload ~/Library/LaunchAgents/software.os.daemon.plist
```

### Linux (`systemd --user` service)

Create `~/.config/systemd/user/os-daemon.service`:

```ini
[Unit]
Description=OS Daemon (code.os.software / climb.os.software)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/path/to/os/daemon
ExecStart=%h/.bun/bin/bun run src/index.ts run --relay https://code.os.software
Restart=always
RestartSec=2
Environment=OS_DAEMON_HOME=%h/.os-daemon

[Install]
WantedBy=default.target
```

Enable and start (plus `loginctl enable-linger` so it stays running after SSH logout):

```bash
systemctl --user daemon-reload
systemctl --user enable --now os-daemon
sudo loginctl enable-linger "$USER"
journalctl --user -u os-daemon -f
```

*(For a Climb hub running alongside Code, create a second unit `os-daemon-climb.service` with `--relay https://climb.os.software`.)*

---

## 6. API Keys, Workspaces & Cloud Connectors

- **Zero-knowledge API keys**: Configure your **OpenRouter**, **Firecrawl**, **Exa.ai**, and custom Cloud/MCP keys once in **[id.os.software/integrations](https://id.os.software/integrations)**. When you open Code or Climb, keys sync to `os-daemon` over the E2EE frame channel into memory only—never written to server databases or plaintext logs.
- **Fail-closed redaction**: Every synced secret (plus environment fallbacks like `OPENROUTER_API_KEY`, `FIRECRAWL_API_KEY`, `EXA_API_KEY`) is registered in the 7-boundary redactor (`src/redact.ts`) before any file read, tool output, or outbound LLM/MCP request leaves the machine.
- **Multi-folder workspaces (`code.os.software`)**: Attach 1..N folders per workspace with `primary`, `companion`, or `readonly` roles. All file reads/writes are strictly root-jailed to attached folder paths; `readonly` mounts reject writes.
- **Cloud compute connectors (`climb.os.software`)**: Configure credentials for Nebius, SF Compute, Modal, RunPod, AWS EC2, or Custom CLI/MCP connectors either in ID OS Custom Secrets or the hub's environment. All ephemeral nodes enforce strict prefix isolation, hard deadlines, and idle reaping.

---

## 7. Security & Troubleshooting

| Issue | Fix |
|---|---|
| `Relay /v1/daemon/pair failed (409)` | A pairing record with that ID already exists; re-run `link` to generate a fresh code. |
| `Unauthorized daemon signature (401)` | Re-link the machine in the web UI (happens if `~/.os-daemon/identity.json` was regenerated or the machine was unlinked) or verify system clock skew is `< 60s`. |
| `OpenRouter API key not configured` | Add your key in [id.os.software/integrations](https://id.os.software/integrations) and reload Code/Climb, or export `OPENROUTER_API_KEY` on the daemon host. |
| Rotating machine identity | Stop the daemon, delete `~/.os-daemon/identity.json`, unlink the old machine in the web UI, and run `link` again. |

### Inspect Folders for Climb Architect

Scan 1..N repositories and host tools (scripts, `package.json`/`Cargo.toml`/`Makefile` targets, candidate protected paths, installed profilers, and GPU info — redacted locally before output) to feed directly into the conversational **Climb Architect**:

```bash
bun run src/index.ts inspect /path/to/engine /path/to/harness
```

### Run Daemon Tests

```bash
bun test src/daemon.test.ts
```
