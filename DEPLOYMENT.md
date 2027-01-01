# ContainerYard Deployment Guide

This guide covers deploying ContainerYard in production with **Docker Compose** (recommended, v4.0+) as well as legacy bare-metal **PM2** deployments.

## Table of Contents
- [Architecture Overview](#architecture-overview)
- [Run with Docker Compose (Recommended)](#run-with-docker-compose-recommended)
  - [Prerequisites](#prerequisites)
  - [Quick Start (3 Commands)](#quick-start-3-commands)
  - [Host Logs Overlay (Nginx & PM2 Logs)](#host-logs-overlay-nginx--pm2-logs)
  - [Upgrading](#upgrading)
  - [Upgrading from 6.2 to 7.0, and rolling back](#upgrading-from-62-to-70-and-rolling-back)
  - [Backup & Restore](#backup--restore)
- [Reverse Proxy (Nginx + TLS)](#reverse-proxy-nginx--tls)
- [Docker Socket Security](#docker-socket-security)
- [Remote Hosts (cAdvisor & Dozzle)](#remote-hosts-cadvisor--dozzle)
- [Environment Reference](#environment-reference)
- [Migrating from PM2 to Docker (Phase C Cutover)](#migrating-from-pm2-to-docker-phase-c-cutover)
- [Legacy Deployment: PM2 on Bare Metal](#legacy-deployment-pm2-on-bare-metal)

---

## Architecture Overview

```text
Internet / LAN
      │  HTTPS (TLS termination)
      ▼
┌───────────────────────────────────────────────────────────┐
│ Nginx Reverse Proxy (host)                                │
│   proxy_pass http://127.0.0.1:5008                        │
│   X-Forwarded-Proto: https                                │
└───────────────────────────┬───────────────────────────────┘
                            │ 127.0.0.1:5008
                            ▼
┌───────────────────────────────────────────────────────────┐
│ Docker Compose network (cy-internal)                      │
│                                                           │
│  ┌─────────────────────────────────────────────────────┐  │
│  │ app (0xwulf/containeryard:7.4.1)                    │  │
│  │  • uid 1000, no shell, tini PID 1, read-only rootfs │  │
│  │  •cy-data:/data (SQLite app.db)                     │  │
│  │  • /var/run/docker.sock (local Docker API)          │  │
│  │  • /host/nginx:ro, /host/pm2:ro (optional logs)     │  │
│  └──────────────┬──────────────────────────┬───────────┘  │
│                 │                          │              │
│                 ▼                          ▼              │
│  ┌──────────────────────────┐   ┌──────────────────────┐  │
│  │ redis (redis:7-bookworm) │   │ Remote Hosts (HTTP)  │  │
│  │  • cy-redis:/data (AOF)  │   │  • edge-01 cAdvisor  │  │
│  │  • internal-only         │   │  • nas-01 cAdvisor   │  │
│  │                          │   │  • optional Dozzle   │  │
│  └──────────────────────────┘   └──────────────────────┘  │
└───────────────────────────────────────────────────────────┘
```

---

## Run with Docker Compose (Recommended)

Published multi-arch images (`linux/amd64` and `linux/arm64`) are available on Docker Hub at [`0xwulf/containeryard`](https://hub.docker.com/r/0xwulf/containeryard).

### Prerequisites
- **Docker Engine** 24+ and **Docker Compose** v2+
- A **TLS reverse proxy** (e.g. Nginx, Caddy, Traefik) forwarding `X-Forwarded-Proto: https` to `127.0.0.1:5008`. Session cookies are always `Secure`, so login requires HTTPS termination.
- Know your host's `docker` group GID (`getent group docker | cut -d: -f3`, usually `113` or `999`) so the non-root container user (`uid 1000`) can access `/var/run/docker.sock`.

### Quick Start

ContainerYard gets the Docker socket, so whoever decides what runs here has root on the host. Check the
code and the image before the first start:

```bash
git clone --no-checkout https://github.com/hexawulf/ContainerYard.git && cd ContainerYard
curl -fsS https://github.com/hexawulf.gpg | gpg --import
# No file is checked out and nothing runs unless the tag is signed with this key.
# Then: fill in .env, and paste a read-only token.
SIG=$(git verify-tag --raw refs/tags/v7.4.1 2>&1) \
  && grep -q '^\[GNUPG:\] VALIDSIG B8BE507F702AE38055C7412EBF5861E572B765CA ' <<<"$SIG" \
  && git cat-file tag refs/tags/v7.4.1 | sed '/^$/q' | grep -qx 'tag v7.4.1' \
  && git checkout --detach refs/tags/v7.4.1 \
  && cp .env.example .env && nano .env \
  && read -rs GH_TOKEN && export GH_TOKEN \
  && scripts/docker-deploy.sh 7.4.1 \
  || echo "STOPPED. Result of the signature check: $SIG"
```

- **The signature check** accepts only the tag of this name, signed with the key `B8BE507F702AE38055C7412EBF5861E572B765CA`. The key is on GitHub and on
  [keys.openpgp.org](https://keys.openpgp.org/search?q=B8BE507F702AE38055C7412EBF5861E572B765CA); compare the two when you install for the
  first time. If it fails, the folder stays empty and nothing else runs.
- **`.env`** needs `SESSION_SECRET`, `REDIS_PASSWORD`, `ALLOWED_ORIGINS`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` and
  `DOCKER_GID`; the file explains each of them.
- **`docker-deploy.sh`** pulls the image, checks that this repository's release workflow built it, and
  then starts exactly that image. It also works for the first install, when there is no volume yet.
- **The token:** `gh` needs one to read the attestation. Create a fine-grained token with access to
  public repositories only (read-only) and no other permission, and give it an expiry date. Never sign
  in on a server with an account that maintains a repository: whoever takes over the server could then
  publish in its name.
- **The line `CY_IMAGE=...@sha256:...`** that the script prints goes into `.env`. A plain
  `docker compose up -d` then starts the checked image and nothing else.

On first boot, `docker/entrypoint.mjs` automatically:
1. Verifies all required environment variables (without echoing secrets).
2. Creates `/data` and runs `prisma db push --skip-generate` to initialize or migrate the SQLite database (`/data/app.db`).
3. Runs `server/prisma/seed.js` to create the initial `ADMIN` account from `ADMIN_EMAIL` and `ADMIN_PASSWORD` (no-op if any user already exists).
4. Starts the Express + React server on port `5008`.

Verify health:
```bash
curl -fsS http://127.0.0.1:5008/health
# {"ok":true,"uptime":12.34,"ts":...}
```

### Host Logs Overlay (Nginx & PM2 Logs)

To expose host-level Nginx and PM2 logs on the ADMIN **Host Logs** page while keeping the container isolated, switch on the overlay `deploy/hostlogs/docker-compose.hostlogs.yml` in `.env` and deploy again:

```bash
echo "CY_USE_HOSTLOGS_OVERRIDE=1" >> .env
scripts/docker-deploy.sh 7.4.1
```

The deploy script adds these mounts only when you ask for them. It keeps them for a container that has
them already; `CY_USE_HOSTLOGS_OVERRIDE=0` removes them.

This bind-mounts `/var/log/nginx` to `/host/nginx:ro` and `~/.pm2/logs` to `/host/pm2:ro`, and sets `HOSTLOG_NGINX_DIR=/host/nginx` and `PM2_LOG_DIR=/host/pm2`. Ensure `ADM_GID` (default `4` on Debian/Ubuntu) matches the group owner of `/var/log/nginx/*.log`.

### Upgrading

Get the new version and check its signature as for the first install. Then `scripts/docker-deploy.sh` pulls and checks the image, backs up the `cy-data` volume, recreates the container and asks `/health`:

```bash
git fetch origin refs/tags/v7.4.1:refs/tags/v7.4.1
curl -fsS https://github.com/hexawulf.gpg | gpg --import
SIG=$(git verify-tag --raw refs/tags/v7.4.1 2>&1) \
  && grep -q '^\[GNUPG:\] VALIDSIG B8BE507F702AE38055C7412EBF5861E572B765CA ' <<<"$SIG" \
  && git cat-file tag refs/tags/v7.4.1 | sed '/^$/q' | grep -qx 'tag v7.4.1' \
  && git checkout --detach refs/tags/v7.4.1 \
  && scripts/docker-deploy.sh 7.4.1 --dry-run \
  || echo "STOPPED. Result of the signature check: $SIG"
```

When the dry run shows what you expect, deploy. If anything stopped before that, do not go on: the folder then still holds the old version.

```bash
scripts/docker-deploy.sh 7.4.1
```

Before it backs up or changes anything, the script verifies the image's **GitHub artifact attestation**. It checks the exact digest it pulled (in `--dry-run`, the digest the tag points at on Docker Hub), and the attestation must be signed by this repository's `release.yml`:

```bash
gh attestation verify oci://index.docker.io/0xwulf/containeryard@<digest> \
  --repo hexawulf/ContainerYard \
  --signer-workflow hexawulf/ContainerYard/.github/workflows/release.yml \
  --source-ref refs/tags/v7.4.1 \
  --deny-self-hosted-runners
```

A new release is signed for its tag, the Monday rebuild and a manual republish for `refs/heads/main`; the script accepts these two and no other branch. It then starts exactly the digest it checked, and compares the running container with it.

If the check fails, the script stops without changing anything. It also stops when the image's version label is not the version you asked for. A tag re-pushed with a leaked Docker Hub token therefore cannot be deployed. This needs the `gh` CLI with a read-only token on the host (see Quick Start). Releases before 6.2.4 have no attestation, so a rollback to one of them needs `--allow-unattested`; the script logs a warning and then deploys. It refuses that option for later releases. If GitHub's attestation service is down, `--attestation-outage` deploys without the check.

After a deploy, put the `CY_IMAGE` line that the script prints into `.env`, so that a plain `docker compose up -d` starts the same image. `CY_TAG=<X.Y.Z>` does this too, but a tag can be moved and `CY_IMAGE` cannot; `CY_IMAGE` wins when both are there. If the container is gone (`docker compose down`), the script takes the version that last used the database from its own note in `~/.local/state/containeryard`, or from `--from <X.Y.Z>`.

### Upgrading from 6.2 to 7.0, and rolling back

Version 7.0 changes the SQLite schema **additively only**: one new table (`ContainerEvent`, with
nullable payload columns) and two new nullable columns on `AlertHistory`
(`resolvedAt`, `hostId`). No existing table loses a column and no column
changes type — the alert tables themselves already existed in 6.2.

**Upgrade.** Run `scripts/docker-deploy.sh` with the new version; it backs up
`cy-data` first. The entrypoint runs `prisma db push`,
which adds the new table and columns in place; users, sessions, bookmarks,
saved searches and metrics keep working. Verify `/health` and sign in.

**Rollback.** Set **`CY_SKIP_DB_PUSH=1` in `.env`**, then run
`scripts/docker-deploy.sh 6.2.5`; the script refuses the rollback while the flag
is missing. Without the flag the 6.2 entrypoint runs `prisma db push` with the
*6.2* schema against the *7.0* database. Prisma refuses to drop a table that
holds data, so the container stops and restarts in a loop; the data stays. Do
not add the `--accept-data-loss` flag that its message names: it deletes the
recorded container events and the alert resolution state. With
`CY_SKIP_DB_PUSH=1` the old image starts without touching the schema; the 6.2
code simply ignores the extra tables and nullable columns and keeps reading
its own data. This exact path was tested end to end: the old image created a
user, bookmark, saved search, channel and rule, the new image started on the
same volume and kept all of them, and the rollback (old image +
`CY_SKIP_DB_PUSH=1`) signed in again and read them.

When you roll forward again, remove `CY_SKIP_DB_PUSH` so the entrypoint
applies the schema (the deploy script checks that too). Never roll back by deleting the volume — that destroys
users and history.

**7.0 to 7.1.** Version 7.1 does not change the database. The deploy script asks for
`CY_SKIP_DB_PUSH=1` on a rollback to 7.0 as well, because it does so for every step back to
an older minor version.

**7.1 to 7.2.** Version 7.2 does not change the database either; the same holds for a rollback
to 7.1.

**7.2 to 7.3.** No database change, and the same holds for a rollback to 7.2. That version keeps
the stored events of cAdvisor hosts but does not show them.

**7.3 to 7.4.** No database change. The image has no shell any more, so `docker exec ... sh` does not
work; `docker exec ... node -e '...'` does. The user (uid 1000) and the volumes are the same, and a
rollback to 7.3 works like the others.

### Backup & Restore

**Volumes:**
- `cy-data` (`/data/app.db`): SQLite database containing users, password hashes, `sessionVersion`, audit logs, log bookmarks, and saved searches.
- `cy-redis` (`/data`): Redis AOF persistence for active login sessions.

**Backup SQLite database:**
```bash
# The copy holds password hashes: keep the folder and the file to yourself.
mkdir -p ~/backups/containeryard && chmod 700 ~/backups/containeryard
# The image that runs now, already checked at its deploy.
IMAGE="$(docker inspect -f '{{.Image}}' "$(docker compose ps -a -q app)")"
(umask 077 && docker run --rm -i --network none \
  -v containeryard_cy-data:/data:ro \
  --entrypoint node \
  "$IMAGE" --no-warnings --input-type=module - \
  /data/app.db /tmp/app.db --stdout \
  < scripts/sqlite-backup.mjs > ~/backups/containeryard/"app.db.bak-$(date +%Y%m%d-%H%M%S)")
```

The app can keep running: SQLite makes the copy and then checks it. The line `sha256 …` at the end is the checksum of the complete copy; `sha256sum` of your file must give the same. Do not use `cp` on a database
that is in use; it can catch a write half way and give you a damaged file. `scripts/docker-deploy.sh`
makes the same backup before every deploy and stops when it fails.

**Restore SQLite database:**
```bash
IMAGE="$(docker inspect -f '{{.Image}}' "$(docker compose ps -a -q app)")"
docker compose stop app
docker run --rm -i --network none \
  -v containeryard_cy-data:/data \
  --entrypoint node \
  "$IMAGE" -e '
    const fs = require("fs");
    fs.writeFileSync("/data/app.db.new", fs.readFileSync(0));
    for (const end of ["-journal", "-wal", "-shm"]) fs.rmSync("/data/app.db" + end, { force: true });
    fs.renameSync("/data/app.db.new", "/data/app.db");' \
  < ~/backups/containeryard/app.db.bak-YYYYMMDD-HHMMSS
docker compose start app
```

---

## Reverse Proxy (Nginx + TLS)

ContainerYard binds to `127.0.0.1:5008` by default (`CY_BIND=127.0.0.1`, `CY_PORT=5008`), relies on `app.set("trust proxy", 1)`, and sets `Secure` session cookies. Your reverse proxy **must** terminate TLS and forward `X-Forwarded-Proto https`:

```nginx
server {
    listen 443 ssl http2;
    server_name containeryard.example.com;

    ssl_certificate     /etc/letsencrypt/live/containeryard.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/containeryard.example.com/privkey.pem;

    # HSTS belongs at the TLS terminator. The app sends it itself only when
    # CY_ENABLE_APP_HSTS=1 (use one or the other, not both).
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

    location / {
        proxy_pass http://127.0.0.1:5008;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Required for SSE live log streaming
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_buffering off;
        proxy_read_timeout 3600s;
    }
}
```

### Behind a CDN (Cloudflare or similar)

Login and global rate limits, and the audit log, key on the client IP that
`trust proxy 1` takes from the right-most `X-Forwarded-For` entry, which nginx
fills from `$remote_addr`. With a CDN in front of nginx, `$remote_addr` is the CDN
edge, so every visitor behind one edge would share a bucket (an attacker could lock
everyone out of login) unless nginx restores the real client address first:

```nginx
# http {} context, e.g. /etc/nginx/conf.d/real_ip.conf
# One set_real_ip_from line per published CDN range (keep the list current).
set_real_ip_from 203.0.113.0/24;   # example range, replace with your CDN's list
real_ip_header CF-Connecting-IP;   # or X-Forwarded-For with real_ip_recursive on
```

Only trust that header from the CDN ranges, and do not expose the origin directly.
IPv6 clients are bucketed by their /64 prefix, sign-in and new sessions also by their /48.

Do not let the CDN store anything under `/api`. ContainerYard sends
`Cache-Control: private, no-store` there, but a cache rule in the CDN can override it,
and a container name may end in `.js` or `.css`.

---

## Docker Socket Security

ContainerYard accesses the local Docker daemon via `/var/run/docker.sock`.
- **Root equivalence:** Mounting `/var/run/docker.sock` grants effective root privileges on the host. ContainerYard mitigates container escape surface by running as non-root (`uid 1000`), dropping all Linux capabilities (`cap_drop: [ALL]`), enabling `no-new-privileges:true`, mounting the root filesystem read-only (`read_only: true`), and binding only to `127.0.0.1:5008`.
- **Never expose Docker over unauthenticated TCP (`tcp://0.0.0.0:2375`).** To monitor remote hosts (`edge-01`, `nas-01`), run **cAdvisor** (and optionally **Dozzle**) on those hosts and configure `CY_REMOTE_HOSTS`.
- **Watchtower opt-out:** Both `app` and `redis` services carry `com.centurylinklabs.watchtower.enable=false` so Watchtower does not restart them unannounced.

---

## Remote Hosts (cAdvisor & Dozzle)

Remote hosts configured in `CY_REMOTE_HOSTS` (parsed by `server/src/config/env.ts` and `server/src/config/hosts.ts`) use the `CADVISOR_ONLY` provider:
- `CY_REMOTE_HOSTS` is a JSON array of objects: `[{"id":"edge-01","name":"Edge 01","cadvisorUrl":"http://cadvisor.example.internal:8080","dozzleUrl":"https://dozzle.example.internal"}]`.
- **cAdvisor has no login:** anyone who can reach its port sees every container of that host. Bind it to a private or VPN address and allow only the ContainerYard host in the firewall.
- **cAdvisor** on a remote host. It reads the Docker and containerd sockets, so it can do on that host what root can; take exactly this image, and a newer one only on purpose. Put the private address of the host in front of the port:

  ```bash
  docker run -d --name cadvisor --restart unless-stopped \
    -p 10.0.0.10:8080:8080 --read-only --security-opt no-new-privileges \
    --device /dev/kmsg:/dev/kmsg:r --cap-add SYSLOG \
    -v /sys:/sys:ro -v /var/run/docker.sock:/var/run/docker.sock:ro \
    -v /run/containerd/containerd.sock:/run/containerd/containerd.sock:ro \
    ghcr.io/google/cadvisor:v0.62.0@sha256:9147ad910480c9e00cc47cd5519b9477de2e91c643faa9f85f1226cb3a23d8f3 --docker_only=true
  ```
- **Dozzle** (optional, for the log links) also reads the Docker socket and has no login of its own by default. Keep it behind a proxy with a login:

  ```bash
  docker run -d --name dozzle --restart unless-stopped \
    -p 127.0.0.1:8081:8080 --read-only --security-opt no-new-privileges \
    -v /var/run/docker.sock:/var/run/docker.sock:ro \
    amir20/dozzle:v11.6.7@sha256:2bfe2e4a8616969a5a6e640a9c56919b11ac10257537d05ce4d250fede45a4b9 --no-analytics
  ```
- ContainerYard reads at most 32 MB and 1,000 containers per answer; wrong values in one container do not hide the others.
- ContainerYard queries each remote host's `cadvisorUrl` for container lists and real-time CPU/memory/network telemetry.
- It also keeps one connection per remote host open to cAdvisor's event stream (`/api/v1.3/events`), so containers that start, stop or run out of memory appear under Recent events. cAdvisor sends no usable exit codes and no health changes, and it can miss a container that runs for less than a second. Out-of-memory events need `/dev/kmsg` in the cAdvisor container and the right to read it (`--device /dev/kmsg --cap-add SYSLOG`). A proxy in front of cAdvisor must allow this path and must not close a quiet connection.
- Lifecycle actions (start/stop/restart) are disabled on `CADVISOR_ONLY` hosts (`501`).
- If `dozzleUrl` is set on a remote host entry, ContainerYard links out to Dozzle for remote container logs (`<dozzleUrl>/container/<short id>`). Every signed-in user sees this address, VIEWERs too, so it must not contain a password or a token. A user name and password in it are left out.

### Log agent (PiDeck)

The Host Logs page can also read logs of other hosts through a read-only [PiDeck](https://github.com/hexawulf/PiDeck) agent. Its installer uses `sudo`, so install a release whose tag you have checked, not the newest commit:

```bash
git clone --no-checkout https://github.com/hexawulf/PiDeck.git && cd PiDeck
curl -fsS https://github.com/hexawulf.gpg | gpg --import
SIG=$(git verify-tag --raw refs/tags/v4.2.1 2>&1) \
  && grep -q '^\[GNUPG:\] VALIDSIG B8BE507F702AE38055C7412EBF5861E572B765CA ' <<<"$SIG" \
  && git cat-file tag refs/tags/v4.2.1 | sed '/^$/q' | grep -qx 'tag v4.2.1' \
  && git checkout --detach refs/tags/v4.2.1 \
  && ./scripts/install.sh --agent \
  || echo "STOPPED. Result of the signature check: $SIG"
```

From 4.2.1 on, `./scripts/install.sh --update` makes this check itself and installs signed releases only. For the first update of an older agent, follow [PiDeck's guide](https://github.com/hexawulf/PiDeck/blob/main/docs/INSTALL.md#update-rollback-uninstall): the old updater checks nothing.

---

## Environment Reference

| Variable | Required | Default | Description |
|---|---|---|---|
| `SESSION_SECRET` | **Yes** | — | Session signing secret (`>= 32` chars, e.g. `openssl rand -hex 32`) |
| `REDIS_PASSWORD` | **Yes** (Compose) | — | Password for the bundled Redis container (`openssl rand -hex 24`) |
| `REDIS_URL` | **Yes** | `redis://:${REDIS_PASSWORD}@redis:6379/0` | Redis connection URL (set automatically in `docker-compose.yml`) |
| `ALLOWED_ORIGINS` | **Yes** | — | Comma-separated CORS origins (e.g. `https://containeryard.org`) |
| `DATABASE_URL` | **Yes** | `file:/data/app.db` | Prisma database URL (`file:/data/app.db` in Compose; SQLite only) |
| `ADMIN_EMAIL` | **Yes** | — | Bootstrap ADMIN email (used when `User` table is empty) |
| `ADMIN_PASSWORD` | First boot | — | Bootstrap ADMIN password (`>= 12` chars). Only read while the `User` table is empty; remove it from `.env` after the first sign-in and change the password in the UI |
| `CY_LOCAL_HOST_ID` | No | `local` | Local Docker host ID (`/^[a-z0-9-]{1,32}$/`) |
| `CY_LOCAL_HOST_NAME` | No | `Local Docker` | Display name for the local Docker host |
| `CY_REMOTE_HOSTS` | No | `[]` | JSON array of `{id, name, cadvisorUrl, dozzleUrl?}` for remote cAdvisor hosts |
| `PORT` | No | `5008` | HTTP server listen port inside the container |
| `BIND_HOST` | No | `0.0.0.0` | Interface the server listens on. Keep `0.0.0.0` in the container (publish the port on `127.0.0.1`); bare-metal/PM2 sets `127.0.0.1` in `ecosystem.config.cjs` |
| `CY_ENABLE_APP_HSTS` | No | unset | `1` makes the app send `Strict-Transport-Security` itself. Leave unset when the reverse proxy sets HSTS (recommended) |
| `NODE_ENV` | No | `production` | Runtime environment (`development`, `test`, `production`) |
| `LOG_LEVEL` | No | `info` | Server log verbosity |
| `DOCKER_HOST` | No | `unix:///var/run/docker.sock` | Local Docker socket path |
| `COOKIE_NAME` | No | `__Secure-cy.sid` | Session cookie name |
| `COOKIE_DOMAIN` | No | unset | Optional session cookie domain |
| `COOKIE_SAMESITE` | No | `lax` | Cookie SameSite policy (`lax` recommended when UI & API share origin) |
| `METRICS_TOKEN` | No | unset | Optional token via `x-metrics-token` header for `GET /metrics` |
| `PUBLIC_API_BASE` | No | request origin | Optional override returned by `/api/runtime-config` |
| `WEBHOOK_ALLOW_PRIVATE` | No | `false` | Allow alert webhooks to private/LAN IPs |
| `WEBHOOK_ALLOWED_HOSTS` | No | empty | Comma-separated webhook hostnames exempt from private IP block |
| `AUDIT_RETENTION_DAYS` | No | `180` | Days to retain `AuditLog` entries |
| `HOSTLOGS_LOCAL_HOST` | No | `CY_LOCAL_HOST_ID` | Host ID that serves local host logs |
| `HOSTLOG_NGINX_DIR` | No | `/var/log/nginx` | Directory containing nginx access/error logs |
| `HOSTLOG_NGINX_ACCESS_FILE` | No | `access.log` | Nginx access log filename inside `HOSTLOG_NGINX_DIR` |
| `HOSTLOG_NGINX_ERROR_FILE` | No | `error.log` | Nginx error log filename inside `HOSTLOG_NGINX_DIR` |
| `PM2_LOG_DIR` | No | `~/.pm2/logs` | Directory containing PM2 log files |
| `PM2_APP_NAME` | No | `containeryard-api` | PM2 process name prefix for log resolution |
| `CY_SKIP_DB_PUSH` | No | `0` | Set to `1` to skip `prisma db push` and `seed.js` in `entrypoint.mjs` |
| `CY_IMAGE` | No | — | Complete image with digest, as `scripts/docker-deploy.sh` prints it; wins over `CY_TAG` |
| `CY_TAG` | No | `latest` | Docker image tag used by `docker-compose.yml` |
| `CY_USE_HOSTLOGS_OVERRIDE` | No | — | `1` lets `scripts/docker-deploy.sh` mount the host logs, `0` never |
| `CY_IMAGE` | No | | Full image name with digest, used instead of `CY_TAG`; the deploy script sets it for its own run |
| `CY_BIND` | No | `127.0.0.1` | Host IP bound by `docker-compose.yml` |
| `CY_PORT` | No | `5008` | Host port bound by `docker-compose.yml` |
| `DOCKER_GID` | No | `113` | Host `docker` group GID passed to `group_add` |
| `ADM_GID` | No | `4` | Host `adm` group GID passed to `group_add` for reading `/var/log/nginx` |

---

## Migrating from PM2 to Docker (Phase C Cutover)

If you are currently running ContainerYard under PM2 on `:5008`:

1. Ensure `REDIS_PASSWORD` is set in `.env` (`openssl rand -hex 24`).
2. Back up `server/prisma/app.db` and `.env`, stop `pm2 containeryard-api`, copy `app.db` into the `containeryard_cy-data` Docker volume, and start the Compose stack with `scripts/docker-deploy.sh 7.4.1`.
3. Once verified, remove the legacy PM2 process:
   ```bash
   pm2 delete containeryard-api && pm2 save
   ```

---

## Legacy Deployment: PM2 on Bare Metal

For bare-metal deployments without Docker Compose. Clone a release tag and check its signature first, as in
[Quick Start](#quick-start): `npm ci` runs programs from this folder.

```bash
npm ci
cp .env.example .env && nano .env
npm run db:push:prisma
node server/prisma/seed.js
npm run build
pm2 startOrReload ecosystem.config.cjs && pm2 save
```

`seed.js` stores `ADMIN_PASSWORD` only while there is no account yet; a later change in `.env`
has no effect. Up to 7.1.1 it also accepted the example value from `.env.example`. If your first
account was created that way, sign in and change the password (**Change password** in the page header).
