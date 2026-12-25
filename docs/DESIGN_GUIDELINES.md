# ContainerYard Design Guidelines

## Design Approach

**Selected System**: Modern Developer Tool Aesthetic (inspired by Linear, Vercel, GitHub Light & Dark)

**Justification**: ContainerYard is a utility-focused developer tool where efficiency, log readability, and debugging speed are paramount. The design prioritizes information density, performance, and professional polish over decorative elements. **Light mode is the default interface**, with **Dark mode as a first-class toggle** persisted per browser (`containeryard-theme`) and applied before first paint with zero theme flash.

**Core Principles**:
- Log-first hierarchy: Everything serves the live tail experience
- Instant visual feedback: State changes must be immediately apparent
- Scannable density: Maximum information without cognitive overload
- Dual-theme parity: WCAG AA contrast (≥ 4.5:1 body text, ≥ 3:1 UI) in both light and dark modes
- Log-native feel: Monospace log viewers preserve semantic severity contrast in both light and dark themes

---

## Core Design Elements

### A. Color Palette & Token Tables

#### Light Mode (`:root`, Default)

| Token | HSL Value | Purpose / Contrast Notes |
| --- | --- | --- |
| `--background` | `210 33% 99%` | Near-white page canvas (`#fafbfd`) |
| `--foreground` | `222 47% 11%` | Primary body text (~17.4:1 vs background) |
| `--card` | `0 0% 100%` | Elevated pure-white cards & panels |
| `--card-foreground` | `222 47% 11%` | Card primary text |
| `--card-border` | `214 32% 89%` | Crisp 1px card border |
| `--border` | `214 28% 86%` | Standard structural divider |
| `--input` | `214 26% 55%` | Form control border — darkened in 7.0 to reach the 3:1 UI contrast bar (WCAG 1.4.11) on background (3.55:1) and card (3.63:1); was `214 26% 82%` (1.53:1) |
| `--primary` | `175 77% 26%` | Canonical 0xWulf deep teal (`#0F766E`, ~5.47:1 with white & on white) |
| `--primary-foreground` | `0 0% 100%` | Button / badge text on primary |
| `--ring` / `--chart-1` | `173 84% 32%` | Canonical light active teal (`#0D9488`, `teal-600`) |
| `--secondary` | `214 32% 93%` | Subtle secondary surface |
| `--secondary-foreground` | `222 47% 11%` | Text on secondary |
| `--muted` | `210 28% 95%` | Muted panels & table headers |
| `--muted-foreground` | `215 22% 36%` | Secondary text (~7.1:1 on card, ~6.2:1 on muted) |
| `--accent` | `214 32% 94%` | Hover / active highlight |
| `--destructive` | `0 78% 48%` | Danger / error actions (~5.6:1 with white text) |
| `--status-running` | `142 72% 29%` | Running / healthy state (~5.1:1 on white) |
| `--status-warning` | `32 95% 34%` | Restarting / warning state (~5.3:1 on white) |
| `--status-danger` | `0 78% 46%` | Unhealthy / error state (~5.9:1 on white) |
| `--status-info` | `199 89% 34%` | Paused / informational state (~5.3:1 on white) |
| `--log-error` | `0 78% 44%` | `ERROR` log severity (~6.3:1 on white) |
| `--log-warn` | `32 95% 33%` | `WARN` log severity (~5.5:1 on white) |
| `--log-info` | `201 90% 34%` | `INFO` log severity (~5.4:1 on white) |
| `--log-debug` | `268 70% 46%` | `DEBUG` log severity (~6.0:1 on white) |
| `--log-fatal` | `346 84% 40%` | `FATAL` log severity (~6.6:1 on white) |

#### Dark Mode (`.dark`, First-Class Toggle)

| Token | HSL Value | Purpose / Contrast Notes |
| --- | --- | --- |
| `--background` | `222 24% 7%` | Deep charcoal canvas (`#0d1117`) |
| `--foreground` | `210 25% 96%` | High-contrast primary text (~17.5:1 vs background) |
| `--card` | `222 21% 10%` | Subtle elevated card surface (`#141923`) |
| `--card-foreground` | `210 25% 96%` | Card primary text |
| `--card-border` | `220 16% 18%` | 1px card border |
| `--border` | `220 15% 20%` | Standard structural divider |
| `--input` | `220 15% 45%` | Form control border — lightened in 7.0 to reach the 3:1 UI contrast bar on background (3.65:1) and card (3.43:1); was `220 15% 24%` (1.67:1) |
| `--primary` | `173 80% 40%` | Canonical 0xWulf primary teal (`#14B8A6`, `teal-500`, ~7.1:1 on dark card) |
| `--primary-foreground` | `180 48% 6%` | Deep teal-ink text on dark primary (~7.4:1 contrast) |
| `--chart-1` | `172 66% 50%` | Dark chart teal accent (`#2DD4BF`, `teal-400`) |
| `--secondary` | `220 16% 17%` | Subtle secondary surface |
| `--secondary-foreground` | `210 25% 96%` | Text on secondary |
| `--muted` | `220 16% 14%` | Muted panels & table headers |
| `--muted-foreground` | `215 16% 72%` | Secondary text (~8.8:1 on background, ~7.6:1 on card) |
| `--accent` | `220 16% 16%` | Hover / active highlight |
| `--destructive` | `0 72% 51%` | Danger / error actions |
| `--status-running` | `142 70% 55%` | Running / healthy state (~9.6:1 on dark) |
| `--status-warning` | `38 95% 60%` | Restarting / warning state (~9.2:1 on dark) |
| `--status-danger` | `0 86% 68%` | Unhealthy / error state (~6.2:1 on dark) |
| `--status-info` | `199 92% 62%` | Paused / informational state (~8.8:1 on dark) |
| `--log-error` | `0 86% 68%` | `ERROR` log severity (~6.2:1 on dark) |
| `--log-warn` | `38 95% 60%` | `WARN` log severity (~9.2:1 on dark) |
| `--log-info` | `199 92% 62%` | `INFO` log severity (~8.8:1 on dark) |
| `--log-debug` | `272 76% 72%` | `DEBUG` log severity (~6.8:1 on dark) |
| `--log-fatal` | `348 88% 66%` | `FATAL` log severity (~5.8:1 on dark) |

