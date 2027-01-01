#!/usr/bin/env bash
set -euo pipefail

# Push secrets and env vars to GCP Cloud Run for the f3-auth3 service, the
# OpenID Connect provider.
#
# Usage:
#   bash apps/auth/scripts/cloud-run-env.sh --env staging   # reads .env.cloud-run.staging → project f3-authentication-staging
#   bash apps/auth/scripts/cloud-run-env.sh --env prod      # reads .env.cloud-run.prod    → project f3-authentication
#
# Each environment is a separate GCP project. Secret names are identical in both
# projects — isolation comes from the project boundary.
#
# This script:
#   1. Creates/updates the provider's own secret in GCP Secret Manager
#   2. Updates the Cloud Run service to reference its secrets as env vars and
#      removes the variables the provider no longer reads
#
# Because of (2), run it only once the provider's release is live in the
# environment; the README's Deployment section has the order.
#
# Requires:
#   - gcloud CLI authenticated (`gcloud auth login`)
#   - .env.cloud-run.prod / .env.cloud-run.staging populated from
#     .env.cloud-run.example
#   - the f3-auth3 service already deployed once (the final update needs it)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/gcloud-env-vars.sh
source "$SCRIPT_DIR/lib/gcloud-env-vars.sh"

# ---------------------------------------------------------------------------
# Environment → GCP project mapping
# ---------------------------------------------------------------------------
declare -A PROJECT_MAP=(
  [staging]="f3-authentication-staging"
  [prod]="f3-authentication"
)

SERVICE_NAME="f3-auth3"
REGION="us-central1"

# Secrets this service OWNS: pushed here. Only the provider reads
# BETTER_AUTH_SECRET. It encrypts the stored signing keys, so an existing value
# is never replaced unless ROTATE_BETTER_AUTH_SECRET=1 is set, and earlier
# versions are kept for a rollback. A secret that exists with no enabled
# version stops the script until RECOVER_BETTER_AUTH_SECRET=1 is set.
declare -A SECRET_MAP=(
  [BETTER_AUTH_SECRET]="better-auth-secret"
)

# Secrets this service only REFERENCES. The f3-auth service in the same
# project reads the same secret ids, so this script never pushes a value for
# them: pushing would rotate a secret another service depends on.
declare -A REFERENCED_SECRET_MAP=(
  [DATABASE_HOST]="database-host"
  [DATABASE_USER]="database-user"
  [DATABASE_PASSWORD]="database-password"
  [DATABASE_NAME]="database-name"
  [EMAIL_SERVER]="email-server"
)

# Per-environment env vars read from the env file (not sensitive, set as plain
# Cloud Run env vars). All are required.
ENV_FILE_VARS=(
  F3_CHANNEL
  BETTER_AUTH_URL
  F3_API_AUDIENCE
  EMAIL_FROM
)

# Plain env vars (hardcoded, same across environments)
declare -A PLAIN_VARS=(
  [NODE_ENV]="production"
)

