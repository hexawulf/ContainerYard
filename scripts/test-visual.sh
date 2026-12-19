#!/usr/bin/env bash
# B8 visual reference tests: build the client with a fixed clock, then run
# e2e/visual.spec.ts INSIDE the pinned official Playwright image whose version
# matches @playwright/test in node_modules exactly. Reference images are only
# reproducible inside that image (same browser build, same fonts, same
# rendering stack), which is why this script refuses to run anywhere else.
#
# Usage:
#   npm run test:visual                        # compare against e2e/visual-references/
#   npm run test:visual -- --update-snapshots  # regenerate the reference images
#   bash scripts/test-visual.sh <extra playwright args...>
#
# The image is pinned by digest. If @playwright/test is bumped, look up the
# digest of the matching image and update IMAGE below; never change the
# Playwright version to make it fit an image that is already pulled.
set -euo pipefail

cd "$(dirname "$0")/.."

IMAGE="mcr.microsoft.com/playwright:v1.66.1@sha256:07fc423d482c7c7f6d901f2f0ed3b1c8d091210f10d413a4ea03d8d3a24ec8d7"
IMAGE_TAG="v1.66.1"

PW_VERSION="$(node -p "require('./node_modules/@playwright/test/package.json').version")"
if [ "$PW_VERSION" != "${IMAGE_TAG#v}" ]; then
  echo "❌ @playwright/test in node_modules is $PW_VERSION, but the pinned image is $IMAGE_TAG."
  echo "   Look up the digest of the matching official image and update IMAGE in this script."
  echo "   Do not change the Playwright version to make it fit."
  exit 1
fi

# Fixed build date so the embedded __BUILD_DATE__ is identical on every run
# (2026-01-15T12:00:00Z, the same instant the spec's fixed clock uses).
export SOURCE_DATE_EPOCH=1768478400
# Fixed version for the same reason: the footer shows it, and a release must not
# change the reference images. e2e/header-actions.spec.ts checks the real one.
export VISUAL_TEST_VERSION=6.2.5

echo "==> Building client with SOURCE_DATE_EPOCH=$SOURCE_DATE_EPOCH"
npm run build:client

echo "==> Running visual tests inside $IMAGE"
docker run --rm --ipc=host \
  --user "$(id -u):$(id -g)" \
  -e HOME=/tmp \
  -e TZ=UTC \
  -e CI="${CI:-}" \
  -v "$PWD":/work \
  -w /work \
  "$IMAGE" \
  bash scripts/test-visual-inner.sh "$@"
