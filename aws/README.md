# AWS deployment

Ergane runs on the shared **pantheon** host (one `t4g` ECS host in `eu-central-1`, see the `pantheon` repo), next to the other apps:

- **Task** `ergane-task` (`networkMode: host`, ARM64): `ergane-container` on `127.0.0.1:3300`. Caddy (pantheon's `edge-task`) serves `https://ergane.omareloui.com` and proxies to it.
- **Data**: `/srv/pantheon/ergane/data` on the pantheon data volume → `/app/data/`: the shared `ergane.db` (identity, sessions, push subscriptions, timer index) and one `tenants/<user id>.db` per user (all SQLite, WAL). Pantheon's daily snapshot policy covers it.
- **Env** (task definition): `ADDR=127.0.0.1:3300`, `DB_PATH`, `ERGANE_ORIGIN=https://ergane.omareloui.com`, `VAPID_SUBJECT`, `CONTACT_EMAIL`, `MAX_USERS=500`, `LOG=info`. The image sets `LOG_FORMAT=json`, `STATIC_DIR=/app/static` and `GIT_SHA`.
- **Secrets and keys** in SSM Parameter Store, `eu-central-1` (like tyche's `/tyche/*`; read by `ecsTaskExecutionRole` through the inline policy `ergane-ssm-secrets`): `/ergane/GOOGLE_CLIENT_ID`, `/ergane/GOOGLE_CLIENT_SECRET`, `/ergane/SESSION_SECRET`, `/ergane/VAPID_PRIVATE_KEY` (SecureString), `/ergane/VAPID_PUBLIC_KEY` (String). The VAPID pair holds the placeholder `unset` until Phase 5 (SSM can't store an empty value); the app treats `unset` and empty as missing. `just secrets` shows which are set (lengths only).
- **Deploys**: pushing to `main` runs `.github/workflows/deploy.yml` (tests → arm64 runner → ECR `ergane` → new `ergane-task` revision) and waits until `/health` serves the new commit. The service runs a single task (`minimumHealthyPercent=0`): a few seconds of downtime. Pushing to `dev` (and pull requests) only runs `.github/workflows/test.yml`.
- **Image**: `Dockerfile`. Blood builds natively (C shims for AWS-LC), so the builder runs on the target platform; builder and runtime are Debian trixie (the binary links glibc). Runs as uid 1001 (the owner of the data dir). `GIT_SHA` build arg → `/health`'s `commit`.

## First-time setup

1. **Pantheon** (its `dev` branch, then merge to `main`): the `ergane.omareloui.com` block in `edge/Caddyfile`, the `ergane` entry in `MONITOR_APPS`, `ergane/data` in `host/user-data.sh`.
2. **Data dir** on the current host (over SSM: `aws ssm start-session --target <instance id>`):
   ```bash
   sudo mkdir -p /srv/pantheon/ergane/data && sudo chown 1001:1001 /srv/pantheon/ergane/data
   ```
3. **DNS**: an A record `ergane.omareloui.com` → pantheon's Elastic IP.
4. **Google OAuth client** (Google Cloud console): a project, OAuth consent screen (External, Testing), two Web clients: **prod** (redirect URI `https://ergane.omareloui.com/oauth/google/redirect`) and **local** (`http://localhost:3300/oauth/google/redirect`, with `ERGANE_ORIGIN=http://localhost:3300`). The local pair goes in `.env`; the prod pair goes to SSM: `just secret GOOGLE_CLIENT_ID`, `just secret GOOGLE_CLIENT_SECRET`. Done 2026-12-31 (the client ID first lived in the task definition; `up.sh` moves it to SSM).
5. **Infra, first image, service**:
   ```bash
   # ECR repository, log group, secrets, IAM policy; stops there (no task definition yet)
   # prod secrets/settings come from the environment, never the local .env
   aws/infra/up.sh

   # first image, by hand (CI pushes the next ones); needs an arm64 builder or binfmt/qemu
   REG=<account>.dkr.ecr.eu-central-1.amazonaws.com
   aws ecr get-login-password | docker login --username AWS --password-stdin $REG
   docker buildx build --platform linux/arm64 --build-arg GIT_SHA=$(git rev-parse HEAD) \
     -t $REG/ergane:$(git rev-parse HEAD) --push .

   DESIRED=0 aws/infra/up.sh $REG/ergane:<sha>
   ```
6. Check host memory headroom (pantheon status page), then scale up:
   `aws ecs update-service --cluster pantheon --service ergane-service --desired-count 1`
   and `curl https://ergane.omareloui.com/health`.

GitHub `Production` environment (deployment branches: `main` only): secrets `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`; vars `AWS_REGION=eu-central-1`, `ECR_REPOSITORY=ergane`, `ECS_TASK_DEFINITION=ergane-task`, `CONTAINER_NAME=ergane-container`, `ECS_SERVICE=ergane-service`, `ECS_CLUSTER=pantheon`.

## Changing settings and secrets

- A secret: `just secret <NAME>` (prompts, no echo), then `just restart` (secrets are read at task start). The `just` recipes pin `AWS_REGION=eu-central-1`; with plain `aws`, pass `--region eu-central-1`.
- A plain setting (`VAPID_SUBJECT`, `MAX_USERS`): set it in the environment and re-run `aws/infra/up.sh $(just image-uri)` (e.g. `MAX_USERS=1000 aws/infra/up.sh $(just image-uri)`). A non-empty value wins; otherwise the current revision's value is kept. CI copies the latest revision, so the setting sticks.
- Anything else in `task-definition.json`: edit it, then `aws/infra/up.sh <current image>`.

## Deploy

1. Work on `dev`; push it. `.github/workflows/test.yml` runs check, lint, tests and JS tests.
2. `just release` (from the `dev` worktree): fast-forwards `main` and pushes; `deploy.yml` builds the arm64 image, registers a new `ergane-task` revision (copied from the latest, so settings stick), updates the service and waits until `/health` reports the new commit.
3. `just health`, `just logs`. A failed deployment rolls back (circuit breaker); `just status` shows it.
4. Rollback by hand: `aws/infra/up.sh <previous image>` (`aws ecr describe-images --repository-name ergane` lists them). Migrations only add tables, columns and indexes, but an older binary has never been tested against a newer schema: if it refuses to start, restore the snapshot taken before the deploy (Restore (a)).

Browsers get the new service worker on their next visit and show "Update available — Reload".

## Secrets and their rotation

Set any of them with `just secret NAME`, then `just restart` (ECS reads SSM at task start). `just secrets` lists what is set (lengths only).

| Secret | Rotating it means |
|---|---|
| `SESSION_SECRET` | Signs only the 10-minute OAuth state cookie. Sessions are random tokens hashed in the DB, so **nobody is signed out**; a login in flight during the restart fails and is retried. Rotate freely. To sign everyone out instead: `DELETE FROM sessions` on the shared DB (service at 0). |
| `GOOGLE_CLIENT_SECRET` | Create a new secret on the prod OAuth client in the Google Cloud console, `just secret GOOGLE_CLIENT_SECRET`, `just restart`, check a sign-in, then delete the old secret in the console. Existing sessions are unaffected. |
| `VAPID_PUBLIC_KEY` + `VAPID_PRIVATE_KEY` | Push subscriptions are bound to the public key: after rotation every device must **turn notifications on again** (Settings → Notifications). Generate with `just vapid-keygen`, set both, restart. Old subscriptions are refused by the push services (logged as `push: refused with status …`) and stay until removed: drop them all with `DELETE FROM push_subscriptions` on the shared DB (service at 0), which also prompts each device to subscribe again. In-page alerts keep working meanwhile. |

## Limits and abuse

- `MAX_USERS` (default 500) caps accounts; past it sign-up shows "Sign-ups are closed" and logs `sign-up refused, MAX_USERS (…) reached`. Existing users still sign in. Raise it after checking disk (`df -h /srv/pantheon` on the host): each tenant is capped at 100 MB, typical ones are well under 1 MB.
- Per-user caps, rate limits and body sizes are listed in the main `README.md`. A refused request is logged only as its status code, never with content.

## Uptime check

An external monitor on `https://ergane.omareloui.com/health` (healthchecks.io or UptimeRobot, 5-minute interval, alert by email). `/health` answers `{"status":"ok","commit":…}` and 503 when the shared DB is unreadable. Pantheon's status page (`MONITOR_APPS`) covers the host side.

## Backup

Pantheon snapshots the whole data volume daily (DLM), which covers the shared DB and every tenant file together. For a one-off consistent copy, on the host (`VACUUM INTO` reads through the WAL, so the app can keep running):

```bash
cd /srv/pantheon/ergane/data
out=/tmp/ergane-$(date +%F) && sudo mkdir -p $out/tenants
sudo sqlite3 ergane.db "VACUUM INTO '$out/ergane.db'"
for f in tenants/*.db; do sudo sqlite3 "$f" "VACUUM INTO '$out/$f'"; done
sudo tar -czf $out.tar.gz -C $out . && sudo rm -rf $out
```

The Amazon Linux host may not have `sqlite3`: `sudo dnf install -y sqlite`, or run the commands in a throwaway container (`sudo docker run --rm -it -v /srv/pantheon/ergane/data:/d -v /tmp:/tmp debian:trixie-slim sh`, then `apt-get update && apt-get install -y sqlite3`). Copy the archive off the host through a short-lived S3 bucket (see Restore).

## Integrity check

`aws/check-db.sh [dir]` runs `PRAGMA integrity_check` and `foreign_key_check` on `ergane.db` and every `tenants/*.db`, lists stray `-wal`/`-shm` files, and exits non-zero on any failure (it runs in a Debian container when the host has no `sqlite3`). Run it with the service at 0 or against a copy. To get it onto the host: `aws ssm start-session`, then paste it, or `curl -fsSLO https://raw.githubusercontent.com/omareloui/ergane/main/aws/check-db.sh`.

## Restore

Stale `-wal`/`-shm` files from another copy of a database corrupt the restored one: always remove them together with the `.db` they belong to.

### (a) Everything, from a snapshot

1. Find the snapshot of the pantheon data volume (policy in the pantheon repo): `aws ec2 describe-snapshots --owner-ids self --query 'reverse(sort_by(Snapshots,&StartTime))[:10].[SnapshotId,VolumeId,StartTime]' --output table`.
2. `just scale 0` and wait until `just status` shows 0 running.
3. Create a volume from the snapshot in the host's AZ, attach it as a second device, mount it read-only (`sudo mount -o ro /dev/nvme2n1 /mnt/restore`; check `lsblk`).
4. Copy the data dir over, without the old side files:
   ```bash
   cd /srv/pantheon/ergane && sudo mv data data.before-restore
   sudo cp -a /mnt/restore/ergane/data data      # the volume is mounted at /srv/pantheon: check the layout first
   sudo chown -R 1001:1001 data
   sudo sh check-db.sh /srv/pantheon/ergane/data
   ```
   (The snapshot was taken live, so `-wal` files in it belong to their databases: keep them; SQLite replays them on open. `check-db.sh` opens each file, which does that.)
5. `just scale 1`, `just health`, sign in. Then unmount, detach and delete the restore volume, and remove `data.before-restore` once you're sure.

Pantheon's README covers restoring the whole volume instead (all apps at once).

### (b) One user's tenant file

For one user whose data went wrong (their id is in the logs, e.g. `login user=<id>`), without touching anyone else:

1. Get their file from a snapshot (as in (a), steps 1 and 3) or a backup archive. A snapshot was taken live, so copy the `.db` **with** its `-wal` (if any) to a work dir and fold the WAL in there, leaving one self-contained file:
   ```bash
   mkdir -p /tmp/restore && sudo cp /mnt/restore/ergane/data/tenants/<id>.db* /tmp/restore/
   sudo sqlite3 /tmp/restore/<id>.db "PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode; PRAGMA integrity_check"
   sudo rm -f /tmp/restore/<id>.db-wal /tmp/restore/<id>.db-shm
   ```
   (A `VACUUM INTO` backup is already self-contained.)
2. `just scale 0` and wait for 0 running: the server must not have the file open.
3. On the host:
   ```bash
   cd /srv/pantheon/ergane/data/tenants
   sudo mv <id>.db /tmp/<id>.db.before-restore
   sudo rm -f <id>.db-wal <id>.db-shm
   sudo cp /tmp/restore/<id>.db <id>.db
   sudo chown 1001:1001 <id>.db
   ```
4. `just scale 1`. On start the server rebuilds the timer index from every tenant, so a pomodoro in the restored file is picked up. The user's sessions and push devices are in the shared DB and stay as they were.

The user's row in the shared DB must still exist (a tenant file without one is deleted by the startup orphan sweep). If the account itself was deleted, restore it with (a) instead.

### Getting a file onto the host

```bash
aws s3 mb s3://ergane-restore-<random>
aws s3 cp <file> s3://ergane-restore-<random>/
aws s3 presign s3://ergane-restore-<random>/<file> --expires-in 900
# on the host: sudo curl -fsSo <file> '<presigned url>'
aws s3 rb --force s3://ergane-restore-<random>
```

### Drill log

Run both drills against a copy at least once before opening sign-ups, and after any change to the storage layout. Record date, data size and timings here.

| Date | Drill | Files / size | Scale-to-0 → healthy | Notes |
|---|---|---|---|---|
| _pending_ | (a) snapshot | | | |
| _pending_ | (b) one tenant | | | |
