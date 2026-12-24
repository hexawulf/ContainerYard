# Security Audit — ContainerYard — 2026-12-24

## 1. Executive summary

**Overall risk: Moderate → Low after this PR.** No critical and no high finding remained after verification. The access
rules held: no route is open by mistake, and a VIEWER cannot start, stop or remove anything. The real issues were about
**limits**: one small request, one hostile cAdvisor host or one endless log line could use up memory or time and take the
whole app down with it. A second group is about **alerts that got lost** without a message, and a third about the release
and deploy scripts.

| Severity | Confirmed | Fixed | Fixed in part | Open |
|---|---|---|---|---|
| Critical | 0 | 0 | 0 | 0 |
| High | 0 | 0 | 0 | 0 |
| Medium | 13 | 13 | 0 | 0 |
| Low | 47 | 43 | 4 | 0 |
| Info | 21 | 12 | 0 | 9 |
| **All** | **81** | **68** | **4** | **9** |

Swarm findings: 103. After merging duplicates and adding one finding of the verifier: 82, of which 1 was rejected.

**Top 3 risks (all fixed here):**
1. **API-001:** compressed request bodies were unpacked and parsed before the session and the rate limit. A client without
   an account could exhaust the memory. Bodies are now parsed last, are at most 64 KB and may not be compressed.
2. **INJECTION-001, -002, -005 and LOGIC-003:** a monitored cAdvisor host was trusted too much. One bad answer could end or
   freeze the app, or stop the alerts of all hosts.
3. **LOGIC-001, -002, -004 and WEB-001:** one Docker call, slow host or webhook receiver that never finished could stop
   all alerts, without a log line.

**Manual actions required:**
- **CICD-002:** release runs from before this fix can be started again for 30 days and use the old workflow. Done for tags on
  2026-12-25: the `release` environment accepts only tags from v7.1.2 on. The weekly rebuilds run on `main` and are not
  covered; the last one with the old workflow expires on 2027-01-20.
- **Operators with an own proxy:** if you added a temporary rule against compressed bodies for API-001, you can remove it
  after the update.
- **Bare-metal installs (CRYPTO-001):** if the first account was created with the password of `.env.example`, change it in
  the app. A new value in `ADMIN_PASSWORD` does not replace it.

## 2. Scope & method

- **Audited commit:** `ebeae19` on `main` (v7.1.1). Line numbers below refer to it.
- **In scope:** the whole repository. **Out of scope:** `node_modules/`, `dist/`, live deployments and their proxy or CDN.
- **Run type:** swarm. 8 parallel read-only auditors covered 13 layers (secrets, deps, authn, authz, injection, web, api,
  crypto, containers, infra, cicd, logging, logic). A separate verifier merged the findings, checked each one again in the
  code or with a probe, and examined the gaps. **Skipped layer:** `llm`, the code has no such feature.
- **Looked at hardest,** because no full audit had covered them: events, alert worker, ntfy, disk clean-up, the public
  demo, and the release and deploy scripts.
- **Tools:** gitleaks, npm audit, osv-scanner, Trivy, hadolint, actionlint, zizmor. **Not available:** semgrep, checkov.
- **Limitations:** the probes ran against local copies with a made-up Docker engine, cAdvisor and webhook receiver. No
  deployed site was contacted.
- Fixes in the code have tests that fail on the old code. Workflow changes were checked with actionlint and dry runs.
- Details that would help to repeat an attack are left out here.

## 3. Architecture & trust boundaries

Express 5 API and React 19 SPA in one Node process, Prisma with SQLite, Redis for sessions, the host's Docker socket, and
optional remote hosts through cAdvisor (metrics) and PiDeck log agents. It runs in Docker Compose behind a TLS reverse proxy.

```mermaid
flowchart LR
  A[Browser, signed out] -->|limits, CSRF| P[TLS reverse proxy]
  V[Browser, VIEWER or ADMIN] --> P
  P --> E[Express: session, role, limits]
  E --> D[(SQLite)]
  E --> S[(Redis sessions)]
  E -->|ADMIN actions| K[Docker socket]
  H[cAdvisor hosts, not trusted] -->|size, count and type checks| E
  L[PiDeck log agents, token] --> E
  C[Container names, labels, logs, not trusted] --> K
  E -->|address guard, time limit| W[Webhook and ntfy receivers]
  G[GitHub Actions] -->|attested digest| R[Docker Hub] --> X[Deploy script] --> E
```

## 4. Findings

### [MEDIUM] API-001 — Anonymous client can kill the server with about 100 KB of compressed JSON: bodies are inflated and parsed before the session and the rate limiter

- **Location:** `server/src/index.ts:92-98`, `server/src/routes/auth.ts:70`
- **Class:** CWE-409, A04:2021; confidence: confirmed; also reported as INFRA-001; first rated high
- **Fix:** Express.json() unpacked and parsed every body before the session and the rate limiter ran, so a few hundred kilobytes of requests without a login could use up the memory of the server. Bodies are now parsed only under /api, after the rate limiter and the CSRF check, up to 64 KB, and a compressed body gets 415. The form parser is gone: no route read a form.  Also covers INFRA-001.
- **Status:** Fixed in 56bf8f8

### [MEDIUM] API-002 — Log snapshots limit lines but not bytes, and nothing limits parallel requests: a VIEWER can exhaust memory through stack logs and container logs

- **Location:** `server/src/routes/stacks.ts:148-215`, `server/src/services/docker.ts:339-374`, `server/src/routes/hosts.ts:107-131`
- **Class:** CWE-770, A04:2021; confidence: confirmed
- **Fix:** Log answers counted lines, and a line can be 16 KB, so a few requests of a VIEWER filled the memory. An answer now keeps the newest 4 MB (32 MB for a download by an admin), read as a stream, and a user can have four open at a time.
- **Status:** Fixed in 2135115, completed in c806006

### [MEDIUM] API-003 — Log follow stream keeps output without a newline in memory without limit and splits it again on every chunk

- **Location:** `server/src/services/docker.ts:400-415`, `server/src/routes/hostLogFollowLocal.ts:36-41`, `server/src/services/docker.ts:401-414`, `server/src/services/docker.ts:358-364`
- **Class:** CWE-770, A04:2021; confidence: confirmed; also reported as WEB-004, INJECTION-003
- **Fix:** Live output without a newline was collected without an end. It is now handed on in pieces of 64 KB, also for local files. Also covers WEB-004 and INJECTION-003.
- **Status:** Fixed in 2135115

### [MEDIUM] API-006 — Bookmarks and saved searches have no quota and no limiter: a VIEWER can fill the data volume

- **Location:** `server/src/routes/bookmarks.ts:44-65`, `server/src/routes/savedSearches.ts:41-60`, `server/src/routes/bookmarks.ts:19-24, 44-62`, `server/src/routes/savedSearches.ts:17-21, 41-58`
- **Class:** CWE-770, A04:2021; confidence: confirmed; also reported as AUTHZ-001
- **Fix:** Any VIEWER could write bookmarks and saved searches without an end and fill the data volume. A user can now keep 500 of each, as many as the list shows, and create 30 per minute. The alert history showed every VIEWER the login name of the admin who acknowledged an alert; it now says [hidden]. Also covers AUTHZ-001.
- **Status:** Fixed in 6122643

