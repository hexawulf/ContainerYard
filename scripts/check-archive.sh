#!/usr/bin/env bash
# Author: 0xWulf <dev@0xwulf.dev>
# Description: Checks that an OCI archive holds one image index and that this is
#              the one with the given digest. The release passes the archive from
#              job to job, and the digest by another way.
#              Usage: scripts/check-archive.sh <archive.tar> <sha256:...>
# Created: 2027-01-01
# Modified: 2027-01-01
set -euo pipefail

ARCHIVE="$1"
DIGEST="$2"
[[ "$DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "::error::not a digest: ${DIGEST}"; exit 1; }

named="$(tar -xOf "$ARCHIVE" index.json | jq -r '[.manifests[].digest] | unique | join(" ")')"
content="sha256:$(tar -xOf "$ARCHIVE" "blobs/sha256/${DIGEST#sha256:}" | sha256sum | cut -d' ' -f1)"
if [ "$named" != "$DIGEST" ] || [ "$content" != "$DIGEST" ]; then
  echo "::error::the archive holds ${named} (content ${content}), expected ${DIGEST}"
  exit 1
fi
echo "the archive holds ${DIGEST}"
