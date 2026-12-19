# Docker Hub description text

This file holds the text for the Docker Hub repository description of
[`0xwulf/containeryard`](https://hub.docker.com/r/0xwulf/containeryard).
**It is a draft for the next release and has not been published.** The image
available on Docker Hub today is 6.2.5; paste this text onto the Hub only when
that release is tagged. The image guide with tags and hardening details stays
in [docker/README.md](../docker/README.md).

---

# ContainerYard

**Self-hosted Docker observability: live logs, container events, alerting, and fleet telemetry in one fast web UI.**

ContainerYard sits between a bare log viewer and a heavyweight monitoring
stack. Point it at your local Docker socket (plus optional remote cAdvisor
hosts) and run `docker compose up -d`.

## Features

- **Virtualized real-time logs** — live tail over SSE with ANSI colours, a
  severity filter, JSON line expansion, debounced grep/since filters, saved
  searches, bookmarks, shareable Log Moment deep links, and ADMIN-only
  `.log` / `.ndjson` export. The same viewer powers the container log drawer
  and the Host Logs page.
- **Container events, live** — one shared Docker events connection per host
  records lifecycle events (start, stop, die, restart, pause, health status,
  OOM, destroy) whether or not a browser is open; the dashboard shows an Events
  card and timeline marks, and the list refetches on events.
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
- **Hardened image** — non-root (`uid 1000`) under `tini`, read-only root
  filesystem, `cap_drop: [ALL]`, multi-arch (`linux/amd64`, `linux/arm64`),
  Trivy-scanned, SBOM and SLSA provenance attestations.

## Quick start

```bash
git clone https://github.com/hexawulf/ContainerYard.git && cd ContainerYard
cp .env.example .env && nano .env     # SESSION_SECRET, REDIS_PASSWORD, ADMIN_*, ALLOWED_ORIGINS
docker compose pull && docker compose up -d
```

Listens on `127.0.0.1:5008` behind your TLS reverse proxy. First boot creates
the SQLite schema and seeds the initial ADMIN account.

- Docs: [github.com/hexawulf/ContainerYard](https://github.com/hexawulf/ContainerYard)
- Website: [containeryard.org](https://containeryard.org)
- License: MIT
