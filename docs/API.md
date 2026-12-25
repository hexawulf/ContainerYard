# ContainerYard API Reference

All `/api/*` endpoints (except `/health`, `/api/health`, `/api/runtime-config`, `/api/auth/login`, `/api/auth/firebase-login`, `/api/auth/config` and `/api/auth/csrf`) require an authenticated session cookie. Mutating requests (`POST`, `PATCH`, `DELETE`) also require the `x-csrf-token` header (get it from `GET /api/auth/csrf`). Routes marked `ADMIN` additionally require the admin role.

The list below is checked against the code by `server/tests/unit/api-docs.test.ts`: every registered route must appear here, and every endpoint listed here must exist.

---

## Health, Metrics & Runtime Config

- `GET /health` — Lightweight liveness check used by Docker `HEALTHCHECK`. Public.
- `GET /api/health` — Liveness plus uptime and timestamp. Public.
- `GET /metrics` — Prometheus process & HTTP metrics. **404 unless `METRICS_TOKEN` is configured**; with the token set, the `x-metrics-token` header is required (wrong token → `403`).
- `GET /api/runtime-config` — Public runtime feature flags (`apiBase`, `database`, `features`) used by the client at startup.

## Authentication & Session

- `GET /api/auth/config` — Public auth configuration (whether password login and Google sign-in are enabled).
- `GET /api/auth/csrf` — Returns `{ csrfToken }`; sets the session cookie. Required before any mutating request.
- `POST /api/auth/login` — Body `{ email, password }`; establishes the session. Rate-limited (10/15 min per client).
- `POST /api/auth/logout` — Destroys the session.
- `POST /api/auth/firebase-login` — Body `{ idToken }`; exchanges a Google ID token for a session (only when Google sign-in is configured).
- `GET /api/auth/me` — The current session user (`{ id, email, role, authMethod }`) or `401`.
- `POST /api/auth/change-password` — Signed-in users. Body `{ currentPassword, newPassword }` (12–72 UTF-8 bytes, bcrypt cost 12). Bumps `sessionVersion` and regenerates the caller session to revoke all other sessions.

## Hosts & Containers

