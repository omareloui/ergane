#!/usr/bin/env bash
# Creates (or completes) ergane's part of the pantheon host: ECR repository, log group, secrets,
# task definition and service. The host itself (instance, data volume, Caddy, snapshots) is in
# the pantheon repo: run its host/up.sh first. Safe to re-run.
#
#   [NAME=value ...] aws/infra/up.sh [image]
#
# Never source the local .env for this: it holds the local OAuth client, not prod's.
#
# Secrets and keys (/ergane/* in SSM, like tyche's /tyche/*) are stored once and kept afterwards:
#   GOOGLE_CLIENT_ID                         from the environment, else taken over from the current
#                                            task definition (it used to live there); required
#   GOOGLE_CLIENT_SECRET                     from the environment; required
#   SESSION_SECRET                           from the environment, else 32 random bytes (base64)
#   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY      "unset" until Phase 5 generates them
# Change one later with `just secret NAME` (or `aws ssm put-parameter --overwrite`), then
# `just restart`: ECS reads them at task start.
#
# Plain settings (VAPID_SUBJECT, MAX_USERS) go into the task definition when an image is given: from the
# environment when non-empty, else kept from the current revision.
#
# With an image the task definition is registered with it; without one the existing task
# definition is kept (the first run needs an image, CI then pushes the next ones).
# DESIRED=0 creates the service stopped.
set -euo pipefail

cd "$(dirname "$0")"

IMAGE="${1:-}"
REGION="${AWS_REGION:-eu-central-1}"
DESIRED="${DESIRED:-1}"
CLUSTER=pantheon
SERVICE=ergane-service
FAMILY=ergane-task
CONTAINER=ergane-container

export AWS_REGION="$REGION" AWS_PAGER=""
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)

log() { printf '\033[1m==> %s\033[0m\n' "$*"; }

command -v jq >/dev/null || { echo "jq is required" >&2; exit 1; }

aws ecs describe-clusters --clusters "$CLUSTER" --query 'clusters[?status==`ACTIVE`].clusterName' --output text | grep -q . || {
  echo "no ECS cluster $CLUSTER: run host/up.sh of the pantheon repo first" >&2
  exit 1
}

if ! aws ecr describe-repositories --repository-names ergane >/dev/null 2>&1; then
  log "Creating the ECR repository"
  aws ecr create-repository --repository-name ergane --image-scanning-configuration scanOnPush=true >/dev/null
fi
aws ecr put-lifecycle-policy --repository-name ergane --lifecycle-policy-text file://ecr-lifecycle.json >/dev/null
aws logs create-log-group --log-group-name /ecs/ergane 2>/dev/null || true
aws logs put-retention-policy --log-group-name /ecs/ergane --retention-in-days 14

# --- Secrets (SSM), kept once there --------------------------------------
CURRENT=$(aws ecs describe-task-definition --task-definition "$FAMILY" --query taskDefinition --output json 2>/dev/null || true)
current_env() {
  [ -n "$CURRENT" ] || return 0
  jq -r --arg c "$CONTAINER" --arg n "$1" \
    '.containerDefinitions[] | select(.name == $c) | .environment[]? | select(.name == $n) | .value' <<<"$CURRENT"
}
for name in GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET SESSION_SECRET VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY; do
  aws ssm get-parameter --name "/ergane/$name" >/dev/null 2>&1 && continue
  type=SecureString
  [ "$name" = VAPID_PUBLIC_KEY ] && type=String
  value="${!name:-}"
  if [ -z "$value" ]; then
    case "$name" in
      GOOGLE_CLIENT_ID) value=$(current_env GOOGLE_CLIENT_ID) ;;
      SESSION_SECRET) value=$(openssl rand -base64 32) ;;
      VAPID_*) value=unset ;; # SSM values can't be empty; the app treats "unset" as missing.
    esac
  fi
  if [ -z "$value" ]; then
    echo "no /ergane/$name, put it with: just secret $name (or $name=... aws/infra/up.sh)" >&2
    exit 1
  fi
  log "Storing /ergane/$name"
  aws ssm put-parameter --name "/ergane/$name" --type "$type" --value "$value" >/dev/null
  unset value
done

# --- IAM: the task execution role reads the secrets -------------------------
aws iam put-role-policy --role-name ecsTaskExecutionRole --policy-name ergane-ssm-secrets \
  --policy-document "{
    \"Version\": \"2012-10-17\",
    \"Statement\": [{
      \"Effect\": \"Allow\",
      \"Action\": \"ssm:GetParameters\",
      \"Resource\": \"arn:aws:ssm:$REGION:$ACCOUNT:parameter/ergane/*\"
    }]
  }"

# --- Task definition and service --------------------------------------------
if [ -z "$IMAGE" ] && [ -z "$CURRENT" ]; then
  echo "no $FAMILY yet, pass an image: aws/infra/up.sh $ACCOUNT.dkr.ecr.$REGION.amazonaws.com/ergane:<tag>" >&2
  exit 1
fi
if [ -n "$IMAGE" ]; then
  log "Registering $FAMILY with $IMAGE"
  # Plain settings: a non-empty environment value wins, else the current revision's value, else empty.
  overrides='{}'
  for name in VAPID_SUBJECT MAX_USERS; do
    if [ -n "${!name:-}" ]; then value="${!name}"; else value=$(current_env "$name"); fi
    # MAX_USERS keeps the template's value until one is set (empty would mean "default" anyway).
    if [ "$name" = MAX_USERS ] && [ -z "$value" ]; then continue; fi
    overrides=$(jq --arg n "$name" --arg v "$value" '. + {($n): $v}' <<<"$overrides")
  done
  TASK_DEF_FILE=$(mktemp)
  trap 'rm -f "$TASK_DEF_FILE"' EXIT
  sed -e "s|__ACCOUNT__|$ACCOUNT|g" -e "s|__REGION__|$REGION|g" task-definition.json |
    jq --arg image "$IMAGE" --argjson env "$overrides" '
      .containerDefinitions |= map(
        .image = $image
        | .environment |= map(if $env[.name] != null then .value = $env[.name] else . end)
      )' >"$TASK_DEF_FILE"
  aws ecs register-task-definition --cli-input-json "file://$TASK_DEF_FILE" >/dev/null
fi
TASK_DEF=$(aws ecs describe-task-definition --task-definition "$FAMILY" --query taskDefinition.taskDefinitionArn --output text)

SERVICE_STATUS=$(aws ecs describe-services --cluster "$CLUSTER" --services "$SERVICE" --query 'services[0].status' --output text 2>/dev/null || true)
if [ "$SERVICE_STATUS" != "ACTIVE" ]; then
  log "Creating $SERVICE (desired $DESIRED)"
  aws ecs create-service --cluster "$CLUSTER" --service-name "$SERVICE" --task-definition "$TASK_DEF" \
    --desired-count "$DESIRED" --launch-type EC2 \
    --deployment-configuration 'minimumHealthyPercent=0,maximumPercent=100,deploymentCircuitBreaker={enable=true,rollback=true}' \
    >/dev/null
elif [ -n "$IMAGE" ]; then
  aws ecs update-service --cluster "$CLUSTER" --service "$SERVICE" --task-definition "$TASK_DEF" --desired-count "$DESIRED" >/dev/null
fi

log "Done"
echo "service: $SERVICE on $CLUSTER, https://ergane.omareloui.com"
