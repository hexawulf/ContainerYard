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
| **API & SSE (`server/src/`)** | Node.js 22, Express 5, `dockerode`, Zod 4, Helmet, `prom-client` | REST API, Server-Sent Events log demuxing (`dockerDemux.ts`) and container-event broadcast (`routes/events.ts` over the shared `services/dockerEvents.ts` connection; `services/cadvisorEvents.ts` reads cAdvisor's event stream for hosts without a Docker socket), container/stack lifecycle actions, the alert evaluation worker (`services/alertWorker.ts`) with SSRF-safe delivery (`lib/safeWebhook.ts`), Prometheus `/metrics` |
| **Sessions** | `express-session` + `connect-redis` (Redis 7 AOF on internal network) | Server-side session storage, `SameSite` cookies, instant revocation via `User.sessionVersion` |
| **Persistence** | Prisma + SQLite (`/data/app.db`) | Users, RBAC roles (`ADMIN`/`VIEWER`), `AuditLog`, `LogBookmark`, `SavedSearch`, `NotificationChannel`, `AlertRule`, `AlertHistory`, `ContainerEvent` (lifecycle events, pruned after 30 days), `ContainerMetricsHourly`, `ContainerRestart` |
| **Multi-Host Sources** | Docker Engine API, cAdvisor HTTP, PiDeck Agent API | Local read/write Docker host + remote read-only cAdvisor/Dozzle and host-log nodes |

## The public demo (`/demo`)

The live demo at `containeryard.org/demo` is the real dashboard running entirely in the browser on made-up data. It is separated from the app at four seams, so the two can never mix:

- **Transport seam (`client/src/lib/transport.ts`).** The client has exactly one door to the network (fetch, event streams, "open or download"); an ESLint rule (`local/no-network`) forbids `fetch`/`EventSource`/`WebSocket` everywhere else. `installDemo()` plugs a demo transport into that door once, before the first render; with a demo installed no request falls through to the network, whatever the address.
- **Entry seam (`client/src/main.tsx`).** `/demo` and below load a lazy demo chunk (`client/src/demo/`) instead of `App`, so the app's start-up checks, the health poll and Firebase never run in the demo. Inside the demo one wouter `Router` with base `/demo`; links that leave the demo are plain `<a href>` and reload the page.
- **Server seam (`server/src/spaFallback.ts`).** `/demo` is answered with a complete HTML shell (title, description, canonical `https://containeryard.org/demo`) without JavaScript; unknown addresses below `/demo/` stay 404.
- **Storage seam (`client/src/lib/storageKeys.ts`).** The demo prefixes its storage keys (`cy.demo.`), so it never reads or writes the real app's keys; a demo tab next to a signed-in tab leaves the session untouched.

The demo data layer (`client/src/demo/`) is pure functions of `(world, now)` — no timers in the data layer; only the streams own timers and clear them on close. Views learn about changes through the same event stream and refetching as the real app, and actions that the demo does not have answer with the error text the existing dialogs show.

## Security Controls

- **Authentication & RBAC:** bcrypt (cost 12) password hashing, optional Firebase Google Sign-In with strict email allowlisting, `ADMIN` vs `VIEWER` roles, and `sessionVersion`-based global session revocation on password change or role demotion.
- **CSRF & Headers:** Synchronizer-token CSRF enforcement (`x-csrf-token`) on all mutating routes, Helmet security headers, and strict CSP (`server/src/lib/csp.ts`).
- **SSRF & Input Defense:** Webhook URL validation (`server/src/lib/safeWebhook.ts`) blocks private/loopback/link-local targets; Docker container IDs, log filters, and SSE parameters are strictly validated and rate-limited.
- **Container Hardening:** Multi-stage build on digest-pinned images; the runtime image is distroless (Node 22 on Debian 13, no shell and no package manager), non-root `node` (`uid 1000`), `tini` PID 1, `read_only: true` rootfs, `cap_drop: [ALL]`, and `no-new-privileges:true`.
- **Supply Chain:** Every release runs CI (typecheck, lint, unit, Docker Compose integration), builds the images once without a cache, starts and scans that build with Trivy (a fixable `CRITICAL` or `HIGH` finding stops the release; the full reports are kept with the run), and publishes the same `linux/amd64` + `linux/arm64` images with SBOM and SLSA provenance attestations. The latest release is rebuilt and scanned each Monday. Fixes in the operating system part come with a new pinned base image, so with a new release.