### [MEDIUM] AUTHN-001 — Login flood from one IPv6 /48 passes the per-IP limit and stalls the whole app (CY-16 is worse than described)

- **Location:** `server/src/lib/rateLimitKey.ts:16-23`, `server/src/middleware/auth.ts:52-59`, `server/src/routes/auth.ts:66-82`
- **Class:** CWE-770, A04:2021; confidence: confirmed
- **Fix:** The login limit counts a /64, and one subscriber can hold 65,536 of those: such a flood reached bcrypt unhindered and stalled the whole app. A /48 now has a limit of its own (50 in 15 minutes), and the process checks at most two passwords at a time with a short queue; whoever comes later gets 503. The limit per account (CY-16) is not part of this.
- **Status:** Fixed in 375b01a

### [MEDIUM] INJECTION-001 — cAdvisor answers are read without a size limit and after gzip decompression, so one monitored host can kill the app

- **Location:** `server/src/services/cadvisor.ts:70-87`, `server/src/services/cadvisor.ts:289-304`, `server/src/services/cadvisor.ts:476-480`, `server/src/routes/inspect.ts:76-81`
- **Class:** CWE-409, A04:2021; confidence: confirmed; also reported as WEB-003, API-005
- **Fix:** An answer was read and parsed without a limit, so a small compressed one could fill the memory. The limit is 32 MB after unpacking and 1.5 million values, also for the inspect page.
- **Status:** Fixed in 219c966

### [MEDIUM] INJECTION-002 — The credential scrubber in log() has quadratic run time: a long container name from a cAdvisor host freezes the whole server

- **Location:** `server/src/lib/scrubUrl.ts:7-9`, `server/vite.ts:28`, `server/src/services/metricsAggregator.ts:450`, `server/src/services/alertWorker.ts:611`
- **Class:** CWE-1333, A03:2021; confidence: confirmed
- **Fix:** The scheme of a URL has a maximum length in the pattern, so the time grows only with the length of the line.
- **Status:** Fixed in ea53c98

### [MEDIUM] INJECTION-005 — No limit on the number of containers a cAdvisor host may report: made-up ids flood ContainerMetricsHourly and server memory

- **Location:** `server/src/services/cadvisor.ts:354-366`, `server/src/services/metricsAggregator.ts:321-326`, `server/src/services/metricsAggregator.ts:339-389`, `server/src/services/metricsAggregator.ts:415-448`
- **Class:** CWE-770, A04:2021; confidence: confirmed
- **Fix:** At most 1,000 containers per host are read, and one host gets at most 2,000 metric rows per hour.
- **Status:** Fixed in 219c966

### [MEDIUM] LOGIC-001 — A Docker call that never answers stops all alert rules and all metrics collection until a restart, without a log line

- **Location:** `server/src/services/docker.ts:58-65`, `server/src/services/docker.ts:262-266`, `server/src/services/alertWorker.ts:243-256`, `server/src/services/alertWorker.ts:331-331`
- **Class:** CWE-400, A04:2021; confidence: confirmed; also reported as API-004
- **Fix:** A Docker call that never returned stopped all alert checks and all metrics until a restart, without a log line: both wait for their last round. Calls now fail when Docker is silent for 20 seconds or has not finished its answer after 30 (longer for disk usage and actions). Live logs and events stay open as long as they like. Also covers API-004.
- **Status:** Fixed in f464ca9, completed in c806006

### [MEDIUM] LOGIC-002 — Checks run one container after the other, so a slow host delays every alert, and a pass over 90 s means 'for N minutes' rules never fire

- **Location:** `server/src/services/alertWorker.ts:93-93`, `server/src/services/alertWorker.ts:168-168`, `server/src/services/alertWorker.ts:281-288`, `server/src/services/alertWorker.ts:326-341`
- **Class:** CWE-1050, A04:2021; confidence: confirmed
- **Fix:** The worker read one value after the other, once per rule. A slow host delayed all alerts, and a check of more than 90 seconds kept "for 5 minutes" rules from ever firing. Values are now read once per check, five containers at a time, hosts side by side, for at most 30 seconds; what a check does not get to comes first in the next one and keeps its streak.
- **Status:** Fixed in c5dbe9e, completed in c806006

### [MEDIUM] LOGIC-003 — One remote host that reports a non-text image name aborts the whole alert check for every host

- **Location:** `server/src/lib/alertEval.ts:18-19`, `server/src/services/alertWorker.ts:281-286`, `server/src/services/cadvisor.ts:253-275`, `server/src/services/cadvisor.ts:204-251`
- **Class:** CWE-20, A04:2021; confidence: confirmed; also reported as INJECTION-006, LOGIC-016
- **Fix:** One container with a wrong value made the whole host fail. Every entry is checked by itself now.
- **Status:** Fixed in 219c966

### [MEDIUM] LOGIC-004 — One noisy host can push other hosts' alerts out of the shared 200-message queue, silently and for good

- **Location:** `server/src/services/alertWorker.ts:99-99`, `server/src/services/alertWorker.ts:549-552`, `server/src/services/alertWorker.ts:574-575`
- **Class:** CWE-770, A04:2021; confidence: confirmed
- **Fix:** All channels shared one queue. A noisy host could push out the alert of another one, and a slow receiver held up the others. Each channel has its own queue now; what is left out is logged and summed up in a message.
- **Status:** Fixed in c5dbe9e

### [MEDIUM] WEB-001 — A webhook receiver that answers '101 Switching Protocols' stops all alert deliveries until restart

- **Location:** `server/src/lib/safeWebhook.ts:198-224`, `server/src/services/alertWorker.ts:559-579`, `server/src/routes/alertChannels.ts:168-170`
- **Class:** CWE-835, A10:2021; confidence: confirmed
- **Fix:** A receiver that answered "101 Switching Protocols" left the delivery open for good, and no alert went out until a restart. The address check now also covers IPv4-translated, Teredo and old site-local addresses and more metadata services.
- **Status:** Fixed in 451aec1

### [LOW] API-007 — Log follow stream is not closed when Docker ends it: the view stays "live" but silent, and the slot stays taken

- **Location:** `server/src/services/docker.ts:402-420`, `server/src/routes/hosts.ts:215-231`
- **Class:** CWE-772, A04:2021; confidence: confirmed
- **Fix:** A live log stayed open and silent after the container stopped and kept its slot. It ends now, and the browser waits longer between attempts while a log ends at once.
- **Status:** Fixed in 2135115

### [LOW] API-009 — Refused container, stack and image actions are written to the audit log without the cap that alert changes have

- **Location:** `server/src/routes/actions.ts:34-48`, `server/src/routes/stacks.ts:18-40`, `server/src/routes/disk.ts:46-60`, `server/src/routes/actions.ts:22-29, 34-47`
- **Class:** CWE-779, A09:2021; confidence: confirmed; also reported as AUTHZ-004, LOGGING-003
- **Fix:** The limit of 20 refused attempts per user and 15 minutes existed only for alerts. A VIEWER could bury real entries under refused container, stack and image actions. The limit is now part of recordAudit, and the last row says that more follow. Text that is cut inside a character is repaired, because SQLite refused the whole row. Also covers AUTHZ-004 and LOGGING-003.
- **Status:** Fixed in cc1d154

### [LOW] API-010 — Limiters for signed-in users count per address, not per user: a VIEWER can lock out an ADMIN behind the same address

