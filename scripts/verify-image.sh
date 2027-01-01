#!/usr/bin/env bash
# Author: 0xWulf <dev@0xwulf.dev>
# Description: Checks what is in a built ContainerYard image and how it refuses a
#              bad configuration. Needs Docker; starts short-lived containers only.
#              Usage: scripts/verify-image.sh <image>
# Created: 2027-01-01
set -euo pipefail

IMAGE="${1:?Usage: $0 <image>}"
fail() { echo "❌ $*" >&2; exit 1; }

[ "$(docker image inspect -f '{{.Config.User}}' "$IMAGE")" = 1000:1000 ] || fail "the image does not run as uid 1000"

cid="$(docker create "$IMAGE")"
trap 'docker rm "$cid" >/dev/null' EXIT
files="$(docker export "$cid" | tar -tv)"
names="$(awk '{print $6}' <<<"$files")"

for tool in sh bash dash busybox perl dpkg apt apt-get npm npx yarn corepack curl wget; do
  if grep -qE "(^|/)s?bin/${tool}\$" <<<"$names"; then fail "the image has ${tool}"; fi
done
if grep -E '^(app|data)/' <<<"$names" | grep -v '^app/node_modules/' \
  | grep -E '(^|/)\.env|\.map$|\.test\.[cm]?[jt]s$|(^|/)tests?/|\.(pem|key|db|sqlite)$'; then
  fail "the files above do not belong in the image"
fi
grep -qE '^drwxr-xr-x 1000/1000 .* data/$' <<<"$files" || fail "/data does not belong to uid 1000"
grep -q '^usr/bin/tini$' <<<"$names" || fail "tini is missing"

# `--entrypoint node` is how docker-deploy.sh makes its database backup.
docker run --rm --entrypoint node "$IMAGE" -e 'process.exit(process.getuid() === 1000 ? 0 : 1)' || fail "node does not run as uid 1000"

# A real start must stop at the example values, before it touches the database.
set +e
out="$(docker run --rm --read-only --network none -e "SESSION_SECRET=$(printf 'x%.0s' {1..40})" -e DATABASE_URL=file:/data/app.db \
  -e REDIS_URL=redis://redis:6379 -e ALLOWED_ORIGINS=https://example.com -e ADMIN_EMAIL=a@example.com \
  -e ADMIN_PASSWORD=change-me-please "$IMAGE" 2>&1)"
status=$?
set -e
if [ "$status" -ne 1 ] || ! grep -q 'ADMIN_PASSWORD is still set to the .env.example placeholder' <<<"$out"; then
  fail "the image starts with the example password (status ${status}): ${out}"
fi

echo "✅ Image verified: $(grep -c . <<<"$names") files, no shell, no package manager"
