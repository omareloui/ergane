# Ergane

Time tracking for freelance work: projects → tasks → time entries, hourly or fixed-price earnings.
Plans live in `../.plans/` (outside the worktrees); `00-architecture.md` is the reference.

## Stack

- **Blood 0.0.28** (pre-alpha, pinned in five places). Upgrade deliberately: see
  [Upgrading Blood](#upgrading-blood).
- SQLite through `sql` + `sql.sqlite` (bsqlite reimplementation: no `WITH RECURSIVE`, RIGHT/FULL
  joins, expression/partial indexes, correlated subqueries, `json_group_*`).
- Server-rendered HTML (`html"..."` templates) + htmx + Alpine.js, vendored in `static/vendor/`.
- AWS-LC for crypto/TLS (`crypto.awslc`, `tls.awslc`); FFI layers are provided only in `main`.

## Running Blood

On this NixOS machine the native toolchain cannot build the AWS-LC C shims (Blood only trusts FHS
header roots like `/usr/include`). Use the Docker wrapper for everything that compiles:

```sh
scripts/blood check | lint | test | run | build     # Debian image from scripts/dev.Dockerfile
scripts/blood test src/web/app.blood                 # run only related tests while developing
scripts/blood test --skip-tag net --skip-tag spike   # what CI runs; `net` needs the internet
scripts/blood test --release --tag spike --show-output src/spike/   # perf spikes (slow)
```

`justfile` wraps these plus image and prod ops (`just` lists them; needs casey/just, not justbuild).

`scripts/blood run` serves on `127.0.0.1:3300` (host networking). Copy `.env.example` to `.env`.
`just watch` (`scripts/blood watch`) = `run`, restarted by entr when `src/`, `package.*` or `.env`
change (`static/` is served from disk: reload the page).

## Layout

```
src/main.blood        config → logs → shared db open + migrate → housekeeping → serve until SIGINT/SIGTERM
src/config.blood      Config (env + optional .env), ADDR parsing; empty/`unset` optional values = missing
src/web/app.blood     App.Ergane router (route ids), auth wrapper, CSRF, security headers
src/web/              auth.blood (OAuth state/PKCE cookie, rate limiter), google.blood, limits.blood
                      (caps, body sizes, refusals), one file per feature
src/views/            html components (layout + nav, pages)
src/store/            migrations (shared + tenant sets), tenant.blood (ids, paths, delete, orphan sweep)
src/store/shared/     shared-DB tables (users, sessions, …): fns take user_id
src/store/tenant/     tenant-DB tables (profile, …): no user_id, run inside the user's tenant scope
src/domain/           pure logic (money, rounding, rates, …) — most tests live here
src/push/             VAPID/ES256, sender, scheduler (runs on the server's 5 s tick, see below)
src/spike/            spike tests (`net`- and `spike`-tagged, not run in CI)
static/               app.css, app.js, sw.js, offline.js, offline-core.js, icons/ (sprite.svg,
                      generated), vendor/ (versioned, incl. the Doto and Space Grotesk font subsets)
tests/                js/ (node tests for offline-core.js), fixtures/ (shared with Blood tests)
scripts/              blood (Docker wrapper), vapid-keygen, loadtest.mjs (many-tenant load test),
                      dot-icons.mjs (dot-matrix sprite from ASCII art), minify/ (pinned image minifiers)
aws/                  README.md (runbooks), infra/ (up.sh, task definition), check-db.sh (integrity)
```

Tests are `*_tests.blood` beside the code.

## Tenancy (one SQLite file per user)

- Shared DB at `DB_PATH`: identity, sessions, push subscriptions, `timer_due`. Tenant DB per user at
  `$DATA_DIR/tenants/<user_id>.db` (`DATA_DIR` defaults to the directory of `DB_PATH`).
- `src/web/app.blood` resolves the session on the shared DB, then runs the page inside
  `provide { sql.sqlite.Open(tenant_path, trusted: true, busy_ms: TENANT_BUSY_MS) } { .. }`. The
  inner `sql.Db` shadows the shared one: tenant store fns can only see that user's file.
- Shared store fns (`src/store/shared/`) take `user_id`; tenant store fns (`src/store/tenant/`) never
  do. Validate ids with `ergane.store.valid_tenant_id` (via `tenant_path`) before any path is built.
- Do shared reads/writes before entering or after leaving the tenant scope. Never write the shared
  DB while holding a tenant write tx.
- Cross-tenant tests are route-level: sign in two users through the stubbed Google
  (`src/web/app_tests.blood`) and check user B gets 404 on user A's ids, one test per entity kind.
- Opening a tenant file costs ~0.5 ms CPU + fsyncs (see `.plans/notes/phase-2-tenant-open.md`).

## Blood rules (crash safety: a trap kills the whole server)

- Never `v[i]` / `s[a..b]` on request-derived data. Use `get_view` / `get_cloned`, or check
  bounds first; slice strings only at validated char boundaries.
- Parse numbers with fallible parsers. Use `checked_*` arithmetic for money and durations; clamp
  inputs (rates ≤ 10^9 minor units, durations ≤ 7 days, string lengths).
- Property tests (`verify.property`) on every parser.
- Effects are explicit: helpers declare `needs { .. }` / `fails { .. }`; only `main` and tests
  `provide`. Use `std.Log`, never `dbg` in committed code.
- `std.Map`/`Set` are unseeded: use `std.SecureMap` for keys from users.
- Handlers run on the single reactor thread: anything slow (outbound HTTP) blocks every request.
  Give outbound calls tight timeouts and move them off the reactor (`http.WorkerPool`) — see
  `.plans/notes/phase-0-spike.md`. Exception for now: the Google calls in the OAuth callback run
  inline with a 5 s cap (WorkerPool needs the Exchange-level server).
- Layer `let` steps take one direct fn call: wrap anything bigger in a helper fn.
- Mutable per-process state lives in a layer `let` as `std.sync.Shared<std.sync.Mutex<T>>`.
- **Templates:** `html"..."` escapes by context, but it only treats `on*`, `x-on:*`, `@*` and
  `hx-on*` as JS sinks. Never interpolate into any other Alpine attribute (`x-data`, `x-show`,
  `x-bind:*`, `:*`, `x-init`, `x-text`, `x-html`, `x-model`, …). Pass data via a quoted `data-*`
  attribute with `html.json(value)` and read it in Alpine (`$el.dataset`).
- `html` refuses `Html` holes inside `<select>` (and `<template>`, `<svg>`, `<math>`): they render
  empty. Fill selects with `ergane.views.Options { items: [(value, label, selected)] }`, which
  builds the `<option>`s through `Interpolator.with_buffer`.
- bsqlite has no correlated subqueries: count child rows with `LEFT JOIN … GROUP BY`
  (see `list_projects`).
- Never use `*.Unaudited` crypto/TLS layers outside tests.
- **CSP:** same-origin scripts/styles only, no inline code. Alpine is the CSP build: register
  components with `Alpine.data` in `static/app.js`; inline expressions are limited.
- Every non-GET route needs a session CSRF token (`X-CSRF-Token` from `<body hx-headers>`, or a
  `_csrf` hidden field) and a same-origin `Origin`/`Sec-Fetch-Site`.
- htmx updates must be minimal: swap only what changed, via `hx-swap-oob` fragments in the write
  response; never re-fetch or re-render whole lists/regions for a single-item change (it makes
  the page jump).

## Timers and push (Phase 5)

- Pomodoro/countdown sessions live in the tenant (`timer_sessions`); a work phase is a running
  entry with `source` = kind. Starting/stopping anything ends the active session in the same tx.
- `timer_due` (shared) = when a tenant next needs the scheduler. `in_tenant` rewrites it after any
  route in `touches_timer` (from `ergane.store.tenant.next_due`, outside the tenant scope);
  startup rebuilds it from every tenant.
- `ergane.push.Scheduler.tick` runs from `serve`'s `on_tick` (`sql.Db` isn't shareable across
  tasks): advances due sessions, pushes (payload-less, VAPID) to the user's devices. Each send
  can block the reactor up to its 3 s client timeout (one per device per phase change).