- `GET /api/hosts` — Lists configured hosts (`[{ id, name, provider, nodeLabel, ... }]`).
- `GET /api/hosts/:hostId/summary` — Aggregated host telemetry: `{ totalCpu, memUsed, topCpu, topMem, byContainer, containers }`.
- `GET /api/hosts/:hostId/events` — Recent container events from the shared per-host events connection, newest first. Query: `limit` (1–200, default 50), `containerId`. Response: array of `{ id, hostId, containerId, containerName, action, attributes, createdAt }`; `attributes` (Docker labels) are redacted for non-admins, except `exitCode` of a `die` and `signal` of a `kill` event. A cAdvisor-only host has `start`, `stop` and `oom`, with the name and the image; it never has an exit code, a health status or a restart, and `containerId` is the cgroup path, as in the container list. `400` when its cAdvisor refuses to send events.
- `GET /api/hosts/:hostId/events/stream` — Server-Sent Events live feed of the same events (`event: event` with the event JSON, `event: connection` with `{ connected }` for the server's own connection to the host: first frame and every change; poll while it is false, refetch when it is true again, `:heartbeat`). Ends when the session ends. One server-side events connection per host (Docker, or cAdvisor) is shared by all subscribers. `400` when the host's cAdvisor refuses to send events.
- `GET /api/hosts/:hostId/containers` — Container summaries for one host (label-filtered per role).
- `GET /api/hosts/:hostId/containers/:containerId` — One container summary.
- `GET /api/hosts/:hostId/containers/:containerId/stats` — Normalized telemetry:
  ```json
  {
    "cpuPct": 12.5, "memPct": 45.2, "memBytes": 536870912,
    "blkRead": 1024000, "blkWrite": 512000,
    "netRx": 2048000, "netTx": 1024000, "ts": "2026-01-01T12:00:00.000Z"
  }
  ```
  `memLimitBytes` is the most the container can use: its limit, or the memory of the host when it has none. It is `0`, and `memPct` too, when a cAdvisor host does not say how much memory it has. `blk*` and `net*` are totals since the start of the container. `stopped: true` marks the answer for a container that is not running.
- `GET /api/hosts/:hostId/containers/:id/inspect` — Full inspect data (env, mounts, command, labels; secrets redacted for non-admins).
- `POST /api/hosts/:hostId/containers/:containerId/actions` — `ADMIN`, CSRF-protected, rate-limited (30/min), audited. Body `{ "action": "start" | "stop" | "restart" | "pause" | "unpause" | "remove" }`. Response `{ success, action, id, name, state, noop }`. Status codes: `400` invalid action/ref · `403` not `ADMIN` or bad CSRF · `404` unknown container · `409` state conflict, or stop, pause or remove of ContainerYard itself or its Redis · `501` read-only cAdvisor host.

## Container Logs

Log answers hold at most 4 MB of text (32 MB for a download); the newest part is kept. A user can have four of them open at a time, more get `429`.

### `GET /api/hosts/:hostId/containers/:containerId/logs`

Query parameters: `tail` (default `500`, max `5000`), `since` (ISO-8601 or Unix seconds), `grep` (literal filter), `stdout`/`stderr` (default `true`).

Responses by host type:
```json
{ "mode": "docker", "content": "log content", "truncated": false }
{ "mode": "dozzle", "message": "Open this container in Dozzle.", "dozzleUrl": "https://dozzle.example.internal/container/:id" }
{ "mode": "unsupported", "message": "Live logs are not available for this host yet." }
```

### `GET /api/hosts/:hostId/containers/:containerId/logs/stream`

Server-Sent Events log streaming (Docker hosts). Query: `stdout`, `stderr`, `grep`, `tail`. Events: `event: line` (log payload), `:heartbeat` (keep-alive).

### `GET /api/hosts/:hostId/stacks/:name/logs`

Combined logs of every container in a stack. Query: `tail` (default `500`, max `5000`), `since`.

### `GET /api/logs/download`

`ADMIN` only. Downloads filtered container or host logs. Query: `scope` (`container` | `hostlog`), `hostId`, `containerId` (or `source`), `tail`, `since`, `grep` (literal filter), `format` (`log` | `ndjson`, default `log`). Content-Type `text/plain; charset=utf-8` or `application/x-ndjson; charset=utf-8` (one `{ ts, line }` record per line).

## Host Logs (files, PM2, self-container, remote agents)

- `GET /api/hosts/:hostId/logs` — `ADMIN` only. Lists available log sources for the host.
- `GET /api/hosts/:hostId/logs/:name` — `ADMIN` only. Snapshot (`text/plain`) or, with `follow=1`, a Server-Sent Events live tail (`event: line` / `event: gap` / `event: error`, `:heartbeat`). Query: `tail`, `grep`, `follow`. Snapshot reads write a `hostlogs.read` audit record.

## Stacks

- `GET /api/hosts/:hostId/stacks` — Docker Compose stacks (grouped by `com.docker.compose.project`) with health (`healthy`, `unhealthy`, `partial`, `unknown`) plus `standaloneContainers`.
- `GET /api/hosts/:hostId/stacks/:name` — Container list and aggregated metrics for one stack.
- `POST /api/hosts/:hostId/stacks/:name/action` — `ADMIN`, CSRF-protected, audited. Body `{ "action": "start" | "stop" | "restart" | "remove" }`. Response `{ success, message, affectedContainers, results: [{ id, name, outcome, reason? }] }`; `207` with `success: false` when some containers changed and some did not, `500` when none did.

## Historical Metrics & Export

- `GET /api/hosts/:hostId/containers/:containerId/metrics/history?days=7` — Hourly rows (`days` clamped to `1..90`); `totalNetworkRx/Tx` and `totalBlockRead/Write` are hourly byte deltas or `null`.
- `GET /api/hosts/:hostId/containers/:containerId/metrics/history/first` — `{ firstAggregatedAt }`: the ISO time of the first hourly row ever recorded for the container, or `null` when there is none (or no database).
- `GET /api/hosts/:hostId/containers/:containerId/metrics/export/csv?days=7` — CSV export of one container's hourly metrics (`format=json` for JSON). Both exports are streamed and share a limit of 20 per minute.
- `GET /api/hosts/:hostId/metrics/export/csv?days=7` — The same for all containers of the host.

## Alerts

- **Notification channels:** `GET /api/alerts/channels` · `POST /api/alerts/channels` · `GET /api/alerts/channels/:id` · `PATCH /api/alerts/channels/:id` · `DELETE /api/alerts/channels/:id` · `POST /api/alerts/channels/:id/test` (rate-limited 10/min). Types are `webhook` and `ntfy` only (the old `email`/`browser` types are rejected with 400; rows that still hold them answer 400 on test). Channel configs are redacted for non-admins; webhook and ntfy URLs are validated against internal/metadata addresses, and ntfy configs need a `topic`. An ntfy message is sent as JSON to the server's root URL; `title`, `priority` (1 to 5, or ntfy's names), `tags` and `headers` in the config are optional. A channel that a rule still uses cannot be deleted (`409`).
- **Alert rules:** `GET /api/alerts/rules` · `POST /api/alerts/rules` · `GET /api/alerts/rules/:id` · `PATCH /api/alerts/rules/:id` · `DELETE /api/alerts/rules/:id`. Condition types: `container_status`, `unhealthy`, `restart_count`, `cpu_percent`, `memory_percent`, `log_pattern`. `containerFilter` must be a JSON object with optional `names`, `images` and `labels` keys — anything else is rejected with 400 and matches nothing in the worker. `durationMinutes` is the time a CPU or memory condition must hold, and the window that restarts are counted in. A `log_pattern` rule fires when a new log line contains the threshold text; its operator is not used. `restart_count` and `log_pattern` work on Docker hosts only: cAdvisor reports neither restarts nor logs. `channelId` must be an existing channel (`400`).
- **Delivery:** each channel has its own queue. A message that fails is tried again at the next check, up to ten times. When more than 200 messages wait for a channel, messages of the host with the most of them are left out ("resolved" first), and one message says how many. Log rules read at most the newest 5,000 lines (and 4 MB) per container and check. A `memory_percent` rule says nothing about a container without a limit while its cAdvisor host does not report the memory of the machine.
- **Alert history:** `GET /api/alerts/history?limit=100` · `POST /api/alerts/history/:id/acknowledge` · `DELETE /api/alerts/history?days=30` (prune old rows; alerts that still fire stay). Rows carry `acknowledgedAt`/`acknowledgedBy` (the e-mail address, `[hidden]` for non-admins) and `resolvedAt` (set when the rule stops triggering or the container is removed; the worker sends one resolved notification) and `hostId` (null on rows from before 7.0).

