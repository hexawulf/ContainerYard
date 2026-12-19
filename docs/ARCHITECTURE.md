# ContainerYard Architecture

ContainerYard is a self-hosted, multi-host Docker observability platform built as a single TypeScript repository (`client/`, `server/`, `shared/`) shipped as a hardened, non-root, multi-arch (`linux/amd64`, `linux/arm64`) Docker image.

## Topology & Trust Boundaries

```mermaid
flowchart LR
    Browser["Browser (React SPA)"] -->|HTTPS| Proxy["Reverse Proxy (Nginx / Caddy)"]
    Proxy -->|"HTTP + SSE (127.0.0.1:5008)"| App["ContainerYard Server (Express · non-root uid 1000)"]

    App --> Redis[("Redis 7 (Sessions · internal net)")]
    App --> SQLite[("SQLite via Prisma (/data/app.db)")]
    App -.->|Optional| Firebase["Firebase Auth (Email Allowlist)"]

    App -->|"Unix Socket / TCP"| Docker["Local Docker Engine (Logs · Events · Stats · Actions)"]
    App -->|"HTTP (read-only)"| CAdvisor["Remote cAdvisor Hosts (CY_REMOTE_HOSTS)"]
    App -->|"Bearer Token (read-only)"| PiDeck["Remote PiDeck Agents (Host Logs)"]
```

## Runtime Layers

| Layer | Technology | Responsibility |
|---|---|---|
| **Frontend (`client/`)** | React 19, TypeScript, Vite 8, Tailwind CSS 3, TanStack Query & Virtual, Recharts (history chart only), Wouter | Real-time dashboard, virtualized log streaming, Compose stack views, RBAC user/password modals, light/dark themes |
| **API & SSE (`server/src/`)** | Node.js 22, Express 5, `dockerode`, Zod 4, Helmet, `prom-client` | REST API, Server-Sent Events log demuxing (`dockerDemux.ts`) and container-event broadcast (`routes/events.ts` over the shared `services/dockerEvents.ts` connection), container/stack lifecycle actions, the alert evaluation worker (`services/alertWorker.ts`) with SSRF-safe delivery (`lib/safeWebhook.ts`), Prometheus `/metrics` |
| **Sessions** | `express-session` + `connect-redis` (Redis 7 AOF on internal network) | Server-side session storage, `SameSite` cookies, instant revocation via `User.sessionVersion` |
| **Persistence** | Prisma + SQLite (`/data/app.db`) | Users, RBAC roles (`ADMIN`/`VIEWER`), `AuditLog`, `LogBookmark`, `SavedSearch`, `NotificationChannel`, `AlertRule`, `AlertHistory`, `ContainerEvent` (Docker lifecycle events, pruned after 30 days), `ContainerMetricsHourly`, `ContainerRestart` |
| **Multi-Host Sources** | Docker Engine API, cAdvisor HTTP, PiDeck Agent API | Local read/write Docker host + remote read-only cAdvisor/Dozzle and host-log nodes |

## Security Controls

- **Authentication & RBAC:** bcrypt (cost 12) password hashing, optional Firebase Google Sign-In with strict email allowlisting, `ADMIN` vs `VIEWER` roles, and `sessionVersion`-based global session revocation on password change or role demotion.
- **CSRF & Headers:** Synchronizer-token CSRF enforcement (`x-csrf-token`) on all mutating routes, Helmet security headers, and strict CSP (`server/src/lib/csp.ts`).
- **SSRF & Input Defense:** Webhook URL validation (`server/src/lib/safeWebhook.ts`) blocks private/loopback/link-local targets; Docker container IDs, log filters, and SSE parameters are strictly validated and rate-limited.
- **Container Hardening:** Multi-stage build on digest-pinned `node:22-bookworm-slim` with `npm`/`yarn`/`corepack` stripped from the runtime image, non-root `node` (`uid 1000`), `tini` PID 1, `read_only: true` rootfs, `cap_drop: [ALL]`, and `no-new-privileges:true`.
- **Supply Chain:** Every release runs CI (typecheck, lint, unit, Docker Compose integration), scans the built image with Trivy (blocking on fixable `CRITICAL` CVEs and uploading SARIF), and publishes `linux/amd64` + `linux/arm64` images with SBOM and SLSA provenance attestations, plus weekly uncached security rebuilds.
