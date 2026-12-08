# ContainerYard

**Log-first, multi-host Docker observability dashboard: virtualized real-time SSE logs, Compose stack controls, accurate hourly metrics, proactive SQLite alerting, and RBAC in one fast web UI.**

[![Website](https://img.shields.io/badge/website-containeryard.org-0D9488)](https://containeryard.org)
[![GitHub](https://img.shields.io/badge/source-hexawulf%2FContainerYard-181717?logo=github)](https://github.com/hexawulf/ContainerYard)
[![Release](https://img.shields.io/github/v/release/hexawulf/ContainerYard?label=release&color=2563EB)](https://github.com/hexawulf/ContainerYard/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-0D9488)](https://github.com/hexawulf/ContainerYard/blob/main/LICENSE)

![ContainerYard Dashboard (v6.2.0)](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v6.2/dashboard-light.png)

ContainerYard sits between a bare log viewer and a heavyweight monitoring stack. Point it at your local Docker socket (plus optional remote cAdvisor / PiDeck log-agent hosts) and deploy with `docker compose up -d` for live container logs, Compose stack actions, 90-day hourly metrics, and an audit log — built on **React 19**, **Express 5**, **Prisma + SQLite**, and **Redis**.

## Features

- **Virtualized real-time logs & Log Moments:** live tail over SSE with animation-frame batching, 5,000-line ring buffers, debounced `grep` / `since` filtering, shareable Log Moment deep links (`?host=&container=&timestamp=&filters=`), saved searches, and ADMIN-only filtered `.log` / `.ndjson` downloads.
- **Live multi-host dashboard & keyboard shortcuts:** per-row live CPU and Memory across every running container, instant container name search (`Cmd/Ctrl+K`, `Esc`), `LogsDrawer` shortcuts (`Cmd/Ctrl+F`, `Cmd/Ctrl+L`), and read-only remote host telemetry via cAdvisor (`CY_REMOTE_HOSTS`).
- **Compose stacks & container lifecycle:** automatic grouping by Compose project, stack health badges, combined stack logs, and audited ADMIN `start`, `stop`, `restart`, `pause`, `unpause`, `remove`, and raw `docker inspect` actions (`VIEWER` accounts get redacted secrets, env values, commands, and host mounts).
- **Accurate metrics & 90-day history on SQLite:** bounded-concurrency Docker stats + single-request cAdvisor bulk polling with short TTL/singleflight caching, hourly CPU/Memory/Network/Disk delta aggregation (`24h` / `7d` / `30d` / `90d` charts, CSV/JSON export), and container restart tracking — zero PostgreSQL required.
- **Proactive alerting:** rule engine (CPU, memory, status, restarts), SSRF-hardened webhooks (blocking private, link-local, metadata, NAT64, 6to4, and IPv4-compat IPv6 ranges), alert history, and session-bound acknowledgment.
- **Local & remote Host Logs (ADMIN):** inspect host Nginx, PM2, journald, and self-container (`cy_app`) logs locally or remotely over read-only PiDeck agents with a unified host switcher and live SSE tailing.
- **Security & supply-chain hardening:** `ADMIN`/`VIEWER` RBAC, `bcrypt` cost 12, optional Firebase Google Sign-In with email allowlist, instant `sessionVersion` session revocation, synchronizer CSRF tokens + `Origin` checks, strict CSP + `Permissions-Policy`, `SameSite=Lax` `Secure` Redis sessions, `read_only: true` non-root (`uid 1000`) `tini` runtime, Trivy CRITICAL gate, SBOM, SLSA provenance, and weekly security rebuilds.

## Screenshots

| Landing Page | Dashboard & Live Per-Row Telemetry |
| --- | --- |
| ![ContainerYard landing page](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v6.2/landing-light.png) | ![ContainerYard dashboard](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v6.2/dashboard-light.png) |

| Virtualized Logs Drawer & Export | Historical Metrics (24h–90d) |
| --- | --- |
| ![Virtualized Logs Drawer](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v6.2/logs-drawer-light.png) | ![Historical Metrics chart](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v6.2/historical-metrics-light.png) |

| Multi-Host Logs | About & Diagnostics |
| --- | --- |
| ![Host Logs](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v6.2/host-logs-light.png) | ![About modal](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v6.2/modal-about-light.png) |

## Tags

| Tag | Meaning |
| --- | --- |
| `6.2.3` | Exact release (recommended for production; pin it) |
| `6.2` | Latest patch of the 6.2 line |
| `latest` | Most recent stable release |

Multi-arch images for **`linux/amd64`** and **`linux/arm64`**, built by GitHub Actions from signed `vX.Y.Z` tags with Trivy scanning, SBOM, and SLSA provenance attestations. See the [changelog](https://github.com/hexawulf/ContainerYard/blob/main/CHANGELOG.md), [architecture guide](https://github.com/hexawulf/ContainerYard/blob/main/docs/ARCHITECTURE.md), and [deployment guide](https://github.com/hexawulf/ContainerYard/blob/main/DEPLOYMENT.md).

## Quick start (Docker Compose)

```bash
git clone https://github.com/hexawulf/ContainerYard.git && cd ContainerYard
cp .env.example .env && nano .env
docker compose pull
docker compose up -d
```

- Listens on `127.0.0.1:5008` behind a TLS reverse proxy (Nginx / Caddy / Traefik).
- First boot automatically runs `prisma db push` on `/data/app.db` and seeds the initial `ADMIN` account (remove `ADMIN_PASSWORD` from `.env` afterwards).
- Live demo & docs: **[containeryard.org](https://containeryard.org)**
- Source & issues: **[github.com/hexawulf/ContainerYard](https://github.com/hexawulf/ContainerYard)**
