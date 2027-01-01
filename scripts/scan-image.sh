#!/usr/bin/env bash
# Author: 0xWulf <dev@0xwulf.dev>
# Description: Scans the image archives <folder>/amd64.tar and arm64.tar with
#              Trivy and decides whether the release may go on. Trivy reads the
#              archives, so it gets neither the Docker socket nor a secret.
#              In <folder>/report: trivy.sarif (findings that have a fix, for the
#              Security tab) and trivy-full-<arch>.json (everything).
#              The summary goes to $GITHUB_STEP_SUMMARY, or to the terminal.
#              .trivyignore in the current folder is honoured; each entry needs a
#              reason and an expiry date (workflow-contract.test.ts checks this).
#              Usage: TRIVY_IMAGE=... scripts/scan-image.sh <folder> <name> <block|report>
#              block: a fixable CRITICAL or HIGH ends with an error
# Created: 2027-01-01
# Modified: 2027-01-01
set -euo pipefail

DIR="$(cd "$1" && pwd)"
NAME="$2"
MODE="$3"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then exec 3>>"$GITHUB_STEP_SUMMARY"; else exec 3>&1; fi
[ "$MODE" = block ] || [ "$MODE" = report ] || { echo "the last argument is block or report" >&2; exit 2; }

OUT="${DIR}/report"
CACHE="${TRIVY_CACHE:-${DIR}/cache}"
mkdir -p "$OUT" "$CACHE"

trivy() {
  docker run --rm --user "$(id -u):$(id -g)" \
    -v "$PWD:/src:ro" -w /src -v "$DIR:/scan" -v "$CACHE:/cache" -e TRIVY_CACHE_DIR=/cache \
    "$TRIVY_IMAGE" image --quiet --scanners vuln "$@"
}

count() { jq --arg s "$2" '[.Results[]?.Vulnerabilities[]? | select(.Severity == $s)] | length' "$1"; }

blocking=0
for arch in amd64 arm64; do
  full="${OUT}/trivy-full-${arch}.json"
  fixable="${DIR}/fixable-${arch}.json"
  trivy --input "/scan/${arch}.tar" --format json --output "/scan/report/trivy-full-${arch}.json"
  trivy --input "/scan/${arch}.tar" --ignore-unfixed --format json --output "/scan/fixable-${arch}.json"
  # No result at all means that the scan failed to recognise the image.
  jq -e '.Results | length > 0' "$full" >/dev/null
  critical="$(count "$fixable" CRITICAL)"
  high="$(count "$fixable" HIGH)"
  blocking=$((blocking + critical + high))
  {
    echo "### Trivy: ${NAME} (linux/${arch})"
    echo
    echo "| | Critical | High | Medium | Low | Unknown |"
    echo "|---|---|---|---|---|---|"
    for file in "$fixable" "$full"; do
      if [ "$file" = "$full" ]; then row="All, also without a fix"; else row="With a fix"; fi
      for s in CRITICAL HIGH MEDIUM LOW UNKNOWN; do row="${row} | $(count "$file" "$s")"; done
      echo "| ${row} |"
    done
    echo
    if [ "$((critical + high))" -gt 0 ]; then
      echo "| Severity | Package | Installed | Fixed in | ID |"
      echo "|---|---|---|---|---|"
      jq -r '.Results[]?.Vulnerabilities[]? | select(.Severity == "CRITICAL" or .Severity == "HIGH")
        | "| \(.Severity) | \(.PkgName) | \(.InstalledVersion) | \(.FixedVersion) | \(.VulnerabilityID) |"' "$fixable" | sort -u
      echo
    fi
  } >&3
done
echo "The Security tab lists the amd64 findings that have a fix. The artifacts of this run hold the full lists." >&3
trivy --input /scan/amd64.tar --ignore-unfixed --format sarif --output /scan/report/trivy.sarif

if [ "$blocking" -eq 0 ]; then
  echo "no fixable CRITICAL or HIGH findings"
elif [ "$MODE" = report ]; then
  echo "::warning::${blocking} fixable CRITICAL or HIGH findings; the weekly refresh goes on, see the job summary"
else
  echo "::error::${blocking} fixable CRITICAL or HIGH findings; stopped before Docker Hub. Fix them, or add an entry with a reason and an expiry date to .trivyignore"
  exit 1
fi
