# Security Audit — ContainerYard — 2027-01-01

## 1. Executive summary

**Overall risk: Moderate → Low after this work, with one open decision.** The access rules held again: no route is open by
mistake, and a VIEWER cannot start, stop or remove anything. Most of the weight is on the **way from this repository to a
host**: ContainerYard gets the Docker socket, so whoever decides which code or image a guide starts decides what runs as root.
Such findings are rated High, also when they need a stolen account or a taken-over server first. The second group is
**limits** that had gaps: one user or one monitored host could still use up the memory of the app.

| Severity | Confirmed | Fixed | Fixed in part | Open |
|---|---|---|---|---|
| Critical | 0 | 0 | 0 | 0 |
| High | 11 | 10 | 1 | 0 |
| Medium | 6 | 6 | 0 | 0 |
| Low | 21 | 21 | 0 | 0 |
| Info | 8 | 7 | 0 | 1 |
| **All** | **46** | **44** | **1** | **1** |

**Top 3 risks:**
1. **DEPS-001, VERIFY-001, CICD-006:** the guides started an image by its tag and code from the newest commit. They now check
   the signature of the release and of the image first. The first version of that check had gaps (VERIFY-101 to VERIFY-104);
   they were found and closed before this release.
2. **CICD-001, CICD-004, DEPS-002:** other programs than our own could touch the image between the source code and the
   signature. The image is now built once, without a cache, and signed in a job that runs nothing else.
3. **API-001, INJECTION-001, INJECTION-002:** reads that went on after the client had left, and answers of one cAdvisor host,
   could fill the memory.

**Open findings:**

| ID | Severity | Title | Status |
|---|---|---|---|
| DEPS-005 | Info | Some Firebase packages ask for a newer Node version than the image has | **Deferred.** No effect was found: the tests and the sign-in checks run on Node 22. It ends with the planned move to Node 24. |

**Ready to release:** yes, as 7.4.1. The release run of 7.4.0 stopped at a test that found VERIFY-105, and nothing was published.

**Manual actions required (repository owner):**
- **CICD-006:** finish the release settings on GitHub: approval for the `release` environment, releases that cannot be changed,
  and actions pinned by commit as a rule.
- **CICD-004:** done on 2027-01-01: the environment `dockerhub-page` has a token of its own, and the token of `release` was replaced.
- **WEB-001:** nothing to do. Browsers forget the old Google sign-in the next time the page opens.

## 2. Scope & method

- **Audited commit:** `68fa069` (7.3.2 plus dependency updates). Line numbers below refer to it.
- **In scope:** the whole repository and what its guides tell users to install, including the PiDeck log agent. **Out of scope:**
  `node_modules/`, `dist/`, live deployments and their proxy or CDN.
- **Run type:** swarm. 8 parallel read-only auditors covered 13 layers. A separate verifier merged the findings, checked each
  one again in the code or with a probe, and added one of its own (VERIFY-001). A second,
  independent review of the finished work checked the container, release and install parts again and found seven more points
  (VERIFY-101 to 103, REL-001 to 003, CICD-101). A check of those fixes found two more (VERIFY-104, REL-101). **Skipped layer:** `llm`, the code has no such
  feature.
- **Looked at hardest:** what had changed since the last audit: the dashboard of 7.2, cAdvisor events, the canonical link,
  Helmet 9 and express-rate-limit 8, and two items that were fixed only in part.
- **Limitations:** the probes ran against local copies with made-up data. No deployed site was contacted. The release workflow
  was rehearsed step by step with the same tools and images on amd64; arm64 and the complete workflow run for the first time with the next release.
- Fixes have tests that fail on the old code. Details that would help to repeat an attack are left out here.

## 3. Architecture & trust boundaries

