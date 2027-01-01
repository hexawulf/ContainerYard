#!/usr/bin/env bash
# Author: 0xWulf <dev@0xwulf.dev>
# Description: Points the tags :X.Y and :latest at a pushed and attested image.
#              A tag moves only forward: it is compared with the version that
#              the registry has under it at this moment, so an old release run
#              that is started again cannot take :latest back.
#              Usage: scripts/move-tags.sh <repository> <X.Y.Z> <digest> <move latest: true|false>
# Created: 2026-12-24
# Modified: 2027-01-01
set -euo pipefail

REPO="$1"
VERSION="$2"
DIGEST="$3"
LATEST="$4"

if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "${VERSION} is a pre-release: no other tag moves"
  exit 0
fi

# The version behind a tag, or nothing when the tag does not exist yet.
version_at() {
  local out
  if out="$(docker buildx imagetools inspect "${REPO}:$1" --format '{{json .Image}}' 2>&1)"; then
    jq -er '."linux/amd64".config.Labels["org.opencontainers.image.version"]' <<<"$out"
  elif ! grep -qF "${REPO}:$1: not found" <<<"$out"; then
    echo "::error::cannot read ${REPO}:$1: ${out}" >&2
    return 1
  fi
}

move() {
  local tag="$1" now
  now="$(version_at "$tag")"
  if [ -n "$now" ] && [ "$(printf '%s\n%s\n' "$now" "$VERSION" | sort -V | tail -n 1)" != "$VERSION" ]; then
    echo ":${tag} stays on ${now}, which is newer than ${VERSION}"
    return 0
  fi
  docker buildx imagetools create -t "${REPO}:${tag}" "${REPO}@${DIGEST}"
  echo ":${tag} moved from ${now:-nothing} to ${VERSION} (${DIGEST})"
}

move "${VERSION%.*}"
if [ "$LATEST" = true ]; then
  move latest
fi