Reading alerts is open to any signed-in user; changing them requires `ADMIN`. Every change (and every refused attempt, rate-limited per user) is written to the audit log.

## Bookmarks & Saved Searches

- `GET /api/bookmarks?containerId=…` · `POST /api/bookmarks` `{ containerId, timestamp, note?, filters? }` · `DELETE /api/bookmarks/:id`
- `GET /api/saved-searches` · `POST /api/saved-searches` · `DELETE /api/saved-searches/:id`
- A user can keep 500 bookmarks and 500 saved searches (`409` after that) and create 30 per minute.

All per-user; one user cannot read or delete another user's rows.

## Disk Usage & Image Clean-up

`ADMIN` only, and only for hosts with a Docker socket (`501` for cAdvisor-only hosts).

- `GET /api/hosts/:hostId/disk` — What Docker keeps on disk, computed on request (rate-limited, 30/min). Response `{ images, containers, volumes, buildCache }`, each `{ total, active, size, reclaimable }` in bytes; `active` is null when Docker does not report it.
- `GET /api/hosts/:hostId/images/dangling` — Preview of a clean-up: images without a name that no container uses, oldest first. Response `{ total, images: [{ id, createdAt, size, uniqueSize }] }` with at most 100 images; `uniqueSize` is the part that no other image shares.
- `POST /api/hosts/:hostId/images/cleanup` — CSRF-protected, rate-limited (10/min), audited per image as `image.remove`. Body `{ "ids": ["sha256:…"] }` with 1 to 100 full image ids. Removes exactly these images, never their untagged parents. Each one is checked again first: an image that got a name or a container since the preview stays. Response `{ results: [{ id, outcome, reason }] }` with `outcome` `removed`, `skipped` or `failed`.

No endpoint deletes volumes or the build cache, and ContainerYard never calls a Docker `prune` endpoint.

## Audit Log

- `GET /api/audit?limit=100&before=<id>&action=container.` — `ADMIN` only. Cursor-paginated (`nextBefore`), newest first. Records `action` (`container.*`, `stack.*`, `image.*`, `auth.*`, `user.*`, `alert.*`, `hostlogs.*`), `outcome` (`started` | `success` | `failure` | `denied`; `started` stays when the app stopped before it could store the result), `userEmail`, `hostId`, `target`, `detail`, `ip`, `createdAt`.

## User Management

- `GET /api/users` — `ADMIN` only. Lists `[{ id, email, role, createdAt, updatedAt }]`.
- `POST /api/users` — `ADMIN`, CSRF-protected. Body `{ email, role, password }` → `201` (`409` on duplicate).
- `PATCH /api/users/:id` — `ADMIN`, CSRF-protected. Updates `role`, bumps `sessionVersion`; blocks self-demotion (`403`) and demoting the last `ADMIN` (`409`).
- `POST /api/users/:id/reset-password` — `ADMIN`, CSRF-protected. Resets the password and bumps `sessionVersion` (revokes sessions).
- `DELETE /api/users/:id` — `ADMIN`, CSRF-protected. Transactional delete of user + bookmarks + saved searches; blocks self-deletion (`403`) and deleting the last `ADMIN` (`409`).
