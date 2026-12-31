# Ergane

Time tracking for freelance work: projects → tasks → time entries, hourly or fixed-price earnings.
Plans live in `../.plans/` (outside the worktrees); `00-architecture.md` is the reference.

## Stack

- **Blood 0.0.28** (pre-alpha, pinned via `toolchain:` in `package.blood`). Upgrade deliberately:
  `blood rewrite --to X.Y.Z`, then `blood pkg update`.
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
scripts/blood test --skip-tag net                    # CI/offline; `net` tests need the internet
```

`justfile` wraps these plus image and prod ops (`just` lists them; needs casey/just, not justbuild).

`scripts/blood run` serves on `127.0.0.1:3300` (host networking). Copy `.env.example` to `.env`.

## Layout

```
src/main.blood        config → logs → db open + migrate → serve until SIGINT/SIGTERM
src/config.blood      Config (env + optional .env), ADDR parsing
src/web/              App.Ergane router (route ids), one file per feature
src/views/            html components (layout, …)
src/store/            migrations + one file per entity; every fn takes user_id first
src/domain/           pure logic (money, rounding, rates, …) — most tests live here
src/push/             VAPID/ES256, sender, scheduler
src/spike/            Phase 0 spike tests (network-tagged)
static/               app.css, vendor/ (versioned file names, see vendor/VERSIONS)
```

Tests are `*_tests.blood` beside the code.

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
  `.plans/notes/phase-0-spike.md`.
- **Templates:** `html"..."` escapes by context, but it only treats `on*`, `x-on:*`, `@*` and
  `hx-on*` as JS sinks. Never interpolate into any other Alpine attribute (`x-data`, `x-show`,
  `x-bind:*`, `:*`, `x-init`, `x-text`, `x-html`, `x-model`, …). Pass data via a quoted `data-*`
  attribute with `html.json(value)` and read it in Alpine (`$el.dataset`).
- Never use `*.Unaudited` crypto/TLS layers outside tests.

## Working rules

- Never commit unless asked. Changes land on `dev`; merging `dev` → `main` deploys.
- Tests ship with features. Each entity gets cross-tenant tests (user B can't touch user A's rows).
- Schema changes are new migrations appended in `src/store/migrations.blood`; never edit one
  that has shipped.
- Vendored JS: versioned file names (served `immutable`); record version + integrity in
  `static/vendor/VERSIONS`.

## Deploy

See `aws/README.md`. Prod: ECS on the pantheon cluster, `127.0.0.1:3300`
behind Caddy, SQLite at `/app/data/ergane.db`, `GET /health` → `{"status":"ok","commit":…}`.
