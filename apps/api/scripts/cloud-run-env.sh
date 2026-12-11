#!/usr/bin/env bash
set -euo pipefail

# Push secrets and env vars to GCP Cloud Run for the f3-api service.
#
# Usage:
#   bash apps/api/scripts/cloud-run-env.sh --env staging
#   bash apps/api/scripts/cloud-run-env.sh --env prod
#
# Each environment is a separate GCP project. Secret names are identical in both
# projects; isolation comes from the project boundary.
#
# This script:
#   1. Creates/updates secrets in GCP Secret Manager
#   2. Updates the Cloud Run service to reference those secrets as env vars
#
# Requires:
#   - gcloud CLI authenticated (`gcloud auth login`)
#   - apps/api/.env.cloud-run.prod / apps/api/.env.cloud-run.staging populated

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ---------------------------------------------------------------------------
# Environment -> GCP project mapping
# ---------------------------------------------------------------------------
declare -A PROJECT_MAP=(
  [staging]="f3-api-app-staging"
  [prod]="f3-api-app"
)

SERVICE_NAME="f3-api"
REGION="us-central1"

# Env vars that map to GCP secrets (var name -> secret ID).
# Only genuinely sensitive values go here.
declare -A SECRET_MAP=(
  [API_KEY]="API_KEY"
  [AUTH_SECRET]="AUTH_SECRET"
  [DATABASE_URL]="DATABASE_URL"
  [EMAIL_SERVER]="EMAIL_SERVER"
  [PROXY_CLIENT_IP_SECRET]="PROXY_CLIENT_IP_SECRET"
  [STRAVA_CLIENT_SECRET]="STRAVA_CLIENT_SECRET"
  [TEST_DATABASE_URL]="TEST_DATABASE_URL"
)

# Per-environment env vars read from the env file (not sensitive, set as plain
# Cloud Run env vars). AUTH_TRUSTED_ISSUERS and AUTH_TRUSTED_CLIENT_IDS are
# required (checked after the env file is sourced): without either the API
# accepts no JWT, so admin and me can't call it.
ENV_FILE_VARS=(
  AUTH_TRUSTED_CLIENT_IDS
  AUTH_TRUSTED_ISSUERS
  STRAVA_CLIENT_ID
  EMAIL_ADMIN_DESTINATIONS
  EMAIL_FROM
  NEXT_PUBLIC_ADMIN_URL
  NEXT_PUBLIC_API_URL
  NEXT_PUBLIC_CHANNEL
  NEXT_PUBLIC_MAP_URL
)

# Plain env vars (hardcoded, same across environments).
declare -A PLAIN_VARS=(
  [NODE_ENV]="production"
)

# ---------------------------------------------------------------------------
# Parse flags
# ---------------------------------------------------------------------------
ENV_NAME=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --env)
      ENV_NAME="$2"
      shift 2
      ;;
    *)
      echo "Unknown argument: $1"
      echo "Usage: $0 --env <prod|staging>"
      exit 1
      ;;
  esac
done

if [[ -z "$ENV_NAME" ]]; then
  echo "Usage: $0 --env <prod|staging>"
  exit 1
fi

if [[ ! "${PROJECT_MAP[$ENV_NAME]+_}" ]]; then
  echo "Error: Unknown environment '$ENV_NAME'. Must be 'prod' or 'staging'."
  exit 1
fi

PROJECT="${PROJECT_MAP[$ENV_NAME]}"
ENV_FILE="$SCRIPT_DIR/../.env.cloud-run.$ENV_NAME"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Error: $ENV_FILE not found."
  echo "Copy .env.cloud-run.example and populate with $ENV_NAME values."
  exit 1
fi

# Source the env file.
unset PROXY_CLIENT_IP_SECRET STRAVA_CLIENT_SECRET "${ENV_FILE_VARS[@]}"
set -a
source "$ENV_FILE"
set +a

if [[ -z "${AUTH_TRUSTED_ISSUERS:-}" ]]; then
  echo "Error: AUTH_TRUSTED_ISSUERS is empty in $ENV_FILE."
  echo "Set it to the auth server origin(s) whose tokens the API accepts."
  exit 1
fi