- Notifications are queued in tenant `push_pending` (`sent_at` = pushed, `delivered_at` = read by
  the service worker via `/api/push/pending`); `tag` = session id dedupes with the in-page alert.
- Push endpoints must pass `ergane.push.endpoint_allowed` (https + known push hosts: no SSRF).
- `scripts/vapid-keygen` prints a key pair; without keys push is off and timers still alert in
  the open page.

## Reports (Phase 6)

- Ranges: `ergane.domain.read_range` turns `?range=` (+ `from`/`to`) into local-midnight UTC
  bounds in the user's zone/week start. Dashboard defaults to this month, project page to all time.
- Aggregation is in Blood (`src/domain/reports.blood`): fetch flat entry rows with plain joins,
  round and price each entry, then sum. Money is grouped by currency, never added across.
- Fixed price counts in a range only when the range holds the project's first and last entry
  (`Range.covers`); effective rate is always over the whole project.
- Charts are server-side SVG via `html.Buffer` (`src/views/charts.blood`); fills are `f k-<color>`
  classes (CSP: no inline styles; `k-<color>` sets `--cat`, `.f`/`.c` paint it as fill/background). Filter forms swap `#report` with `hx-select` + `hx-push-url`.

## Offline (Phase 7)

- `/offline` is a public, data-free Alpine page (`src/views/offline.blood`); the service worker
  serves it when a navigation fails. It renders from IndexedDB (`static/offline.js`). Never put
  user data or interpolation in it: it's cached.
