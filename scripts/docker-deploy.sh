#!/usr/bin/env bash
# Author: 0xWulf <dev@0xwulf.dev>
# Description: Pull and deploy a tagged 0xwulf/containeryard Docker image,
#              backing up the SQLite database in cy-data beforehand (no good
#              backup, no deploy). The pulled digest must pass
#              `gh attestation verify` (signed by this repository's release
#              workflow) before anything is changed.
#              Usage: scripts/docker-deploy.sh <X.Y.Z> [--dry-run] [--allow-unattested]
#              --allow-unattested: only for releases before 6.2.4, which have
#              no GitHub artifact attestation (e.g. a rollback to 6.2.3).
# Created: 2026-11-09
# Modified: 2026-12-20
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
USAGE="Usage: $0 <X.Y.Z> [--dry-run] [--allow-unattested]"

for arg in "$@"; do
  case "$arg" in
    --dry-run)
      DRY_RUN=1
      ;;
    --allow-unattested)
      ALLOW_UNATTESTED=1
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

mkdir -p "$HOME/logs"
TS="$(date +%Y%m%d-%H%M%S)"
LOG="$HOME/logs/containeryard-docker-deploy-${TS}.log"
touch "$LOG"

log() {
  local msg="[$(date '+%Y-%m-%d %H:%M:%S')] $*"
  echo -e "${C_INFO}${msg}${C_RESET}"
  echo "$msg" >>"$LOG"
}

ok() {
  local msg="[$(date '+%Y-%m-%d %H:%M:%S')] OK: $*"
  echo -e "${C_OK}${msg}${C_RESET}"
  echo "$msg" >>"$LOG"
}

warn() {
  local msg="[$(date '+%Y-%m-%d %H:%M:%S')] WARN: $*"
  echo -e "${C_WARN}${msg}${C_RESET}"
  echo "$msg" >>"$LOG"
}

err() {
  local msg="[$(date '+%Y-%m-%d %H:%M:%S')] ERROR: $*"
  echo -e "${C_ERR}${msg}${C_RESET}" >&2
  echo "$msg" >>"$LOG"
  exit 1
}

run() {
  if [ "$DRY_RUN" -eq 1 ]; then
    echo -e "${C_WARN}[dry-run] $*${C_RESET}"
    echo "[dry-run] $*" >>"$LOG"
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
PORT="${CY_PORT:-5008}"
COMPOSE_FILES=(-f docker-compose.yml)
if [ -f deploy/hostlogs/docker-compose.hostlogs.yml ] && [ "${CY_USE_HOSTLOGS_OVERRIDE:-1}" = "1" ]; then
  COMPOSE_FILES+=(-f deploy/hostlogs/docker-compose.hostlogs.yml)
fi

FIREBASE_SA_PATH="${FIREBASE_SA_HOST_PATH:-}"
if [ -z "$FIREBASE_SA_PATH" ] && [ -f .env ]; then
  FIREBASE_SA_PATH="$(grep -E '^FIREBASE_SA_HOST_PATH=' .env | tail -n 1 | cut -d= -f2- | tr -d '\r' || true)"
fi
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
SKIP_DB_PUSH="$(grep -E '^CY_SKIP_DB_PUSH=' "$ENV_FILE" 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d "\r\"' " || true)"
RUNNING_CID="$(docker compose -p "$PROJECT" "${COMPOSE_FILES[@]}" ps -a -q app 2>/dev/null | head -n 1 || true)"
RUNNING_VER=""
if [ -n "$RUNNING_CID" ]; then
  RUNNING_VER="$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "$RUNNING_CID" 2>/dev/null || true)"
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
run docker pull "$IMAGE"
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
  gh attestation verify "oci://index.docker.io/${IMAGE_REPO}@${INDEX_DIGEST}" \
    --repo "$SOURCE_REPO" \
    --signer-workflow "$SIGNER_WORKFLOW" \
    --deny-self-hosted-runners >>"$LOG" 2>&1
}

log "Verifying the GitHub artifact attestation of ${IMAGE} (${INDEX_DIGEST:-digest unknown})..."
if verify_attestation; then
  ok "Attestation verified: ${INDEX_DIGEST} was built and signed by ${SIGNER_WORKFLOW}"
elif [ "$ALLOW_UNATTESTED" -eq 1 ]; then
  warn "Attestation NOT verified for ${IMAGE}; continuing only because --allow-unattested was given."
else
  err "Attestation NOT verified for ${IMAGE} (${INDEX_DIGEST:-digest unknown}); refusing to deploy. Details: ${LOG}. Releases before 6.2.4 have no attestation; deploy those with --allow-unattested."
fi

# 2. Back up the cy-data SQLite database volume if it exists
DATA_VOL="${PROJECT}_cy-data"
BACKUP_DIR="$HOME/backups/containeryard"
# Backups hold password hashes: owner-only directory and files.
run mkdir -p "$BACKUP_DIR"
run chmod 700 "$BACKUP_DIR"

if docker volume inspect "$DATA_VOL" >/dev/null 2>&1; then
  BACKUP_FILE="${BACKUP_DIR}/app.db.bak-${TS}"
  log "Backing up SQLite database from volume ${DATA_VOL} to ${BACKUP_FILE}..."
  # SQLite makes the copy, not cp: the app keeps writing during the backup. The
  # old container still runs at this point, so a failure here changes nothing.
  if ! run docker run --rm -i --network none \
    -v "${DATA_VOL}:/data:ro" \
    -v "${BACKUP_DIR}:/backup" \
    --entrypoint node \
    "$IMAGE" --no-warnings --input-type=module - /data/app.db "/backup/app.db.bak-${TS}" <scripts/sqlite-backup.mjs; then
    err "The database backup failed; ${PROJECT} was not changed. Details: ${LOG}"
  fi
else
  warn "Volume ${DATA_VOL} does not exist yet; skipping volume DB backup."
fi

# 3. Bring up the Compose stack with the requested tag
export CY_TAG="$TAG"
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
      err "Container ${APP_CID} failed to become healthy within 60s (status=${status})"
    fi
    sleep 2
  done

  HEALTH_JSON="$(curl -fsS "http://127.0.0.1:${PORT}/health")"
  ok "Health check passed on http://127.0.0.1:${PORT}/health -> ${HEALTH_JSON}"
else
  ok "Dry-run complete. No containers or volumes were modified."
fi