- **Location:** `server/src/middleware/auth.ts:38-50`, `server/src/routes/actions.ts:24-31`, `server/src/routes/disk.ts:24-36`, `server/src/routes/metrics.ts:87-94`
- **Class:** CWE-799, A04:2021; confidence: confirmed
- **Fix:** The limits counted per address, so a VIEWER could use up the container actions of an ADMIN behind the same address, and one account with many addresses multiplied its own. Login and anonymous requests still count per address.
- **Status:** Fixed in 047a41b

### [LOW] API-011 — The grep parameter of container logs has no length limit and can block the event loop for seconds

- **Location:** `server/src/routes/hosts.ts:114`, `server/src/routes/hosts.ts:175`, `server/src/services/docker.ts:361-365`, `server/src/services/docker.ts:397`
- **Class:** CWE-1333, A04:2021; confidence: confirmed
- **Fix:** The search text is cut at 200 characters and is compared as text, not as a pattern.
- **Status:** Fixed in 2135115

### [LOW] API-012 — Stack logs and live log streams send raw Docker error text to a VIEWER

- **Location:** `server/src/routes/stacks.ts:183-186`, `server/src/routes/hosts.ts:224-240`, `server/src/routes/hosts.ts:224-236`, `server/src/lib/httpError.ts:98-107`
- **Class:** CWE-209, A05:2021; confidence: confirmed; also reported as AUTHZ-002, LOGGING-008
- **Fix:** Stack logs and live logs showed a VIEWER Docker's own error text with paths of the host. They get a fixed text, the details are in the server log. Also covers AUTHZ-002 and LOGGING-008.
- **Status:** Fixed in 2135115

### [LOW] AUTHN-002 — A signed-in session never expires while it is used: the 7-day limit exists only in the browser cookie

- **Location:** `server/src/config/session.ts:21-41`, `server/src/middleware/auth.ts:84-151`
- **Class:** CWE-613, A07:2021; confidence: confirmed
- **Fix:** Each request renews the session in the store, so the seven days existed only in the browser cookie and a copied cookie worked for ever. The login time is now part of the session and is checked for requests and open streams. Sessions from before this version get the time of their next request.  AUTHN-004: the check of open streams waited for the session store without a limit, so a stream kept delivering after its user was deleted. It now fails after five seconds.
- **Status:** Fixed in 3690fcb

### [LOW] AUTHN-003 — A stream opened by a GET with a body is never cleaned up: slot, timer and tail process stay after the client leaves (gap in the O4 fix)

- **Location:** `server/src/lib/sseGuard.ts:36-44`, `server/src/routes/events.ts:102-137`, `server/src/routes/hosts.ts:166-212`, `server/src/routes/hostLogFollowLocal.ts:10-60`
- **Class:** CWE-772, A04:2021; confidence: confirmed; also reported as API-008
- **Fix:** A GET with a body has sent its close event once the body is read, so the slot, the timer and the tail process stayed. All stream handlers and the log download now listen on the response. Also covers API-008.
- **Status:** Fixed in 02cf38c

### [LOW] AUTHN-004 — Open streams keep running after the user is deleted or demoted while Redis does not answer

- **Location:** `server/src/lib/sseGuard.ts:76-87`, `server/src/lib/sseGuard.ts:101-110`, `server/src/config/session.ts:8-11`
- **Class:** CWE-636, A04:2021; confidence: confirmed
- **Fix:** The check of open streams waited for the session store without a limit, so a stream kept delivering after its user was deleted. It now fails after five seconds.
- **Status:** Fixed in 3690fcb

### [LOW] AUTHN-005 — Development mode serves the SQLite database and key files to anyone, also through the documented `npm run dev` (CY-17 is worse than described)

- **Location:** `vite.config.ts:42-47`, `server/vite.ts:50-54`, `server/src/config/env.ts:15-19`, `package.json:7`
- **Class:** CWE-552, A05:2021; confidence: confirmed
- **Fix:** The development server gives out only the client and shared code, and no database, key or environment files.
- **Status:** Fixed in 94adda0

### [LOW] AUTHZ-003 — Alert history shows every VIEWER the e-mail address (login name) of the admin who acknowledged an alert

- **Location:** `server/src/routes/alertHistory.ts:9-19, 31-42`
- **Class:** CWE-200, A01:2021; confidence: confirmed
- **Fix:** The history says [hidden] to a VIEWER instead of the login name.
- **Status:** Fixed in 6122643

### [LOW] AUTHZ-005 — ContainerYard's own container log is ADMIN-only as host log cy_app, but a VIEWER reads it as a container log, with internal cAdvisor URLs and the bootstrap admin's e-mail (extends CY-32)

- **Location:** `server/src/routes/hosts.ts:107-135`, `server/src/services/cadvisor.ts:332, 341, 373`, `server/prisma/seed.js:40`, `server/src/services/hostLogs/localProvider.ts:390-402`
- **Class:** CWE-532, A09:2021; confidence: likely
- **Fix:** The log lines name the host and not its address, because every user can read the log of this container.
- **Status:** Fixed in 219c966

### [LOW] CICD-001 — Image build hides every failure of the dependency stage, and the release never starts the image it publishes

- **Location:** `Dockerfile:44-54`, `.github/workflows/release.yml:218-250`, `.github/workflows/release.yml:319-338`, `.github/workflows/ci.yml:97-108`
- **Class:** CWE-754, A08:2021; confidence: confirmed; also reported as CONTAINERS-003; first rated medium
- **Fix:** "|| true" at the end of the chain hid a failed npm ci, Prisma or bcrypt step, and no job ever started the published image. Only the clean-up may fail now, and the release run starts both images before the login to Docker Hub (also reported as CONTAINERS-003). It also warns when a newer Node security release is out (DEPS-001).
- **Status:** Fixed in 0796bcd

### [LOW] CICD-002 — Re-running an old release run, or only its failed jobs, moves latest back to an older version (O7 fix can be bypassed)

- **Location:** `.github/workflows/release.yml:61-66`, `.github/workflows/release.yml:87-105`, `.github/workflows/release.yml:163-166`, `.github/workflows/release.yml:211-214`
- **Class:** CWE-367, A08:2021; confidence: likely; first rated medium
- **Fix:** The tags are moved by a script that compares with the version in the registry at that moment and never goes back.
- **Status:** Fixed in 6b6b043

### [LOW] CICD-003 — Public tags, latest included, move before the attestation exists; uncached runs publish an image that was not the one scanned

- **Location:** `.github/workflows/release.yml:319-338`, `.github/workflows/release.yml:342-347`, `.github/workflows/release.yml:231-233`, `.github/workflows/release.yml:335-336`
- **Class:** CWE-696, A08:2021; confidence: confirmed
- **Fix:** The tags moved before the image was attested. The version tag comes first, then the attestation, then :X.Y and :latest.
- **Rest:** The version tag is pushed and attested first, and the general tags move last. Pushing by digest only, before any tag exists, is a larger change of the release workflow.
- **Status:** Fixed in part in 6b6b043

### [LOW] CICD-004 — Deploy check accepts an attestation from release.yml on any branch

- **Location:** `scripts/docker-deploy.sh:201-204`, `.github/workflows/release.yml:163-176`
- **Class:** CWE-345, A08:2021; confidence: likely
- **Fix:** A signature from the release workflow on any branch was accepted, now only for the tag or main.
- **Status:** Fixed in 2b289ef

