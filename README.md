# Ergane

Time tracking for freelance work: projects → tasks → time entries, with hourly or fixed-price
earnings per project. Live timer, manual entries, pomodoro and countdown timers with Web Push
alerts, ranged reports, and an installable PWA whose timer works offline.

Live at <https://ergane.omareloui.com>. Anyone with a Google account can sign up; each user's data
lives in its own SQLite file.

Built with Blood (pre-alpha, pinned toolchain), SQLite (`bsqlite`), server-rendered
HTML, htmx and Alpine.js.

## Run locally

Blood compiles AWS-LC C shims, so everything that builds runs in a Debian dev image
(`scripts/blood` wraps `docker run`; needs Docker). [`just`](https://github.com/casey/just) wraps
the common commands.

```sh
cp .env.example .env    # then fill in a local Google OAuth client and SESSION_SECRET
just run                # http://localhost:3300
```

Without the Google settings the app still serves; sign-in is just off. Push needs a VAPID pair
(`just vapid-keygen`); without one, timers still alert in the open page.

## Configuration

Read from the environment, with an optional `.env` underneath (the environment wins). Empty or
the literal `unset` means "not set".

| Variable | Default | |
|---|---|---|
| `ADDR` | `127.0.0.1:3300` | Listen address (IPv4 `a.b.c.d:port`) |
| `DB_PATH` | `data/ergane.db` | Shared DB (identity, sessions, push subscriptions, timer index) |
| `DATA_DIR` | dir of `DB_PATH` | Tenant files go in `$DATA_DIR/tenants/<user id>.db` |
| `STATIC_DIR` | `static` | |
| `ERGANE_ORIGIN` | `http://127.0.0.1:3300` | Public origin: OAuth redirect, CSRF origin check, `Secure` cookies |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | — | Google OAuth Web client; redirect `$ERGANE_ORIGIN/oauth/google/redirect` |
| `SESSION_SECRET` | — | 32+ random bytes; signs the OAuth state cookie |
| `CONTACT_EMAIL` | — | Shown on `/privacy` and `/terms`; default VAPID subject |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | — | Web Push (`just vapid-keygen`) |
| `MAX_USERS` | `500` | Total accounts; sign-up is refused past it (`0` = no cap) |
| `LOG`, `LOG_FORMAT` | `info`, `json` | Filter (`info,sql=debug`); `json` / `text` / `pretty` |
| `GIT_SHA` | `dev` | Shown by `/health`; set by the image build |

## Limits

Open sign-ups, so every account is bounded: 500 projects, 5,000 tasks per project, 200 new entries
in any 24 hours, 10 push devices (the oldest is dropped), 100 MB per tenant file. Writes are rate
limited per user (60 burst, then 2/s; offline sync 20 burst, then one per 5 s) and sign-in per
address. Request bodies are capped at 16 KB (256 KB for `/api/sync`).

## Tests

```sh
just test                           # all Blood tests (`just test src/web/app.blood` for related ones)
just ci                             # what CI runs: frozen check, lint, tests without network, JS tests
just test-js                        # node tests for the offline page's pure JS
scripts/blood test --skip-tag net --skip-tag spike --trials 5000 --guard   # deeper property/fuzz pass
node scripts/loadtest.mjs           # many-tenant load test (memory, fds); see the file header
```

## Deploy

Pushing to `main` deploys (tests → arm64 image → ECS on the shared pantheon host, behind Caddy).
Work lands on `dev` first; `just release` fast-forwards `main`. Runbooks — deploy, secrets and
their rotation, backup, restore, integrity checks — are in [`aws/README.md`](aws/README.md).
Contributor notes, the Blood rules this codebase follows and the upgrade runbook are in
[`CLAUDE.md`](CLAUDE.md).
