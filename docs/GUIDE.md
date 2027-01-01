# User Guide

What the parts of the app do. To install it, see the [deployment guide](../DEPLOYMENT.md). You can try everything here in
the [live demo](https://containeryard.org/demo) first.

## The parts of the app

- **Container events, live.** One shared Docker events connection per host records lifecycle events (start, stop, die, restart, pause, health status, OOM, destroy) whether or not a browser is open; remote hosts send start, stop and OOM through cAdvisor; the dashboard shows them under Recent events and as marks on the performance timeline, puts a finished Compose recreate in one row that opens, and the list refetches on events (bursts coalesced) instead of only polling.
- **A real Alerts page.** `/alerts` manages notification channels (SSRF-hardened webhooks, native ntfy) and rules of six types (state, unhealthy, restarts, CPU, memory, log text) with firing history and acknowledge; rules fire once, resolve once, and a rule switch turns them on and off.
- **One log viewer everywhere.** The container log drawer and Host Logs share a single virtualized viewer: ANSI colours, severity filter, JSON line expansion, reconnecting live tail with a visible state, bookmarks and saved searches.
- **A System page.** `/system` shows disk usage (images, containers, volumes, build cache), a guarded dangling-image clean-up with preview, and the audit log as a readable activity feed.
- **The 7.0 look and accessibility gates.** Outline status pills, one-row toolbar, calm cards, a quiet "N of M shown" list hint, WCAG 2.2 AA axe scans and keyboard walks in CI, and pixel-exact visual reference tests that run inside a pinned Playwright image.

## Keyboard shortcuts

- `Cmd/Ctrl + K` — Focus container name search
- `Cmd/Ctrl + F` — Focus grep filter inside Logs Drawer
- `Cmd/Ctrl + L` — Clear live logs (when streaming) or grep filter inside Logs Drawer
- `Esc` — Close dialogs / clear search
