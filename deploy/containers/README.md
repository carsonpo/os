# Deploying OS on Cloudflare Workers Containers

This directory replaces the interim Nebius VM (`ops/README.md`) with **Cloudflare Workers Containers** (for all 9 Mote back ends) and **Cloudflare Workers Static Assets** (for `os.software`), enabling clean GitHub Actions CI/CD with zero SSH/rsync/cloudflared tunnel management.

## Architecture

| App | Worker Name | Target Domain | Compute Mode | PlanetScale DB |
|---|---|---|---|---|
| `apps/www` | `os-www` | `os.software`, `www.os.software` | Workers Static Assets (0 containers) | None |
| `apps/id` | `os-id` | `id.os.software` | Container (`basic`, always warm 1m cron) | `os_id` |
| `apps/mail` | `os-mail` | `mail.os.software` | Container (`basic`, always warm 1m cron) | `os_mail` |
| `apps/carrier` | `os-carrier` | `carrier.os.software` (+ `mail.os.software/in` via service binding) | Container (`basic`, always warm 1m cron) | `os_carrier` |
| `apps/chat` | `os-chat` | `chat.os.software` | Container (`basic`, always warm 1m cron) | `os_chat` |
| `apps/code` | `os-code` | `code.os.software` | Container (`basic`, sleeps after 15m idle) | `os_code` *(new)* |
| `apps/climb` | `os-climb` | `climb.os.software` | Container (`basic`, sleeps after 15m idle) | `os_climb` *(new)* |
| `apps/vault` | `os-vault` | `vault.os.software` | Container (`basic`, sleeps after 15m idle) | `os_vault` |
| `apps/store` | `os-store` | `store.os.software` | Container (`basic`, sleeps after 15m idle) | `os_store` |
| `apps/messenger` | `os-messenger` | `messenger.os.software` | Container (`basic`, sleeps after 15m idle) | `os_messenger` |

Every container runs Mote's unmodified `mote build` output (`dist/Dockerfile`, `oven/bun:1.4.5-slim`) behind the shared 85-line Durable Object wrapper [worker.js](./worker.js).

---

## 1. One-Time Prerequisites

1. **Create two new PlanetScale databases** alongside the 7 existing `os_*` databases:
   - `os_code`
   - `os_climb`
2. **Set Wrangler secrets per Worker** (from `deploy/containers/<app>/`, matching `/etc/os/<app>.env` on `shopwork`):
   ```bash
   # Shared across id, mail, carrier, chat, code, climb, vault, messenger:
   wrangler secret put MOTE_PEER_SECRET
   wrangler secret put MOTE_SQL

   # Additional secrets for os-id:
   wrangler secret put FAKE_SECRET
   wrangler secret put OPERATOR_SEED
   # Optional: wrangler secret put AA_API_KEY

   # Additional secrets for os-mail:
   wrangler secret put OPERATOR_PK
   # Optional: wrangler secret put RULES_AI_KEY

   # Additional secrets for os-carrier:
   wrangler secret put OPERATOR_PK
   wrangler secret put IN_SECRET
   wrangler secret put MAIL_KEY
   ```
3. **GitHub repository secrets** (for `.github/workflows/ci.yml` & `deploy.yml`):
   - `CLOUDFLARE_API_TOKEN` — Cloudflare API Token with Workers Scripts, Workers Routes, Containers, and Account Settings edit permissions
   - `CLOUDFLARE_ACCOUNT_ID` — `96e91ad8b31ac3d1d60d9997aba09d73`
   - `MOTE_REPO_TOKEN` — GitHub PAT with read access to `carsonpo/mote` (only needed if `carsonpo/mote` is private)

---

## 2. Safe Canary Deployment (Zero Downtime)

Every `wrangler.jsonc` starts with `"workers_dev": true` and its `custom_domain` route commented out, so you can build, deploy, and test any app at `https://os-<app>.<subdomain>.workers.dev` while the Nebius VM continues serving live traffic untouched:

```bash
# Dry-run build + Wrangler config validation (no remote push):
sh deploy/containers/deploy.sh www --dry-run
sh deploy/containers/deploy.sh code --dry-run

# Canary deploy to *.workers.dev:
sh deploy/containers/deploy.sh www
sh deploy/containers/deploy.sh code
```

---

## 3. Cutover Per App (Zero Downtime)

Once an app's canary passes `/readyz` and secrets are loaded:

1. In Cloudflare DNS for `os.software`, delete the old proxied CNAME pointing to `a95986c6-90b9-4f9b-a89c-fa5c094b5973.cfargotunnel.com` for that hostname (e.g., `code.os.software`).
2. Uncomment `"routes": [{ "pattern": "<host>", "custom_domain": true }]` in `deploy/containers/<app>/wrangler.jsonc` (and for `os-mail`, uncomment the `CARRIER` service binding once `os-carrier` is deployed).
3. Run `sh deploy/containers/deploy.sh <app>` (or push to `main`). Cloudflare automatically provisions the edge TLS certificate and binds the custom domain directly to the Worker.
4. Once verified live, stop/disable the corresponding `os-<app>.service` unit on `shopwork` and remove its ingress entry from `/etc/cloudflared/config.yml`.

### Recommended Cutover Order
1. `www` (`os.software` + `www.os.software` — static assets, lowest risk)
2. `code` & `climb` (once `os_code` & `os_climb` PlanetScale DBs are created)
3. `chat`, `vault`, `store`, `messenger`
4. `carrier`, `mail`, `id` (last, with `os-carrier` deployed before `os-mail`'s `CARRIER` service binding)

### Instant Rollback
```bash
cd deploy/containers/<app>
wrangler rollback
```