if [[ -z "${AUTH_TRUSTED_CLIENT_IDS:-}" ]]; then
  echo "Error: AUTH_TRUSTED_CLIENT_IDS is empty in $ENV_FILE."
  echo "Set it to the OAUTH_CLIENT_ID values of apps/me and apps/admin."
  exit 1
fi

# The API trusts the client IP the map and admin proxies report only with this
# secret, so all three services need the same value.
proxy_secret="${PROXY_CLIENT_IP_SECRET:-}"
if [[ ${#proxy_secret} -lt 32 ]]; then
  echo "Error: PROXY_CLIENT_IP_SECRET in $ENV_FILE must be at least 32 characters." >&2
  echo "Use the same value in the api, map and admin env files." >&2
  exit 1
fi

echo "Environment:  $ENV_NAME"
echo "GCP Project:  $PROJECT"
echo "Service:      $SERVICE_NAME"
echo "Region:       $REGION"
echo "Env file:     $(readlink -f "$ENV_FILE")"
echo ""

# A failed describe is not an empty environment. Treating it as empty would
# skip removing an unset Strava setting and then print Done while it stays.
# Read it before any secret is pushed, so a failed read leaves Secret Manager
# unchanged.
if ! service_env="$(gcloud run services describe "$SERVICE_NAME" \
  --project "$PROJECT" \
  --region "$REGION" \
  --format='json(spec.template.spec.containers[0].env)')"; then
  echo "ERROR: Could not read env vars on $SERVICE_NAME." >&2
  echo "Not updating, so an unset Strava setting is not treated as one the service lacks." >&2
  exit 1
fi
service_has_env() {
  [[ "$service_env" == *"\"name\": \"$1\""* || "$service_env" == *"\"name\":\"$1\""* ]]
}

# ---------------------------------------------------------------------------
# Push secrets to Secret Manager
# ---------------------------------------------------------------------------
push_secret() {
  local var="$1" secret_id="$2" value="$3" project="$4" sa_email="$5"
  echo " [$var] Processing secret $secret_id..."

  if [[ -z "$value" ]]; then
    echo " [$var] Value not in environment. Skipping."
    return 0
  fi

  # Create secret if it doesn't exist.
  echo " [$var] Checking if secret exists."
  if ! gcloud secrets describe "$secret_id" --project "$project" &>/dev/null; then
    echo " [$var] Secret $secret_id does not exist. Creating."
    gcloud secrets create "$secret_id" --project "$project" --replication-policy="automatic" 2>/dev/null || true
    echo -n "$value" | gcloud secrets versions add "$secret_id" --project "$project" --data-file=-

    echo " [$var] Granting access to Cloud Run service account."
    gcloud secrets add-iam-policy-binding "$secret_id" \
      --project "$project" \
      --member "serviceAccount:${sa_email}" \
      --role "roles/secretmanager.secretAccessor" \
      --quiet > /dev/null || echo " [$var] WARNING: Failed to bind $secret_id"

    return 0
  fi

  echo " [$var] Secret already exists. Checking if update is needed."
  existing="$(gcloud secrets versions access latest --secret="$secret_id" --project "$project" 2>/dev/null)" || existing=""

  if [[ "$existing" == "$value" ]]; then
    echo " [$var] Value is unchanged. No action."
    return 0
  fi

  echo " [$var] Updating secret."
  echo -n "$value" | gcloud secrets versions add "$secret_id" --project "$project" --data-file=-

  # Delete all previous versions (keep only the one we just created).
  latest="$(gcloud secrets versions list "$secret_id" --project "$project" \
    --filter="state=ENABLED" --sort-by="~createTime" --limit=1 --format='value(name)' 2>/dev/null)"
  while IFS= read -r ver; do
    [[ -z "$ver" || "$ver" == "$latest" ]] && continue
    echo " [$var] Destroying old version: $ver"
    gcloud secrets versions destroy "$ver" --secret="$secret_id" --project="$project" --quiet 2>/dev/null || true
  done < <(gcloud secrets versions list "$secret_id" --project "$project" \
    --filter="state!=DESTROYED" --format='value(name)' 2>/dev/null)
}

echo ""
echo "Preparing Cloud Run service account email for granting secret permissions."

SA_EMAIL="$(gcloud run services describe "$SERVICE_NAME" \
  --project "$PROJECT" \
  --region "$REGION" \
  --format='value(spec.template.spec.serviceAccountName)' 2>/dev/null)" || SA_EMAIL=""

if [[ -z "$SA_EMAIL" ]]; then
  echo "Service $SERVICE_NAME not found in project $PROJECT. Defaulting to default Compute Engine service account."
  PROJECT_NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
  SA_EMAIL="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"
fi

# Run secret pushes in parallel.
PIDS=()
echo "Pushing secrets to GCP Secret Manager..."
for var in "${!SECRET_MAP[@]}"; do
  push_secret "$var" "${SECRET_MAP[$var]}" "${!var:-}" "$PROJECT" "$SA_EMAIL" &
  PIDS+=($!)
done
for pid in "${PIDS[@]}"; do wait "$pid"; done

# ---------------------------------------------------------------------------
# Update Cloud Run service with env vars and secret references
# ---------------------------------------------------------------------------
echo ""
echo "Updating Cloud Run service env vars and secret references..."

UPDATE_ARGS=()

# Plain env vars (hardcoded).
for var in "${!PLAIN_VARS[@]}"; do
  echo " [$var] Setting to ${PLAIN_VARS[$var]}"
  UPDATE_ARGS+=("${var}=${PLAIN_VARS[$var]}")
done

# Per-environment env vars (from env file, not secrets).
# --update-env-vars never removes a key. STRAVA_CLIENT_ID is optional, so an
# env file that drops it removes the value only when the service already has it.
# Removing a name the service has never had makes gcloud reject the update.
REMOVE_ENV_VARS=()
for var in "${ENV_FILE_VARS[@]}"; do
  value="${!var:-}"
  echo " [$var] Setting to $value"
  if [[ -n "$value" ]]; then
    UPDATE_ARGS+=("${var}=${value}")
  elif [[ "$var" == "STRAVA_CLIENT_ID" ]] && service_has_env "$var"; then
    REMOVE_ENV_VARS+=("$var")
  fi
done

# Secret-backed env vars. An unset Strava secret is not mapped: pointing Cloud
# Run at a secret that was never created fails the update. Once the service
# has the mapping, clearing the env file removes it.
SECRET_ARGS=()
REMOVE_SECRETS=()
for var in "${!SECRET_MAP[@]}"; do
  secret_id="${SECRET_MAP[$var]}"
  if [[ "$var" == "STRAVA_CLIENT_SECRET" && -z "${!var:-}" ]]; then
    if service_has_env "$var"; then
      echo " [$var] Unset. Removing it from the service."
      REMOVE_SECRETS+=("$var")
    else
      echo " [$var] Unset. Not mapping a secret that does not exist yet."
    fi
    continue
  fi
  echo " [$var] Mapping to secret $secret_id"
  SECRET_ARGS+=("${var}=${secret_id}:latest")
done

# ---------------------------------------------------------------------------
# Build the Cloud Run update command
# ---------------------------------------------------------------------------

echo ""
echo "Pushing updates to Cloud Run service $SERVICE_NAME in project $PROJECT."
REMOVE_FLAGS=()
if ((${#REMOVE_ENV_VARS[@]})); then
  REMOVE_FLAGS+=(--remove-env-vars "$(IFS=,; echo "${REMOVE_ENV_VARS[*]}")")
fi
if ((${#REMOVE_SECRETS[@]})); then
  REMOVE_FLAGS+=(--remove-secrets "$(IFS=,; echo "${REMOVE_SECRETS[*]}")")
fi
gcloud run services update "$SERVICE_NAME" \
  --project "$PROJECT" \
  --region "$REGION" \
  --update-env-vars "^::^$(printf '%s::' "${UPDATE_ARGS[@]}" | sed 's/::$//')" \
  --update-secrets "$(IFS=,; echo "${SECRET_ARGS[*]}")" \
  "${REMOVE_FLAGS[@]}" \
  --quiet

echo ""
echo "Done! Service $SERVICE_NAME in $PROJECT updated."