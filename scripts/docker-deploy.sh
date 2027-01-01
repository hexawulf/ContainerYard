#!/usr/bin/env bash
# Author: 0xWulf <dev@0xwulf.dev>
# Description: Pull and deploy a tagged 0xwulf/containeryard Docker image,
#              backing up the SQLite database in cy-data beforehand (no good
#              backup, no deploy). The pulled digest must pass
#              `gh attestation verify` (signed by this repository's release
#              workflow) before anything is changed.
#              Usage: scripts/docker-deploy.sh <X.Y.Z> [options]
#              --dry-run             show what would happen
#              --from <X.Y.Z>        the version that last used the database; only
#                                    needed when its container is gone
#              --allow-unattested    only for releases before 6.2.4, which have
#                                    no GitHub artifact attestation
#              --attestation-outage  deploy a newer release without the check, for
#                                    the time that GitHub's service is down
#              gh needs a token to read the attestation. On a server use one that
#              can only read public repositories, in GH_TOKEN; never sign in there
#              with the account that maintains a repository.
#              CY_USE_HOSTLOGS_OVERRIDE=1 in the env file adds the host logs
# Created: 2026-11-09
# Modified: 2027-01-01
set -euo pipefail

cd "$(dirname "$0")/.."

if [ -t 1 ]; then
  C_RESET="\033[0m"
  C_INFO="\033[1;34m"
  C_OK="\033[1;32m"
  C_WARN="\033[1;33m"
  C_ERR="\033[1;31m"
else
  C_RESET=""
  C_INFO=""
  C_OK=""
  C_WARN=""
  C_ERR=""
fi

TAG=""
DRY_RUN=0
ALLOW_UNATTESTED=0
ATTESTATION_OUTAGE=0
FROM_VER=""
USAGE="Usage: $0 <X.Y.Z> [--dry-run] [--from <X.Y.Z>] [--allow-unattested | --attestation-outage]"

while [ "$#" -gt 0 ]; do
  arg="$1"
  shift
  case "$arg" in
    --dry-run)
      DRY_RUN=1
      ;;
    --allow-unattested)
      ALLOW_UNATTESTED=1
      ;;
    --attestation-outage)
      ATTESTATION_OUTAGE=1
      ;;
    --from)
      FROM_VER="${1:-}"
      FROM_VER="${FROM_VER#v}"
      if ! printf '%s' "$FROM_VER" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+'; then
        echo -e "${C_ERR}--from needs a version, e.g. --from 7.1.1${C_RESET}" >&2
        exit 1
      fi
      shift
      ;;
    -h|--help)
      echo "$USAGE"
      exit 0
      ;;
    -*)
      echo -e "${C_ERR}Unknown option: $arg${C_RESET}" >&2
      exit 1
      ;;
    *)
      if [ -z "$TAG" ]; then
        TAG="${arg#v}"
      else
        echo -e "${C_ERR}Unexpected argument: $arg${C_RESET}" >&2
        exit 1
      fi
      ;;
  esac
done

if [ -z "$TAG" ]; then
  echo -e "${C_ERR}${USAGE}${C_RESET}" >&2
  exit 1