### [LOW] CICD-005 — Deploy verifies a digest but starts a tag, and does not save the verified version

- **Location:** `scripts/docker-deploy.sh:185-190`, `scripts/docker-deploy.sh:228-234`, `scripts/docker-deploy.sh:239-241`, `docker-compose.yml:16`
- **Class:** CWE-367, A08:2021; confidence: confirmed
- **Fix:** The script checked a digest and started a tag. It starts the digest and compares the running container with it.
- **Status:** Fixed in 2b289ef

### [LOW] CICD-006 — --allow-unattested also turns off the check for releases that must have an attestation

- **Location:** `scripts/docker-deploy.sh:9-10`, `scripts/docker-deploy.sh:208-214`
- **Class:** CWE-636, A08:2021; confidence: confirmed
- **Fix:** --allow-unattested is refused for releases that must have an attestation; --attestation-outage is the explicit way around an outage.
- **Status:** Fixed in 2b289ef

### [LOW] CICD-007 — Monday security refresh stops on unrelated npm advisories, flaky E2E tests or a failed newer tag

- **Location:** `.github/workflows/release.yml:11-12`, `.github/workflows/release.yml:95-105`, `.github/workflows/release.yml:156-166`, `.github/workflows/ci.yml:61-62`
- **Class:** CWE-1329, A06:2021; confidence: confirmed
- **Fix:** Npm findings or a flaky test in an old version stopped the weekly security rebuild. They are reported there and do not stop it; the image scan is unchanged.
- **Status:** Fixed in 6b6b043

### [LOW] CICD-008 — A waiting release is cancelled when a third run joins the queue

- **Location:** `.github/workflows/release.yml:50-54`
- **Class:** CWE-362, A08:2021; confidence: likely
- **Fix:** The weekly rebuild could cancel a waiting release. It has its own group.
- **Status:** Fixed in 6b6b043

### [LOW] CICD-009 — CY_SKIP_DB_PUSH guard is skipped when the container was removed or the flag has an inline comment

- **Location:** `scripts/docker-deploy.sh:142-160`
- **Class:** CWE-693, A04:2021; confidence: confirmed
- **Fix:** The script reads the flag from the real settings, and remembers the last version for the case that the container is gone.
- **Status:** Fixed in 2b289ef

### [LOW] CICD-010 — Backup and health check use fixed values that can differ from the real stack

- **Location:** `scripts/docker-deploy.sh:113`, `scripts/docker-deploy.sh:217-234`, `scripts/docker-deploy.sh:261`, `docker-compose.yml:29-31`
- **Class:** CWE-1188, A05:2021; confidence: confirmed
- **Fix:** Database path and port come from Compose. A file without a User table is no backup.
- **Rest:** The script reads the real settings and refuses an unusable backup. A stack whose volume belongs to another user than uid 1000 still needs a manual backup; the script stops before it changes anything.
- **Status:** Fixed in part in 2b289ef

### [LOW] CONTAINERS-004 — The host-logs environment template pins version 5.0.0, which has published vulnerabilities

- **Location:** `deploy/hostlogs/.env.hostlogs.example:1-2, 33`
- **Class:** CWE-1104, A06:2021; confidence: confirmed
- **Fix:** The templates name no old version any more; a test keeps them at the current one.
- **Status:** Fixed in 2422de8

### [LOW] CRYPTO-001 — Bare-metal install: seed.js stores the public .env.example password for the ADMIN, and changing ADMIN_PASSWORD afterwards does not replace it (gap in the CY-04 fix)

- **Location:** `server/prisma/seed.js:18-38`, `DEPLOYMENT.md:316-327`, `server/src/config/env.ts:32-34`, `docker/entrypoint.sh:47-60`
- **Class:** CWE-1392, A07:2021; confidence: confirmed
- **Fix:** seed.js refuses the example password. The guide says that a later change of ADMIN_PASSWORD has no effect on an existing account.
- **Status:** Fixed in ec4dc8d

### [LOW] DEPS-001 — Production image ships Node 22.23.4, two security releases behind; neither Dependabot nor Trivy reports it

- **Location:** `Dockerfile:10-13`, `Dockerfile:30`, `Dockerfile:57`, `.github/dependabot.yml:50-60`
- **Class:** CWE-1395, A06:2021; confidence: confirmed; also reported as CONTAINERS-001; first rated medium
- **Fix:** The image had Node 22.23.4, two security releases behind, and nothing reported it: Dependabot did not read the digest from an ARG, and Trivy does not see Node. The digest now stands in every FROM line, and a test keeps the three equal (also reported as CONTAINERS-001). Debian stays on bookworm: trixie had more open findings.
- **Status:** Fixed in 43eac68

### [LOW] DEPS-002 — Redis and tool images have no update path, and Redis is never scanned

- **Location:** `docker-compose.yml:66`, `.github/dependabot.yml:50-60`, `.github/workflows/release.yml:258`, `scripts/test-visual.sh:20`
- **Class:** CWE-1104, A06:2021; confidence: confirmed; also reported as CONTAINERS-002
- **Fix:** Redis and the images that build a release are pinned by digest, get update PRs, and Redis is scanned before a release.
- **Status:** Fixed in feeb5f8

### [LOW] DEPS-003 — The publish job runs three builder images from tags that can change

- **Location:** `Dockerfile:1`, `.github/workflows/release.yml:198-202`
- **Class:** CWE-829, A08:2021; confidence: confirmed
- **Fix:** BuildKit, the QEMU helper and the Dockerfile syntax came from tags that can change. They are pinned, and docker/tool-images lists them for Dependabot (first in .github, where Dependabot may not change files).
- **Status:** Fixed in feeb5f8

### [LOW] INFRA-002 — Anonymous CSRF sessions share the Redis eviction pool with login sessions, so a client with many addresses can push idle users out

- **Location:** `server/src/routes/auth.ts:31, 375-391`, `docker-compose.yml:69-77`, `server/src/middleware/auth.ts:31-50`
- **Class:** CWE-770, A04:2021; confidence: likely
- **Fix:** New sessions have a limit of 300 in 15 minutes per IPv4 address or IPv6 /48.
- **Status:** Fixed in 8597bfa

### [LOW] INJECTION-004 — Docker events are stored without a rate or row limit, up to 125 KB each: a flapping health check in an image can fill the disk

- **Location:** `server/src/services/dockerEvents.ts:68-80`, `server/src/services/dockerEvents.ts:302-323`, `server/src/services/dockerEvents.ts:374-378`, `server/src/routes/events.ts:77-83`
- **Class:** CWE-770, A04:2021; confidence: likely; also reported as API-013; first rated medium
- **Fix:** Every event was stored with all labels of the container, up to 100 KB per row, for 30 days. Only the name, the image, the exit code, the signal and labels that every user may see are kept, at most 5,000 rows per host and hour and 50,000 per host.
- **Status:** Fixed in d6f40b0

### [LOW] INJECTION-007 — Container names from cAdvisor reach log lines and notifications with line breaks, control characters, chat markup and any length

