# AWS deployment

Ergane runs on the shared **pantheon** host (one `t4g` ECS host in `eu-central-1`, see the `pantheon` repo), next to the other apps:

- **Task** `ergane-task` (`networkMode: host`, ARM64): `ergane-container` on `127.0.0.1:3300`. Caddy (pantheon's `edge-task`) serves `https://ergane.omareloui.com` and proxies to it.
- **Data**: `/srv/pantheon/ergane/data` on the pantheon data volume → `/app/data/ergane.db` (SQLite, WAL). Pantheon's daily snapshot policy covers it.
- **Env** (task definition): `ADDR=127.0.0.1:3300`, `DB_PATH`, `ERGANE_ORIGIN=https://ergane.omareloui.com`, `VAPID_SUBJECT`, `CONTACT_EMAIL`, `LOG=info`. The image sets `LOG_FORMAT=json`, `STATIC_DIR=/app/static` and `GIT_SHA`.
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
- A plain setting (`VAPID_SUBJECT`): set it in the environment and re-run `aws/infra/up.sh <current image>`. A non-empty value wins; otherwise the current revision's value is kept. CI copies the latest revision, so the setting sticks.
- Anything else in `task-definition.json`: edit it, then `aws/infra/up.sh <current image>`.

## Backup

Pantheon snapshots the whole data volume daily. For a one-off consistent copy of the database, on the host:

```bash
cd /srv/pantheon/ergane/data
sudo sqlite3 ergane.db "VACUUM INTO '/tmp/ergane-$(date +%F).db'"
```

The Amazon Linux host may not have `sqlite3`: `sudo dnf install -y sqlite`, or run it in a throwaway container: `sudo docker run --rm -v /srv/pantheon/ergane/data:/d -v /tmp:/out debian:trixie-slim sh -c 'apt-get update -qq && apt-get install -yqq sqlite3 >/dev/null && sqlite3 /d/ergane.db "VACUUM INTO '\''/out/ergane-backup.db'\''"'`. `VACUUM INTO` reads through the WAL, so the app can keep running. Copy it off the host through a short-lived S3 bucket (below).

## Restore

Restoring the whole data volume from a snapshot is in pantheon's README. For ergane alone, get a copy (`VACUUM INTO` output, or `ergane.db` from a volume restored from a snapshot) to the host:

```bash
aws s3 mb s3://ergane-restore-<random>
aws s3 cp ergane.db s3://ergane-restore-<random>/ergane.db
aws s3 presign s3://ergane-restore-<random>/ergane.db --expires-in 900
```

Scale the service to 0 (`aws ecs update-service --cluster pantheon --service ergane-service --desired-count 0`), wait for the task to stop, then on the host:

```bash
cd /srv/pantheon/ergane/data
# stale -wal/-shm files from the old database would corrupt the restored one
sudo rm -f ergane.db ergane.db-wal ergane.db-shm
sudo curl -fsSo ergane.db '<presigned url>'
sudo chown 1001:1001 ergane.db
```

Scale back to 1 and delete the bucket (`aws s3 rb --force s3://ergane-restore-<random>`).