- `GET /api/offline-data` = the device snapshot (tasks, settings, last 7 days, running entry,
  active session, csrf, `account` tag). `POST /api/sync` = `{account, ops}` applied in one
  tenant write tx (`src/store/tenant/sync.blood`): idempotent via `sync_ops`, ordered by
  `(client_ts, index)`, start auto-stops (or ends at a later server start), earliest stop wins,
  edits/deletes last-write-wins with `updated_at = client_ts`, stops cut server sessions.
  Bad ops are rejected one by one; bad batches 400; another account's queue 409.
  `pause`/`resume` ops (`{entry_id, at}`; `RawOp.at` defaults to null) pause a running entry /
  fold its pause; anything else (stopped, already paused, before the start/pause) is ignored;
  they don't count toward the entry cap. An offline stop or start ends a paused entry at
  `min(paused_at, at)`. The snapshot's entries carry `paused_at`/`paused_ms`; `offline-core.js`
  mirrors it (`applyOp` pause/resume, `entryMs`).
  The client sends at most 200 ops per batch (`SYNC_BATCH`) and follows up at once; on 400/409
  only that batch goes to the error list; on 429 it retries in 5 s.
- Phase math exists twice: `src/domain/pomodoro.blood` and `static/offline-core.js`. Both run
  `tests/fixtures/pomodoro_vectors.json`; change them together. JS tests: `just test-js`.
- `sw.js` is served with `__ERGANE_VERSION__` replaced by the commit, so each deploy installs a
  new worker that waits for the page's "Update available — Reload". Add new shell files to
  `PRECACHE`. DevTools "Offline" doesn't apply to SW fetches: stop the server to test offline.
- Sign-out and account delete clear IndexedDB + caches before submitting (offline.js).

## Offline day plan (Phase 14)

- Snapshot adds `plan` (live items for yesterday/today/tomorrow in the user's zone),
  `tasks[].status/estimate_min`, `settings.day_start_min/day_end_min/carry_dismissed_day`.
  IndexedDB is v2: new `plan` store (key `id`, index `day`); `onupgradeneeded` branches on
  `oldVersion`, so add a `< 3` step for the next store, never edit the earlier ones.
- Ops: `plan_add|plan_move|plan_estimate|plan_check|plan_remove|plan_carry`, applied in the same
  sync tx (`src/store/tenant/plan_sync.blood`). Every op carries `item_id, day, position,
  after_id, estimate_min, done, item_ids, task_ids` (null when unused); the server defaults them
  to null (`RawOp` field defaults) so older clients still decode. Add is idempotent by the
  device's `item_id`; a task already planned that day merges (`merged_into` in the result; the
  client retargets its queued ops). Move/estimate/check are LWW on the item (`updated_at` =
  `client_ts`); an op later than a remove resurrects the item; check moves the task only if the
  task's `updated_at` ≤ `client_ts`. Sync renumbering writes positions only (never `updated_at`).
  Unknown items are rejected; plan ops count toward the 100/day cap.
- Layout math exists twice: `src/domain/plan.blood` and `ErganeCore.layout/taskTimes` in
  `static/offline-core.js`; both run `tests/fixtures/plan_vectors.json`. The local reducer
  (`applyPlanOp`) mirrors `plan_sync.blood`: change them together (`tests/js/plan.test.js`).
- `/offline`'s timeline row is the constant `PLAN_ROW` inserted with `html.Html.raw_trusted`:
  `html` renders holes inside `<template>` empty and refuses a literal `<svg>` there (the whole
  page goes blank). Block heights: the Alpine directive `x-dur` (offline.js) sets `--dur` via CSSOM
  (`x-bind:style` would trip the no-inline-style test).
- Carry "Dismiss" offline is local to the device (`meta.carry_hidden_day`); there is no op for it.

## Limits (Phase 8)

- Caps per user (`src/store/tenant/limits.blood`): 500 projects, 5,000 tasks/project, 200 entries
  created in any 24 h (`created_at`, indexed), 100 MB in-use tenant pages. `quota_refusal`
  (`src/web/limits.blood`) checks them inside the tenant scope before a write; deletes, stops,
  archives and sign-out always pass. `/api/sync` checks the entry cap per op (rejected op).