- **Location:** `server/src/services/cadvisor.ts:163-167`, `server/vite.ts:28`, `server/src/services/metricsAggregator.ts:450`, `server/src/services/alertWorker.ts:422-437`
- **Class:** CWE-117, A09:2021; confidence: confirmed; also reported as LOGGING-002
- **Fix:** Container names reach the log, and a name with a line break could write a line of its own or drive the terminal of the reader. Control characters are now written as text, a stack trace is indented, and a message ends after 8,000 characters. Also covers LOGGING-002. The names themselves are cleaned with the cAdvisor fixes.
- **Fix:** The names go into log lines, messages and the page. Only the characters that Docker allows are kept.
- **Status:** Fixed in 35ca7ba, ebbc3e7

### [LOW] LOGGING-001 — Actions are written to the audit log only after they finish, so stopping ContainerYard itself leaves no trace

- **Location:** `server/src/routes/actions.ts:80-88`, `server/src/routes/stacks.ts:120-128`, `server/src/routes/disk.ts:88-98`
- **Class:** CWE-778, A09:2021; confidence: confirmed
- **Fix:** The audit row is written before the action, so also stopping the app itself leaves a trace.
- **Status:** Fixed in a4fa240

### [LOW] LOGGING-004 — A refused Google sign-in is audited without the account that tried

- **Location:** `server/src/routes/auth.ts:129-141`, `server/src/services/firebaseAuth.ts:332-336`
- **Class:** CWE-778, A09:2021; confidence: confirmed
- **Fix:** The audit row said only that somebody was refused. The address is taken from the checked token, so nobody can write chosen names.
- **Status:** Fixed in 0facb9a

### [LOW] LOGGING-005 — An empty or invalid AUDIT_RETENTION_DAYS switches the audit clean-up off without a word

- **Location:** `server/src/services/audit.ts:59-60`, `server/src/services/retention.ts:11-15`
- **Class:** CWE-1188, A05:2021; confidence: confirmed
- **Fix:** An empty value means the default, and a value that is not a number is reported.
- **Status:** Fixed in a609017

### [LOW] LOGIC-005 — A slow receiver still holds up new alerts of the other channels

- **Location:** `server/src/services/alertWorker.ts:559-579`
- **Class:** CWE-400, A04:2021; confidence: confirmed
- **Fix:** Each channel has its own queue and is served by itself.
- **Status:** Fixed in c5dbe9e

### [LOW] LOGIC-006 — Alerts that are still queued when the process stops are never sent, but stay marked as firing

- **Location:** `server/src/services/alertWorker.ts:167-167`, `server/src/services/alertWorker.ts:476-495`, `server/src/services/alertWorker.ts:205-236`, `server/src/index.ts:228-247`
- **Class:** CWE-672, A04:2021; confidence: confirmed
- **Fix:** What still waits, or is being sent, is finished before the process ends, within three seconds.
- **Rest:** The queue is delivered once while the process stops. A crash can still lose a message; to prevent that, the delivery state must be stored, which needs a database change.
- **Status:** Fixed in part in c5dbe9e and c806006

### [LOW] LOGIC-007 — Failed, given-up and impossible deliveries are not visible in the product

- **Location:** `server/src/services/alertWorker.ts:585-594`, `server/src/services/alertWorker.ts:600-602`, `server/src/routes/alertRules.ts:54-66`, `server/src/routes/alertChannels.ts:132-139`
- **Class:** CWE-778, A09:2021; confidence: confirmed
- **Fix:** A rule could name a channel that does not exist, and a channel could be deleted while rules used it. Then alerts fired and nobody was told. Both are refused now.
- **Rest:** Unknown and used channels are refused, and a skipped delivery is logged. Showing the delivery state in the history needs the same database change as LOGIC-006.
- **Status:** Fixed in part in 3cb55a3

### [LOW] LOGIC-008 — After a restart, a stopped container on a cAdvisor host is reported as resolved although it is still down

- **Location:** `server/src/services/alertWorker.ts:170-172`, `server/src/services/alertWorker.ts:304-315`, `server/src/services/alertWorker.ts:523-547`
- **Class:** CWE-672, A04:2021; confidence: confirmed
- **Fix:** A container that is missing from the list of a cAdvisor host is remembered over a restart, so its alert stays open.
- **Status:** Fixed in c5dbe9e

### [LOW] LOGIC-009 — Alerts are sent twice after a restart: log rules read the last 10 minutes again, and a failed load of active alerts repeats all of them

- **Location:** `server/src/lib/alertEval.ts:68-74`, `server/src/services/alertWorker.ts:169-169`, `server/src/services/alertWorker.ts:190-190`
- **Class:** CWE-672, A04:2021; confidence: confirmed
- **Fix:** Log rules start at the last alert, and a failed load of the open alerts is repeated before anything is sent.
- **Status:** Fixed in c5dbe9e

### [LOW] LOGIC-010 — A failed restart-count query counts as zero, so a firing restart alert is reported as resolved

- **Location:** `server/src/services/restartTracker.ts:108-123`, `server/src/services/alertWorker.ts:353-356`
- **Class:** CWE-390, A04:2021; confidence: confirmed
- **Fix:** A restart count that cannot be read is unknown, not zero, and changes nothing.
- **Status:** Fixed in c5dbe9e

### [LOW] LOGIC-011 — Restart rules can never fire on cAdvisor hosts, and nobody is told

- **Location:** `server/src/services/restartTracker.ts:27-50`, `server/src/services/restartTracker.ts:92-103`, `server/src/services/alertWorker.ts:270-278`, `server/src/services/cadvisor.ts:263-264`
- **Class:** CWE-684, A04:2021; confidence: confirmed
- **Fix:** Restart and log rules never fire on cAdvisor hosts; the rule form and the API guide say so.
- **Status:** Fixed in 3cb55a3

### [LOW] LOGIC-012 — History clean-up also deletes alerts that are still firing

- **Location:** `server/src/services/retention.ts:32-38`, `server/src/routes/alertHistory.ts:56-70`
- **Class:** CWE-672, A04:2021; confidence: confirmed
- **Fix:** Only closed alerts are removed.
- **Status:** Fixed in a609017

### [LOW] LOGIC-013 — ContainerYard's own container and its Redis can be stopped or removed like any other, without a warning

- **Location:** `server/src/routes/actions.ts:80-88`, `server/src/services/docker.ts:475-515`, `server/src/routes/stacks.ts:113-121`
- **Class:** CWE-693, A04:2021; confidence: confirmed
- **Fix:** ContainerYard and its Redis could be stopped or removed from the page, and then nobody could start them again there. Stop, pause and remove are refused for both; restart still works.
- **Status:** Fixed in a4fa240

### [LOW] LOGIC-014 — A stack action that fails for one container is reported as a complete failure, and the audit log does not say which containers changed

- **Location:** `server/src/services/docker.ts:429-447`, `server/src/routes/stacks.ts:121-144`
- **Class:** CWE-778, A09:2021; confidence: confirmed
- **Fix:** A stack action that failed for one container was reported as a complete failure. The answer and the audit log now name every container and its result, with status 207 when only some changed.
- **Status:** Fixed in a4fa240

### [LOW] LOGIC-015 — A metrics hour is lost when its save fails or the process stops during the save

