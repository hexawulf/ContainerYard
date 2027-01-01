# ContainerYard

**Self-hosted Docker observability: live logs, container events, alerting, and fleet telemetry in one fast web UI.**

[![Website](https://img.shields.io/badge/website-containeryard.org-0D9488)](https://containeryard.org)
[![GitHub](https://img.shields.io/badge/source-hexawulf%2FContainerYard-181717?logo=github)](https://github.com/hexawulf/ContainerYard)
[![Release](https://img.shields.io/github/v/release/hexawulf/ContainerYard?label=release&color=2563EB)](https://github.com/hexawulf/ContainerYard/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-0D9488)](https://github.com/hexawulf/ContainerYard/blob/main/LICENSE)

👉 **[Try the live demo](https://containeryard.org/demo)** — the full app in your browser with made-up data.

![ContainerYard Dashboard](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v7.2/dashboard-light.png)

ContainerYard sits between a bare log viewer and a heavyweight monitoring stack. Point it at your local Docker socket (plus optional remote cAdvisor / PiDeck log-agent hosts) and run one script. Built on **React 19**, **Express 5**, **Prisma + SQLite**, and **Redis**.

## Features

- **Virtualized real-time logs** — live tail over SSE with ANSI colours, a
  severity filter, JSON line expansion, debounced grep/since filters, saved
  searches, bookmarks, shareable Log Moment deep links, and ADMIN-only
  `.log` / `.ndjson` export. The same viewer powers the container log drawer
  and the Host Logs page.
- **Container events, live** — one shared Docker events connection per host
  records lifecycle events (start, stop, die, restart, pause, health status,
  OOM, destroy) whether or not a browser is open; remote hosts send start,
  stop and OOM through cAdvisor; the dashboard shows them
  under Recent events and as timeline marks, puts a finished Compose recreate
  in one row, and refreshes the list.
- **Alerting** — rules of six types (state, unhealthy, restarts, CPU, memory,
  log text) delivered through SSRF-hardened webhooks or native ntfy, with
  firing history and acknowledge. Rules fire once and resolve once.
- **Live multi-host dashboard** — per-row CPU and memory, Compose stack
  grouping with health, audited lifecycle actions, and read-only remote host
  telemetry via cAdvisor (`CY_REMOTE_HOSTS`).
- **System page** — disk usage of images, containers, volumes and build cache,
  a guarded dangling-image clean-up with preview, and the audit log as a
  readable activity feed.
- **Accurate metrics on SQLite** — hourly CPU/Memory/Network/Disk aggregation
  (24h / 7d / 30d / 90d charts, CSV/JSON export) and restart tracking. No
  external database.
- **Security** — `ADMIN`/`VIEWER` RBAC with strict VIEWER redaction, bcrypt
  cost 12, optional Firebase Google Sign-In, synchronizer CSRF tokens, strict
  CSP, `SameSite=Lax` `Secure` Redis sessions, full audit log.
- **Hardened image** — distroless (no shell), non-root (`uid 1000`) under `tini`, read-only root
  filesystem, `cap_drop: [ALL]`, multi-arch (`linux/amd64`, `linux/arm64`),
  Trivy-scanned, SBOM and SLSA provenance attestations.

## Screenshots

| Dashboard (light) | Dashboard (dark) |
|---|---|
| ![Dashboard (light)](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v7.2/dashboard-light.png) | ![Dashboard (dark)](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v7.2/dashboard-dark.png) |

| Live log viewer | Alerts |
|---|---|
| ![Live log viewer](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v7.2/logs-drawer-light.png) | ![Alerts](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v7.0/alerts-light.png) |

| Compose stacks | Historical metrics |
|---|---|
| ![Compose stacks](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v7.2/stacks-light.png) | ![Historical metrics](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v7.2/historical-metrics-light.png) |

| System page | Host logs |
|---|---|
| ![System page](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v7.0/system-light.png) | ![Host logs](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v7.0/host-logs-light.png) |

| Landing page | Dashboard on phone |
|---|---|
| ![Landing page](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v7.0/landing-light.png) | ![Dashboard on phone](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v7.2/dashboard-phone-light.png) |

Pictures of the dashboard show 7.2, the others 7.0.1, all with synthetic demo data.

## Tags

| Tag | Meaning |
| --- | --- |
| `7.4.1` | Exact release (recommended for production; pin it) |
| `7.4` | Latest patch of the 7.4 line |
| `latest` | Most recent stable release |

Multi-arch images for **`linux/amd64`** and **`linux/arm64`**, built by GitHub Actions from signed `vX.Y.Z` tags with Trivy scanning, SBOM, and SLSA provenance attestations. See the [changelog](https://github.com/hexawulf/ContainerYard/blob/main/CHANGELOG.md), [architecture guide](https://github.com/hexawulf/ContainerYard/blob/main/docs/ARCHITECTURE.md), and [deployment guide](https://github.com/hexawulf/ContainerYard/blob/main/DEPLOYMENT.md).

## Quick start (Docker Compose)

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

- The deploy script starts the image only when GitHub confirms that the repository built it. It needs the `gh` command and a token that can only read public repositories; the [deployment guide](https://github.com/hexawulf/ContainerYard/blob/main/DEPLOYMENT.md#quick-start) explains both checks.
- Listens on `127.0.0.1:5008` behind a TLS reverse proxy (Nginx / Caddy / Traefik).
- First boot automatically runs `prisma db push` on `/data/app.db` and seeds the initial `ADMIN` account (remove `ADMIN_PASSWORD` from `.env` afterwards).
- Live demo: **[containeryard.org/demo](https://containeryard.org/demo)** · docs: **[containeryard.org](https://containeryard.org)**
- Source & issues: **[github.com/hexawulf/ContainerYard](https://github.com/hexawulf/ContainerYard)**