### B. Typography

**Font Stack**:
- Primary: `'Inter', system-ui, sans-serif` (UI elements, headers)
- Code/Logs: `'JetBrains Mono', 'Fira Code', Consolas, monospace` (terminal, logs, metrics)

**Scale**:
- Display: `32px/40px`, `font-weight: 600` (dashboard & page titles)
- Heading: `20px/28px`, `font-weight: 600` (section headers)
- Body: `14px/20px`, `font-weight: 400` (default)
- Small: `12px/16px`, `font-weight: 500` (labels, timestamps)
- Code: `13px/18px`, `font-weight: 400` (logs, terminal)

### C. Layout System

**Spacing Primitives**: Tailwind units of 1, 2, 3, 4, 6, 8, 12, 16, 24
- Container max-width: `1600px` (`max-w-container`) with `px-4 sm:px-6` horizontal padding
- Responsive breakpoints:
  - Mobile (`375px`–`767px`): Single column, stacked views, wrapped action bars, zero horizontal overflow
  - Tablet (`768px`–`1023px`): Multi-card grids
  - Desktop (`1024px+`): the dashboard is one grid of three equal columns with one gap (see "Dashboard grid" in section G)

### D. Theme System Implementation

- **Default**: Light mode (`<html class="light">`)
- **Toggle**: Sun/Moon icon button (`data-testid="button-theme-toggle"`) in the right side of `Navbar` on every route (Landing, Login, Dashboard, HostLogs, StyleGuide, 404)
- **Persistence**: `localStorage` key `'containeryard-theme'`. Stored `'dark'` resolves to `'dark'`; `'light'`, missing, invalid, or legacy `'system'` resolves to `'light'`
- **No-Flash Script**: Blocking `<script src="/theme-init.js">` in `client/index.html` (CSP-safe external script) sets `<html class="light|dark">`, `document.documentElement.style.colorScheme`, and `<meta name="theme-color">` before any module loads
- **Transition**: 150ms color transition applied only on user toggle (`html.theme-transition`) and disabled under `prefers-reduced-motion: reduce` and during first paint

### E. Status Pills (7.0)

Container and stack states render as **`StatusPill`** (`client/src/components/StatusPill.tsx`): an outline pill — a leading dot plus the status word in the status color directly on the surface, `rounded-full border px-2 py-0.5 text-[11px] font-medium`, border at 40% alpha of the status color. **No tint fill.**

- **Why:** the previous tinted badge (status text on a 10% tint of the same color) measured 4.43:1 (running) and 4.35:1 (warning) in the light theme — below WCAG AA 4.5:1. The outline pill measures 4.97–6.64:1 light and 5.94–10.00:1 dark. Guarded by `client/tests/unit/contrast-tokens.test.ts`, which computes every token pair from `index.css` in both themes.
- **Tones:** `running`, `warning`, `danger`, `info`, `neutral` map to the `--status-*` tokens. `containerStatus(state, health)` maps a container's Docker state and healthcheck to a tone + word (health wins when it says something: `unhealthy` → danger, `starting` → warning).
- **Labels are sentence-case** (`running`, `unhealthy`, `Healthy`), never all-caps.
- The offline/API banner keeps its warning color as text on the card surface with a warning-colored bottom border — same rule: no tint fill behind status text.

### F. Header Action Row (`Navbar`)

The top-right `Navbar` action row follows a strict left-to-right visual and tab order across all routes:

`[Open Dashboard (off /dashboard only)] · (i) About · Theme · Change password · Users (ADMIN only) · Logout (always last)`