- **Location:** `server/src/services/metricsAggregator.ts:403-410`, `server/src/services/metricsAggregator.ts:451-453`, `server/src/services/metricsAggregator.ts:261-267`
- **Class:** CWE-460, A04:2021; confidence: confirmed
- **Fix:** An hour was taken out of memory before it was written, so one failed write or a stop during the save lost it. It now stays for the next save, a shutdown waits for a running save, and an hour is saved within five minutes after its end. A sample with a value that is not a number is skipped instead of turning the hour into NaN.
- **Status:** Fixed in 675c022

### [LOW] SECRETS-001 — .dockerignore patterns match only the top folder, so a nested database or .env enters the build (CY-35 fix is partial)

- **Location:** `.dockerignore:11-29`, `.gitignore:14-39`, `Dockerfile:21`, `Dockerfile:25`
- **Class:** CWE-538, A05:2021; confidence: confirmed; also reported as CONTAINERS-005
- **Fix:** The patterns match in every folder, in .dockerignore and in .gitignore.
- **Status:** Fixed in 20622f3

### [LOW] VERIFY-001 — Log rules look only at the last 200 lines per check, so a busy container hides the line that should alert, and nothing says so

- **Location:** `server/src/lib/alertEval.ts:60-93`, `server/src/services/alertWorker.ts:145-146, 380-399`
- **Class:** CWE-778, A09:2021; confidence: confirmed
- **Fix:** Log rules saw only the newest 200 lines per check, now 5,000, and a log line says when there were more.
- **Status:** Fixed in c5dbe9e

### [LOW] WEB-002 — One hostile log line freezes the browser tab: ANSI parser takes quadratic time on unterminated OSC sequences

- **Location:** `client/src/lib/ansi.ts:66-68`, `client/src/lib/ansi.ts:99-103`, `client/src/components/LogView.tsx:56-67`, `client/src/components/LogView.tsx:164-167`
- **Class:** CWE-1333, A05:2021; confidence: confirmed; also reported as INJECTION-008; first rated medium
- **Fix:** Unfinished escape sequences took quadratic time, one 128 KB line four seconds. The pattern is linear now, lines are cut at 16 KB with a note, and deeply nested JSON is not laid out.
- **Status:** Fixed in 11af9d9

### [LOW] WEB-005 — Signed-in API answers carry no Cache-Control: a CDN with default rules can store container details

- **Location:** `server/src/index.ts:102-120`, `server/src/services/docker.ts:35`, `server/src/index.ts:92-131`, `DEPLOYMENT.md:220-240`
- **Class:** CWE-525, A05:2021; confidence: likely; also reported as INFRA-003
- **Fix:** Every API answer says `private, no-store`.
- **Status:** Fixed in 0b46d9a

### [INFO] API-014 — Metrics history and container lists have no limiter or shared answer of their own

- **Location:** `server/src/routes/metrics.ts:48-66`, `server/src/routes/hosts.ts:29-49`, `server/src/services/docker.ts:158-163`
- **Class:** CWE-770, A04:2021; confidence: confirmed
- **Status:** Deferred: one signed-in user is limited by the global limit, and the server stays responsive.

### [INFO] API-015 — While Redis is down, signed-in browsers wait 5 s for every request, static files included, and get 500

- **Location:** `server/src/index.ts:95`, `server/src/config/session.ts:11`
- **Class:** CWE-755, A04:2021; confidence: confirmed
- **Status:** Deferred: an availability question while Redis is down, no exposure.

### [INFO] AUTHN-006 — Sign-out does not remove the session cookie from the browser: the clearing header lacks Secure

- **Location:** `server/src/routes/auth.ts:354-357`, `server/src/middleware/auth.ts:78-81`
- **Class:** CWE-613, A07:2021; confidence: confirmed
- **Fix:** A browser ignores the removal of a __Secure- cookie without the Secure attribute. Both places now use one helper with the attributes the cookie was set with. The session itself was always destroyed on the server.
- **Status:** Fixed in d7bf2e2

### [INFO] AUTHN-007 — Bootstrap ADMIN_EMAIL is stored as typed, while user creation and Google sign-in use lower case

- **Location:** `server/prisma/seed.js:32-38`, `server/src/routes/auth.ts:74-77`, `server/src/routes/auth.ts:155`, `server/src/types/zod.ts:17-26`
- **Class:** CWE-178, A07:2021; confidence: likely
- **Fix:** The address is stored in lower case, as sign-in expects, and is no longer written to the log.
- **Status:** Fixed in ec4dc8d

### [INFO] AUTHZ-006 — A channel whose secret is in the host name is not hidden from a VIEWER

- **Location:** `server/src/lib/redact.ts:107-114, 134-136`
- **Class:** CWE-200, A01:2021; confidence: likely
- **Status:** Deferred: path, query, headers and topic of a channel are hidden; the host name is not. Do not put a secret in a host name.

### [INFO] CICD-011 — Tag is checked once but checked out again by name in later jobs

- **Location:** `.github/workflows/release.yml:85`, `.github/workflows/release.yml:114-121`, `.github/workflows/release.yml:161`, `.github/workflows/release.yml:184`
- **Class:** CWE-367, A08:2021; confidence: confirmed
- **Fix:** All jobs use the commit that was checked, not the tag.
- **Status:** Fixed in 6b6b043

### [INFO] CICD-012 — zizmor cache-poisoning 'high' is a false positive at ci.yml:86; a small shared-cache risk remains in release.yml

- **Location:** `.github/workflows/ci.yml:85-89`, `.github/workflows/ci.yml:107-108`, `.github/workflows/release.yml:233`, `.github/workflows/release.yml:250`
- **Class:** CWE-349, A08:2021; confidence: confirmed
- **Status:** Not needed for the reported line (false positive). Building releases without a cache is optional and costs 10 to 20 minutes.

### [INFO] CICD-013 — An unhealthy deploy leaves the new container in place and does not say how to go back

- **Location:** `scripts/docker-deploy.sh:249-262`
- **Class:** CWE-755, A05:2021; confidence: confirmed
- **Fix:** A failed start says how to go back.
- **Status:** Fixed in 2b289ef

### [INFO] CONTAINERS-006 — REDIS_PASSWORD is placed in REDIS_URL without URL encoding

- **Location:** `docker-compose.yml:26, 74-78`
- **Class:** CWE-116, A05:2021; confidence: confirmed
- **Status:** Deferred: only a sign-in that fails, no exposure. Use the documented `openssl rand -hex` value.

### [INFO] CONTAINERS-007 — The runtime user owns all application code, and the image keeps the Debian setuid programs

- **Location:** `Dockerfile:85-92`
- **Class:** CWE-732, A05:2021; confidence: confirmed
- **Status:** Deferred: the Compose file already has a read-only file system, no capabilities and `no-new-privileges`.

### [INFO] CONTAINERS-008 — `prisma db push` at container start can contact checkpoint.prisma.io

- **Location:** `docker/entrypoint.sh:71-73`, `Dockerfile:96-97`
- **Class:** CWE-359, A05:2021; confidence: likely
- **Fix:** The update check of the Prisma command is off.
- **Status:** Fixed in d499c0c

### [INFO] DEPS-004 — prom-client is deprecated on npm; Actions and Docker updates have no cooldown

- **Location:** `package.json:41`, `.github/dependabot.yml:50-71`
- **Class:** CWE-1104, A06:2021; confidence: confirmed
- **Status:** Deferred, needs a decision: the successor of prom-client is a new runtime package.

