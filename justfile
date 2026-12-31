# Ergane tasks. `just` lists them.
# Blood runs in Docker (scripts/blood): the NixOS toolchain can't build the AWS-LC shims.

set shell := ["bash", "-euo", "pipefail", "-c"]

blood := "scripts/blood"
cluster := "pantheon"
service := "ergane-service"
health_url := "https://ergane.omareloui.com/health"

default:
    @just --list --unsorted

# --- Develop ---------------------------------------------------------------

# Serve on 127.0.0.1:3300 (reads .env)
run *args:
    {{ blood }} run {{ args }}

check:
    {{ blood }} check

lint *args:
    {{ blood }} lint {{ args }}

# Run tests; pass a path to run only related ones (`just test src/web/app.blood`)
test *args:
    {{ blood }} test {{ args }}

# What CI runs: fetch, then check/lint/test frozen, without network tests
ci:
    {{ blood }} pkg fetch
    {{ blood }} check --frozen
    {{ blood }} lint --frozen
    {{ blood }} test --frozen --skip-tag net

# Release binary at target/ergane
build:
    {{ blood }} build --release -o target/ergane

# Any other blood verb (`just blood pkg why sql`)
blood *args:
    {{ blood }} {{ args }}

# --- Image -----------------------------------------------------------------

# Build the production image for this machine's platform
image tag="local":
    docker build --build-arg GIT_SHA=$(git rev-parse HEAD) -t ergane:{{ tag }} .

# Run the production image on 127.0.0.1:3399 with a throwaway data dir
image-run tag="local":
    d=$(mktemp -d) && chmod 777 "$d" && echo "data: $d" && \
    docker run --rm -it --network host -e ADDR=127.0.0.1:3399 -v "$d:/app/data" ergane:{{ tag }}

# --- Production ------------------------------------------------------------

# Create/complete the AWS side (ECR, logs, secrets, task def, service); see aws/README.md.
# Never reads .env (local values). Prod settings come from the environment:
#   GOOGLE_CLIENT_ID=… just infra "$(just image-uri)"
infra image="":
    aws/infra/up.sh {{ image }}

# Image the service runs now (pass to `just infra` to change settings only)
image-uri:
    @aws ecs describe-task-definition --task-definition ergane-task --query 'taskDefinition.containerDefinitions[0].image' --output text

# Merge dev into main and push: deploys (run from the dev worktree)
release:
    git -C ../main merge --ff-only dev
    git -C ../main push origin main
    @echo "deploying: gh run watch \$(gh run list -w deploy.yml -L1 --json databaseId -q '.[0].databaseId')"

# Deployed commit
health:
    curl -fsS {{ health_url }} | jq .

# Service deployments and task counts
status:
    aws ecs describe-services --cluster {{ cluster }} --services {{ service }} \
      --query 'services[0].{desired:desiredCount,running:runningCount,deployments:deployments[].{status:status,rollout:rolloutState,taskDef:taskDefinition,running:runningCount}}'

# Tail CloudWatch logs (`just logs 1h` for history)
logs since="10m":
    aws logs tail /ecs/ergane --follow --since {{ since }}

# Scale the service (0 stops it)
scale n:
    aws ecs update-service --cluster {{ cluster }} --service {{ service }} --desired-count {{ n }} --query 'service.desiredCount'

# Restart with the same image (picks up changed SSM secrets)
restart:
    aws ecs update-service --cluster {{ cluster }} --service {{ service }} --force-new-deployment --query 'service.serviceName'

# Set an SSM secret (/ergane/NAME); `just restart` to apply
secret name:
    read -rsp "/ergane/{{ name }}: " v && echo && \
    aws ssm put-parameter --overwrite --type SecureString --name /ergane/{{ name }} --value "$v" --query Version