fi
if ! [[ "$TAG" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  echo -e "${C_ERR}The version must look like 7.4.0${C_RESET}" >&2
  exit 1
fi

mkdir -p "$HOME/logs"
TS="$(date +%Y%m%d-%H%M%S)"
LOG="$HOME/logs/containeryard-docker-deploy-${TS}.log"
touch "$LOG"

# A message can hold text from an image that is not checked yet. It loses its
# control characters, so that it cannot change what the terminal or the log shows.
say() {
  local text
  text="$(printf '%s' "$2" | tr -d '\000-\010\012-\037\177')"
  printf '%b%s%b\n' "$1" "$text" "$C_RESET"
  printf '%s\n' "$text" >>"$LOG"
}

log() {
  local msg="[$(date '+%Y-%m-%d %H:%M:%S')] $*"
  say "$C_INFO" "$msg"
}

ok() {
  local msg="[$(date '+%Y-%m-%d %H:%M:%S')] OK: $*"
  say "$C_OK" "$msg"
}

warn() {
  local msg="[$(date '+%Y-%m-%d %H:%M:%S')] WARN: $*"
  say "$C_WARN" "$msg"
}

err() {
  local msg="[$(date '+%Y-%m-%d %H:%M:%S')] ERROR: $*"
  say "$C_ERR" "$msg" >&2
  exit 1
}

run() {
  if [ "$DRY_RUN" -eq 1 ]; then
    say "$C_WARN" "[dry-run] $*"
  else
    log "Running: $*"
    "$@" >>"$LOG" 2>&1
  fi
}

IMAGE_REPO="0xwulf/containeryard"
IMAGE="${IMAGE_REPO}:${TAG}"
SOURCE_REPO="hexawulf/ContainerYard"
SIGNER_WORKFLOW="${SOURCE_REPO}/.github/workflows/release.yml"
PROJECT="${CY_COMPOSE_PROJECT:-containeryard}"
COMPOSE_FILES=(-f docker-compose.yml)
# One value of .env, as it is written there.
env_file_value() {
  if [ -f .env ]; then grep -E "^$1=" .env | tail -n 1 | cut -d= -f2- | tr -d "\"'\r" || true; fi
}

# The host logs are optional: only when asked for, or when the container that
# runs now has them already.
HOSTLOGS="${CY_USE_HOSTLOGS_OVERRIDE:-$(env_file_value CY_USE_HOSTLOGS_OVERRIDE)}"
if [ -z "$HOSTLOGS" ]; then
  OLD_CID="$(docker ps -a -q --filter "label=com.docker.compose.project=${PROJECT}" --filter label=com.docker.compose.service=app 2>/dev/null | head -n 1 || true)"
  if [ -n "$OLD_CID" ] && docker inspect -f '{{range .Mounts}}{{println .Destination}}{{end}}' "$OLD_CID" 2>/dev/null | grep -qx /host/nginx; then
    HOSTLOGS=1
    log "The running container reads the host logs, so the new one does too. CY_USE_HOSTLOGS_OVERRIDE=1 in .env keeps it that way after 'docker compose down'."
  fi
fi
if [ "$HOSTLOGS" = 1 ]; then
  [ -f deploy/hostlogs/docker-compose.hostlogs.yml ] || err "The host logs are switched on, but deploy/hostlogs/docker-compose.hostlogs.yml is missing."
  COMPOSE_FILES+=(-f deploy/hostlogs/docker-compose.hostlogs.yml)
fi

FIREBASE_SA_PATH="${FIREBASE_SA_HOST_PATH:-$(env_file_value FIREBASE_SA_HOST_PATH)}"
if [ -n "$FIREBASE_SA_PATH" ]; then
  if [ ! -f "$FIREBASE_SA_PATH" ]; then
    err "FIREBASE_SA_HOST_PATH is set to '${FIREBASE_SA_PATH}', but that file does not exist."
  fi
  if [ ! -f deploy/firebase/docker-compose.firebase.yml ]; then
    err "FIREBASE_SA_HOST_PATH is set, but deploy/firebase/docker-compose.firebase.yml is missing."
  fi
  COMPOSE_FILES+=(-f deploy/firebase/docker-compose.firebase.yml)
fi

log "ContainerYard Docker deploy starting (tag=${TAG}, project=${PROJECT}, dry_run=${DRY_RUN})"
log "Compose files: ${COMPOSE_FILES[*]}"
log "Log file: ${LOG}"

# 0. A rollback to another minor line needs CY_SKIP_DB_PUSH=1. Without it the
#    older entrypoint pushes its own, smaller schema: Prisma refuses once the
#    newer tables hold data, and the container never starts. The flag must be in
#    the env file, not only in this shell, so a later `docker compose up` has it.
ENV_FILE="${CY_ENV_FILE:-.env}"
DATA_VOL="${PROJECT}_cy-data"
BACKUP_DIR="$HOME/backups/containeryard"
LAST_VERSION_FILE="${XDG_STATE_HOME:-$HOME/.local/state}/containeryard/last-version-${PROJECT}"

# One value as Compose itself resolves it. The full output holds secrets, so
# nothing but this value leaves the function, and its errors are not shown.
config_value() {
  docker compose -p "$PROJECT" "${COMPOSE_FILES[@]}" config 2>/dev/null \
    | sed -nE "s/^[[:space:]]+(- )?$1: *[\"']?([^\"']*)[\"']?\$/\\2/p" | head -n 1 || true
}
if ! docker compose -p "$PROJECT" "${COMPOSE_FILES[@]}" config --quiet >/dev/null 2>&1; then
  if [ "$DRY_RUN" -eq 1 ]; then
    warn "Docker Compose cannot read its configuration; is ${ENV_FILE} complete?"
  else
    err "Docker Compose cannot read its configuration; is ${ENV_FILE} complete? Run 'docker compose config --quiet' to see why. Nothing was changed."
  fi
fi
SKIP_DB_PUSH="$(config_value CY_SKIP_DB_PUSH)"
DB_URL="$(config_value DATABASE_URL)"
PORT="$(config_value published)"
PORT="${PORT:-5008}"
BIND="$(config_value host_ip)"
case "$BIND" in
  "" | 0.0.0.0 | ::) BIND=127.0.0.1 ;;
  *:*) BIND="[${BIND}]" ;;