### [INFO] INFRA-004 — The guide tells users to run cAdvisor on remote hosts but does not say that cAdvisor has no login

- **Location:** `DEPLOYMENT.md:245, 251-257`, `server/src/config/env.ts:63-67`
- **Class:** CWE-306, A05:2021; confidence: confirmed
- **Fix:** The deployment guide says that cAdvisor has no login.
- **Status:** Fixed in 219c966

### [INFO] INJECTION-009 — CSV export: a semicolon in a container name gives a formula cell in spreadsheets that split on semicolons

- **Location:** `server/src/routes/metrics.ts:31-37`
- **Class:** CWE-1236, A03:2021; confidence: possible; first rated low
- **Fix:** A field with a semicolon is quoted.
- **Status:** Fixed in 27e85dc

### [INFO] INJECTION-010 — A container with 100 labels that sort before `name` loses its name in the event history

- **Location:** `server/src/services/dockerEvents.ts:74-80`, `server/src/services/dockerEvents.ts:308-312`
- **Class:** CWE-20, A04:2021; confidence: likely
- **Fix:** The container name was lost when more than 100 labels came before it.
- **Status:** Fixed in d6f40b0

### [INFO] LOGGING-006 — A refused action with a broken Unicode character in its name is not audited

- **Location:** `server/src/services/audit.ts:25-44`, `server/src/routes/actions.ts:38-39`
- **Class:** CWE-778, A09:2021; confidence: confirmed
- **Fix:** Text that is cut inside a character is repaired before it is written.
- **Status:** Fixed in cc1d154

### [INFO] LOGGING-007 — Reads of sensitive data are audited unevenly: live tail of host logs, inspect and container log downloads leave no entry

- **Location:** `server/src/routes/hostLogs.ts:120-150`, `server/src/routes/logDownload.ts:70-105`, `server/src/routes/inspect.ts:1-104`
- **Class:** CWE-778, A09:2021; confidence: confirmed
- **Status:** Deferred: only an ADMIN can read these. Planned as one audit row per started stream.

### [INFO] LOGIC-017 — Actions by container name look the name up twice, so the container acted on can differ from the one reported

- **Location:** `server/src/services/docker.ts:475-500`, `server/src/routes/actions.ts:82-88`
- **Class:** CWE-367, A01:2021; confidence: confirmed
- **Fix:** An action goes to the id that was looked up, because a name can move to another container.
- **Status:** Fixed in a4fa240

### [INFO] SECRETS-002 — An internal hostname is used as test data in the public repository

- **Location:** `client/tests/unit/logMomentLink.test.ts:7-22`
- **Class:** CWE-200, A05:2021; confidence: confirmed
- **Fix:** The tests use a made-up host name.
- **Status:** Fixed in 7596b49

### [INFO] WEB-006 — Webhook address guard misses some IPv6 and metadata ranges (rest of CY-53)

- **Location:** `server/src/lib/safeWebhook.ts:38-65`
- **Class:** CWE-918, A10:2021; confidence: confirmed
- **Fix:** The check now also covers IPv4-translated, Teredo and old site-local addresses and more metadata services.
- **Status:** Fixed in 451aec1

### [INFO] WEB-007 — CSP allows all scripts from www.gstatic.com, which the Firebase bundle does not name

- **Location:** `server/src/lib/csp.ts:51`
- **Class:** CWE-693, A05:2021; confidence: likely
- **Status:** Deferred: needs a test with a real Google sign-in first. No injection point is known.

## 5. Route / endpoint access matrix

Snapshot of the audited commit, before the fixes. What changes with this PR: signed-in users are counted per account
(API-010), new sessions and logins also per network (INFRA-002, AUTHN-001), log readers have parallel slots (API-002),
bookmarks and saved searches have a limit (API-006), and every API answer forbids caches (WEB-005).

The real app in production mode was started with a made-up Redis, Docker engine and cAdvisor. Each route was called signed
out, as VIEWER and as ADMIN. Logout and the image clean-up with real ids were only read in the code.

- "global" = 1000 requests per 15 minutes per address signed out, 10000 signed in. It also applies to rows with their own limit.
- CSRF "yes" = x-csrf-token plus Origin check, for every /api method except GET, HEAD and OPTIONS.
- No route is open by mistake. Path variants (/API/USERS, trailing slash, double slash, %75sers) do not pass a check.

### Public

