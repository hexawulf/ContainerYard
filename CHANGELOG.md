# Changelog

All notable changes to ContainerYard are documented in this file.
This project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [7.4.1] - 2027-01-01

The first release of the 7.4 line: 7.4.0 was never published.

### Before you update
- **The database does not change,** and the user (uid 1000) and the volumes are the same.
- **The image has no shell any more.** `docker exec ... sh` does not work; `docker exec ... node` does.
- **Deploy script:** it needs `gh` with a token that can only read public repositories, in `GH_TOKEN`. It mounts the host logs only when `CY_USE_HOSTLOGS_OVERRIDE=1` is set or the running container has them.
- **A VIEWER no longer sees the log of the ContainerYard container itself.** It can hold error details that are for administrators.
- **Alert history:** at most 50,000 closed alerts are kept per host.

### Security
- A full audit found 46 points; 44 are fixed and one in part. See the [report](docs/security/SECURITY_AUDIT_2027-01-01.md).
- **The install steps now check what they start.** They check out nothing until the signature of the release tag is right, and start the image only when GitHub confirms that this repository built it. The script prints a `CY_IMAGE` line that keeps exactly this image.
- **Requests to other hosts always end on time.** A cAdvisor or log agent that stopped in the middle of an answer could leave a request open for good, and container events of that host waited behind it. Earlier versions have this problem too.
- **The PiDeck log agent** has to be 4.2.1 or newer for safe updates: its updater installs signed releases only. See the [deployment guide](DEPLOYMENT.md#log-agent-pideck) for the first update.
- **Google sign-in** leaves no token in the browser, and the server accepts only a sign-in of the last five minutes.
- **One monitored host or one user can no longer use up the memory** with container lists, event floods or abandoned log reads.

### Changed
- **The image is based on distroless Debian 13:** Node and its libraries, without a shell or a package manager. It is about 130 MB smaller, and the scanner lists 46 known findings instead of 239; none of them has a fix yet.
- **Releases are built once.** The same image is started, scanned and then signed, in separate jobs. A fixable critical or high finding stops a release; before, only a critical one did. The full scan reports are kept for 90 days with the run.
- The native Prisma engines in the image are checked against checksums in this repository.
- The README is shorter; the description of the parts is now in the [user guide](docs/GUIDE.md).
- Updated packages (#120, #121).

### Fixed
- **Alerts are not lost** when the database cannot store one at that moment, and waiting alerts are still sent when the app stops.
- **Alert rules that can never fire** are refused with a message.
- **The dashboard opens after a dropped connection:** the entry script and the page parts are requested again.
- **Queries no longer wait for each other until they fail** when the database is busy.
- **A flood of coloured log lines** no longer freezes the tab.
- **"Log out"** works when the session has already ended, and says so when the server does not answer.
- The deploy script makes its backup for every user of the host, asks the address in `CY_BIND` for the health check, and says so when a version does not exist.

## [7.4.0] - 2027-01-01 [NOT PUBLISHED]

The tests of the release run found a request without an end, so no image was published. Everything in it is in 7.4.1.

## [7.3.2] - 2026-12-25

### Before you update
- **The database does not change,** and no setting is new.

### Fixed
- **Search engines: a self-hosted install no longer names itself as the official site.** The canonical link of every page is on `containeryard.org`. Before, a public install named its own address, and so competed with the official site in search results. (#118)

### Changed
- Updated packages, among them Helmet 9 (security headers) and express-rate-limit 8 (request limits) (#108, #109).

## [7.3.1] - 2026-12-25

### Before you update
- **The database does not change,** and no setting is new.

### Fixed
- **Live logs without line breaks no longer stall.** A container that writes a lot of text without a newline, such as a progress bar, could leave its last part waiting until the log ended. Such text now arrives in pieces of at most 64 KiB (#110).

### Changed
- Updated packages, among them TanStack Query and Virtual, and Trivy 0.77.0 for the scan before each release (#113, #114).

## [7.3.0] - 2026-12-25

### Before you update
- **The database does not change,** and no setting is new.
- A proxy in front of a remote cAdvisor must let `/api/v1.3/events` through. If it does not, that host works as before, without events.

### Added
- **Events of cAdvisor hosts.** Containers that start, stop or run out of memory on a remote host are now under Recent events and on the timeline, live and for 30 days, like those of a Docker host. Nothing needs to be installed there. cAdvisor sends no exit codes and no health changes, and the card says so. Out-of-memory events need two more options for the cAdvisor container, see [DEPLOYMENT.md](DEPLOYMENT.md#remote-hosts-cadvisor--dozzle).

### Fixed
- **Events that come at the same moment keep their order.** The stop of a very short container could be listed before its start.
- **A late answer about one host** no longer changes the event status of the host that was chosen after it.

## [7.2.0] - 2026-12-25

### Before you update
- **Viewers can now read two more values of a container event:** the exit code and the signal. Everything else stays hidden from them.
- **The database does not change.** For the new Redis image, take the new `docker-compose.yml` too.

### Changed
- **The dashboard has one grid.** Summary cards, container list, inspector and events share their edges and one gap, and the list and the inspector are equally high.
- **One inspector for the selected container** instead of an overview and a card with real-time metrics. Each value is there once: the graphs with their current values, rate and total for network and disk, the memory limit, then image, command, networks and ports. Long image digests are short on the page; a button copies the full name.
- **Recent events are under the list at full width,** at most 8 rows, with the date when it is not today and the exit code when it is not 0. A finished Compose recreate, and a short-lived container that ended without an error, are one row that opens. Failures always stay rows of their own. Viewers see the same rows: the events API now shows them the exit code and the signal, and still hides image, labels and everything else.

### Fixed
- **Memory in the container list is in bytes,** like the summary card, and sorting by memory uses bytes too. The share of the limit is in the meter and in a tooltip.
- **cAdvisor hosts no longer say that a container has no networks and no ports.** cAdvisor does not report them, and the page says so.
- **"Average CPU per container"** is the name of what the first card always showed.
- **The host list no longer shows a node twice,** as in "Edge 2 (edge2) (edge2)", and the search shows Ctrl K where the keyboard has no ⌘ key.
- **Recent events stay when the Stacks view is open.** Until now the card said there that there were none.
- **The selected container is up to date in the Stacks view.** Its status stayed as it was until the list was shown again. When it is removed, another one is selected.
- **A stopped container is "exited", not "unhealthy".** Docker calls every container with a health check unhealthy once it is stopped, and the details showed that as a failure.
- **Very long container names, images and commands** no longer make the page wider than the window.

### Security
- **The Redis image is `redis:7-bookworm`** (was `redis:7-alpine`). It is the same Redis 7.4.12 and keeps its data. The Alpine image had 13 known high findings in busybox and OpenSSL that have a fix, but no newer build. The Debian image has none with a fix; like the app image, it has some that Debian has not fixed.

## [7.1.2] - 2026-12-25

### Before you update
- **A login ends after seven days,** also when it is used every day. Until now it lived as long as it was used. A session from before the update gets its seven days at its next request.
- **Request bodies may be 64 KB at most and may not be compressed** (415). Scripts that call the API are affected only if they compress what they send.
- **`scripts/docker-deploy.sh` is stricter.** It starts exactly the image that was checked. `--allow-unattested` no longer works for releases that must have a signature; `--attestation-outage` is the way around an outage of GitHub. When the container is gone, a rollback needs `--from <version>`.
- **Bare-metal installs:** `seed.js` refuses the password from `.env.example`. If your first account was created with it, change it in the app; a new value in `.env` has no effect on an existing account.

### Security
The full report of the audit is in `docs/security/SECURITY_AUDIT_2026-12-24.md`: no critical or high finding, 81 confirmed, 68 fixed and 4 fixed in part.
- **Requests without a login can no longer use up the memory** with small compressed bodies, or stall the app with many logins from one IPv6 network. New sessions also have a limit per network.
- **A monitored cAdvisor host is no longer trusted.** Answers, containers and rows per host have a limit, every value is checked, and one bad entry no longer stops the others.
- **Log answers have a limit in bytes:** 4 MB for a view, 32 MB for a download by an admin, and four at a time per user. A line in the browser is cut at 16 KB with a note.
- **Bookmarks and saved searches are limited** to 500 each per user. Limits for signed-in users count per account and no longer per address.
- **Stored events are smaller and limited,** and API answers forbid every cache to keep them.
- **Viewers no longer see** the login name of the admin who acknowledged an alert, or Docker's own error texts.
- **ContainerYard and its Redis cannot be stopped, paused or removed from the page,** because nobody could start them again there. Restart works.
- **Actions are in the audit log before they run,** and a refused Google sign-in shows the address.
- **The image has Node.js 22.24.0** (was 22.23.4), and the release run reports newer Node security releases.
- **Releases:** the published image is started before it is pushed, the general tags move last and never back, and Redis and all build images are pinned by digest with update PRs.

### Changed
- **The dashboard opens with a running container** when there is one. A container you choose stays, also a stopped one.
- **A stack action that works for only some containers says so** (status 207) and names each container and its result.
- **An alert channel that rules still use cannot be deleted** (409), and a rule needs a channel that exists. The rule form says which rules never fire on cAdvisor hosts.

### Fixed
- **The performance timeline shows real values.** Network is a rate and no longer the total since the start. Each graph has a scale that fits its data and shows its largest and current value, so an idle container has a visible line and 250 % CPU is not cut off. Lines, gaps and event marks are placed by time, and a stopped container says "Not running".
- **The graphs open the logs from the keyboard too** (arrow keys choose the time, Enter opens it), and only on hosts that have logs.
- **Memory of containers without a limit on cAdvisor hosts was always 0 %.** It is now the share of the host's memory, as Docker shows it, in the list, the tiles, the timeline, the history and for alert rules. If the host does not say how much memory it has, the list, the tiles and the timeline show the size in bytes.
- **Alerts no longer get lost or arrive twice.** A slow host or receiver no longer delays the others, alerts that wait are sent before the app stops, and a restart no longer reports a stopped container as resolved. Log rules read the newest 5,000 lines per check (was 200), and the log says when lines were left out. "For N minutes" also works on hosts with so many containers that one check cannot read them all.
- **A Docker call that never answers no longer stops alerts and metrics.** It fails after 30 seconds at most (disk usage 3 minutes, actions 15), also when the answer stops halfway.
- **An hour of metrics is no longer lost** when saving it fails or the app stops at that moment.
- **A live log ends when its container stops** instead of staying open without lines.

## [7.1.1] - 2026-12-20

### Fixed
- **A dropped request while the page loads no longer leaves it empty.** The app is loaded in a second step since 7.1.0, and one failed request left only the static text from the server. It is now tried again twice; if that fails too, the page says so and offers a Reload button.
- **The database backup before a deploy can no longer be damaged.** `scripts/docker-deploy.sh` copied the file while the app was writing to it. SQLite now makes the copy, the copy must pass an integrity check, and without a good backup the deploy stops before anything changes. The backup command in `DEPLOYMENT.md` does the same.

## [7.1.0] - 2026-12-20

### Added
- **A public live demo at [containeryard.org/demo](https://containeryard.org/demo).** The real dashboard runs in the browser on made-up data: no account, no install, nothing is sent to a server, and changes stay in the tab and reset on reload. The README and the Docker Hub page link to it, and `scripts/demo-screenshots.mjs` takes its pictures.

### Changed
- **The README and the Docker Hub page show 7.0 with new screenshots.** The Hub page text is `docker/README.md`; the weekly image refresh and a republish of an older version no longer change it.

### Fixed
- **The time range selector no longer disappears when the history chart is empty**, so an older range (24 h / 7 d / 30 d / 90 d) can still be picked when the current one has no data.
- **After a confirmed delete the keyboard focus no longer falls to the page.** When the button that opened the dialog is gone by the time it closes (its row was removed), the focus now lands in the main region.
- **A 90-day history request no longer loads the whole window in one query.** The rows are read and sent one day at a time, like the CSV and JSON exports, and the reading stops when the browser leaves.
- **The live rate tiles no longer show NaN after a container stop or restart.** A counter reset (which Docker also does on restart) is now read as 0 instead of a negative rate.

## [7.0.1] - 2026-12-19

### Fixed
- **cAdvisor hosts on a slow link no longer time out.** The app asked for about 60 samples per container and used two. It now asks for two, which makes the answer about seven times smaller. A server or proxy that refuses the request is read as before.

## [7.0.0] - 2026-12-19

### Security
- **Metrics exports no longer load the whole period into memory.** Several 90-day exports at the same time could push the app over its memory limit. Rows are now read one day at a time and sent as fast as the client reads, and exports are limited to 20 per minute. The output is unchanged.
- **The audit log stores bounded texts.** Parts of a refused request were stored at full length.
- **Two admins who remove or demote each other at the same moment can no longer leave the instance without an admin.**
- **Live streams free their slot when the client leaves while the stream is still opening,** and a client that stops reading is disconnected instead of filling the server's memory.
- **One slow webhook receiver no longer pauses alerting.** The 10-second limit now covers the whole exchange, channels are served side by side, and the next check does not wait for a delivery.
- **cAdvisor requests do not follow redirects,** and error answers no longer carry the configured address or the upstream's text. If your `cadvisorUrl` relies on a redirect, configure the final address.
- **Less detail for viewers and from untrusted input:** alert rule filters hide label values for non-admins, Docker event labels are stored with a size limit, links in the PM2 log folder are ignored, and stack and log names are encoded in links.
- **The Redis password is no longer part of the process list** (`docker-compose.yml`).

### Fixed
- **Rolling back needs `CY_SKIP_DB_PUSH=1`, and `scripts/docker-deploy.sh` now checks it.** It refuses a rollback to an older minor version without the flag, an upgrade with the flag still set, and an image whose version label is not the requested version. `DEPLOYMENT.md` now describes what happens without the flag.
- **`:latest` and `:X.Y` on Docker Hub only move forward.** Republishing an older version no longer moves them back, and release runs go one at a time. The vulnerability gate now also scans the arm64 image.
- **A log line that was already counted is not counted again** on hosts with more than 500 containers.
- **A long container command no longer stretches the dashboard on a phone.** It is cut to three lines there; Inspect shows all of it. The "Started …" text is shorter, so it stays on one line.
- **The row actions menu no longer loses its first item's focus or closes on a stale scroll event.** The menu's initial focus was scheduled with `requestAnimationFrame` at open time; on a busy main thread that frame could run before the portal committed, leaving the menu open with nothing focused. The focus now runs in an effect after the commit. Separately, the E2E menu test scrolled the target row into view before focusing it: on a host with many containers `focus()` scrolls the list and the browser dispatches that scroll event asynchronously, after the menu has opened, and the menu's close-on-scroll handler removed it.
- **Opening `/alerts` directly no longer answers 404.** The page rendered, but the server sent it with status 404 because its list of client routes did not know it. A test now compares that list with the routes of the client.
- **Stat-chip values no longer wrap inside their tile on phone.** A wide live value (for example `235.1 KB/s`) wrapped to a second line inside the fixed-height Real-time Metrics tiles at 390 px, growing the card by one line and making the page height jump as numbers changed; values (and labels) now truncate with the full text available on hover.
- **A restart inside an hour no longer writes a second metrics row.** Hourly metric rows are now upserted on (host, container, hour): when a row already exists for the same container and hour — the case after an app restart that flushed the partial hour — the new samples merge into it instead of creating a duplicate. Averages are weighted by sample count, maxima are kept, counter totals are added. No schema change.
- **Server log lines have levels and keep their stack traces.** `log()` routes `warn`, `error` and `fatal` lines to stderr (info stays on stdout), prints the stack trace when an error object is passed with an error-level line instead of losing it in string interpolation, and scrubs URL credentials (`scheme://user:pass@`) from every line and stack centrally, so a credentialed URL can never reach a log line whatever a call site interpolated.
- **The dashboard tells the truth and refreshes itself.** The container list and the stacks view now refetch every 5 seconds (no polling in a hidden tab, previous data kept during refetch so there is no flicker and selection, scroll position and open dialogs survive), so a paused container shows as paused within seconds instead of never; the request budget stays under 50/min (measured 44). "Started" shows the real start time instead of the creation time, uptime sorting uses the start time with the longest-running first, port mappings read host → container like Docker writes them, and the landing page no longer promises regex filtering or read-only socket defaults it does not deliver.
- **Server numbers agree and shutdown is clean.** The host summary (table and cards) now uses the same working-set memory formula as the container detail path (page cache excluded), all Docker stats collectors share one parsing path, and stats calls run at most 5 in parallel instead of unbounded. Docker healthchecks are visible: an unhealthy container shows `unhealthy` in the table and detail panel instead of plain green `running`, and stack health comes from Docker (a finished one-shot with exit 0 no longer marks a stack partial; a failed one or a failing healthcheck makes it unhealthy). Hourly metric rows are stamped with the UTC hour they measured, not the hour they were saved, and samples on both sides of an hour boundary go to separate rows. SIGTERM/SIGINT now flush the partial metrics hour and exit 0, so `docker stop` reports exit code 0 instead of 143 and no collected metrics are lost. Unpausing a container no longer counts as a restart.
- **Dashboard polling no longer uses up the anonymous request allowance.** Signed-in and anonymous requests from one address shared a single counter, so after a long session the landing and login pages could answer 429. Each kind now has its own counter; the limits (1,000 anonymous and 10,000 signed-in requests per 15 minutes) are unchanged.

- **An alert rule can be switched off and on again by keyboard, and the same holds for the row menu.** Both controls were disabled while they saved, so the browser dropped the focus after each press. They now stay focusable and ignore a second press until the save is done.
- **The empty history chart no longer stays on "Checking when records start…"** when that lookup fails; it says that the lookup failed.
- **Closing an overlay returns focus to the control that opened it.** The log drawer, the inspect dialog, the alert forms, the delete confirmations, the container and stack confirmations, saved searches, the password reset, the host log viewer and the disk clean-up preview now capture the focused element when they open and focus it again on close, through one shared `useFocusReturn` hook; before, focus fell back to the top of the page. Found by the new keyboard walk, which also covers the dashboard, the log drawer, the alert forms and the clean-up dialog with visible focus throughout.
- **Accessibility defects fixed across the app.** The dashboard and history-chart tabs no longer leave a dangling `aria-controls` (tab panels stay mounted and hide when inactive), the toast close button has an accessible name, the destructive menu items and host-log cards use the status-danger token instead of the old destructive red, the log view and scroll areas are keyboard focusable with a visible focus ring, the footer Style Guide link, the skip link, the overlay close buttons (dialog and drawer) and the JSON-line expander in the log viewer all meet the 24x24 px target minimum (the expander keeps its old layout footprint through compensating negative margins), and the skip link becomes visible when focused.

### Added
- **The remaining screens wear the approved 7.0 look, and the empty history chart says why it is empty.** Host Logs, the landing page, the login page, the header dialogs and the 404 page now follow the direction-B system (title + muted subtitle, calm cards, outline status pills instead of tinted badges, no decorative gradient on the landing hero); areas, order and actions are unchanged. The container list shows a quiet hint — a soft edge plus "9 of 23 shown" (7 on phone) — that disappears at the end of the list and when every row fits, without touching the scroll window's exact row multiple or the sticky header. An empty history chart now states its reason: no database, no data in this range yet (with the time of the first hourly row, from the new `GET /api/hosts/:hostId/containers/:containerId/metrics/history/first` endpoint), or a load error with a Try again button. The Alerts page has a switch per rule (ADMIN only) that turns the rule on and off through the existing `enabled` field, sending only that field; the worker's behaviour is unchanged — a disabled rule closes its firing alert without a message. `/styleguide` now shows the design system as built (tokens, buttons, pills, cards, table pattern, states) instead of the two design-phase proposals, which are deleted; the route, the footer link and the contrast test stay.
- **A System page with disk usage, image clean-up and activity (7.0 system).** ADMINs open `/system` from the dashboard. The Disk card shows count, size and unused size of images, containers, volumes and build cache on the local Docker host; it loads when the page opens and on Refresh, never in the background. Dangling images (no name, no container) can be removed after a preview: the dialog lists exactly the images that are sent, the server checks each one again right before it removes it, and one that got a name or a container in the meantime stays and is reported with the reason. Untagged parent images stay too. The clean-up takes full image ids only, never calls a Docker `prune` endpoint, is rate-limited and is audited per image. Nothing in ContainerYard deletes volumes. The Activity card makes the audit log readable: who did what, when, and whether it worked, with a filter and older entries on request. New endpoints `GET /api/hosts/:hostId/disk`, `GET /api/hosts/:hostId/images/dangling` and `POST /api/hosts/:hostId/images/cleanup`.
- **An Alerts page that makes the hardened alerting reachable (7.0 alerts).** `/alerts` lists notification channels, rules and history with acknowledge. ADMIN creates webhook and native ntfy channels (both delivered through the SSRF-safe sender) and rules of six types (state, unhealthy, restarts, CPU, memory, log text); VIEWER reads without secrets — channel configs arrive redacted. Rules fire once and send one resolved notice when they clear (history rows carry a resolved timestamp). A container that is removed resolves its alert, a value that cannot be read changes nothing, and a delivery that fails is tried again in the next checks. Unresolved history rows from 6.2 are closed at the first start, without a notification. A rule's condition must hold for its whole duration window, however long, instead of one sample, an unreadable container filter is rejected on save and matches nothing in the worker, log-text rules read only new lines (bounded in size and time) and fire when one contains the text, and on a cAdvisor host a stopped container is evaluated as "missing" instead of disappearing. The old email and browser channel types are rejected on save; rows that still hold them show as unsupported and are skipped by the worker. New `e2e/alerts.spec.ts` (4 tests), unit tests for the whole worker, its helpers and ntfy delivery, and integration tests including a local receiver that gets exactly one firing and one resolved notification.
- **Container events stream live from one shared Docker connection per host (7.0 events).** The server holds a single `docker events` connection per Docker host from its start, so events and restarts are recorded whether or not a browser is open, and shares it with every signed-in client: lifecycle events (create, start, stop, die, kill, restart, pause, unpause, oom, destroy, health_status) are parsed from the stream, stored in a new additive, nullable `ContainerEvent` table (pruned after 30 days) and broadcast over a Server-Sent Events endpoint that closes when the session ends, reports when the Docker connection is lost and when it is back, and reconnects with a backoff that doubles up to 30 s. Each start of a container that ran before feeds the existing restart history once, so old restart rows stay readable. The dashboard gains an Events card (recent lifecycle events per host; the VIEWER role sees redacted labels) and the performance timeline marks the selected container's events. The container list refetches when a lifecycle event arrives (bursts such as a restart's die+start pair are coalesced into one refetch) and otherwise polls every 60 s while the stream is live, falling back to 5 s polling when it is not — cAdvisor hosts and lost streams keep working through polling, and browser streams end with the session like the log stream does. Healthcheck probe noise (`exec_*`) is dropped by an action allowlist so probes no longer cause constant refetches. Measured against the demo workload: 30 requests per minute on the open dashboard (budget 35; 46 at 6.2.5), with the dashboard at 592 ms LCP, 0 ms TBT and 530 kB JS (budgets 928 ms, 200 ms, 600 kB). New `e2e/events.spec.ts` (3 tests), hub unit tests with a fake Docker stream, client unit tests for the event-kind mapping and integration tests for the routes and the stream.
- **End-to-end safety net against a demo workload that lives in the repo.** `e2e/demo-compose.yml` starts six synthetic containers (healthy, unhealthy, crash loop, finished one-shot, busy CPU, mixed logs) marked with the OCI annotation `org.opencontainers.image.title=containeryard-demo`; CI starts it before the Playwright suite. New specs cover the dashboard list, filters, sort, selection and stacks view, the log drawer (snapshot, grep, live tail), log-moment deep links, the read-only VIEWER view and the 390 px phone layout. Sessions are shared per run through a Playwright global setup (the login rate limiter allows 10 logins per 15 minutes), all waits are state-based, and retries are disabled everywhere.
- **A 7.0 design proposal on `/styleguide` (proposal only — no existing screen changes).** Two directions inside today's layout, built from the real components with synthetic data: "Operations console" (dense, monospace numbers, one-row toolbar, outline status pills, actions in a menu) and "Calm cards" (spacious, sentence-case labels, meters, a next step in every state). Each shows the dashboard at 1440 px and in a 390 px phone frame, the log viewer, the alerts screen, host logs, and the empty, loading, error and host-offline states, in both themes. `docs/design/7.0-spec.md` records the directions, 25 concrete defects of today's screens with their evidence screenshots and the branch that fixes each, and computed WCAG 2.2 contrast tables for every color pair in both themes — including two findings about today's UI: the light-theme tinted status badges measure 4.43:1 (running) and 4.35:1 (warning), below AA, and input borders sit below the 3:1 UI threshold.

- **Accessibility and visual regression tests run in CI.** `e2e/a11y.spec.ts` scans every route and every dialog, menu and drawer in its open state with axe (WCAG 2.2 AA tags) as ADMIN, VIEWER and signed out, in both themes at 390 and 1440 px — 0 violations, and the app was fixed rather than the rule list. `e2e/keyboard.spec.ts` walks the dashboard, the log drawer, the alert forms and the clean-up dialog by keyboard. Both run in `test:e2e:ci`. `e2e/visual.spec.ts` compares 32 reference screenshots (landing, login, dashboard, log drawer, host logs, alerts, system, 404 — both themes, 1440 and 390 px) against committed images in `e2e/visual-references/`; every API answer comes from fixed synthetic data in `e2e/visualMocks.ts` under a fixed clock with animations off, so the images contain no data of the machine the tests run on. `npm run test:visual` runs them the same way here and in CI, inside the official Playwright image pinned by digest whose version matches `@playwright/test` exactly (the script refuses to run on a mismatch); a planted 2 px shift fails the comparison. CI gains a third job, "Visual Reference Tests"; the two existing job names are unchanged.
- **The docs and screenshots match the 7.0 code.** The README names the new features (events, alerts, the shared log viewer, the System page) and shows the new `docs/screenshots/v7.0/` images, which show only the synthetic demo workload (the System page and alert data use fixed synthetic answers). `DEPLOYMENT.md` documents upgrading from 6.2 and rolling back with `CY_SKIP_DB_PUSH=1` (without it the old image does not start). `AGENTS.md`, `docs/ARCHITECTURE.md` and `docs/DESIGN_GUIDELINES.md` match the code (events hub, alert worker, `ContainerEvent`, the screen system and the accessibility gates), and the Docker Hub description text lives in `docs/DOCKERHUB.md` as an unpublished draft.

### Changed
- **One log viewer for both screens, with colours, a severity filter and a visible reconnect state (7.0 log viewer).** The container log drawer and the Host Logs page now share a single virtualized viewer: ANSI SGR colour codes become CSS classes on plain text segments, and log text is rendered as React text nodes, so markup inside a log line is escaped by construction and unknown or unsupported codes (256-color, RGB, cursor movement) are dropped instead of reaching the screen. A severity filter (fatal/error/warn/info/debug/trace) narrows the list, JSON lines open into a formatted view, and 5,000 lines stay smooth because only the visible window is rendered. The live tail reconnects with a backoff that doubles after each failure (1 s up to 30 s), shows its state (Live / Reconnecting in Ns… / Session ended) beside the controls, stops when the session ends, and skips the block the server sends again after a reconnect, while lines that really repeat stay — proven by an E2E test that cuts the connection at a proxy, proves the cut took effect, and watches the tail resume without doubled lines. On phone the controls collapse behind one Settings button. Bookmarks, saved searches, downloads, keyboard shortcuts and the 6.2 deep links keep working, and the old second viewer component is deleted. New `e2e/log-stream.spec.ts` (5 tests) plus 8 unit tests for the ANSI parser, shown failing on a planted error and then passing.
- **The dashboard wears the approved 7.0 look (direction B with the one-row toolbar).** The title row carries a subtitle ("8 of 15 containers running · host Local Docker"); the three mixed summary cards become three direction-B cards (icon + sentence-case label + one clear number + one subline), compacting to a single row of tiles on phone. The filter toolbar sits on one line from the two-column breakpoint up — search, state, label, image and sort (field and direction) all visible, no "Filters" button — and below sm search stays visible while the rest collapses behind one button that shows the active-filter count; every 6.2 control keeps its aria-label, its Select and its localStorage keys, and each is rendered exactly once. List rows are fixed-height with the image on a second line, the status pill in every row at every width, CPU/memory values with thin meters, and the rare and destructive actions (start/stop/restart/pause/remove) collapsed into a per-row menu that is fully keyboard operable (Enter/Space/ArrowDown opens and focuses the first item, arrows navigate, Escape returns focus) and keeps the confirmation dialog for destructive actions. The list scroll window is an exact multiple of the row height (no half row at the bottom edge, at 1440 and at 390), the right column stays in view beside a long list, and the phone page measures 1735px with 15 containers (budget 2000) with the first row inside the first 525px (budget 844). Every lazy part (list, stacks, log drawer, inspect, history chart, timeline, stat chips) has its own error boundary with a "Try again" that retries the chunk import, so a failed chunk never blanks the page — proven by an E2E test that blocks the chunk request, proves the block took effect, and retries successfully. New `e2e/dashboard-layout.spec.ts` (8 tests) covers the toolbar line, phone collapse, row x-alignment, window edges, phone budget, geometry at 390/768/1024/1440, the menu keyboard contract and the chunk-block retry; all 24 pre-existing E2E tests pass unmodified.
- **Status badges become outline pills and input borders reach the 3:1 UI bar (7.0 ui-foundation).** Every container, stack and detail status badge is now the shared `StatusPill`: a leading dot plus the sentence-case status word in the status color on the surface, no tint fill. The old tinted badge measured 4.43:1 (running) and 4.35:1 (warning) in the light theme, below WCAG AA; the outline pill measures 4.97–6.64:1 light and 5.94–10.00:1 dark. The `--input` border token was darkened in light (`214 26% 82%` → `214 26% 55%`, 1.53:1 → 3.55:1 on background) and lightened in dark (`220 15% 24%` → `220 15% 45%`, 1.67:1 → 3.65:1) so form boundaries meet the WCAG 1.4.11 3:1 bar in both themes. A new unit test computes the WCAG contrast of every text and UI token pair from the real `index.css` tokens in both themes and fails below 4.5:1 (text) or 3:1 (UI boundaries); token names the theme script and charts read are unchanged. `docs/DESIGN_GUIDELINES.md` documents the pill and the new border values.
- **Dependencies updated inside their declared ranges; `npm audit` reports 0 findings.** The `ws`, `@types/ws` and `bufferutil` packages are removed (nothing imported them; `bufferutil` was only `ws`'s optional accelerator), and the `qs` and `websocket-driver` overrides are dropped because the registry versions their dependents resolve to now already satisfy the security floors (`qs@6.17.2`, `websocket-driver@0.8.3`, proven with `npm ls`). The `@prisma/config` `deepmerge-ts`/`effect` override stays: `@prisma/config` pins the exact older versions it exists to replace. CI gains four gate steps inside the two existing jobs (names unchanged): knip, circular imports, dependency audit and a bundle budget checked both on the local build and against the built image.
- **Dead weight removed; no behavior change.** One set of shared types (`shared/monitoring.ts` is the single source for client and server), one `formatBytes`, one host-summary aggregation shared by the Docker and cAdvisor providers, and server logging routed through the existing `log()` helper instead of 44 raw `console.*` calls. Proven-unused exports, the `runtime-config` `isPostgreSQL` field (always false; the app is SQLite-only) and misleading PostgreSQL/Express 4 comments are gone. The four largest files were split by task (dashboard page, user administration dialog, alert routes, host-log routes); the raw knip list shrank from 69 unused exports and 36 unused types to only the intentional shadcn/ui kit surface, so the knip gate now fails on any new unused export.
- **The docs match the code, and a test keeps them matched.** `AGENTS.md` now states the real stack (React 19, Express 5, Prisma 6 on SQLite only, Vite 8, Zod schemas — no more React 18, Drizzle or "PostgreSQL optional") and lists the gate commands; the README names v6.2.5 and the real unit-test count; `docs/ARCHITECTURE.md` names the versions and no longer calls the repository a monorepo. `docs/API.md` was rewritten against the code: all 56 routes are documented, the removed metrics endpoints are gone, the log responses show the real `{mode: "docker" | "dozzle" | "unsupported"}` shapes, and `/metrics` documents its 404-without-token behavior. A new unit test walks the real router objects — the mounts are parsed out of `index.ts` and the direct app routes out of `server/src` — and fails in both directions: a registered route missing from `API.md`, or a documented endpoint that no longer exists. The walk runs in a child process so that importing the route modules does not pull their untested handler bodies into the coverage denominator.

### Performance
- **The dashboard opens 44 % lighter and recharts loads only with the history chart.** The stat-chip sparklines and the timeline strip are plain SVG polylines instead of recharts charts, so the JavaScript loaded when the dashboard opens dropped from 979.7 kB to 545.8 kB unpacked (budget 600 kB) and the entry chunk from 507.5 kB to 474.5 kB. Opening the history chart loads the chart library on demand; its total footprint is 122.6 kB gzip against the 129.0 kB the feature cost at 6.2.5. The bundle-budget gate now fails if any dashboard-open chunk carries recharts markers.
- **Fonts are self-hosted.** Inter and JetBrains Mono ship as variable woff2 files in `public/fonts/` with their SIL OFL 1.1 licence texts, declared via `@font-face` with `font-display: swap`. The page no longer contacts Google Fonts at runtime, and both `fonts.googleapis.com` and `fonts.gstatic.com` are removed from the CSP.

### Breaking
- **Five endpoints without a caller are removed:** `GET /api/containers`, `GET /api/hosts/:id/metrics/summary`, `GET /api/hosts/:id/metrics/top-cpu`, `GET /api/hosts/:id/metrics/top-memory` and `GET /api/hosts/:id/stats`. Every screen uses the per-host container, summary and stats routes that remain.
- **`GET /metrics` answers 404 when `METRICS_TOKEN` is not configured.** The Prometheus endpoint is no longer public by default; set `METRICS_TOKEN` and send the `x-metrics-token` header to scrape it (a wrong token still answers 403). `/health` and `/api/health` are unchanged.

## [6.2.5] - 2026-12-11

### Changed
- **Drop unused server cache-reset helpers (#90).** Removed the unreferenced `resetFirebaseAdminForTests()` export from `server/src/services/firebaseAuth.ts` and `clearProviderCache()` from `server/src/services/hostLogs/index.ts`. No runtime behavior changes.

## [6.2.4] - 2026-12-08

### Security
- **Signed build provenance, verified on deploy (CY-42).** The release workflow now creates a GitHub artifact attestation for every image it pushes, including the weekly rebuild: SLSA provenance, signed for this repository's `release.yml` and stored beside the image. `scripts/docker-deploy.sh` runs `gh attestation verify` on the exact digest it pulled and refuses to deploy an image that fails the check. A tag re-pushed with a leaked Docker Hub token can therefore no longer reach production. The release notes include the verify command. Releases before 6.2.4 have no attestation; deploy them with `--allow-unattested`, which logs a warning.

## [6.2.3] - 2026-12-08

### Changed
- **The release workflow creates the GitHub release.** Until 6.2.2 the GitHub release was made by hand after the images were pushed. A new `release` job now creates it from the tag's `CHANGELOG.md` section (`scripts/release-notes.sh`) and attaches both SPDX SBOMs (amd64, arm64) and `SHA256SUMS`. The notes name the image digest. A manual republish updates the existing release instead of failing. Pre-releases, and republishes with `latest` unticked, are never marked Latest, because the weekly refresh rebuilds whichever release is Latest. The tag job now refuses a tag with no CHANGELOG section before anything is pushed to Docker Hub.

### Fixed
- **`/login` and `/styleguide` are `noindex` in the HTML as served.** 6.2.2 set the robots meta only from JavaScript after the app loaded, so the page the server sent still carried the landing page's canonical URL and no robots tag. The SPA fallback (`server/src/spaFallback.ts`) now sends those routes with `<meta name="robots" content="noindex" />` in place of the canonical link, plus an `X-Robots-Tag: noindex` header. The route list lives in `shared/seo.ts` and the client uses the same list. A unit test covers the fallback, and an integration test checks the served HTML of the real image in CI.

## [6.2.2] - 2026-12-08

### Added
- **`/llms.txt`** ([llmstxt.org](https://llmstxt.org) format): a short summary of ContainerYard for AI search engines and agents, with links to the docs, the Docker Hub image, the security policy and the latest audit. It is served from `client/public` like `robots.txt`; a missing file is a plain 404, never the SPA shell, and `verify:dist` fails without it (#83).

### Changed
- **SEO:** `/login` and `/styleguide` are `noindex`, every route sets its own canonical URL, and the landing page ships a static intro for crawlers (#78).

### Tests
- The SSRF loopback connect-time test stubs `dns.lookup`, so it no longer depends on the runner's resolver (#79).

## [6.2.1] - 2026-12-02

### Security
- **`websocket-driver` pinned to `^0.8.3`** with an npm override (GHSA-c4gv-fww2-jp3r, GHSA-v36f-rjg3-3v46, GHSA-9g4r-f5gq-qjrr, GHSA-7487-9gcw-9w8w, GHSA-v674-7268-hvqh). It is a runtime dependency through `firebase-admin` → `@firebase/database` → `faye-websocket`.
- **`ws` 8.22.1 → 8.23.1** (GHSA-37g9-w4hg-h9qr, memory exhaustion through unbounded automatic pong responses).
- Dev only: `cross-spawn` 7.0.6 → 7.1.2 (GHSA-ghv9-86vm-4v8m). `npm audit`: 0 vulnerabilities.

### Changed
- Dependabot ignores TypeScript major updates; the TypeScript 6/7 migration is planned work, not a routine bump.

## [6.2.0] - 2026-12-02

### Added
- **Container name search & keyboard shortcuts:** Added a Name search input to the Dashboard container toolbar (`Cmd/Ctrl + K` to focus, `Esc` to clear) and wired `Cmd/Ctrl + F` (focus grep) and `Cmd/Ctrl + L` (clear live logs / grep) inside `LogsDrawer`.
- **Live per-row CPU & Memory across all containers:** `/api/hosts/:hostId/summary` now returns a `byContainer` stats map so every running row in `ContainerTable` displays live CPU/Memory percentages and CPU/Memory sorting works across all containers immediately.
- **Shareable Log Moment deep links & filtered `.log`/`.ndjson` export:** Log bookmark deep links now include `host` and open directly to the bookmarked host, container, timestamp, and filter on `/dashboard`. `GET /api/logs/download` now honors `grep` filters and supports `format=ndjson` (`application/x-ndjson`).

### Security
- **CSP tightening:** Added `form-action 'self'` and `script-src-attr 'none'` to both Firebase-disabled and Firebase-enabled production Content-Security-Policy configurations.
- **Webhook SSRF IPv6 coverage:** Blocked NAT64 (`64:ff9b::/96`, `64:ff9b:1::/48`), 6to4 (`2002::/16`), deprecated IPv4-compatible IPv6 (`::/96`), and hex-form IPv4-mapped IPv6 (`::ffff:XXXX:XXXX`) in `safeWebhook.ts`.
- **Rate-limit & error-handling parity:** Applied IPv6 `/64` `rateLimitKey` to `actionRateLimiter`, added a dedicated 10/min rate limiter and production error redaction to `POST /api/alerts/channels/:id/test`, set `Content-Type: text/plain` on the non-API Express error fallback, and changed the code default of `COOKIE_SAMESITE` from `"none"` to `"lax"`.

### Performance
- **Metrics aggregator concurrency & cAdvisor bulk polling:** `metricsAggregator` now polls Docker container stats with bounded concurrency (5 in-flight) instead of sequentially, guards against overlapping 60s collection ticks, and fetches all remote cAdvisor container stats in a single `/subcontainers` request (`listContainerStats`).
- **Virtualized `LogsDrawer` & batched SSE log streaming:** `LogsDrawer` now virtualizes log rows using `@tanstack/react-virtual` (reusing the existing dependency) with dynamic `measureElement` row sizing instead of rendering up to 5,000 DOM nodes. Both `LogsDrawer` and `LogsViewer` now batch live SSE log lines per animation frame (`createLogBatcher`), cap live buffers at 5,000 lines (`appendLogLines`), and debounce `grep` input by 300ms to avoid per-keystroke fetches and SSE reconnects.

### Fixed
- **Hourly Network & Disk I/O counter delta accuracy:** `metricsAggregator` now records per-hour counter deltas (`computeCounterDelta`, resetting cleanly on container restarts) instead of summing cumulative cgroup totals across 60 samples. `ContainerMetricsHourly` network/block columns are now nullable (`String?`) so pre-fix inflated rows can be cleared without losing CPU/memory history.
- **Historical Metrics chart (`HistoricalMetricsChart`):** Passes `?days=` to `/metrics/history` (fixing 30d/90d selectors that previously always showed 7d), adds a `24h` window and `Network & Disk` tab, preserves hourly X-axis timestamps instead of collapsing same-day labels, removes erroneous `stackId` stacking of `avg` onto `max` in Area mode, encodes cAdvisor container IDs on CSV/JSON export, and wraps header controls cleanly at 390px.
- **Live auto-scroll & wrapped log line clipping:** Replaced `LogsDrawer`'s broken `ScrollArea` root `scrollTop` assignment with a real scrollable container + bottom tracking and a "Jump to bottom" button; removed hardcoded 24px row height in `LogsViewer` so wrapped long lines no longer clip or overlap.
- **Inspect on unselected rows & table keyboard accessibility:** Clicking Inspect on any non-selected row in `ContainerTable` or `StackView` now selects the container and opens `InspectModal` immediately (showing a loading state while details fetch). `ContainerTable` rows now support keyboard selection (`Tab`, `Enter`/`Space`) with a canonical teal left selection accent.
- **LogsDrawer RBAC & accessibility polish:** Hid the ADMIN-only log download buttons from `VIEWER` sessions, distinguished Jump vs Copy Deep Link bookmark icons with explicit `aria-label`s, and switched `ApiStatusBanner` from low-contrast `amber-600` (3.11:1) to WCAG AA `status-warning` tokens (4.85:1 light / 10.48:1 dark).
- **Docs:** Trimmed stale README bullets referencing removed query DSL and multi-container log interleaving features.

## [6.1.0] - 2026-11-28

Security release from the 2026-11-28 swarm audit (`docs/security/SECURITY_AUDIT_2026-11-28.md`):
0 critical, 0 high; all 4 medium and 17 of 23 low findings fixed.

### Security
- **VIEWER redaction:** non-admins no longer see notification channel secrets (webhook URLs, auth headers), container
  commands, host mount sources, or container label values (except the compose project/service/number labels and
  `org.opencontainers.image.*`). ADMIN responses are unchanged.
- **Startup refuses unsafe config:** `.env.example` placeholder values for `SESSION_SECRET`, `ADMIN_PASSWORD` and
  `REDIS_PASSWORD` (also inside `REDIS_URL`) are rejected; `AUTH_DISABLED=true` is refused with `NODE_ENV=production`;
  `VITE_AUTH_DISABLED` no longer disables server auth.
- **Input and path hardening:** container log `tail` clamped to 1..5000; cAdvisor container paths anchored at both ends;
  CSV exports neutralise spreadsheet formulas; metrics windows capped at 90 days.
- **Sessions and rate limits:** live log streams end when the session is gone from the store (logout, expiry); IPv6
  clients are rate-limited per /64.
- **Audit and logging:** every alert channel/rule/history change and denied attempt is audited (denials capped per
  user); `acknowledgedBy` comes from the session and re-acknowledging returns 409; cAdvisor URLs and errors are logged
  without credentials.
- **Runtime and release:** `Permissions-Policy` header; compose memory/PID/CPU limits (overridable); owner-only deploy
  backups; releases only for tags on `main`; key and service-account files ignored by git and the build context.

### Added
- `BIND_HOST` (listen address; `127.0.0.1` in `ecosystem.config.cjs`), `METRICS_RETENTION_DAYS` (default 90),
  `ALERT_HISTORY_RETENTION_DAYS` (opt-in), `CY_HOSTLOG_ALLOW_HTTP` (silences the plain-http agent warning),
  `CY_MEM_LIMIT` / `CY_PIDS_LIMIT` / `CY_CPUS` / `CY_REDIS_*` compose overrides.

### Changed
- `ADMIN_PASSWORD` is only required on first boot (empty `User` table); remove it from `.env` afterwards.
- Hourly metrics older than 90 days are pruned daily.
- DEPLOYMENT.md: "Behind a CDN" real-IP section, HSTS at the proxy, new variables.

## [6.0.0] - 2026-11-28

### Added
- **Playwright E2E in CI:** Wired `e2e/theme.spec.ts`, `e2e/hostlogs-switcher.spec.ts`, and `e2e/header-actions.spec.ts` into the Docker CI job (`npm run test:e2e:ci`) against the live Compose stack on `http://127.0.0.1:5008`, with failure report artifact upload (`retention-days: 7`) and `UPDATE_SCREENSHOTS=1` gating so CI runs never modify tracked PNGs.

### Changed
- **Runtime Stack Modernization (React 19 / Express 5 / Vite 8):**
  - Upgraded **Express 4 → Express 5** (`express@5`, `@types/express@5`), updated wildcard routes (`/{*splat}`, `/api/{*splat}`), and narrowed route `req.params` types across server route handlers.
  - Upgraded **React 18 → React 19** (`react@19`, `react-dom@19`, `@types/react@19`, `@types/react-dom@19`), removed `react-helmet-async` and `<HelmetProvider>`, and migrated all pages to React 19 native `<title>` hoisting.
  - Upgraded **Vite 6 → Vite 8** (`vite@8`, `@vitejs/plugin-react@6`, `@types/node@^22.12.0`) with Rolldown production bundling (~5x faster client builds) and updated `AboutModal` tech stack labels.

### Fixed
- **Playwright `__Secure-` Session Cookies on Loopback:** Updated `e2e/header-actions.spec.ts` cookie injection to set explicit `domain`, `path`, `httpOnly`, `secure`, and `sameSite` fields so Chromium accepts `__Secure-cy.sid` against `http://127.0.0.1:5008`.

## [5.6.0] - 2026-11-27

### Added
- **Unified Prisma + SQLite Data Layer:** Added `NotificationChannel`, `AlertRule`, `AlertHistory`, `ContainerMetricsHourly`, and `ContainerRestart` models + SQLite migration to Prisma so proactive alerting, hourly historical metrics, and restart tracking work out of the box in Docker/SQLite without PostgreSQL.
- **Showcase Documentation:** Added `CONTRIBUTING.md`, `docs/ARCHITECTURE.md` (with Mermaid trust-boundary diagram), `docs/API.md`, and moved `design_guidelines.md` to `docs/DESIGN_GUIDELINES.md`.
- **Integration Tests:** Added Docker Compose SQLite integration coverage for alert channel/rule CRUD, partial `PATCH` preservation, `/api/runtime-config` feature flags, and historical metrics JSON/CSV endpoints.

### Changed
- **Package & Repo Hygiene:** Renamed package from `rest-express` to `containeryard`, removed mismatched `packageManager: pnpm` field, trimmed `README.md` into a concise showcase guide, and removed redundant root files (`.env.production`, `CLAUDE.md`, `GEMINI.md`).
- **Removed Drizzle/Neon Split:** Deleted `server/db.ts`, `server/src/config/databaseCapabilities.ts`, and removed `drizzle-orm`, `drizzle-zod`, and `@neondatabase/serverless` (`shared/schema.ts` is now pure Zod schemas and TypeScript types).

### Fixed
- **Alert History Retention & Debounce:** Implemented real age-based deletion in `DELETE /api/alerts/history` and ordered alert debounce lookups by `createdAt desc`.

## [5.5.2] - 2026-11-23

### Changed
- **0xWulf Canonical Teal Palette:** Migrated ContainerYard's primary accent tokens from blue (`217 91% 50%`) to canonical teal (`#0F766E` light primary with 5.47:1 WCAG AA contrast, `#0D9488` light ring/chart-1, `#14B8A6` dark primary with deep teal-ink foreground 7.4:1, `#2DD4BF` dark chart-1) plus canonical light (`#99F6E4`) and dark (`#134E4A`) `::selection` highlights.
- **Favicons & Docs:** Updated `client/public/favicon.svg` to the canonical 2-stop teal gradient (`#14B8A6` → `#0D9488`), regenerated `favicon.ico` and `apple-touch-icon.png`, and aligned `design_guidelines.md` and README website badges.

## [5.5.1] - 2026-11-23

### Changed
- **Dependencies:** Upgraded `helmet` (7.2 → 8.3) and `lucide-react` (0.453 → 1.77), replaced dev-only `nanoid` with `crypto.randomUUID()`, and removed dead `db:push` (`drizzle-kit`) script plus unused `date-fns`, `@svgr/rollup`, and `@tailwindcss/typography` (162 packages removed).
- **Dashboard & mobile UI:** Compacted Dashboard filter/sort controls into a single wrapped toolbar, standardized card titles to `text-lg`, removed the duplicate per-row Host Logs button, stacked `StackView` headers/rows cleanly on 390px viewports, made `LogsDrawer` toolbar wrap and flex-fill height, differentiated unavailable Host Logs cards with outline buttons, and gave Log Bookmarks a distinct `BookmarkPlus` icon.
- **Docs:** Aligned `AGENTS.md`, `README.md`, `DEPLOYMENT.md`, `SECURITY.md`, `docker/README.md`, and `design_guidelines.md` with v5.5.

### Fixed
- **Telemetry accuracy:** Propagated real `memLimitBytes` from container stats (fixing `StatsPanel` showing usage as limit), formatted `MetricsWidgets` Top Memory Consumers in bytes instead of MB with `%`, and replaced inverted KPI trend arrows.
- **Accessibility & HTML validity:** Removed nested `<a>` tags inside wouter `<Link>` in `Navbar` and `Footer`, added `#main-content` skip-link target, removed `maximum-scale=1`, fixed uncontrolled-to-controlled `Select` warning in `HostSwitcher`, added `<Helmet>` titles on Dashboard/HostLogs/404, guarded `localStorage` and log JSON parsing, and removed dead `.xterm` CSS / stale UI copy.
- **Server hardening:** Added UTF-8 byte-length guard before `timingSafeEqual` in CSRF validation (with unit test), sanitized CSV export filenames and SSE log lines, redacted cAdvisor URLs and production 502 error details, `.unref()`/`clearInterval` daily pruning timers, and converted `scripts/test-sse.js` to ESM without logging cookie prefixes.

## [5.5.0] - 2026-11-22

### Changed
- **Sessions on node-redis:** connect-redis 7 → 11, which supports only the node-redis client, so the session store moves from `ioredis` to `redis` 6.3 (`createClient({ url: REDIS_URL })`). Same key prefix and JSON serializer: sessions written by 5.4.x stay valid across the upgrade (verified live against redis:7 with a password URL).
- **Charts on recharts 3:** timeline click-to-jump now looks the clicked point up by `activeTooltipIndex` (recharts 3 no longer passes `activePayload`).
- `@neondatabase/serverless` 1.2 (Postgres setups only; prod runs SQLite), eslint 10 (three dead assignments removed), `@types/express` 4.17.25, GitHub `codeql-action` 4.39.3.

### Security
- Dependabot alerts closed (all dev tooling): minimatch 11.0.9, postcss-selector-parser 6.1.6, esbuild 0.25.12 for drizzle-kit's loader, effect 3.22.5 (ReDoS, via prisma). `npm audit`: 0.

### CI
- Dependabot ignores planned-migration majors: express / @types/express (Express 5), tailwindcss (Tailwind 4), TypeScript 7 (typescript-eslint support pending).

## [5.4.1] - 2026-11-21

### Changed
- About dialog: the "Developer & Contact" card is now **Developer** and reads `Erling Wulf Weinreich (0xWulf) · dev@0xwulf.dev` (mailto link), matching the other HexaWulf apps. The GitHub profile link stays.

## [5.4.0] - 2026-11-21

### Added
- Host Logs: host switcher next to the source filter; switching keeps the filter, closes the open viewer and updates the Dashboard's selected host.

### Changed
- Dashboard uses the shared host-selection helpers (localStorage errors no longer throw).

## [5.3.1] - 2026-11-21

### Fixed
- Web fonts never loaded in production: the Google Fonts stylesheet used a `media="print" onload="this.media='all'"` swap, and the CSP (`script-src 'self'`, since 5.1.0) blocks inline event handlers, so the sheet stayed print-only and the UI fell back to system fonts. It is now a plain stylesheet link (`display=swap` keeps text visible while loading).
- The no-flash theme script was inline, so the CSP blocked it and dark-mode users saw a light flash until React loaded. It now lives in `client/public/theme-init.js` and is loaded as a blocking script before the app bundle.
- `scripts/verify-dist.sh` and a unit test now fail the build if `index.html` gets an inline script or an inline event handler again.

## [5.3.0] - 2026-11-21

### Added
- Sign in with Google via Firebase Auth (off unless `FIREBASE_ENABLED=true` and the config is complete). The server verifies the ID token with `firebase-admin` (`checkRevoked`), requires a verified email, the `google.com` provider, an entry in `FIREBASE_ALLOWED_EMAILS` and an existing ContainerYard user with that email; the role comes from the database. Users are never created automatically.
- `POST /api/auth/firebase-login` (CSRF + login rate limiter, new session and CSRF token, audit rows for success and each failure reason), `GET /api/auth/config` (public web config only), `authMethod` in `/api/auth/me`, `features.googleSignIn` in `/api/runtime-config`.
- Google sessions are re-checked on every request and on log-stream heartbeats: removing an email from the allowlist or turning Google sign-in off ends them.
- `deploy/firebase/docker-compose.firebase.yml` mounts the service-account key read-only; `scripts/docker-deploy.sh` adds it when `FIREBASE_SA_HOST_PATH` is set.
- Login page: "Sign in with Google" button; the Firebase SDK (`@firebase/app` + `@firebase/auth`) is a lazy chunk and `verify-dist.sh` checks it stays out of the main bundle. About shows the sign-in method.

### Changed
- CSP and COOP: with Google sign-in on, only the configured auth domain and the required Google origins are added and COOP becomes `same-origin-allow-popups`; with it off, the headers are unchanged.
- Password login looks up the email case-insensitively.

### Fixed
- Remote host-log follow (`?follow=1`) sent all 200 seed lines on the first poll; it now sends only the last `?tail=` lines, like local files.
- Firebase config validation is cached, so authenticated requests no longer read the service-account file synchronously.

## [5.2.0] - 2026-11-21

### Added
- Remote read-only host logs via PiDeck agents: configure an optional `logs` object (`type: "pideck-agent"`, origin-only `url`, `tokenEnv` matching `^CY_HOSTLOG_TOKEN_[A-Z0-9_]{1,32}$`, `timeoutMs` 1000–9000) on any `CY_REMOTE_HOSTS` entry.
- Server `HostLogProvider` abstraction (`LocalHostLogProvider` + `PideckAgentProvider`) with 15 s list caching, 2 MB response cap, `redirect: "error"`, strict source-ID validation (`^[a-z0-9_-]{1,64}$`), 3-strike 5-minute auth backoff, and zero leakage of tokens or remote paths.
- Local multi-app PM2 logs via `HOSTLOG_PM2_APPS` (comma-separated app names yielding `pm2_<app>_out` and `pm2_<app>_err`) and self-container logs (`cy_app`, controlled by `HOSTLOG_SELF_CONTAINER=on`, reusing the shared Docker client and log demuxer).
- Remote live tail (`?follow=1` SSE) polling every 3 s with a 20-line overlap anchor, `event: gap` markers, per-user SSE slot enforcement, ADMIN session heartbeat checks, and clean timer teardown on close.
- Snapshot reads record `hostlogs.read` audit entries and surface `X-CY-Log-Truncated` / `X-CY-Log-Redacted` headers; `/api/logs/download?scope=hostlog` routes through the same provider (remote downloads return a labelled snapshot of up to 2,000 lines).
- Host Logs UI groups sources by kind (`Files`, `journald`, `Docker`, `PM2`), adds a client-side filter box, maps agent error reasons to a single clear alert card, and shows truncation/redaction counts in the viewer footer.

### Changed
- Removed the stale `containeryard-api` default from `PM2_APP_NAME` and `deploy/hostlogs/docker-compose.hostlogs.yml`; explicit `PM2_APP_NAME` remains supported for backwards compatibility.
- Removed unused static `grafana`/`prometheus`/`freqtrade` entries and duplicate empty-state card from the Host Logs page.

### Tests
- Unit tests: 158 → 174, adding a fake PiDeck agent test harness, fake Docker engine `cy_app` coverage, SSE polling overlap/gap/timer-leak checks, and client error-reason mapping tests.

## [5.1.3] - 2026-11-20

### Added
- Favicon: the ContainerYard mark in white on the brand-blue tile, as
  `favicon.svg`, `favicon.ico` (16/32/48 px) and `apple-touch-icon.png`
  (180 px). `/favicon.ico` used to return 404.
- `scripts/generate-favicons.mjs` rebuilds the raster icons from the SVG;
  the build and the integration suite check that the icons ship and are
  served as images.

## [5.1.2] - 2026-11-20

### Removed
- Repository remnants: `docs/_archive/` (finished plans, duplicate AGENTS
  files), committed `e2e/screenshots/` test output (now ignored) and a
  committed `.claude/settings.json` with agent permissions. No application
  code changed; the image is rebuilt from the cleaned tree.

### Changed
- `.gitignore` tidied (Replit leftovers and duplicate rules removed;
  `.env.production` is an explicit exception because Vite reads it).

## [5.1.1] - 2026-11-20

### Fixed
- cAdvisor-only hosts: a cgroup v2 container without aliases (cAdvisor cannot
  see the Docker daemon) was named `system.slice/docker-<id>.scope` in the
  container list, the host summary's top lists and the inspect view. It is now
  named by its container id, like cgroup v1 containers.

### Changed
- No explicit `any` left in the app or tests, and ESLint now fails on new ones
  (`@typescript-eslint/no-explicit-any`). Errors carry an HTTP status through a
  typed `HttpError`; caught values are read with `errorInfo()` / `errorMessage()`.
- Removed the `declare module "dockerode"` shim, so the Docker client uses the
  real `@types/dockerode` types, and typed the Drizzle `db` export (it was
  `any`), so alert and metrics queries are type-checked again.
- Alert threshold comparisons moved to `relate()` (same results as before,
  tested against every operand mix).

### Tests
- Unit tests: 57 → 158, now also for the client (`client/tests/unit`).
- `docker.ts` is tested against a fake Docker Engine on a Unix socket through
  the real dockerode client (list/inspect/stats/logs/follow, every container
  action, 304/404/409 handling, EACCES/ENOENT sockets), and the container
  actions route end to end (401/403/400/404/501, audit rows, rate limit).
- cAdvisor service against a fake cAdvisor (container discovery, cgroup v1/v2
  stats, endpoint probing, 404/500/unreachable mapping without leaking the
  internal URL), notifications against a local webhook receiver, stats
  parsing, stack grouping, and the client API/CSRF retry layer.
- `npm run test:coverage` prints per-file coverage (loaded files 80 % → 90 %
  lines; `docker.ts` 55 → 98 %, `cadvisor.ts` 65 → 97 %).

## [5.1.0] - 2026-11-18

### Security
- Validate `:containerId` against `CONTAINER_REF` (`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`) across all Docker Engine socket routes (`getContainerDetail`, `getContainerStats`, `getContainerLogs`, `streamContainerLogs`, and `/inspect`) so URL-encoded path segments cannot traverse `/containers/<id>/...` on `/var/run/docker.sock`.
- Cap password inputs in `loginSchema` and `changePasswordSchema` at 1,024 characters to prevent oversized `bcrypt` hashing inputs, and generate a fresh CSRF token immediately upon login `session.regenerate`.
- Verify the `Origin` header (when present) against `allowedOrigins` in `verifyCsrf` and compare `x-metrics-token` on `/metrics` using constant-time `timingSafeEqual`.
- Enforce a per-user concurrency limit (`MAX_SSE_STREAMS_PER_USER = 6`) on live SSE log streams and re-validate `sessionVersion` and role privileges on each 15s SSE heartbeat.
- Record `outcome: "denied"` audit log entries when a non-admin attempts stack bulk actions, validate `:name` on stack routes, and validate `PATCH /api/alerts/channels/:id` and `PATCH /api/alerts/rules/:id` bodies with Zod partial schemas.
- Align Express `helmet` headers with reverse-proxy TLS termination (disable duplicate app-layer HSTS unless `CY_ENABLE_APP_HSTS=1`, set `Referrer-Policy: strict-origin-when-cross-origin`, and enable a production Content-Security-Policy) and redact internal upstream URLs and raw 500 error messages in production responses.
- Guard client-side `queryParser` regex tokens against ReDoS (rejecting patterns over 256 characters or with nested quantifiers) and pre-compile valid regexes once per query token.

### Performance
- Replace synchronous `fs.readdirSync`/`fs.statSync`/`fs.accessSync`/`fs.existsSync` in host-log routes and `hostlogs.ts` with async `fs.promises` equivalents (`newestPm2LogAsync`, `resolveHostLogsAsync`, `isReadableAsync`) and remove the duplicate `X-Content-Type-Options` header on `/api/logs/download`.
- Add a 2,000 ms in-process TTL cache with singleflight request coalescing (`statsCache`) for Docker Engine `dockerHostSummary`, `getDockerHostStats`, `getContainerStats`, and cAdvisor `hostSummary` / `getStats`, invalidated immediately on container actions.
- Cache verified session user lookups in `verifySessionUser` (`userSessionCache`, 2,000 ms TTL) with immediate invalidation on password change, role change, password reset, and user deletion.
- Parallelize `GET /api/containers` across configured hosts with `Promise.allSettled`.
- Parallelize client boot (`bootstrapRuntimeConfig()` + `checkApiHealthSafe()`), disable background polling (`refetchIntervalInBackground: false`), lazy-load `StatsChips` and `TimelineStrip`, replace `date-fns` `formatDistanceToNow` with a lightweight `formatRelativeTime` helper, memoize snapshot log lines in `LogsDrawer`, and fix `useToast` listener re-subscription.

### Changed
- Move client-only UI packages (`react`, `react-dom`, `recharts`, `lucide-react`, `@radix-ui/*`, `@tanstack/*`, `wouter`, `clsx`, `tailwind-merge`, `class-variance-authority`, `tailwindcss-animate`, `react-helmet-async`, `date-fns`) to `devDependencies` and remove unused packages (`@xterm/*`, `@radix-ui/react-toggle`, `cors`, `event-stream`, `@tailwindcss/vite`, `wait-on`, `lefthook`, `serve`, `start-server-and-test`); simplify `Dockerfile` `deps` cleanup.
- Remove 13 unreferenced client/server modules (`EnvVarsPanel`, `LogRateHeatmap`, `LogTail`, `QuerySyntaxHelper`, `QuerySyntaxReference`, `RestartComparison`, `SyntaxHighlightedInput`, `Terminal`, `toggle`, `use-mobile`, `logParser`, `queryParser`, `skipCsrf`), 3 legacy scripts, and dead exported helpers (`ensureDb`, `getHostStats`, `serveStatic`, `loadUserSafe`, `throwIfResNotOk`).
- Fix all 29 unused imports, variables, and parameters flagged by `tsc --noEmit --noUnusedLocals --noUnusedParameters`.
- Delete 45 unreferenced screenshot PNGs from `docs/screenshots/`, archive completed plan docs and duplicate subdirectory `AGENTS.md` files under `docs/_archive/`, and point `CLAUDE.md` / `GEMINI.md` at `AGENTS.md`.

## [5.0.3] - 2026-11-12

### Security
- Container environment variables: only admins see the values. Other roles get
  the variable names with every value replaced by `[hidden]`.
- Raw `docker inspect` output (`/api/hosts/:hostId/containers/:id/inspect`) is
  admin-only on Docker hosts; it contains the environment, command line and mounts.
- cAdvisor container ids must be container cgroup paths; anything else is
  refused before a request is made, so an id can no longer reach other paths
  on the cAdvisor host.
- A session created only to hold a CSRF token (no sign-in) now expires after
  30 minutes instead of 7 days.
- Login takes the same time whether or not the e-mail exists.

### Fixed
- Requests for an unknown host id on the summary and inspect routes answer 404
  at once; they used to hang until the proxy timed out.
- A container that exits between the list and the stats call no longer turns
  the whole host summary into a 502.
- CPU % for cAdvisor hosts on cgroup v2 was close to zero (it was divided by
  CPU shares). All cAdvisor CPU figures now use one formula, as a percentage of
  one core like `docker stats`. On hosts that reported per-CPU usage the
  container detail figure was previously divided by the core count, so it reads
  higher than before and now matches the host summary.
- Live log streaming: a client that disconnects while the stream is being
  opened no longer leaks the heartbeat timer and the Docker follow stream.
- The cAdvisor inspect request has a 10 s timeout and uses the container path
  as cAdvisor expects it.

### Changed
- The user is looked up once per request instead of up to six times.
- SQLite mode: the "Historical Metrics" button is hidden (the feature needs
  PostgreSQL), and the "disabled in SQLite mode" notice is logged once per
  feature instead of on every request.

## [5.0.2] - 2026-11-10

### Changed
- Dependencies: dotenv 18 (seed script loads `.env` quietly), esbuild 0.28,
  @types/dockerode 4 (matches dockerode 5), @xterm/addon-fit 0.11 and
  @xterm/addon-web-links 0.12; GitHub Actions setup-node 7.1.0 and
  docker/login-action 4.8.0. Supersedes Dependabot PRs #14, #15, #18 and #19
  (their lockfile was not updated).
- Dependabot: Prisma packages are grouped; major React and Prisma upgrades are
  ignored until they are planned as migrations (#16 and #17 closed).

## [5.0.1] - 2026-11-10

### Fixed
- Signed-in users no longer hit "Too many requests, please try again later.":
  the global limiter now runs after the session middleware and allows 10000
  requests per 15 minutes for authenticated sessions (anonymous stays at 1000).
  An open dashboard with four hosts polls about 80 requests a minute, which
  exceeded the old shared limit of 1000.


### Security
- Weekly image refresh: every Monday the release workflow rebuilds the latest
  release without the build cache, so Debian security fixes reach the published
  image between releases. `workflow_dispatch` gains a `no_cache` option.
- Dependabot version updates for npm, the Docker base image and GitHub Actions
  (weekly, grouped); Dependabot security updates enabled.

## [5.0.0] - 2026-11-09

### Breaking
- **Generic environment-driven host configuration (`CY_LOCAL_HOST_ID`, `CY_LOCAL_HOST_NAME`, `CY_REMOTE_HOSTS`):** Removed the hard-coded host definitions and host-specific environment variables in favor of generic configuration.
  - Local Docker host: `CY_LOCAL_HOST_ID` (default `local`, matching `/^[a-z0-9-]{1,32}$/`) and `CY_LOCAL_HOST_NAME` (default `Local Docker`).
  - Remote cAdvisor-only hosts: `CY_REMOTE_HOSTS` as a JSON array of `{"id","name","cadvisorUrl","dozzleUrl"?}` entries validated with Zod on startup (unique IDs, valid URLs, empty/unset = no remote hosts).
  - Host log defaults are now neutral: `HOSTLOGS_LOCAL_HOST` defaults to `CY_LOCAL_HOST_ID`, `HOSTLOG_NGINX_ACCESS_FILE` defaults to `access.log`, `HOSTLOG_NGINX_ERROR_FILE` defaults to `error.log`, and the host-log Compose overlay lives at `deploy/hostlogs/docker-compose.hostlogs.yml`.

### Security
- **Smaller runtime attack surface:** the runtime image no longer ships npm, npx, corepack or yarn from the Node base image (the app only runs `node` and the local Prisma CLI). This removes all 22 npm-package findings that came from the bundled npm tree (Trivy: npm HIGH 11 → 0, MEDIUM 12 → 0).
- **Debian security updates at build time:** the runtime stage runs `apt-get upgrade`, so rebuilds pick up Debian fixes as they land. All remaining OS findings (bookworm: zlib, util-linux, ncurses, systemd libs, gzip, perl-base, ...) currently have no fixed Debian package.
- **`deepmerge-ts` 8.0.1 via a scoped override** under `@prisma/config` (fixes CVE-2026-40345). Prisma stays on 6.19.3; runtime `prisma db push` and seed verified.
- **zod 4 (4.6.7):** fixes GHSA-mrhx-c7xc-m3w5 (memory exhaustion when validating oversized constrained collections in zod < 4.6.6). `drizzle-zod` moves to 0.8.3, the release line that supports zod 4.

### Changed
- Validation error responses keep the same JSON shape (`issues.formErrors` / `issues.fieldErrors`, now built with `z.flattenError`). Built-in zod messages use zod 4 wording (e.g. an invalid role reads `Invalid option: expected one of "ADMIN"|"VIEWER"`); custom messages are unchanged.
- Alert channel/rule validation errors return `details: { name, issues }` explicitly (same shape as before).
- `z.record()` call sites now pass an explicit key schema; the login schema uses `z.email()`.
- New unit test: the env schema accepts a complete valid environment and rejects bad values while naming the field and never echoing the value.

## [4.2.0] - 2026-11-09

### Security
- **Require authentication for `GET /api/hosts`:** unauthenticated requests to `/api/hosts` now return `401 Unauthorized` instead of exposing the configured host inventory.
- **Omit host list from `GET /api/runtime-config`:** the public runtime configuration response no longer includes host IDs, names, or provider metadata; the dashboard loads hosts from `/api/hosts` after login.
- **Neutral demo labels:** public landing and style-guide previews use generic example host names (`edge-01`).

## [4.1.1] - 2026-11-09

### Fixed
- **cAdvisor hosts list only real containers:** an entry is kept only when its cgroup path ends in a Docker container ID (`/docker/<id>` or `docker-<id>.scope`). Remote NAS/cAdvisor hosts no longer show the parent `docker` cgroup or `system.slice/pkg-ContainerManager-dockerd.service` as containers.

## [4.1.0] - 2026-11-09

### Added
- **Optional additional remote cAdvisor host:** added support for an optional remote `CADVISOR_ONLY` host configured via environment variables (with optional Dozzle URL). The host stays hidden when the URL is unset, so existing deployments need no new env.

### Fixed
- **Dozzle links:** "Open in Dozzle" for remote containers now links to `<dozzle>/container/<12-char id>`. It used to build `<dozzle>/#/container/<cAdvisor cgroup path>`, which current Dozzle cannot resolve.

## [4.0.2] - 2026-11-09

### Fixed
- **Dashboard:** the right-column "Container overview" card no longer overflows the grid and runs through the footer when "Real-time Metrics" is shown above it. The column is now a flex stack and the card fills the remaining height (`flex-1` instead of `h-full`), so both columns end at the same line at every `lg+` width (PR #6).

## [4.0.1] - 2026-11-09

### Added
- **About modal:** Project Links now include the Docker Hub repository ([`0xwulf/containeryard`](https://hub.docker.com/repository/docker/0xwulf/containeryard/general)).

## [4.0.0] - 2026-11-09

### Added
- **Multi-arch Docker Hub image (`0xwulf/containeryard`):** Official `linux/amd64` and `linux/arm64` images built from `node:22-bookworm-slim` (pinned by digest) with `tini` as PID 1, non-root `node` user (`uid 1000`), built-in `HEALTHCHECK` against `/health`, OCI image labels, SBOM, and provenance attestations.
- **Container entrypoint (`docker/entrypoint.sh`):** Validates required environment variables without leaking secrets, prepares the SQLite `/data` directory, runs `prisma db push --skip-generate` + bootstrap admin seed on startup (skippable via `CY_SKIP_DB_PUSH=1`), and starts the server.
- **Production `docker-compose.yml` & `deploy/hostlogs/` overlay:** Bundled `redis:7-alpine` session store on an internal network, `cy-data` and `cy-redis` volumes, read-only root filesystem (`read_only: true` + `/tmp` tmpfs), `cap_drop: [ALL]`, `no-new-privileges:true`, Watchtower opt-out labels (`com.centurylinklabs.watchtower.enable=false`), and optional read-only host-log bind mounts (`/host/nginx`, `/host/pm2`).
- **Environment-driven host log & socket paths:** `HOSTLOG_NGINX_DIR`, `HOSTLOG_NGINX_ACCESS_FILE`, `HOSTLOG_NGINX_ERROR_FILE`, `PM2_LOG_DIR`, `PM2_APP_NAME`, `HOSTLOGS_LOCAL_HOST`, and `DOCKER_HOST` socket path resolution with graceful degradation when log files or directories are absent.
- **GitHub Actions CI & Release pipelines (`.github/workflows/ci.yml`, `release.yml`):** Automated typecheck, ESLint, unit tests, production build, Docker Compose + Redis integration suite on every PR/push, and tag-verified multi-arch Docker Hub publishing on `v*.*.*` tags.
- **Operations & deploy scripts:** `scripts/docker-deploy.sh` for pulling tagged releases, backing up the `cy-data` SQLite database volume, recreating the container, and verifying `/health`.
- **Reproducible build dates:** `vite.config.ts` respects `SOURCE_DATE_EPOCH` when injecting `__BUILD_DATE__`.

### Included from 3.2 (PR #3 & PR #4)
- **Unified top-right header action bar (`Navbar`):** `[Open Dashboard] · (i) About · Theme · Change password · Users (ADMIN) · Logout` in exact left-to-right order across all routes.
- **About modal (`AboutModal`):** Build version (`v{__APP_VERSION__}`) and date (`__BUILD_DATE__`), runtime user/role badge, grouped tech stack, developer contact (`0xWulf`, `mailto:dev@0xwulf.dev`), project/docs links, and one-click copyable diagnostics string.
- **Self-service password change (`ChangePasswordModal` & `POST /api/auth/change-password`):** Enforces 12–72 UTF-8 bytes (`Buffer.byteLength`), hashes with `bcrypt` cost 12, increments `User.sessionVersion`, and regenerates the caller's session to revoke all other sessions for that user.
- **ADMIN user management (`UsersModal` & `/api/users`):** List users, create accounts with CSPRNG password generator, switch `ADMIN`/`VIEWER` roles, reset passwords, and delete users with cascading `LogBookmark`/`SavedSearch` cleanup and self/last-admin protection guards (`403`/`409`).
- **Light-by-default theme system (`containeryard-theme`):** Persistent light/dark toggle on every page with zero-flash inline initialization and WCAG AA contrast tokens.