# Variables the provider no longer reads. Cloud Run keeps a variable that
# --update-env-vars leaves out, so remove them explicitly.
REMOVED_ENV_VARS=(
  AUTH_USE_BETTER_AUTH
  NEXTAUTH_URL
  NEXT_PUBLIC_AUTH_URL
  NEXT_PUBLIC_API_URL
  APPS_DIRECTORY_ENABLED
  APPS_DIRECTORY_URL
)
REMOVED_SECRET_VARS=(
  AUTH_SECRET
  AUTH_JWT_PRIVATE_KEY
  API_KEY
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

# Source the env file. Every value must come from the file rather than an
# inherited shell value.
unset F3_CHANNEL BETTER_AUTH_URL F3_API_AUDIENCE EMAIL_FROM BETTER_AUTH_SECRET
set -a
source "$ENV_FILE"
set +a

if [[ "${F3_CHANNEL:-}" != "$ENV_NAME" ]]; then
  echo "Error: F3_CHANNEL in $ENV_FILE must be '$ENV_NAME' for --env $ENV_NAME." >&2
  exit 1
fi

# The provider refuses to start without it (src/env.ts asks for 32+
# characters), so a missing or short value fails here instead of at deploy.
if [[ -z "${BETTER_AUTH_SECRET:-}" ]]; then
  echo "Error: BETTER_AUTH_SECRET is not set in $ENV_FILE." >&2
  exit 1
fi
if (( ${#BETTER_AUTH_SECRET} < 32 )); then
  echo "Error: BETTER_AUTH_SECRET in $ENV_FILE must be at least 32 characters." >&2
  exit 1
fi

echo "Environment:  $ENV_NAME"
echo "GCP Project:  $PROJECT"
echo "Service:      $SERVICE_NAME"
echo "Region:       $REGION"
echo "Env file:     $ENV_FILE"
echo ""

# ---------------------------------------------------------------------------
# Push secrets to Secret Manager
# ---------------------------------------------------------------------------
push_secret() {
  local var="$1" secret_id="$2" value="$3" project="$4" sa_email="$5"
  echo " [$var] Processing secret $secret_id..."

  # Create the secret only when Secret Manager says it doesn't exist. Any
  # other failed lookup, or a failed create (someone else just made it),
  # stops the script: adding a first version to a secret that already holds
  # one would make the stored signing keys unreadable.
  echo " [$var] Checking if secret exists."
  local describe_err
  if ! describe_err="$(gcloud secrets describe "$secret_id" --project "$project" 2>&1 >/dev/null)"; then
    if [[ "$describe_err" != *NOT_FOUND* ]]; then
      echo " [$var] ERROR: Could not look up $secret_id; nothing was changed." >&2
      exit 1
    fi
    if [[ -z "$value" ]]; then
      echo " [$var] Value not in environment. Skipping."
      return 0
    fi

    echo " [$var] Secret $secret_id does not exist. Creating."
    gcloud secrets create "$secret_id" --project "$project" --replication-policy="automatic" \
      || { echo " [$var] ERROR: Could not create $secret_id; nothing was added. Run the script again." >&2; exit 1; }
    echo -n "$value" | gcloud secrets versions add "$secret_id" --project "$project" --data-file=- \
      || { echo " [$var] ERROR: Could not add the first version of $secret_id. The next run stops until you recover it (see its message)." >&2; exit 1; }

    echo " [$var] Granting access to Cloud Run service account."
    gcloud secrets add-iam-policy-binding "$secret_id" \
      --project "$project" \
      --member "serviceAccount:${sa_email}" \
      --role "roles/secretmanager.secretAccessor" \
      --quiet > /dev/null || { echo " [$var] ERROR: Failed to bind $secret_id" >&2; exit 1; }

    return 0
  fi

  # Secret already exists (e.g. created by hand in Secret Manager). Bind the
  # service account every run, not just on creation, since a manually-created
  # secret may not have granted it access yet.
  echo " [$var] Granting access to Cloud Run service account."
  gcloud secrets add-iam-policy-binding "$secret_id" \
    --project "$project" \
    --member "serviceAccount:${sa_email}" \
    --role "roles/secretmanager.secretAccessor" \
    --quiet > /dev/null || { echo " [$var] ERROR: Failed to bind $secret_id" >&2; exit 1; }

  if [[ -z "$value" ]]; then
    echo " [$var] Value not in environment. Skipping version update."
    return 0
  fi

  echo " [$var] Secret already exists. Checking if update is needed."
  # A read that fails must stop the script: taken as "no value", it would let
  # the guard below replace a stored secret.
  local enabled
  enabled="$(gcloud secrets versions list "$secret_id" --project "$project" --filter=state:ENABLED --limit=1 --format='value(name)')" \
    || { echo " [$var] ERROR: Could not list the versions of $secret_id; nothing was changed." >&2; exit 1; }
  # A secret with no enabled version is an interrupted setup (the create
  # went through, the first version didn't), another run of this script that
  # is between those two steps right now, or a secret whose versions were
  # disabled or destroyed. Only a person can tell those apart, so stop:
  # adding a version here could encrypt the signing keys with a value the
  # other run, or a version someone meant to re-enable, doesn't match.
  if [[ -z "$enabled" && "${RECOVER_BETTER_AUTH_SECRET:-}" != "1" ]]; then
    echo " [$var] ERROR: $secret_id exists but has no enabled version; nothing was changed." >&2
    echo " [$var] An earlier run may have stopped after creating it, another run may be in progress, or its versions were disabled or destroyed." >&2
    echo " [$var] If a disabled version holds the value the stored signing keys were encrypted with, enable that version instead (gcloud secrets versions enable)." >&2
    echo " [$var] Otherwise, only once no other run is going and the provider's jwks table is empty (select count(*) from identity.jwks), run again with RECOVER_BETTER_AUTH_SECRET=1." >&2
    exit 1
  fi
  existing=""
  if [[ -n "$enabled" ]]; then
    existing="$(gcloud secrets versions access latest --secret="$secret_id" --project "$project")" \
      || { echo " [$var] ERROR: Could not read $secret_id; nothing was changed." >&2; exit 1; }
  fi

  if [[ "$existing" == "$value" ]]; then
    echo " [$var] Value is unchanged. No action."
    return 0
  fi

  if [[ -n "$existing" && "${ROTATE_BETTER_AUTH_SECRET:-}" != "1" ]]; then
    echo " [$var] ERROR: $secret_id already holds a different value. Replacing it makes the stored signing keys unreadable; set ROTATE_BETTER_AUTH_SECRET=1 only for a planned rotation." >&2
    exit 1
  fi

  echo " [$var] Adding a new version. Earlier versions are kept for a rollback."
  echo -n "$value" | gcloud secrets versions add "$secret_id" --project "$project" --data-file=-
}

# ---------------------------------------------------------------------------
# Build the plain env-var argument first, so a value join_env_vars rejects
# stops the script before any secret version is added or destroyed.
# ---------------------------------------------------------------------------
echo ""
echo "Preparing Cloud Run env vars..."

UPDATE_ARGS=()
REMOVE_ARGS=()

# Plain env vars (hardcoded)
for var in "${!PLAIN_VARS[@]}"; do
  echo " [$var] Setting to ${PLAIN_VARS[$var]}"
  UPDATE_ARGS+=("${var}=${PLAIN_VARS[$var]}")
done

# Per-environment env vars (from env file, not secrets)
for var in "${ENV_FILE_VARS[@]}"; do
  value="${!var:-}"
  if [[ -z "$value" ]]; then
    echo "Error: $var is not set in $ENV_FILE." >&2
    exit 1
  fi
  echo " [$var] Setting to $value"
  UPDATE_ARGS+=("${var}=${value}")
done

for var in "${REMOVED_ENV_VARS[@]}"; do
  echo " [$var] Removing from the service"
  REMOVE_ARGS+=("$var")
done

# "|" instead of a comma join so a comma inside EMAIL_FROM stays in the value
# (see lib/gcloud-env-vars.sh).
ENV_VARS_ARG="$(join_env_vars "|" "${UPDATE_ARGS[@]}")"

# Get the Cloud Run service account to grant secret access. A service with no
# account of its own runs as the Compute Engine default account. The service
# must already exist: the final `gcloud run services update` needs it, so the
# script stops before granting anything when it doesn't.
echo ""
echo "Preparing Cloud Run service account email for granting secret permissions."

SA_LOOKUP_ERR="$(mktemp)"
if SA_EMAIL="$(gcloud run services describe "$SERVICE_NAME" \
  --project "$PROJECT" \
  --region "$REGION" \
  --format='value(spec.template.spec.serviceAccountName)' 2>"$SA_LOOKUP_ERR")"; then
  :
elif grep -qi 'not found' "$SA_LOOKUP_ERR"; then
  rm -f "$SA_LOOKUP_ERR"
  echo "ERROR: Cloud Run service $SERVICE_NAME does not exist in $PROJECT. Deploy it once first; nothing was changed." >&2
  exit 1
else
  # Some other failure (permissions, API outage, ...). Don't silently treat
  # this the same as "doesn't exist yet": that would grant the broad
  # Compute Engine default SA access to every referenced secret below
  # (database credentials, AUTH_JWT_PRIVATE_KEY) even though the service
  # and its real, narrower SA may already exist.
  cat "$SA_LOOKUP_ERR" >&2
  rm -f "$SA_LOOKUP_ERR"
  echo "ERROR: Failed to look up Cloud Run service $SERVICE_NAME (not a 'does not exist' error -- see above)." >&2
  exit 1
fi
rm -f "$SA_LOOKUP_ERR"

if [[ -z "$SA_EMAIL" ]]; then
  echo "Service $SERVICE_NAME has no service account of its own. Using the default Compute Engine service account."
  PROJECT_NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
  SA_EMAIL="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"
fi

# Run secret pushes in parallel
PIDS=()
echo "Pushing secrets to GCP Secret Manager..."
for var in "${!SECRET_MAP[@]}"; do
  push_secret "$var" "${SECRET_MAP[$var]}" "${!var:-}" "$PROJECT" "$SA_EMAIL" &
  PIDS+=($!)
done
for pid in "${PIDS[@]}"; do
  wait "$pid" || { echo "ERROR: a secret push failed (see above); the service was not updated." >&2; exit 1; }
done


# ---------------------------------------------------------------------------
# Update Cloud Run service with env vars and secret references
# ---------------------------------------------------------------------------
echo ""
echo "Updating Cloud Run service env vars and secret references..."

# Secret-backed env vars: owned (pushed above) and referenced (never pushed
# here) are wired into Cloud Run the same way.
SECRET_ARGS=()
for var in "${!SECRET_MAP[@]}"; do
  secret_id="${SECRET_MAP[$var]}"
  echo " [$var] Mapping to secret $secret_id"
  SECRET_ARGS+=("${var}=${secret_id}:latest")
done
for var in "${!REFERENCED_SECRET_MAP[@]}"; do
  secret_id="${REFERENCED_SECRET_MAP[$var]}"
  echo " [$var] Mapping to secret $secret_id (referenced, owned by f3-auth)"
  # This service's runtime account may differ from f3-auth's, so grant it
  # access without pushing a version.
  gcloud secrets add-iam-policy-binding "$secret_id" \
    --project "$PROJECT" \
    --member "serviceAccount:${SA_EMAIL}" \
    --role "roles/secretmanager.secretAccessor" \
    --quiet > /dev/null || { echo " [$var] ERROR: Failed to bind $secret_id" >&2; exit 1; }
  SECRET_ARGS+=("${var}=${secret_id}:latest")
done

# ---------------------------------------------------------------------------
# Build the Cloud Run update command
# ---------------------------------------------------------------------------

echo ""
echo "Pushing updates to Cloud Run service $SERVICE_NAME in project $PROJECT."
REMOVE_FLAGS=(
  --remove-env-vars "$(IFS=,; echo "${REMOVE_ARGS[*]}")"
  --remove-secrets "$(IFS=,; echo "${REMOVED_SECRET_VARS[*]}")"
)
gcloud run services update "$SERVICE_NAME" \
    --project "$PROJECT" \
    --region "$REGION" \
    --update-env-vars "$ENV_VARS_ARG" \
    "${REMOVE_FLAGS[@]}" \
    --update-secrets "$(IFS=,; echo "${SECRET_ARGS[*]}")" \
    --quiet

echo ""
echo "Done! Service $SERVICE_NAME in $PROJECT updated."
