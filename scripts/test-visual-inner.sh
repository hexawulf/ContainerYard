#!/usr/bin/env bash
# Runs INSIDE the pinned Playwright image (started by test-visual.sh).
# Serves the fixed client build and runs the visual spec against it.
# Usage: test-visual-inner.sh [extra playwright args...]
set -euo pipefail

cd "$(dirname "$0")/.."

node scripts/visual-server.mjs 4173 &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT

# Wait until the server answers (fixed clock in the spec does not affect
# this shell).
for _ in $(seq 1 50); do
  if node -e 'fetch("http://127.0.0.1:4173/").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))'; then
    break
  fi
  sleep 0.2
done

npx playwright test -c playwright.visual.config.ts "$@"