- Push devices: 10 per user, oldest dropped (`MAX_SUBSCRIPTIONS`). Accounts: `MAX_USERS`
  (`upsert_user` refuses new users past it; existing ones still sign in).
- Rate limits (`RateLimiter`, in-memory token buckets): sign-in per client IP, writes per user,
  `/api/sync` per user in its own bucket. Route tests that fire many writes must advance the test
  clock (see the sync fuzz test).
- Body sizes: the server's `max_body` is `FORM_MAX_BODY` (16 KB, 413 before the handler runs);
  `/api/sync` raises its own route to 256 KB via `RoutePolicy { max_body }`. A new route that
  needs more must do the same.
- Refusals go through `refused`: JSON for the offline API, an empty error + `X-Ergane-Error` for
  htmx (`static/app.js` shows it), a message page otherwise. Keep that header text ASCII.
- Logs carry user ids only: no emails, tokens, codes, endpoints or Google replies.
- Measured locally (release, 50 tenants, 50 concurrent): RSS 10.5 → 12 MB, fds 16 → 71 → 16
  when idle; `/track` (now `/today`) ≈ 6.5 ms serial (tenant open + render), so ~150 req/s on
  the one reactor.

## Design system (Phase 9)

- Reference: `.plans/10-design-system.md`. `static/app.css` = `@layer reset, tokens, base,
  components, utilities, motion` (utilities win). Closed utility vocabulary: compose utilities, no
  per-page CSS; add a class to the design doc's table before using it. Budget 34 KB raw, measured
  on the readable source `static/app.css` (the image serves it minified, see Deploy).
- Theme: tenant `profile.theme` (`system|dark|light`, `ergane.domain.clean_theme` on save) →
  `NavUser.theme` → `<html data-theme>`. Color tokens are `light-dark(light, dark)`;
  `[data-theme=light]` and, for `system`, `prefers-color-scheme: light` only flip `color-scheme`. `/offline` gets it from IndexedDB (`ErganeCore.applyTheme`). On
  `/settings` a theme pick applies at once (app.js sets `data-theme` + `theme-color`) and saves
  alone via htmx `POST /settings/theme` (204; plain form → 303).
- Privacy/terms links: footer on signed-out pages only (Google's consent screen links the home
  page); signed in, they're at the foot of `/settings` (`legal_links`).
- Selects: app.js `erganeSelect` enhances every `<select>` (skip with `data-native`) into a
  button + listbox popover (`.csel`). The native select stays inside, hidden, and owns the value:
  a pick fires `input` + `change`, and script writes to `.value`/`.selectedIndex` (x-model,
  Detect) update the button. Search shows with `data-search` or ≥ 9 options (`data-search="off"`
  never). The popover lives in the nearest `<dialog>` (modals make the rest inert) else `<body>`.
- Shell (`src/views/layout.blood`): `.app` = `.rail` (md+) + `.page` + `.tabbar` (phones).
  `NavUser.section` (set by `nav_section` in `src/web/app.blood` from the route id) drives
  `aria-current`; clients/categories/settings show as More, which opens `#more-sheet` (entries, clients,
  categories, settings, account) on phones.
  Dashboard, entries, projects, clients and categories get the wide column on md+. On md+ the
  bottom padding sits on `.page`, not `.app`, so the sticky rail's grid row spans the full scroll.
- Page headers: `topbar(title, actions)` (Doto `h1`) (it also holds the sync chip); `back_link` above it.
- Icons: `icon(name)` → `<svg class="ic"><use href="/static/icons/sprite.svg#i-NAME">` built with
  `html.Buffer`; names from `icon_names()`, unknown → empty. Icon-only buttons need `aria-label`.
  Icons are dot-matrix (9×9 dots: round-capped zero-length strokes, one or two paths per icon,
  `stroke="currentColor"` on the `<symbol>`): edit the ASCII art in `scripts/dot-icons.mjs`, run
  `node scripts/dot-icons.mjs` (`--check` in review), never hand-edit the generated sprite part.
  `brand_mark()` uses `#logo-dot`; the vector `#logo` stays.
- Type: text = Space Grotesk (`--font`), display = Doto (`--font-dot`): `.led`, `h1`–`h3`, stat
  numbers, day totals, chart labels. Never name a font in a rule, use the tokens. Numbers: `.tnum`.
  Doto subset = printable ASCII + `· – — ‘ ’ “ ” … −`; other glyphs fall back to `--font` via
  `unicode-range`. Dot textures: `--dot-grid` (`.card.hero`, `.dots` empty states), `--divide`
  (dotted `.divide`/`.b-t`/table rules), dotted `svg.hbar`/dock `.est`.
