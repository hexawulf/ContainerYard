<div align="center">

# ContainerYard 🐳

**Log-first, multi-host Docker observability dashboard with virtualized SSE streaming, Compose stack controls, accurate hourly metrics, SQLite alerting, RBAC, and hardened multi-arch images.**

[![Website](https://img.shields.io/badge/website-containeryard.org-0D9488?style=flat-square)](https://containeryard.org)
[![Release](https://img.shields.io/github/v/release/hexawulf/ContainerYard?label=release&color=2563EB&style=flat-square)](https://github.com/hexawulf/ContainerYard/releases/latest)
[![Docker Hub](https://img.shields.io/badge/docker-0xwulf%2Fcontaineryard-2496ED?style=flat-square&logo=docker&logoColor=white)](https://hub.docker.com/r/0xwulf/containeryard)
[![CI](https://img.shields.io/github/actions/workflow/status/hexawulf/ContainerYard/ci.yml?branch=main&label=CI&style=flat-square)](https://github.com/hexawulf/ContainerYard/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-0D9488?style=flat-square)](./LICENSE)

</div>

![ContainerYard Dashboard](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v7.2/dashboard-light.png)

---

## 🎮 Live demo

**[Open the live demo](https://containeryard.org/demo)** and click around the real dashboard: live logs, events, alerts, stacks and metrics, all with made-up data. No account, no install — nothing is sent to a server, and every change stays in your tab and resets on reload.

![Live demo dashboard](https://raw.githubusercontent.com/hexawulf/ContainerYard/main/docs/screenshots/v7.2/demo-dashboard-light.png)

---

## Why ContainerYard

ContainerYard bridges the gap between bare log viewers and heavyweight monitoring stacks. Deploy it with one script and Docker Compose to get virtualized real-time container logs, Docker Compose stack operations, live multi-host cAdvisor/Docker telemetry, 90-day hourly metrics and alerting on SQLite, RBAC with audit logging, and supply-chain-verified multi-arch (`linux/amd64` + `linux/arm64`) images.

## ✨ Highlights (v7.4.1)

| Area | Capabilities |
|---|---|
| **Real-Time Log Streaming** | Virtualized SSE log viewer (`@tanstack/react-virtual`) with `rAF` frame batching, 5,000-line ring buffers, debounced `grep` / `since` filters, shareable Log Moment deep links (`?host=&container=&timestamp=&filters=`), saved searches, and ADMIN-only `.log` / `.ndjson` export |
| **Live Telemetry & Historical Metrics** | Live per-row CPU & Memory across every running container, a performance timeline with real rates and event marks that opens the logs at the chosen time, bounded-concurrency Docker polling + single-request cAdvisor bulk polling, accurate hourly CPU/Memory/Network/Disk deltas (`24h` / `7d` / `30d` / `90d` charts, CSV/JSON export), and restart tracking — persisted in SQLite with zero external database |
| **Compose Stack & Lifecycle Controls** | Automatic Compose project grouping, stack health badges, combined stack logs, and audited ADMIN bulk stack & per-container actions (`start`, `stop`, `restart`, `pause`, `unpause`, `remove`, raw `docker inspect`) |
| **Multi-Host & Host Logs** | Local Docker Engine + environment-driven remote hosts (`CY_REMOTE_HOSTS`: cAdvisor + optional Dozzle links) and ADMIN local/remote host logs (Nginx, PM2, journald, `cy_app`) via read-only PiDeck agents with a unified host switcher |
| **Proactive Alerting** | Alert rules (CPU, memory, status, restarts) with a queue per channel, so a slow receiver delays nobody else, SSRF-hardened webhooks (blocking private, link-local, metadata, NAT64, 6to4, and IPv4-compat IPv6 ranges), alert history, and session-bound acknowledgment |
| **Security & RBAC** | `ADMIN`/`VIEWER` roles with strict VIEWER redaction, `bcrypt` cost 12, optional Firebase Google Sign-In with email allowlist, instant `sessionVersion` session revocation, synchronizer CSRF + `Origin` checks, strict CSP + `Permissions-Policy`, `SameSite=Lax` Redis sessions, and full audit log |
| **Supply-Chain Hardening** | Digest-pinned distroless runtime (Node 22 on Debian 13, no shell and no package manager), non-root `uid 1000` under `tini`, `read_only` rootfs + `cap_drop: [ALL]`, Compose memory/PID/CPU limits, one build that is started, scanned and then signed, no fixable critical or high finding at release, SBOM & SLSA provenance |
| **UX & Accessibility** | Canonical teal light/dark themes (WCAG AA, zero flash on load), responsive desktop & mobile layouts, container name search (`Cmd/Ctrl+K`, `Esc`), log shortcuts (`Cmd/Ctrl+F`, `Cmd/Ctrl+L`), keyboard-accessible table rows, and About diagnostics modal |

> Full version history (v3.0–v7.3) lives in [CHANGELOG.md](./CHANGELOG.md).

---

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

---

## 🏗️ Architecture

```mermaid
flowchart LR
    Browser["Browser (React 19 SPA)"] -->|HTTPS| Proxy["Reverse Proxy (Nginx / Caddy)"]
    Proxy -->|"HTTP + SSE (127.0.0.1:5008)"| App["ContainerYard Server (Express 5 · non-root)"]

    App --> Redis[("Redis 7 (Sessions)")]
    App --> SQLite[("SQLite via Prisma (/data/app.db)")]
    App -.->|Optional| Firebase["Firebase Auth"]

    App -->|"Docker Socket"| Docker["Local Docker Engine"]
    App -->|"HTTP (read-only)"| CAdvisor["Remote cAdvisor Hosts"]
    App -->|"Bearer Token"| PiDeck["Remote PiDeck Agents"]
```

Deep dive on trust boundaries, runtime layers, and security controls: **[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)**.

---

## 🚀 Quick Start (Docker Compose — Recommended)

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

- `.env` needs `SESSION_SECRET`, `REDIS_PASSWORD`, `ALLOWED_ORIGINS`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `DOCKER_GID`.
- The app gets the Docker socket, which is as good as root on the host. So the steps check who signed the code, and `docker-deploy.sh` starts the image only when GitHub confirms that this repository built it. It needs the `gh` command with a token that can only read public repositories ([how](./DEPLOYMENT.md#quick-start)).
- Listens on `127.0.0.1:5008` by default behind your reverse proxy (Nginx / Caddy / Traefik).
- `docker/entrypoint.mjs` syncs the Prisma SQLite schema and seeds the bootstrap `ADMIN` user on first boot (remove `ADMIN_PASSWORD` from `.env` afterwards).
- Images for `linux/amd64` and `linux/arm64` are on Docker Hub: **`0xwulf/containeryard:7.4.1`**.
- Production deployment, volumes, backup/restore, host-logs overlay, and Firebase Auth setup: **[DEPLOYMENT.md](./DEPLOYMENT.md)** and **[docker/README.md](./docker/README.md)**.

### Local Development

```bash
npm ci
cp .env.example .env
npm run db:push:prisma
npm run dev
```

### Verification Commands

```bash
npm run check            # TypeScript (app)
npm run check:tests      # TypeScript (tests)
npm run lint             # ESLint
npm run format           # Prettier
npm test                 # Unit tests (no Docker or DB required; a skipped test is an error)
npm run test:e2e:ci      # Playwright E2E suite (against live Compose stack)
npm run test:visual      # Visual reference tests (inside the pinned Playwright image)
npm run build            # Production build (Vite 8 + esbuild) + dist verification
```

---

## ⚙️ Configuration

Everything is set in `.env`. [.env.example](./.env.example) explains each variable, and the
[deployment guide](./DEPLOYMENT.md#environment-reference) lists them with their defaults.

---

## 📚 Documentation

- **[User Guide](./docs/GUIDE.md)** — What each part of the app does, and the keyboard shortcuts
- **[Architecture](./docs/ARCHITECTURE.md)** — Topology, trust boundaries, and security controls
- **[API Reference](./docs/API.md)** — REST, SSE streaming, log export, stack/container actions, RBAC, audit, and Prometheus endpoints
- **[Deployment Guide](./DEPLOYMENT.md)** — Production Docker Compose, reverse proxy, volumes, and operations
- **[Docker Image Guide](./docker/README.md)** — Multi-arch tags, hardening flags, and environment overlays (also the Docker Hub page)
- **[Security Policy](./SECURITY.md)** — Threat model and vulnerability reporting
- **[Contributing](./CONTRIBUTING.md)** — Dev setup, tests, and PR guidelines
- **[Changelog](./CHANGELOG.md)** — Full release history

---

## 📝 License

Licensed under the [MIT License](./LICENSE). Inspired by [Dozzle](https://dozzle.dev/) and built with [shadcn/ui](https://ui.shadcn.com/).