| Method | Path | Auth | Role check | CSRF | Rate limit | What a viewer sees | Notes |
|---|---|---|---|---|---|---|---|
| GET | /health, /api/health | public | - | - | none (before the limiter) | ok, uptime, time | No session, no database |
| GET | /metrics | token | x-metrics-token | - | global | 403 without the token | 404 when METRICS_TOKEN is unset; timing-safe compare |
| GET | /api/runtime-config | public | - | - | global | feature flags, apiBase | Host header is echoed (CY-50) |
| GET | /api/auth/config | public | - | - | global | public Firebase web config |  |
| GET | /api/auth/csrf | public | - | - | global | own token | Anonymous session lives 30 minutes |
| POST | /api/auth/login | public | - | yes | 10/15 min per address | own id, e-mail, role | Dummy hash for unknown users; session regenerated |
| POST | /api/auth/firebase-login | public | allowlist and existing user | yes | 10/15 min per address | own user | checkRevoked, email_verified, google.com |
| other | /api/auth/firebase-login | public | - | yes, except GET/HEAD | global | 405 |  |
| GET | /, /login, /demo*, other SPA paths, static files | public | - | - | global | HTML and assets | Dotfiles not served (/.env gives 404); no source maps in the build config |
| ALL | /api/* not matched | public | - | yes, except GET/HEAD | global | 404 JSON |  |

### Own account

| Method | Path | Auth | Role check | CSRF | Rate limit | What a viewer sees | Notes |
|---|---|---|---|---|---|---|---|
| GET | /api/auth/me | signed in | self | - | global | own user |  |
| POST | /api/auth/change-password | signed in | self, current password | yes | 10/15 min per address | own user | sessionVersion +1, session regenerated |
| POST | /api/auth/logout | signed in | self | yes | global | - | Not called by the probe; code read. Not audited (CY-45) |
| GET | /api/bookmarks, /api/saved-searches | signed in | owner (userId = session) | - | global | own rows, newest 500 |  |
| POST | /api/bookmarks, /api/saved-searches | signed in | owner; userId in the body is ignored | yes | global only | own row | No row limit: AUTHZ-001 |
| DELETE | /api/bookmarks/:id, /api/saved-searches/:id | signed in | owner (id and userId) | yes | global | 404 for rows of others | An ADMIN also gets 404 |

### Hosts and containers

| Method | Path | Auth | Role check | CSRF | Rate limit | What a viewer sees | Notes |
|---|---|---|---|---|---|---|---|
| GET | /api/hosts | signed in | - | - | global | id, name, provider, dozzleUrl | dozzleUrl is a link for the user by design; cadvisorUrl is not sent |
| GET | /api/hosts/:hostId/containers | signed in | redaction | - | global | summary; label values hidden except compose keys and OCI image labels | ports, networks, image and status are the same for both roles |
| GET | /api/hosts/:hostId/containers/:containerId | signed in | redaction | - | global | env keys only; command and mount sources hidden; labels as above | cAdvisor hosts: env, command and mounts are empty |
| GET | /api/hosts/:hostId/containers/:containerId/stats | signed in | - | - | global | numbers |  |
| GET | /api/hosts/:hostId/containers/:containerId/logs | signed in | - | - | global | log text as written, up to 5000 lines | By design (CY-32); own container: AUTHZ-005 |
| GET | /api/hosts/:hostId/containers/:containerId/logs/stream | signed in | - | - | 6 streams per user | log text; raw Docker error text | AUTHZ-002; session checked every 15 s |
| GET | /api/hosts/:hostId/containers/:containerId/inspect | signed in | ADMIN for Docker hosts | - | global | 403; on cAdvisor hosts a reduced spec with hidden labels | Fixed error text |
| POST | /api/hosts/:hostId/containers/:containerId/actions | signed in | ADMIN | yes | 30/min per address, shared with stacks | 403 | Denied tries audited without a cap: AUTHZ-004 |
| GET | /api/hosts/:hostId/summary | signed in | - | - | global | totals, top 5, names, ids, cAdvisor cgroup path and image |  |
| GET | /api/hosts/:hostId/stacks, /api/hosts/:hostId/stacks/:name | signed in | redaction | - | global | as the container summary |  |
| GET | /api/hosts/:hostId/stacks/:name/logs | signed in | - | - | global | log text; raw Docker error text | AUTHZ-002 |
| POST | /api/hosts/:hostId/stacks/:name/action | signed in | ADMIN | yes | 30/min per address, shared | 403 | AUTHZ-004 |
| GET | /api/hosts/:hostId/events | signed in | redaction | - | global | action, name, id; label values hidden | exec events (command lines) are dropped before storage |
| GET | /api/hosts/:hostId/events/stream | signed in | redaction | - | 6 streams per user | same fields as /events | Role is read when the stream opens; a role change ends it within 15 s |
| GET | /api/hosts/:hostId/containers/:containerId/metrics/history, /metrics/history/first | signed in | - | - | global | hourly numbers, container name | 90 days at most |
| GET | /api/hosts/:hostId/metrics/export/csv, /api/hosts/:hostId/containers/:containerId/metrics/export/csv (CSV or ?format=json) | signed in | - | - | 20/min per address | numbers, container id and name; JSON has the full rows | No labels or env in the table; formula prefix neutralised |

### Disk and host logs

| Method | Path | Auth | Role check | CSRF | Rate limit | What a viewer sees | Notes |
|---|---|---|---|---|---|---|---|
| GET | /api/hosts/:hostId/disk, /api/hosts/:hostId/images/dangling | signed in | ADMIN | - | 30/min per address | 403 |  |
| POST | /api/hosts/:hostId/images/cleanup | signed in | ADMIN | yes | 10/min per address | 403 | AUTHZ-004 |
| GET | /api/hosts/:hostId/logs, /api/hosts/:hostId/logs/:name (also ?follow=1) | signed in | ADMIN | - | 6 streams per user | 403 | Snapshot reads audited |
| GET | /api/logs/download | signed in | ADMIN | - | global | 403 | Container scope holds the same text a VIEWER can read elsewhere (CY-32) |

### Alerts

| Method | Path | Auth | Role check | CSRF | Rate limit | What a viewer sees | Notes |
|---|---|---|---|---|---|---|---|
| GET | /api/alerts/channels, /channels/:id | signed in | redaction | - | global | name, type, enabled, config keys, URL origin | AUTHZ-006 |
| GET | /api/alerts/rules, /rules/:id | signed in | redaction | - | global | all fields; label values in the filter hidden |  |
| GET | /api/alerts/history | signed in | none | - | global | all fields, with acknowledgedBy | Message = rule name, container name, value, threshold; e-mail: AUTHZ-003 |
| POST, PATCH, DELETE | /api/alerts/channels[/:id], /rules[/:id] | signed in | ADMIN | yes | global | 403 | Every method except GET/HEAD needs ADMIN; named fields only |
| POST | /api/alerts/channels/:id/test | signed in | ADMIN | yes | 10/min per address | 403 |  |
| POST, DELETE | /api/alerts/history/:id/acknowledge, /history?days= | signed in | ADMIN | yes | global | 403 |  |

### Administration

| Method | Path | Auth | Role check | CSRF | Rate limit | What a viewer sees | Notes |
|---|---|---|---|---|---|---|---|
| GET | /api/audit | signed in | ADMIN | - | global | 403 |  |
| GET, POST | /api/users | signed in | ADMIN (mount) | yes for POST | global | 403 | No hash or totpSecret in answers |
| PATCH, DELETE | /api/users/:id | signed in | ADMIN; not yourself, not the last admin | yes | global | 403 | One at a time; only role is read from the body |
| POST | /api/users/:id/reset-password | signed in | ADMIN | yes | global | 403 | An ADMIN can reset the own password here without the current one |

## 6. Dependency summary

- `npm audit`: 0 vulnerabilities, before and after. No package version changed.
- Node in the image: 22.23.4 → 22.24.0 (DEPS-001). The release now checks for newer Node security releases.
- Image scan: 1 critical and 11 high alerts in Debian 12 packages, none with a fixed version. Debian 13 was measured too
  (0 critical, 52 high), so the image stays on Debian 12.

## 7. Positive observations

- No route is open by mistake; other spellings of a path (case, slashes, encoding) do not pass a check.
- The webhook guard holds against rebinding and redirects; the few missing address ranges are added (WEB-006).
- The demo answers from memory and never reaches the API. The client has no HTML injection sink.
- Google sign-in checks revocation, e-mail and allowlist at each request.
- The release check of attestations works: an image without one is refused.

## 8. Recommendations beyond this PR

- **Delivery state of alerts** (rest of LOGIC-006 and LOGIC-007): one additional column.
- **Push by digest, tag last** (rest of CICD-003): try it with a pre-release tag first.
- **Older open points, looked at again and not built, because each changes existing installations:**
  - **CY-09** (Google sign-in is matched by e-mail, not by account id): unchanged, the old text is right.
  - **CY-14** (channel secrets are stored as plain text): unchanged. It now also covers ntfy tokens, and each backup of the
    database holds a copy.
  - **CY-16** (login limit per account): the missing part was the load of many logins from one network. AUTHN-001 fixes
    that; the limit per account stays open.
  - **CY-17** (`NODE_ENV` defaults to development): was worse than described. AUTHN-005 removes the access to files outside the
    client code; the default itself is unchanged. The image, Compose and `npm start` always set production.

## 9. Out-of-scope observations

- The report of 2026-11-28 lists CY-29, -30, -46, -47, -48, -51 and -53 as open information items. Later versions and this
  PR cover most of them.

## Appendix A — Rejected findings

- **SECRETS-003:** both gitleaks hits are made-up values in tests.
- **CICD-012** (in part): zizmor's cache-poisoning alert on `ci.yml` is a false positive, because GitHub keeps caches of pull
  requests apart.

## Appendix B — Raw tool output summary

| Tool | Result |
|---|---|
| gitleaks (history and tree) | 2 hits, both false positives (SECRETS-003) |
| npm audit, osv-scanner | 0 vulnerabilities |
| Trivy, repository | 0 |
| Trivy, image 7.1.1 | 1 critical, 11 high, no fixed version |
| actionlint | clean, before and after |
| zizmor | 1 high (false positive, CICD-012), 3 medium |