esac
HEALTH_URL="http://${BIND}:${PORT}/health"

RUNNING_CID="$(docker compose -p "$PROJECT" "${COMPOSE_FILES[@]}" ps -a -q app 2>/dev/null | head -n 1 || true)"
RUNNING_VER=""
if [ -n "$RUNNING_CID" ]; then
  RUNNING_VER="$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "$RUNNING_CID" 2>/dev/null || true)"
fi
# Without a container, for example after `docker compose down`, the file written
# at the end of the last deploy says which version used the database.
if [ -z "$RUNNING_CID" ]; then
  RUNNING_VER="$FROM_VER"
  if [ -z "$RUNNING_VER" ] && [ -f "$LAST_VERSION_FILE" ]; then
    RUNNING_VER="$(head -n 1 "$LAST_VERSION_FILE")"
  fi
  if [ -z "$RUNNING_VER" ] && docker volume inspect "$DATA_VOL" >/dev/null 2>&1; then
    err "There is a database (volume ${DATA_VOL}) but no container, so the version that last used it is unknown. Add --from <X.Y.Z>. Nothing was changed."
  fi
fi
minor_line() { printf '%s' "$1" | grep -oE '^[0-9]+\.[0-9]+' || true; }
FROM_LINE="$(minor_line "$RUNNING_VER")"
TO_LINE="$(minor_line "$TAG")"
if [ -n "$FROM_LINE" ] && [ -n "$TO_LINE" ] && [ "$FROM_LINE" != "$TO_LINE" ]; then
  if [ "$(printf '%s\n%s\n' "$FROM_LINE" "$TO_LINE" | sort -V | head -n 1)" = "$TO_LINE" ]; then
    if [ "$SKIP_DB_PUSH" != "1" ]; then
      err "Rollback from ${RUNNING_VER} to ${TAG}: set CY_SKIP_DB_PUSH=1 in ${ENV_FILE} first, or ${TAG} will not start on the newer database. Nothing was changed. See DEPLOYMENT.md."
    fi
    warn "Rollback from ${RUNNING_VER} to ${TAG} with CY_SKIP_DB_PUSH=1. Remove the flag from ${ENV_FILE} when you roll forward again."
  elif [ "$SKIP_DB_PUSH" = "1" ]; then
    err "Upgrade from ${RUNNING_VER} to ${TAG}: remove CY_SKIP_DB_PUSH=1 from ${ENV_FILE} first, or the new version runs without its database changes. Nothing was changed."
  fi
fi

# 1. Pull image and inspect digest / arch / version label
run docker pull "$IMAGE" || err "Could not pull ${IMAGE}. Nothing was changed. Details: ${LOG}"
VER_LABEL=""

if docker image inspect "$IMAGE" >/dev/null 2>&1; then
  DIGEST="$(docker image inspect -f '{{index .RepoDigests 0}}' "$IMAGE" 2>/dev/null || echo "local")"
  ARCH="$(docker image inspect -f '{{.Architecture}}' "$IMAGE")"
  VER_LABEL="$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "$IMAGE")"
  REV_LABEL="$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$IMAGE")"
  log "Image metadata: digest=${DIGEST} arch=${ARCH} version=${VER_LABEL} revision=${REV_LABEL}"
  # The attestation proves who built the image, not which version it is.
  if [ "$DRY_RUN" -eq 0 ] && [ "$VER_LABEL" != "$TAG" ]; then
    err "The image behind ${IMAGE} says it is version '${VER_LABEL:-unknown}', not ${TAG}; refusing to deploy."
  fi
else
  warn "Image ${IMAGE} not present locally yet (expected in --dry-run before pull)."
fi

