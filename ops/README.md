# ops: running OS

**Interim.** This is how OS runs until Cloudflare Workers containers can run Mote back ends (the
Mote agent is on it); then the two units below move there and this machine is left as it was.
Nothing in `apps/` depends on this setup.

**Live since 1 December 2026** (everything since the evening): `https://os.software` (and `www.`),
`https://id.os.software`, `https://mail.os.software` (its `/in` the carrier's) and
`https://vault.os.software`, on the
shop.work machine, which is a live service of its own: deploy only when asked, never touch its
units, data or `/srv/mote`, and read its databases rather than copy them.

The same way shop.work runs (its `ops/README.md`): on the Nebius machine `shopwork` (us-north1),
each app a Bun process on a port of 127.0.0.1, built on the machine with Mote from `/srv/mote`,
and a Cloudflare tunnel the only way in. Nothing listens to the internet.

| Host | App | Port | Unit |
|---|---|---|---|
| `id.os.software` | `apps/id` | 4900 | `os-id.service` |
| `mail.os.software` | `apps/mail` | 4901 | `os-mail.service` |
| `mail.os.software/in` | `apps/carrier` (no page) | 4902 | `os-carrier.service` |
| `vault.os.software` | `apps/vault` | 4903 | `os-vault.service` |
| `store.os.software` | `apps/store` (no page: the vault's blocks) | 4907 | `os-store.service` |
| `chat.os.software` | `apps/chat` | 4905 | `os-chat.service` |
| `messenger.os.software` | `apps/messenger` | 4908 | `os-messenger.service` |
| `os.software`, `www.os.software` | `apps/www` (no back end: `ops/static.js`, at `/srv/os/static.js`) | 4904 | `os-www.service` |

(Ports 4870 to 4874 and 4880 are shop.work's, 4890 to 4894 husklang's and motelang's.)

## Once, as root

1. An account `os` and the folders: `useradd -r -m -d /srv/os os`; `/srv/os/{id,mail}`; the
   checkout at `/srv/os/src` with `/srv/os/mote -> /srv/mote` beside it (`mote.toml` names
   `../mote/extensions/mail`).
2. `/etc/os/id.env` and `/etc/os/mail.env`, mode 600, with the secrets the units name.
   `OPERATOR_SEED` is 64 hex digits (`openssl rand -hex 32`); `OPERATOR_PK` is its public half,
   base64url. `IN_SECRET` is also set on the Worker (`wrangler secret put IN_SECRET`).
3. The units: copy `ops/os-*.service` to `/etc/systemd/system/`, `systemctl daemon-reload`,
   `systemctl enable --now os-id os-mail`.
4. The tunnel: two more `ingress` lines in `/etc/cloudflared/config.yml`, before its catch-all,
   then `cloudflared tunnel route dns <tunnel> id.os.software` (and `mail.os.software`), and a
   restart of `cloudflared`:

   ```yaml
   - hostname: id.os.software
     service: http://127.0.0.1:4900
   - hostname: mail.os.software
     path: ^/in$
     service: http://127.0.0.1:4902
   - hostname: mail.os.software
     service: http://127.0.0.1:4901
   ```

5. The Worker: `wrangler secret put IN_URL` = `https://mail.os.software/in`, and `IN_SECRET` the
   same as `/etc/os/mail.env`'s (wrangler's own login can write Worker secrets; the API token in
   `~/.envrc` cannot).

DNS: `id.os.software` and `mail.os.software` are proxied CNAMEs to the tunnel
(`a95986c6-….cfargotunnel.com`), made with the API token. The tunnel config's backup from before
OS is `/etc/cloudflared/config.yml.before-os`.

## A release

The machine has no Rust, so Mote is not built there, and `/srv/mote` is shop.work's (30 November).
OS is built where Mote is current and the build copied: a build is JavaScript for Bun and its
files, the same on any machine.

    mote build apps/<app>/app.mote --out build/<app>   (id, mail, carrier, vault, store, chat, messenger, www)
    parse each page (test/dev/parsepage.cjs)
    rsync -a build/<app>/ dev@<host>:/tmp/os-<app>-<build id>/
    on the machine: sudo mv it to /srv/os/<app>/builds/<build id>, chown -R os:os, point current
    at it, keep the last two builds, sudo systemctl restart os-<app>

(`ops/deploy.sh` is for when Mote can be built on the machine.)

## Testing mode

Every database here is test data and may be wiped before an alpha. Rules from a sentence need
`RULES_AI_KEY` in `/etc/os/mail.env`; without it the Rules page builds rules by hand.

### Postgres (on since 2 December)

Every app with a back end runs on PlanetScale, a database each: `os_id`, `os_mail`, `os_carrier`,
`os_vault`, `os_store`, `os_chat`, `os_messenger` (and `os_test` for trying things). Each app's `MOTE_SQL` line is kept in
`/etc/os/<app>.pg` (root, 0600) and copied into `/etc/os/<app>.env`. The SQLite folders from
before are at `/srv/os/<app>/data.sqlite-20261202-021850`, and may be deleted.

To start an app afresh: stop its unit, drop and recreate its database (PlanetScale's API, or
`drop database`/`create database` from a client on `os_test`), start it: its tables are made at
start. For a few seconds after, until they are, requests fail (MOTE_PROMPT item 23).

The units already start through `/srv/os/start.sh` (a drop-in, `pg-ca.conf`), which sets
`MOTE_SQL_CA` from `/srv/os/pg-ca.pem` (ISRG Root X1 and X2): Bun 1.2.20 does not trust
PlanetScale's certificate by itself. To go back to SQLite, take the `MOTE_SQL` line out and
restart. After any failed start, `systemctl reset-failed` first.

Cloudflare must not edit what it serves: every file is checked against `build.txt` by the page's
service worker, and the CSP allows no outside script. The `os.software` zone has a configuration
rule (all requests: `disable_rum`, `disable_zaraz`, no email obfuscation, Rocket Loader, HTTPS
rewrites or server-side excludes), those zone settings are off as well, and the browser cache TTL
is "respect existing headers" (Mote sends `no-cache`).

Before a release, build every page and parse its scripts as a browser would (MOTE_PROMPT item 20:
`mote build` can write a page that does not parse, and says nothing).