Unchanged since the [audit of 2026-12-24](./SECURITY_AUDIT_2026-12-24.md#3-architecture--trust-boundaries). New is the way to
the host:

```mermaid
flowchart LR
  T[Signed tag] -->|git verify-tag| H[Host: deploy script]
  T --> B[Build, no secrets] --> S[Start and scan, no secrets]
  B -->|archive and digest| P[Publish: token, signature]
  S -->|passed| P --> R[Docker Hub]
  R -->|gh attestation verify, then by digest| H --> E[App with the Docker socket]
```

## 4. Findings

### [HIGH] CICD-001 — Release builds import layers from the shared Actions cache, and CI fills that cache with an unpinned BuildKit

- **Location:** `.github/workflows/ci.yml:99-113`, `.github/workflows/release.yml:237`, `.github/workflows/release.yml:254`, `.github/workflows/release.yml:393-394`
- **Class:** CWE-349, A08:2021; confidence: likely
- **Fix:** The release build takes nothing from a cache and builds every layer itself. CI and release use the same BuildKit, pinned by digest.
- **Status:** Fixed in e44b97b

### [HIGH] CICD-004 — One publish job holds the signing permission and the Docker Hub token for all of its steps, and that token can delete

- **Location:** `.github/workflows/release.yml:173-177`, `.github/workflows/release.yml:196-201`, `.github/workflows/release.yml:299-315`, `.github/workflows/release.yml:368-372`
- **Class:** CWE-250, A08:2021; confidence: confirmed
- **Fix:** The release now has separate jobs. Build and scan have neither a secret nor the right to sign, and Trivy reads an archive instead of the Docker socket. The publish job runs no build, scanner or image; it checks the digest, pushes and signs. The text of the Docker Hub page has its own job, environment and token.
- **Status:** Fixed in e44b97b

### [HIGH] CICD-006 — The way to a signed release depends on too few checks

- **Location:** `scripts/docker-deploy.sh:274-276`, `DEPLOYMENT.md:119`
- **Class:** CWE-654, A08:2021; confidence: confirmed
- **Fix:** Guide and deploy script ask for a token that can only read public repositories, and never for a sign-in with a maintainer account. The settings part is a manual action.
- **Status:** Fixed in part in 2736bdc; settings: manual action

### [HIGH] DEPS-001 — Documented first install and manual upgrade start a mutable Docker Hub tag with the Docker socket, without the attestation check

- **Location:** `README.md:107-117`, `DEPLOYMENT.md:68-74, 90-94, 129-136, 178, 193`, `docker/README.md:82-89`, `docker-compose.yml:16-17, 33`
- **Class:** CWE-494, A08:2021; confidence: confirmed
- **Fix:** All guides use the deploy script for the first install and for updates. It starts only an image that the release workflow signed, and prints the digest for the environment file. Commands for backup and restore use the image that is installed.
- **Status:** Fixed in 2736bdc

### [HIGH] DEPS-002 — Native Prisma engines in the image are downloaded at build time and checked only against a checksum from the same server

- **Location:** `Dockerfile:24, 46-49`, `docker/entrypoint.sh:prisma db push step`, `package-lock.json:node_modules/@prisma/engines, node_modules/@prisma/fetch-engine`
- **Class:** CWE-494, A08:2021; confidence: confirmed
- **Fix:** The checksums of the native engines for both platforms are in this repository. Both build stages install without running install scripts of packages, compare the downloaded engines, and only then run one. The four values are the same at the maker, at an independent mirror and (amd64) in the published 7.3.2 image.
- **Status:** Fixed in 2736bdc

### [HIGH] DEPS-003 — Log agent of the companion project PiDeck: check of updates

- **Class:** CWE-494, A08:2021; confidence: confirmed
- **Fix:** Since PiDeck 4.2.1, `install.sh --update` goes only to the newest release tag that is signed with the key in the installed version. The guide here names that release, how to check it (2736bdc), and the one manual step for older agents.
- **Status:** Fixed in PiDeck 4.2.1

### [HIGH] DEPS-004 — Docs point to third-party containers with root-level host access without a pinned version: socket proxy on :latest, cAdvisor and Dozzle with no image named

- **Location:** `docker-compose.yml:118-139`, `DEPLOYMENT.md:260, 265-274`
- **Class:** CWE-829, A08:2021; confidence: likely
- **Fix:** The unused socket proxy example is gone. The guide names one version with digest for cAdvisor and for Dozzle, and Dependabot watches both.
- **Status:** Fixed in 2736bdc

### [HIGH] VERIFY-001 — The guides install ContainerYard from the head of main and never say how to check the release tag, although the Compose file and the deploy script decide what runs as root

- **Location:** `README.md:107-112`, `docker/README.md:84-89`, `DEPLOYMENT.md:98-121, 337-346`
- **Class:** CWE-494, A08:2021; confidence: confirmed
- **Fix:** The guides check the signature of a release tag against a published key before anything from the clone runs. VERIFY-101, VERIFY-102, VERIFY-103 and VERIFY-104 complete this fix.
- **Status:** Fixed in 2736bdc

### [HIGH] VERIFY-101 — A branch named like the release tag passes the signature check and its code runs

- **Location:** `README.md:108-114`, `DEPLOYMENT.md:74-80`, `DEPLOYMENT.md:332-333`, `docker/README.md:85-91`
- **Class:** CWE-347, A08:2021; confidence: confirmed
- **Fix:** The guides name the tag by its full reference and check out nothing before the check has passed.
- **Status:** Fixed in cf361fc

### [HIGH] VERIFY-102 — The VALIDSIG grep accepts another key with a crafted user id, and a revoked key

- **Location:** `README.md:109-111`, `DEPLOYMENT.md:75-77`, `DEPLOYMENT.md:129`, `DEPLOYMENT.md:333`
- **Class:** CWE-347, A08:2021; confidence: confirmed
- **Fix:** The check needs the success of git verify-tag and the whole status line with the key. It also compares the name inside the tag, so an older signed tag under a new name does not pass.
- **Status:** Fixed in cf361fc

### [HIGH] VERIFY-103 — The upgrade block deploys although the tag signature check failed

- **Location:** `DEPLOYMENT.md:128-131`
- **Class:** CWE-754, A08:2021; confidence: confirmed
- **Fix:** The commands for an update are one chain that ends at the first failure. The deployment itself is a separate step after the dry run.
- **Status:** Fixed in cf361fc

### [MEDIUM] API-001 — The log read slot is freed when the client leaves, but the read goes on: a VIEWER can still exhaust memory (gap in the API-002 fix of 2026-12-24)

- **Location:** `server/src/lib/logReadSlots.ts:11-30`, `server/src/services/docker.ts:388-436`, `server/src/routes/hosts.ts:114-140`, `server/src/routes/stacks.ts:155-195`
- **Class:** CWE-770, A04:2021; confidence: confirmed
- **Fix:** A log read keeps its slot until the work has really ended, and a client that leaves stops the work.
- **Status:** Fixed in b6b9452

### [MEDIUM] INJECTION-001 — Name lookups for cAdvisor events run in parallel without a memory limit: a few start events per second kill the app

- **Location:** `server/src/services/cadvisorEvents.ts:134-143`, `server/src/services/cadvisorEvents.ts:153-169`, `server/src/lib/cadvisorData.ts:98-113`, `server/src/services/cadvisorEvents.ts:137-168`
- **Class:** CWE-770, A04:2021; confidence: confirmed
- **Fix:** Name lookups share a queue: at most two lists and five single containers are read at a time, each with a size limit.
- **Status:** Fixed in f48bba7

### [MEDIUM] VERIFY-105 — The time limit of a request could get lost (gap in the INJECTION-001 fix)

- **Location:** `server/src/services/cadvisor.ts`, `server/src/services/cadvisorEvents.ts`, `server/src/services/hostLogs/pideckAgentProvider.ts`, `server/src/routes/inspect.ts`
- **Class:** CWE-772, A04:2021; confidence: confirmed
- **Problem:** Node 22 can collect the signal of a running request as garbage. A host that stopped in the middle of its answer then kept the request open for good; five of them stopped all questions about containers of that host, and its events waited.
- **Fix:** A timer holds the limit until the request is over, and it ends the reading of the answer directly. The test collects garbage all the time and fails on the old code.
- **Status:** Fixed in 7.4.1

### [MEDIUM] INJECTION-002 — cAdvisor event stream is read without backpressure: a flood of stop events fills the memory and kills the app

- **Location:** `server/src/services/cadvisorEvents.ts:153-169`, `server/src/services/dockerEvents.ts:349-373`, `server/src/services/dockerEvents.ts:327`, `server/src/services/dockerEvents.ts:345-373`
- **Class:** CWE-770, A04:2021; confidence: confirmed
- **Fix:** The event stream pauses while 500 events wait, for cAdvisor and Docker hosts, and goes on when they are stored.
- **Status:** Fixed in f48bba7

### [MEDIUM] VERIFY-104 — The tag name check also reads text after the signature, so an old signed tag can be renamed

- **Location:** `DEPLOYMENT.md:80, 135, 351`, `README.md:103`, `docker/README.md:91`
- **Class:** CWE-347, A08:2021; confidence: confirmed
- **Fix:** The check reads the name only from the signed head of the tag.
- **Status:** Fixed in f185034

### [MEDIUM] WEB-001 — Google sign-in leaves a long-lived Firebase refresh token in the browser; signing out of ContainerYard does not remove it, and the server accepts tokens refreshed from it

- **Location:** `client/src/lib/firebase.ts:45-57`, `client/src/components/AuthGate.tsx:71-76`, `server/src/services/firebaseAuth.ts:272-346`, `server/src/services/firebaseAuth.ts:302-345`
- **Class:** CWE-613, A07:2021; confidence: likely
- **Fix:** The Google user stays in memory and is signed out at once; what older versions stored is removed. The server accepts only a Google sign-in of the last five minutes.
- **Status:** Fixed in e19612c

### [LOW] API-004 — One SQLite connection and no limit on parallel metrics reads: one VIEWER can slow every database query to seconds

- **Location:** `server/src/db/client.ts:10-21`, `server/src/routes/metrics.ts:49-68`, `server/src/routes/metrics.ts:98-112`, `server/src/lib/sseGuard.ts:86-131`
- **Class:** CWE-770, A04:2021; confidence: confirmed
- **Fix:** Metrics reads have parallel slots: two per user and four in total.
- **Status:** Fixed in b6b9452

### [LOW] AUTHZ-001 — Credentials in a dozzleUrl are accepted and sent to every VIEWER

- **Location:** `server/src/config/remoteHosts.ts:38-43`, `server/src/config/hosts.ts:46-54`, `server/src/routes/hosts.ts:29-32, 142-150`, `server/src/config/dozzle.ts:17-21`
- **Class:** CWE-522, A01:2021; confidence: confirmed
- **Fix:** User name and password in such an address are left out, with a warning at the start. The guide says that every user can see the address.
- **Status:** Fixed in e19612c

### [LOW] CICD-002 — Weekly refresh and no_cache runs publish an image that was neither scanned nor started (open half of CICD-003)

- **Location:** `.github/workflows/release.yml:235`, `.github/workflows/release.yml:252`, `.github/workflows/release.yml:258-290`, `.github/workflows/release.yml:355-367`
- **Class:** CWE-367, A08:2021; confidence: confirmed
- **Fix:** The image is built once. The same archive is started, scanned and pushed, and its digest is compared in every job.
- **Status:** Fixed in e44b97b

### [LOW] CICD-003 — The SBOM generator in the publish job runs from a tag that can change (gap in the DEPS-003 fix)

- **Location:** `.github/workflows/release.yml:388`, `docker/tool-images/Dockerfile:6-19`
- **Class:** CWE-829, A08:2021; confidence: confirmed
- **Fix:** The SBOM generator is pinned by digest, and Dependabot watches it.
- **Status:** Fixed in e44b97b

### [LOW] CICD-005 — move-tags.sh reads and then writes :latest without a lock, so the weekly refresh can take it back to the older version

- **Location:** `scripts/move-tags.sh:28-47`, `.github/workflows/release.yml:50-55`
- **Class:** CWE-367, A08:2021; confidence: confirmed
- **Fix:** Publish jobs of all triggers wait for each other. Only the exact "not found" answer for the tag counts as a tag that does not exist.
- **Status:** Fixed in e44b97b

### [LOW] CICD-007 — The deploy script cannot be used by a user with another uid than 1000, root included, so these installs update without the signature check (rest of CICD-010)

- **Location:** `scripts/docker-deploy.sh:296-319`, `DEPLOYMENT.md:170-182`
- **Class:** CWE-693, A08:2021; confidence: confirmed
- **Fix:** The container sends the copy to the script, which writes the file as the user who runs it, readable only by that user. A checksum shows that the copy is complete.
- **Status:** Fixed in 2736bdc

### [LOW] INFRA-001 — docker-deploy.sh adds the host-log mounts to every install by default, although the guide calls them optional

- **Location:** `scripts/docker-deploy.sh:134-137`, `deploy/hostlogs/docker-compose.hostlogs.yml:17-19`, `DEPLOYMENT.md:88-96`
- **Class:** CWE-1188, A05:2021; confidence: confirmed
- **Fix:** The host logs are mounted only when the setting asks for them or the running container has them already.
- **Status:** Fixed in 2736bdc

### [LOW] INJECTION-003 — A cAdvisor that answers the events request with 101 stops the event connection of that host until a restart, without a log line

- **Location:** `server/src/services/cadvisorEvents.ts:72-87`, `server/src/services/dockerEvents.ts:311-347`
- **Class:** CWE-755, A04:2021; confidence: confirmed
- **Fix:** An answer that changes the protocol counts as an error now: it is logged, and the app connects again.
- **Status:** Fixed in f48bba7

### [LOW] INJECTION-004 — A 2 KB cAdvisor answer blocks the whole server for about 0.7 s: entries that are not containers are checked without a limit

- **Location:** `server/src/services/cadvisor.ts:75-91`, `server/src/services/cadvisor.ts:407-420`, `server/src/lib/cadvisorData.ts:68-70`, `server/src/lib/cadvisorData.ts:101-113`
- **Class:** CWE-407, A04:2021; confidence: confirmed
- **Fix:** At most 10,000 entries of an answer are looked at, and interfaces and aliases have limits.
- **Status:** Fixed in f48bba7

### [LOW] LOGGING-001 — Docker error details that are withheld from a VIEWER are written to ContainerYard's own log, which a VIEWER can read

- **Location:** `server/src/services/docker.ts:532-533`, `server/src/routes/hosts.ts:233-234`, `server/src/routes/hosts.ts:242-243`, `server/src/routes/stacks.ts:196-197`
- **Class:** CWE-532, A09:2021; confidence: confirmed
- **Fix:** A VIEWER gets no logs of the ContainerYard container itself.
- **Status:** Fixed in b6b9452

### [LOW] LOGGING-002 — Image clean-up is audited only after all images are processed, so an interruption leaves removals without a record

- **Location:** `server/src/routes/disk.ts:89-98`, `server/src/services/diskUsage.ts:143`
- **Class:** CWE-778, A09:2021; confidence: confirmed
- **Fix:** Every image gets its own audit record before it is removed.
- **Status:** Fixed in feebfde

### [LOW] LOGGING-003 — Audit rows for alert channels and rules do not say what was created, changed or deleted

- **Location:** `server/src/routes/alerts.ts:41-53`, `server/src/routes/alertChannels.ts:71, 119, 143`, `server/src/routes/alertRules.ts:62, 135, 154`
- **Class:** CWE-778, A09:2021; confidence: confirmed
- **Fix:** The records name the object and the changed fields, without secret values.
- **Status:** Fixed in feebfde

### [LOW] LOGIC-001 — A log alert is lost for good when its history row cannot be written once

- **Location:** `server/src/services/alertWorker.ts:427-437`, `server/src/services/alertWorker.ts:466-473`, `server/src/services/alertWorker.ts:643-670`, `server/src/lib/alertEval.ts:94-110`
- **Class:** CWE-460, A04:2021; confidence: confirmed
- **Fix:** Lines count as read only after the alert is stored; otherwise the next round sees them again.
- **Status:** Fixed in feebfde

### [LOW] LOGIC-002 — Made-up container ids of a cAdvisor host fill the alert history, which has no row limit and is kept for good by default

- **Location:** `server/src/services/alertWorker.ts:108`, `server/src/services/alertWorker.ts:475-492`, `server/src/services/alertWorker.ts:644-665`, `server/src/services/retention.ts:36-42`
- **Class:** CWE-770, A04:2021; confidence: confirmed
- **Fix:** The history keeps 50,000 closed alerts per host, and a cAdvisor host can raise 500 per hour.
- **Status:** Fixed in feebfde

### [LOW] LOGIC-003 — At shutdown the metrics are saved first and without a time limit, so waiting alerts can miss their three seconds

- **Location:** `server/src/index.ts:213-240`, `server/src/services/metricsAggregator.ts:269-276`, `docker-compose.yml:1-60`
- **Class:** CWE-672, A04:2021; confidence: likely
- **Fix:** Waiting alerts go first, every step has a time limit, and Compose gives the app 20 seconds to stop.
- **Status:** Fixed in feebfde

### [LOW] REL-001 — The weekly refresh and a republish of any version before 7.4.0 fail in CI

- **Location:** `.github/workflows/release.yml:152-161`, `.github/workflows/ci.yml:59-60, 85-86, 128-129, 199-222`
- **Class:** CWE-1357, A08:2021; confidence: confirmed
- **Fix:** The first job stops with a clear message when a tag does not have the scripts of this workflow, and names the way to rebuild that version with its own workflow.
- **Status:** Fixed in cf361fc

### [LOW] REL-002 — The Docker Hub page job gets no user name, and its environment appears without protection

- **Location:** `.github/workflows/release.yml:442-476`, `docs/security/SECURITY_AUDIT_2027-01-01.md:40`
- **Class:** CWE-1188, A05:2021; confidence: likely
- **Fix:** The job has the user name itself. The environment and its token are a manual action, see CICD-004.
- **Status:** Fixed in cf361fc

### [LOW] REL-003 — The image artifact expires after one day, so a later approval of the release environment cannot publish

- **Location:** `.github/workflows/release.yml:229`
- **Class:** CWE-672, A04:2021; confidence: likely
- **Fix:** The archive is kept for seven days.
- **Status:** Fixed in cf361fc

### [LOW] REL-101 — The check stops without any message, and the upgrade and PiDeck blocks never import the key

- **Location:** `DEPLOYMENT.md:131-138, 347-354`
- **Class:** CWE-755, A05:2021; confidence: confirmed
- **Fix:** Each of these command chains says that it stopped and shows the result of the check. All of them get the key first.
- **Status:** Fixed in f185034

### [LOW] WEB-002 — A container that prints colour codes can still freeze the live log tab: every flush parses the whole 5000-line buffer again (gap in the WEB-002 fix of 2026-12-24)

- **Location:** `client/src/components/LogView.tsx:56-67`, `client/src/lib/logBuffer.ts:1-26`, `client/src/lib/ansi.ts:41-104`, `client/src/hooks/useLogStream.ts:101-103`
- **Class:** CWE-400, A04:2021; confidence: confirmed
- **Fix:** Each line is parsed once, and the buffer has a limit in size as well as in lines.
- **Status:** Fixed in e19612c

### [LOW] WEB-003 — Log out does nothing when the session has already ended, and the next sign-in in that tab keeps the previous user's cached answers

- **Location:** `client/src/components/AuthGate.tsx:71-76`, `client/src/components/header/LogoutButton.tsx:13-21`, `client/src/pages/Login.tsx:111-117`, `client/src/lib/queryClient.ts:73-86`
- **Class:** CWE-613, A07:2021; confidence: likely
- **Fix:** "Log out" works after the session has ended and says so when the server does not answer. Every sign-in starts with an empty cache.
- **Status:** Fixed in e19612c

### [INFO] API-005 — The shared stats answer is stored under the text of the request, so each short form of a container id starts its own Docker stats call

- **Location:** `server/src/services/docker.ts:297-300`, `server/src/routes/hosts.ts:77-90`
- **Class:** CWE-770, A04:2021; confidence: confirmed
- **Fix:** The shared answer is stored under the full id. Requests to one cAdvisor host share a queue (INJECTION-001).
- **Status:** Fixed in b6b9452

### [INFO] CICD-101 — The build job still loads the QEMU image from the shared Actions cache

- **Location:** `.github/workflows/release.yml:195-198`, `.github/workflows/release.yml:276-279`, `server/tests/unit/workflow-contract.test.ts:49-56`
- **Class:** CWE-349, A08:2021; confidence: confirmed
- **Fix:** The emulator image comes from no cache.
- **Status:** Fixed in cf361fc

### [INFO] DEPS-005 — Some Firebase packages ask for a newer Node version than the image has

- **Status:** **Deferred.** No effect was found: the tests and the sign-in checks run on Node 22. It ends with the planned move to Node 24.

### [INFO] INFRA-002 — The health check of the deploy script ignores CY_BIND and ends a good deploy with an error and no message (rest of CICD-010)

- **Location:** `scripts/docker-deploy.sh:179-182`, `scripts/docker-deploy.sh:363-370`, `docker-compose.yml:30`
- **Class:** CWE-755, A05:2021; confidence: confirmed
- **Fix:** The check asks the address that the stack uses, and a failure has its own message with the way back.
- **Status:** Fixed in 2736bdc

### [INFO] INJECTION-005 — The deploy script prints labels of an image that is not verified yet with echo -e, so they can rewrite the terminal

- **Location:** `scripts/docker-deploy.sh:94-98`, `scripts/docker-deploy.sh:221-227`
- **Class:** CWE-150, A03:2021; confidence: confirmed
- **Fix:** Messages lose their control characters before they are printed or logged.
- **Status:** Fixed in 2736bdc

### [INFO] LOGIC-004 — Alert rules that can never fire are accepted without a message

- **Location:** `shared/schema.ts:98-114`, `server/src/services/alertWorker.ts:498`, `server/src/services/alertWorker.ts:570-589`, `client/src/pages/Alerts.tsx:620-632`
- **Class:** CWE-20, A04:2021; confidence: confirmed
- **Fix:** Such rules are refused with a message; stored ones stay and can be changed.
- **Status:** Fixed in feebfde

### [INFO] SECRETS-001 — Log credential scrubber stops at the first '@': part of a cAdvisor password that contains '@' reaches the container log

- **Location:** `server/src/lib/scrubUrl.ts:8-10`, `server/src/services/cadvisor.ts:394-399`, `server/src/services/cadvisor.ts:425`, `server/vite.ts:28-38`
- **Class:** CWE-532, A09:2021; confidence: confirmed
- **Fix:** The whole part before the last "@" is removed.
- **Status:** Fixed in e19612c

### [INFO] WEB-004 — Webhook address guard does not block the Azure platform address and the EKS credential address (rest of WEB-006 of 2026-12-24)

- **Location:** `server/src/lib/safeWebhook.ts:38-71`
- **Class:** CWE-918, A10:2021; confidence: confirmed
- **Fix:** Both addresses are refused, also when private addresses are allowed.
- **Status:** Fixed in e19612c

## 5. Route / endpoint access matrix

The matrix of the [audit of 2026-12-24](./SECURITY_AUDIT_2026-12-24.md#5-route--endpoint-access-matrix) was checked again and
still holds. What changes: a VIEWER gets 403 for the logs of the ContainerYard container itself (LOGGING-001), and metrics
reads have parallel slots (API-004).

## 6. Dependency summary

`npm audit` is at 0 for all packages after the update of `minimatch` to 11.0.31. The image now has a distroless base without a
shell or a package manager: Trivy lists 46 findings instead of 239, none of them has a fix yet, and one is High.

## 7. Positive observations

- Every route, role and limit of the last audit still works as described, also after the major updates of Helmet and the rate
  limiter.
- The deploy script stops before it changes anything when the signature, the version label or the backup is not right.
- The container runs without root, capabilities, a writable root file system or a shell.

## 8. Recommendations beyond this work

- Move to Node 24 before the support for Node 22 ends in April 2027; this closes DEPS-005 too.
- The libraries of the image now come from its pinned base. A security fix there needs a new digest and a new release; the
  Monday refresh alone does not bring it. Watch the Dependabot pull requests for the base image.

## 9. Out-of-scope observations

- None.

## Appendix A — Rejected findings

None of the findings was rejected. Two were rated lower by the verifier: CICD-002 and SECRETS-001.

## Appendix B — Raw tool output summary

| Tool | Result |
|---|---|
| npm audit | 0 |
| Trivy 0.77.0, new image | 0 critical, 1 high without a fix, 0 with a fix |
| actionlint | 0 |
| Leak guard (repository and bundles) | 0 |