# 1b. Verify the GitHub artifact attestation of the digest that will run (CY-42).
#     A real deploy checks the image it just pulled: Compose runs that local
#     image (no pull_policy), so the verified digest is the one that starts.
#     A dry run checks what the registry tag points at now, which is what a
#     real deploy would pull. Read-only either way, so it runs in --dry-run too.
if [ "$DRY_RUN" -eq 0 ]; then
  INDEX_DIGEST="$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$IMAGE" 2>/dev/null \
    | grep -m1 -E "^(docker\.io/)?${IMAGE_REPO}@sha256:" | cut -d@ -f2 || true)"
else
  INDEX_DIGEST="$(docker buildx imagetools inspect "$IMAGE" --format '{{.Manifest.Digest}}' 2>/dev/null || true)"
fi

verify_attestation() {
  if [ -z "$INDEX_DIGEST" ]; then
    echo "Could not determine the image index digest of ${IMAGE}" >>"$LOG"
    return 1
  fi
  if ! command -v gh >/dev/null 2>&1; then
    echo "gh CLI not found; it is needed for gh attestation verify" >>"$LOG"
    return 1
  fi
  # A release is signed for its tag, the weekly rebuild and a manual republish
  # for main. The workflow on any other branch or tag may have been changed.
  local ref
  for ref in "refs/tags/v${TAG}" refs/heads/main; do
    if gh attestation verify "oci://index.docker.io/${IMAGE_REPO}@${INDEX_DIGEST}" \
      --repo "$SOURCE_REPO" \
      --signer-workflow "$SIGNER_WORKFLOW" \
      --source-ref "$ref" \
      --deny-self-hosted-runners >>"$LOG" 2>&1; then
      return 0
    fi
  done
  return 1
}

# True for releases that carry an attestation (6.2.4 and later).
has_attestation() { [ "$(printf '%s\n%s\n' 6.2.4 "$TAG" | sort -V | head -n 1)" = 6.2.4 ]; }

if [ "$ALLOW_UNATTESTED" -eq 1 ] && has_attestation; then
  err "--allow-unattested is only for releases before 6.2.4; ${TAG} must have an attestation. If GitHub's attestation service is down, use --attestation-outage. Nothing was changed."
fi
if [ "$ALLOW_UNATTESTED" -eq 0 ] && [ "$ATTESTATION_OUTAGE" -eq 0 ] && ! gh auth token >/dev/null 2>&1; then
  err "The gh command is missing or not signed in; it is needed to verify the image. Put a token that can only read public repositories into GH_TOKEN. Nothing was changed."
fi

log "Verifying the GitHub artifact attestation of ${IMAGE} (${INDEX_DIGEST:-digest unknown})..."
if verify_attestation; then
  ok "Attestation verified: ${INDEX_DIGEST} was built and signed by ${SIGNER_WORKFLOW}"
elif [ "$ALLOW_UNATTESTED" -eq 1 ]; then
  warn "Attestation NOT verified for ${IMAGE}; continuing only because --allow-unattested was given."
elif [ "$ATTESTATION_OUTAGE" -eq 1 ]; then
  warn "Attestation NOT verified for ${IMAGE}; continuing only because --attestation-outage was given. Verify it later: ${INDEX_DIGEST:-digest unknown}"
else
  err "Attestation NOT verified for ${IMAGE} (${INDEX_DIGEST:-digest unknown}); refusing to deploy. Details: ${LOG}. Releases before 6.2.4 have no attestation; deploy those with --allow-unattested."
fi

# From here on the image is named by the digest that was checked: a tag can be
# moved in between.
IMAGE_REF="$IMAGE"
if [ -n "$INDEX_DIGEST" ]; then
  IMAGE_REF="${IMAGE_REPO}@${INDEX_DIGEST}"
fi

# 2. Back up the cy-data SQLite database volume if it exists
# Backups hold password hashes: owner-only directory and files.
run mkdir -p "$BACKUP_DIR"
run chmod 700 "$BACKUP_DIR"