- **Shared Icon Button Specification**: `36px × 36px` (`h-9 w-9`), `rounded-md`, `border-border/60`, `bg-background/60`, `hover:bg-accent`, `focus-visible:ring-2 focus-visible:ring-ring`, paired with an accessible `aria-label`, `title`, and Radix `Tooltip`.
- **Visibility Rules**:
  - `About` (`data-testid="button-about"`, `Info` icon) and `ThemeToggle` (`data-testid="button-theme-toggle"`, `Sun`/`Moon` icon) render on every route (authenticated or unauthenticated).
  - `Change password` (`data-testid="button-change-password"`, `KeyRound` icon) and `Logout` (`data-testid="button-logout"`, `LogOut` icon, always the last child) render only for authenticated users.
  - `Users` (`data-testid="button-users"`, `Users` icon) renders only when `user.role === "ADMIN"`.
- **Responsive Behavior (`360px`–`639px`)**: Below `sm`, the `"ContainerYard"` wordmark text is hidden and `Open Dashboard` collapses to an icon-only button (`LayoutDashboard`) with `aria-label="Open Dashboard"`, keeping all header controls reachable with zero horizontal overflow down to `360px`.
- **Footer Attribution**: Repository, documentation, issue tracker, and developer contact links live inside the `About` modal so the footer remains concise (`Logo`, copyright + version line, and internal `Style Guide` link).

### G. Screen system (7.0)

Every screen follows one pattern: a page title with a muted one-line subtitle,
calm cards (`rounded-xl border bg-card`) with a card title row, and outline
status pills (section E) instead of tinted badges. The landing hero carries no
decorative gradient. Areas, order and actions of the 6.2 screens are unchanged.

- **Dashboard grid (7.2).** From `lg`, everything stands on one grid of three
  equal columns with one gap (`gap-6`): the three summary cards; the container
  list over two columns with the inspector beside it, both equally high; the
  recent events over all three. Below `lg` it is one column in that order. All
  cards have the same inner edge (`p-4`) and the same title size. Cards are not
  movable or resizable. `e2e/dashboard-grid.spec.ts` measures the edges.
- **Container inspector (7.2).** One card for the selected container: name,
  status and start time; one line each for CPU, memory and network with the
  value on the left and its graph on the right; rate and total for network and
  disk; then image, command, networks and ports. Each current value is there
  once. A part without data keeps its height and says why ("Collecting
  samples", "Not running"). A rate or total that is not known is "—", never 0.
- **Say what is known.** The provider decides, not an empty list: a cAdvisor
  host has no Networks and Ports columns and one sentence about it, while a
  Docker container without ports says "No exposed ports".
- **Memory is in bytes** in the list, the summary, the inspector and when
  sorting. The meter and the tooltip show the share of the limit.
- **Recent events (7.2).** At most 8 rows (3 on phone, at a fixed height). Two
  complete runs are one row that opens: a Compose recreate, and a short-lived
  container that ended with exit code 0. A failure, an unhealthy container, a
  crash loop, a gap or anything unclear is never put in a group
  (`client/src/lib/eventGroups.ts`). Without the exit code nothing is known to
  have ended well, so the server sends it, and the signal, to viewers too.
  A cAdvisor host sends no exit codes, so its "stop" can be a crash: a line
  under the title says what is missing, and nothing is put in a group.
- **Container list.** Fixed-height rows (image on a second line), status pill in
  every row at every width, CPU/memory values with thin meters, rare and
  destructive actions in a per-row menu. The scroll window is an exact multiple
  of the row height, up to the height of the inspector beside it, and with few
  containers the space below the last row stays empty; below the window a quiet hint — a soft edge plus
  "N of M shown" — appears only when more rows exist and disappears at the end
  of the list. The sticky header is untouched by the hint.
- **Empty states say why.** The history chart states its reason when empty: no
  database, no data in this range yet (with the time of the first hourly row),
  or a load error with a Try again button.
- **Focus returns on close.** Header dialogs use a Radix trigger, which returns
  the focus itself. Every overlay without a trigger uses `useFocusReturn`
  (`client/src/lib/focusReturn.ts`); without it the focus falls to the page.
- **Busy controls keep the focus.** A control that saves on press uses
  `aria-disabled` plus a guard while it is busy: `disabled` drops the focus.

### H. Accessibility gates (7.0)

- **Targets.** Interactive targets are at least 24×24 px (WCAG 2.2 target size
  minimum). The overlay close buttons and the JSON-line expander keep their
  visual size inside a 24×24 box (the expander through compensating negative
  margins so log line spacing is unchanged).
- **Keyboard.** Visible focus rings everywhere; the log view and scroll areas
  are focusable; the skip link becomes visible on focus; `e2e/keyboard.spec.ts`
  walks the dashboard, log drawer, alert forms and clean-up dialog.
- **axe.** `e2e/a11y.spec.ts` scans every route and every dialog/menu/drawer in
  its open state with WCAG 2.2 AA tags as ADMIN, VIEWER and signed out, both
  themes, 390 and 1440 px — 0 violations. The app is fixed, not the rule list.
- **Visual references.** `e2e/visual.spec.ts` compares 32 screenshots against
  committed references, rendered from fixed synthetic API answers under a fixed
  clock with animations off, inside the pinned Playwright image
  (`npm run test:visual`).
