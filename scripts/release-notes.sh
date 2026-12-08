#!/usr/bin/env bash
# Author:      0xWulf
# Description: Print the CHANGELOG.md section of one version, for the GitHub
#              release notes. Exits 1 if the section is missing or empty, so
#              the release workflow can refuse a tag before anything is pushed.
# Modified:    2026-12-08
# Usage:       scripts/release-notes.sh 6.2.3 [CHANGELOG.md]
set -euo pipefail

version="${1:?usage: release-notes.sh <version> [changelog]}"
changelog="${2:-CHANGELOG.md}"

# The heading is "## [X.Y.Z] - YYYY-MM-DD"; the closing bracket keeps 6.2.2
# from matching 6.2.20. The section ends at the next "## [" heading.
notes=$(awk -v ver="$version" '
  index($0, "## [" ver "]") == 1 { in_section = 1; next }
  in_section && /^## \[/ { exit }
  in_section { print }
' "$changelog")

if [ -z "$(printf '%s' "$notes" | tr -d '[:space:]')" ]; then
  echo "error: $changelog has no non-empty section for $version" >&2
  exit 1
fi

# Drop the blank line under the heading.
printf '%s\n' "$notes" | sed '/./,$!d'