if docker volume inspect "$DATA_VOL" >/dev/null 2>&1; then
  BACKUP_FILE="${BACKUP_DIR}/app.db.bak-${TS}"
  DB_PATH="${DB_URL#file:}"
  DB_PATH="${DB_PATH%%\?*}"
  DB_PATH="${DB_PATH:-/data/app.db}"
  case "$DB_PATH" in
    /data/*) ;;
    *) err "The database is at ${DB_PATH}, outside the volume ${DATA_VOL} that this script backs up. Nothing was changed." ;;
  esac
  log "Backing up SQLite database from volume ${DATA_VOL} to ${BACKUP_FILE}..."
  # SQLite makes the copy, not cp: the app keeps writing during the backup. The
  # old container still runs at this point, so a failure here changes nothing.
  # The container writes the copy to its own disk and sends it here, so that the
  # file belongs to the user of this script, whatever the user's number is.
  if [ "$DRY_RUN" -eq 1 ]; then
    run docker run --rm -i --network none -v "${DATA_VOL}:/data:ro" "$IMAGE_REF" "(SQLite copy of ${DB_PATH})"
  elif ! (umask 077 && docker run --rm -i --network none \
    -v "${DATA_VOL}:/data:ro" \
    --entrypoint node \
    "$IMAGE_REF" --no-warnings --input-type=module - "$DB_PATH" "/tmp/cy-backup-${TS}.db" --stdout \
    <scripts/sqlite-backup.mjs >"$BACKUP_FILE" 2>>"$LOG") \
    || ! grep -qF "sha256 $(sha256sum "$BACKUP_FILE" | cut -d' ' -f1)" "$LOG"; then
    rm -f "$BACKUP_FILE"
    err "The database backup failed; ${PROJECT} was not changed. Details: ${LOG}"
  fi
else
  warn "Volume ${DATA_VOL} does not exist yet; skipping volume DB backup."
fi

# 3. Bring up the Compose stack with the checked image
export CY_TAG="$TAG"
export CY_IMAGE="$IMAGE_REF"

# What to do when the new version does not start.
way_back() {
  if [ -z "$RUNNING_VER" ]; then return 0; fi
  local flag=""
  if [ "$FROM_LINE" != "$TO_LINE" ]; then flag="set CY_SKIP_DB_PUSH=1 in ${ENV_FILE}, then run: "; fi
  echo " To go back: ${flag}scripts/docker-deploy.sh ${RUNNING_VER}.${BACKUP_FILE:+ The database from before the deploy is in ${BACKUP_FILE}.}"
}
run docker compose -p "$PROJECT" "${COMPOSE_FILES[@]}" up -d --no-build --remove-orphans

# 4. Wait for healthy and verify /health
if [ "$DRY_RUN" -eq 0 ]; then
  APP_CID="$(docker compose -p "$PROJECT" "${COMPOSE_FILES[@]}" ps -q app)"
  [ -n "$APP_CID" ] || err "Could not determine app container ID for project ${PROJECT}"

  log "Waiting for container ${APP_CID} to report healthy..."
  for i in $(seq 1 30); do
    status="$(docker inspect -f '{{.State.Health.Status}}' "$APP_CID" 2>/dev/null || echo starting)"
    if [ "$status" = "healthy" ]; then
      ok "Container ${APP_CID} is healthy"
      break
    fi
    if [ "$i" -eq 30 ]; then
      err "Container ${APP_CID} failed to become healthy within 60s (status=${status}).$(way_back)"
    fi
    sleep 2
  done

  STARTED="$(docker inspect -f '{{.Image}}' "$APP_CID")"
  CHECKED="$(docker image inspect -f '{{.Id}}' "$IMAGE_REF")"
  if [ "$STARTED" != "$CHECKED" ]; then
    err "The running container uses image ${STARTED}, not the checked one (${CHECKED}).$(way_back)"
  fi
  mkdir -p "$(dirname "$LAST_VERSION_FILE")"
  printf '%s\n' "$TAG" >"$LAST_VERSION_FILE"

  HEALTH_JSON="$(curl -fsS --max-time 10 "$HEALTH_URL" 2>>"$LOG")" \
    || err "The container is healthy, but ${HEALTH_URL} does not answer on this host; check CY_BIND and CY_PORT.$(way_back)"
  ok "Health check passed on ${HEALTH_URL} -> ${HEALTH_JSON}"

  # A later `docker compose up` without this script takes the version from .env.
  SAVED_TAG="$(unset CY_TAG CY_IMAGE; config_value image)"
  if [ "$SAVED_TAG" != "$IMAGE_REF" ]; then
    if [ "$SAVED_TAG" != "$IMAGE" ]; then
      warn "A plain 'docker compose up' would start ${SAVED_TAG:-another image}. Set CY_TAG=${TAG} in ${ENV_FILE}."
    fi
    log "To start only the checked image, whatever happens to the tag, put this line into ${ENV_FILE}: CY_IMAGE=${IMAGE_REF}"
  fi
else
  ok "Dry-run complete. No containers or volumes were modified."
fi