- Entry rows go in `entry_list` (carries `hx-target="#toast"` for every row's delete).
- htmx inherits `hx-select`: a region that re-fetches itself with `hx-select` (`#entries`,
  `#hero`, `#side`) carries `hx-disinherit="*"`, else its rows' deletes lose the toast.
- Previews: `scripts/blood test --tag spike src/web/payload_tests.blood` writes seeded pages to
  `target/preview/` and prints fragment sizes (see `.plans/notes/phase-9-foundations.md`).

## Motion (Phase 10)

- `static/flow.js` (`window.erganeFlow`: `mount`, `set`, `text`, `rollFrom`; the one non-`defer`
  script, right after `app.css`, so Gecko can't paint an unstyled body (FOUC); precached): digit roll
  (`--ease-out`, no overshoot; an interrupted roll continues from the column's live position) +
  label crossfade, WAAPI on transform/opacity, width animated
  only when the length changes; reduced motion or a hidden tab = plain swap. Its pure diff
  (`plan`, `direction`, `textLike`) runs in `tests/js/flow.test.js`.
- Clocks use the Alpine directive `x-flow="prop"` (or `x-flow.text` for labels), never `x-text`.
  Server-rendered text inside stays as the no-JS fallback; the `.sr` copy is what screen readers get.
  `.led` and `.flow` are `user-select: none`.
- `@layer motion` holds every keyframe and the reduced-motion block; tune `--d-*`/`--ease-*`
  tokens, not code. Hooks: `data-stagger`, `data-i`, `data-vt`, `data-flow-from`, `data-done`
  (see the design doc's motion catalog). View Transitions: MPA via `@view-transition`, htmx via
  `transition:true` on swaps of visible content; names `.vt-dock`, `.vt-hero`, `.vt-title` must
  stay unique per page.
- Out-of-band rows and cards: `[data-enter]` on an element an OOB insert adds (no element with its
  id on the page) grows in (`erganeFlow.grow`: height/padding/border from 0, fade, 8px rise; in a
  flex/grid parent a margin eats the gap); `[data-leave]` on an element an OOB `delete:` removes
  collapses first (`erganeFlow.collapse`, then removed; inert meanwhile). The `delete:` wrapper
  must carry `data-delete` (`oob_delete` does): htmx hides the swap style from
  `htmx:oobBeforeSwap`. A re-sent id is an upsert (no animation) unless the old one is leaving
  (undo mid-collapse). A replaced `[data-roll]` element rolls from its old value (`data-flow-from`).
  WAAPI with `--d-3`/`--ease-out`, no CSS (frames zero `min-height` too, for `/today` blocks);
  pure parts `arrival`, `sizeFrames` in `flow.test.js`. The hook also drops `[data-stagger]` from
  the swap target's list (no replayed entrance) and keeps a replaced block's open `<details>`.
  `/today` block moves (buttons, drag via `htmx.ajax`) swap with `none transition:true`, so the
  out-of-band blocks morph to their slots by `data-vt`.

## Timer dock (Phase 11)

- `ergane.views.dock(DockView)` = `#dock` on every signed-in page (after the footer, `/today`
  too), re-fetched from `/timer/bar` (and `/sessions/current`) on `timer-changed`; writes from
  `/entries`, `/today` and a project's entries page send its content out of band instead
  (`dock_oob`, `innerHTML:#dock`; the last two only when `dock_key` changed). Built by
  `dock_view(now)` in `src/web/tracking.blood` for GETs and plain-form writes (htmx writes skip it).
  States: running timer (money for hourly, Pause or Resume, Stop), session (tick ring around
  Stop, Skip on breaks), Resume row (`last_stopped_today`: started today, ended ≤ 12 h ago, nothing running),
  else an empty `#dock` (no chrome).
- Pause (tenant v8): `time_entries.paused_at` (set while paused: the clock is frozen there, the
  entry still runs), `paused_ms` (pauses folded in by resumes) and the VIRTUAL generated
  `effective_ms` (`ended_at - started_at - paused_ms`, NULL while running; bsqlite refuses
  STORED via ALTER). Earnings, reports, totals and the cap use working time:
  `ergane.domain.span_ms` (stored `effective_ms`, else live `(paused_at ?? now) - started_at -
  paused_ms`) and `over_cap_ms`; `effective_end` (overlaps, display) stays wall-clock.
- `POST /timer/pause` freezes the plain timer (idempotent; 204 when nothing runs, 409 during a
  session); `POST /timer/resume` continues the same entry (204 when nothing is paused). A paused
  timer stays paused until Stop or another start, which end it at `paused_at` (no trailing pause
  is stored). Editing an entry's times resets `paused_ms` (typed times win). The dock and the
  `/entries` starter show Pause/Resume (`pause_toggle`); `timer_clock`/`earn`/the estimate bar
  carry `data-paused-ms`/`data-paused-at` and freeze while paused. The dock's Resume row
  (`POST /tasks/{id}/start`) still starts a new entry after a stop.
- Live money: Alpine `earn` + `ErganeCore.earnings/billableMs/formatMoney` (offline-core.js), same
  integer math and text as `entry_earnings`/`format_money`; `tests/fixtures/earnings_vectors.json`
  runs in Blood and node. Change both sides together.
- Alpine `dock`: expand (localStorage `ergane.dock.open`), Escape/outside tap/swipe, estimate bar
  `--p`, ring ticks. Content padding is CSS (`body:has(.dock)` sets `--dock-h`), not a class.
- The dock is dark in both themes: color tokens are `light-dark()` and `.dock` sets
  `color-scheme: dark`.
- `.card.glow` = two blurred flame pseudo-elements flickering like fire (`flame`/`flame-tip`
  keyframes; `.live` burns faster). The card clips them (`overflow: hidden`), so hero LED digits
  size to the card: `.card.hero` is an inline-size container and `--t-3xl` uses `cqi`.
- `led_hero(HeroView)` (`.card.glow.hero`, LED elapsed or today's total) renders the plain timer or
  the idle total on `/today`. `ring(on, total)` is in `src/views/charts.blood`.

## Estimates and day plan (Phase 12)

- `tasks.estimate_min` (1..=1440, NULL = none), `profile.day_start_min/day_end_min` (working day,
  local minutes; settings `<input type="time">`, end `00:00` = 1440), `profile.carry_dismissed_day`,
  tenant `plan_items` (per local day `YYYY-MM-DD`, sparse `position` steps of 1024, per-day
  `estimate_min` override, `done_at`, tombstone `deleted_at`). A task is planned once per day:
  enforced in the write tx (`src/store/tenant/plan.blood`), re-adding moves it to the end.
- Days in URLs go through `ergane.domain.parse_plan_day` (±400 days of today, else 404;
  `/today?day=` falls back to today instead).
- Layout is pure (`ergane.domain.layout` in `src/domain/plan.blood`): done at its tracked time,
  running = active/overrun from its first start, the rest packed from `max(cursor, now)`, missed
  on past days, no estimate = 30 min dashed. `tests/fixtures/plan_vectors.json` is the shared
  fixture (`offline-core.js` runs it too): change both sides together.
- Write routes in `src/web/plan.blood` (`GET /plan`, `/plan/{day}` = 301 to `/today?day=`).
  Writes answer `HX-Trigger: plan-changed` (from `/today`: out-of-band blocks, see Today);
  checking the running task keeps it running and answers a Stop toast. Cap: 100 live items/day (`plan_quota` in `quota_refusal`).
- Check sets the task `done`; uncheck reopens only a `done` task. Carry adds the day before's
  undone open items (ids derived from item + day, so it never repeats).
- The dock's estimate bar: today's plan override, else the task's estimate; `spent_ms` = the
  task's finished time today before the running entry (`dock_estimate` in `src/web/tracking.blood`).
- Estimate accuracy (`ergane.domain.range_accuracy`): Σ time in the range / Σ estimates over done
  tasks with an estimate and time in the range; the dashboard bento's Estimates card
  (`accuracy_text`).

## Today (Phase 13)

- `/today?day=` (`src/web/today.blood`, `src/views/today.blood`) is the home: `/track` = 301,
  sign-in and `/` land here, manifest `start_url` = `/today` (its `id` stays `/track` so
  installed apps keep their identity). Top bar day switcher; hero, quick start and now-line on
  today only.
- Writes sent from `/today` (timer, sessions, quick start, plan add/move/estimate/check/remove/
  restore/carry/dismiss, entry delete/undo) answer out of band (`src/web/live_pages.blood`,
  `today_parts`): the route runs between two `today_view` renders and only what differs goes
  back + `HX-Trigger: timer-saved`. Keyed lists (`list_oob` in live.blood: LIS of unchanged rows,
  the rest put `afterend:` their predecessor; the app.js upsert removes the old node): blocks
  `#plan-ID` (after `#tl-start`; compared by `block_key`, which leaves out the sliver's growth and
  the now-line label), `#unpl-TASK` (`#unplanned` section comes/goes), `#entry-ID` in
  `#today-list` (`#today-empty`). `#tl-list`/`#tl-empty` swap whole only between empty and not.
  Rolling values: `#tl-planned|left|tracked`, `#today-total`, `#hero-total`; `#hero-chip` alone
  while idle, else the whole `#hero-card` (`hero_key`); `#carry` (after `#carry-slot`); the dock
  by `dock_key`. Blocks pack from now, so the page sends `#tl-at` (its layout time) as
  `X-Ergane-Plan-At` (app.js `configRequest`) and the "before" timeline is laid out then: blocks
  that moved with time are resent too (the answer updates `#tl-at`).
- Regions still refresh themselves on events from outside a write (the now-line crossing a
  block, a scheduler phase end, an offline sync): `#timeline` (`GET /today/timeline?day=`, on
  `plan-changed` + `timer-changed`), `#hero` (page `hx-select`, `hx-select-oob="#side"`, on
  `timer-changed`), `#side` (on `plan-changed`). Sheets (`<dialog class="sheet">`, quick start +
  add-to-plan) sit outside them; `[data-sheet=id]` opens one (app.js), `data-autoclose` closes
  on htmx success.
  The picker loads from `GET /today/pick?day=` on open (a page without JS).
- Blocks: `block <state> [active] [dashed] [o-50] k-<color>` (`k-none` = muted; sets `--cat`);
  `data-dur` → `--dur` (height), `data-vt`, `data-i`. Expanded actions are htmx buttons with no
  forms (only the check is a form). Alpine `nowLine` on `#timeline`: minute tick for the
  now-line (`--now`), the running sliver (`--p`) and the end-of-day `.flow`, and right after any
  out-of-band swap; the sliver and the now-line carry their own render time (`data-now`). It
  refreshes the timeline once per block end it sees the now-line pass. Drag-reorder = long-press
  the pill (pointer events) → `move` with `after=`/`to=top`. Carry and Dismiss are htmx forms.
- `POST /plan/{day}/items` takes the first non-blank `estimate_min` (picker custom field first).

## Dashboard and lists (Phase 15)

- Range control: `range_seg(action, range, extra)` (`.seg` Week · Month · Year · All · Custom,
  swaps `#report` with `hx-select`) + `range_sheet` (Custom dates, a `<dialog>` outside `#report`,
  `hx-include="#report select"`). `?at=YYYY-MM-DD` picks another week/month/year
  (`read_range(.., at, ..)`, `Range.anchored`, `range_query` writes it back); `Range.shift(n)`
  gives the neighbours (custom ranges move by their length, all time has none). The old select
  filter is gone. A `<noscript>` in an `html"..."` template renders the whole template empty:
  no-JS fallbacks use `data-nojs` (app.js removes them).
- Dashboard: `dashboard_view(ut, range, now)` (`src/web/reports.blood`) = reports + both
  neighbours' hours (`entries_raw_ms`, one extra query each; the next period only once it has
  started) + planned time (`planned_estimates` → `planned_ms`, per-day override else the task's
  estimate) for the ring. Numbers that should roll on a `#report` swap carry `data-roll="<key>"`
  (app.js remembers the old text before the swap); the hero `[data-swipe]` clicks
  `[data-nb=prev|next]` on a horizontal swipe. Chart bars: `rx`, today's bar `g.bar.hi`.
- `/entries?range=&at=&project=&client=&before=` (route 91, section `entries`, tab Dashboard):
  pages of ≤ 60 entries cut at a day boundary (a bigger day comes whole); `before=D` = entries
  before local day D; an htmx GET with `before` answers just the next groups + button.
  `entry_days(groups, more, csrf, show_project)` (also on the project entries page);
  `day_groups(rows, tz, now)` in `src/web/tracking.blood`; collapsed days in localStorage
  (`ergane.days.closed`). `EntryRow` carries the category. Only finished entries are listed
  (`filtered_entries`, and `project_entries`/`project_spans` on a project's entries page:
  `ended_at IS NOT NULL`); the running one shows in the starter / dock. On top,
  `starter(nav.dock, ..)`: running = task, clock, Pause/Resume, Stop; idle = "What are you
  working on?" + project → `POST /timer/start` with `title` + `project_id` (no `task_id`), which
  reuses the project's open task of that title (NOCASE) or creates it. Running, the title and
  project mirror the idle layout (`#starter-title`, `#starter-project`, joined by `form=` to the
  empty hidden `#starter-task`, `change from:closest section`) → `POST /timer/edit`
  (`edit_running`, one tx): reuse the project's open task of that title, else rename (and move)
  the running task when no other entry uses it, else create one; the entry takes the task's
  rate, the active session follows it. Unchanged/nothing running = 204. From `/entries` it
  answers `#starter-title` + `#starter-project` + the dock out of band.
- `/entries` never re-fetches a region (`src/web/live.blood`): timer and session writes, entry
  delete and restore sent from it (`HX-Current-URL` path `/entries`, its query = the filters)
  answer out-of-band fragments + `HX-Trigger: timer-saved` (offline.js refreshes its snapshot on
  it) instead of `timer-changed`. Pause/resume: `#starter-clock` + `#starter-toggle` + the dock.
  Start/stop/sessions: `#starter` + the dock + `entry_oob` for the entry that stopped (delete
  `#entry-ID`, re-insert next to its neighbour row, or a new `#day-KEY` card before the next
  older day / at the end of `#days`; `#day-total-KEY`; an emptied day card goes, an empty range
  gets `#days-empty`).
  Rows, day cards and `#days-empty` carry `data-enter data-leave` (they grow in / collapse out);
  `#day-total-KEY` carries `data-roll` (rolls to the new total). `GET /timer/bar` from `/entries` adds the starter + the last ended entry
  (scheduler phase ends). `/today` and a project's entries page answer out of band too
  (live_pages.blood, see Today); the project page diffs its day cards (`days_oob`: `#days`,
  `#day-KEY`, rows, `#days-empty`), the chips `#pe-tracked|billable|earned` (roll) and
  `#pe-pages`; its `#entries` region re-fetches only on an outside `timer-changed`. Other pages
  keep `timer-changed`. Edit/new entry still post as plain forms (full page).
- Overflow menus: a `popovertarget` button + `<div popover class="csel-pop" data-menu>` of
  `.csel-opt` items (icon + label; `.bad` = danger). app.js places it under the button and
  closes it on a pick or scroll. `.btn` is `user-select: none`.
- Form sheet: every signed-in page has `#form-sheet` (`#sheet-body`). List links carry
  `hx-get=<form url> hx-target="#sheet-body" data-sheet="form-sheet"`; the GET handlers of
  project new/edit, task edit, entry new/edit, client/category new/edit answer htmx with
  `sheet_form(title, <form>)` only (its header carries the title + close; a `.card` form loses
  its chrome inside `#sheet-body`). New-item top bar actions: `sheet_button(href, label,
  "btn primary")` (`+ Project`, `+ Entry`, `+ Client`, `+ Category`). The forms still post as
  plain forms (full page after; a failed create re-renders the form page with a 400).

## Upgrading Blood

Releases break compatibility; never bump casually. On the `dev` branch:

1. `blood update` (installs the new toolchain locally; on NixOS bump `BLOOD_VERSION` +
   `BLOOD_SHA256_X86_64` in `scripts/dev.Dockerfile` instead — the wrapper rebuilds its image).
2. `scripts/blood rewrite --to X.Y.Z` to preview, then `scripts/blood rewrite --to X.Y.Z --apply`.
3. Bump `toolchain:` in `package.blood`, then `scripts/blood pkg update` (rewrites `package.lock`).
4. `scripts/blood check`, `scripts/blood lint`, `just ci`, plus a property pass:
   `scripts/blood test --skip-tag net --skip-tag spike --trials 5000 --guard`.
5. Bump the other pins: `Dockerfile` (`BLOOD_VERSION`, both `BLOOD_SHA256_*` from the release's
   checksums), `.github/workflows/test.yml` and `deploy.yml` (`setup-blood@<commit sha> # vX.Y.Z`;
   pin the commit, not the tag).
6. `just image` and `just image-run` (the release binary starts and `/health` answers), then
   push to `dev` and let CI pass before `just release`.

If the arm64 binary fails to start on the t4g host (CPU baseline), build with `BLOOD_CPU=generic`.

## Working rules

- Never commit unless asked. Changes land on `dev`; merging `dev` → `main` deploys.
- Tests ship with features. Each entity gets cross-tenant tests (user B can't touch user A's rows).
- Schema changes are new migrations appended to `shared_migrations()` or `tenant_migrations()` in
  `src/store/migrations.blood`; never edit one that has shipped.
- Vendored JS: versioned file names (served `immutable`); record version + integrity in
  `static/vendor/VERSIONS`.

## Deploy

The image minifies `app.css` (lightningcss, no targets) and `app.js`, `offline.js`,
`offline-core.js`, `flow.js` (esbuild) in the Dockerfile's `minify` stage, then runs the node tests
against the minified files; tool versions are pinned in `scripts/minify/package-lock.json` (bump
with `npm install --package-lock-only` there). Sources stay readable in the repo and in dev;
`sw.js`, the sprite and `vendor/` ship as they are.

See `aws/README.md`. Prod: ECS on the pantheon cluster, `127.0.0.1:3300` behind Caddy, shared
SQLite at `/app/data/ergane.db`, tenants in `/app/data/tenants/`, `GET /health` → `{"status":"ok","commit":…}`.
