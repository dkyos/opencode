#!/usr/bin/env bash
# Sets up the hub in a Google Cloud project of its own (safe to re-run). Settings: deploy/config.env.
#
# Usage:
#   ./setup.sh plan     only shows what there would be, and every command; calls nothing (the default)
#   ./setup.sh apply    does it, builds and deploys
#   ./setup.sh access   the last part alone: the scheduler

set -euo pipefail
export CLOUDSDK_CORE_DISABLE_PROMPTS=1 # a question nobody sees would stop it for good

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "${HERE}/../../.." && pwd)"
# shellcheck disable=SC1091
[[ -f "${HERE}/config.env" ]] && set -a && . "${HERE}/config.env" && set +a
MODE="${1:-plan}"
[[ "${MODE}" =~ ^(plan|apply|access)$ ]] || { grep -E '^#( |$)' "$0" | sed 's/^# \{0,1\}//'; exit 2; }

R="${REGION:-asia-northeast1}"
if [[ "${MODE}" == plan ]]; then
  P="${PROJECT:-PROJECT}" ADMINS="${ADMIN_EMAILS:-ADMIN_EMAILS}" NUM="NUMBER"
  C1="${APP_CLIENT:-APP_CLIENT}" C2="${ADMIN_CLIENT:-ADMIN_CLIENT}"
else
  # Never the project gcloud happens to be set to.
  P="${PROJECT:?PROJECT required (deploy/config.env)}"
  ADMINS="${ADMIN_EMAILS:?ADMIN_EMAILS required (deploy/config.env)}"
  C1="${APP_CLIENT:?APP_CLIENT required (deploy/config.env)}"
  C2="${ADMIN_CLIENT:?ADMIN_CLIENT required (deploy/config.env)}"
  # What a page made by an agent gets out of Google for the app must not open the admins' pages.
  [[ "${C1}" != "${C2}" ]] || { echo "each service needs an OAuth client of its own"; exit 1; }
  NUM="$(gcloud projects describe "${P}" --format='value(projectNumber)')"
fi
sa() { echo "$1@${P}.iam.gserviceaccount.com"; }

part() { printf '\n── %s\n' "$1"; }
run() {
  if [[ "${MODE}" != plan ]]; then "$@"; return; fi
  printf '  '
  printf '%q ' "$@"
  printf '\n'
}
# there <describe command…>: whether it is there already. In a plan nothing is.
there() { [[ "${MODE}" != plan ]] && "$@" --project="${P}" --format=none >/dev/null 2>&1; }
grant() { run gcloud projects add-iam-policy-binding "${P}" --member="serviceAccount:$(sa "$1")" --role="$2" --condition="${3:-None}" --quiet --format=none; }

if [[ "${MODE}" == plan ]]; then
  cat <<TEXT
Project ${P}, region ${R}. Nothing is called or changed by this.

What there will be:
  Cloud Run      hub, hub-admin               open to the internet; they sign people in with Google
                 hub-service, connect, connect-mcp
                                              open to the internet; each caller shows a key or token of its own
                 cell-…                       one per person, made at their first sign-in; off while unused
  Firestore      databases agent-hub, connect sealed with keys in Secret Manager; protected against deletion
  Cloud Storage  ${P}-cells                the state of the cells, with older versions
  Secrets        hub--SIGN_KEY, hub--PUBLIC_KEY, hub--STORE_KEY, hub--SERVICE_KEY, connect--MASTER_KEY
  Artifacts      repository agent
  Scheduler      hub-tick, every five minutes

Accounts and what they may do:
  hub-run          make, change, delete and call every Cloud Run service of the project, act as cell-run,
                   database agent-hub, the bucket, its secrets, read images
  hub-service-run  call Cloud Run services, Vertex AI, database agent-hub, the bucket, its secrets
  connect-run      database connect, its secrets
  cell-run         nothing: the agents' shells can use it
  hub-wake         nothing; hub-service knows it
  hub-build        deploy Cloud Run services, act as hub-run, hub-service-run and connect-run, write images and logs

Running cost at the list prices of Cloud Run in Tokyo (read 2026-12-26), before the free tier:
  a cell that is on    \$0.079 an hour (1 vCPU, 2 GiB). It is on while somebody looks at the app or it works, and some minutes after
  for example          3 people, 2 hours on 20 days: \$9.50 a month;  30 people, 8 hours on 22 days: \$420 a month
  hub, hub-service     \$0.095 an hour each (1 vCPU, 1 GiB) while somebody looks at the app or a model answers
  besides              models (all together \$500 a month at first, set on the admins' pages), builds, storage, network
TEXT
fi

if [[ "${MODE}" == apply ]]; then
  # The hub may change every service here: one it did not make has no place in the project.
  running="$(gcloud services list --enabled --project="${P}" --filter=config.name=run.googleapis.com --format='value(config.name)')"
  if [[ -n "${running}" ]]; then
    all="$(gcloud run services list --project="${P}" --format='value(metadata.name)')"
    others="$(grep -vE '^(hub|hub-admin|hub-service|connect|connect-mcp|cell-c[a-f0-9]{16})?$' <<<"${all}" || true)"
    [[ -z "${others}" ]] || { echo "✗ ${P} has other Cloud Run services; use a project of its own: ${others//$'\n'/ }" >&2; exit 1; }
  fi
fi

if [[ "${MODE}" != access ]]; then
  part "APIs"
  run gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
    secretmanager.googleapis.com firestore.googleapis.com storage.googleapis.com \
    aiplatform.googleapis.com cloudscheduler.googleapis.com cloudresourcemanager.googleapis.com --project="${P}"

  part "Accounts"
  made=
  for name in hub-run hub-service-run connect-run cell-run hub-wake hub-build; do
    there gcloud iam service-accounts describe "$(sa "${name}")" && continue
    # No more than five a minute are allowed in a project.
    run gcloud iam service-accounts create "${name}" --project="${P}" --format=none ||
      { sleep 65; run gcloud iam service-accounts create "${name}" --project="${P}" --format=none; }
    made=1
  done
  [[ "${MODE}" == plan || -z "${made}" ]] || sleep 10 # new accounts take a moment to show up

  part "Artifact Registry"
  there gcloud artifacts repositories describe agent --location="${R}" ||
    run gcloud artifacts repositories create agent --repository-format=docker --location="${R}" --project="${P}" --format=none

  part "Firestore"
  for name in agent-hub connect; do
    there gcloud firestore databases describe --database="${name}" ||
      run gcloud firestore databases create --database="${name}" --location="${R}" --type=firestore-native --delete-protection --project="${P}" --format=none
  done
  for collection in audit signed-out; do
    run gcloud firestore fields ttls update expires --collection-group="${collection}" --enable-ttl --async --database=agent-hub --project="${P}" --format=none
  done
  for collection in approvals log logins locks; do
    run gcloud firestore fields ttls update expires --collection-group="${collection}" --enable-ttl --async --database=connect --project="${P}" --format=none
  done

  part "Bucket (no soft delete: what an admin deletes is to be gone)"
  B="gs://${P}-cells"
  there gcloud storage buckets describe "${B}" ||
    run gcloud storage buckets create "${B}" --location="${R}" --uniform-bucket-level-access --public-access-prevention --soft-delete-duration=0 --project="${P}" --format=none
  run gcloud storage buckets update "${B}" --versioning --soft-delete-duration=0 --lifecycle-file="${HERE}/lifecycle.json" --format=none
  for name in hub-run hub-service-run; do
    run gcloud storage buckets add-iam-policy-binding "${B}" --member="serviceAccount:$(sa "${name}")" --role=roles/storage.objectUser --format=none
  done

  part "Secrets"
  run bun "${HERE}/secrets.ts" "${P}"
  secret() { run gcloud secrets add-iam-policy-binding "$1" --member="serviceAccount:$(sa "$2")" --role=roles/secretmanager.secretAccessor --project="${P}" --format=none; }
  for name in hub-run hub-service-run; do
    for key in SIGN_KEY STORE_KEY SERVICE_KEY; do secret "hub--${key}" "${name}"; done
  done
  for key in hub--PUBLIC_KEY hub--SERVICE_KEY connect--MASTER_KEY; do secret "${key}" connect-run; done
  if [[ -n "${GOOGLE_CLIENT:-}" ]]; then
    # Made in the console with the client, so it is put in by hand and never passes through here.
    [[ "${MODE}" == plan ]] || there gcloud secrets versions describe latest --secret=connect--GOOGLE_SECRET ||
      { echo "✗ put the secret of GOOGLE_CLIENT into connect--GOOGLE_SECRET first (deploy/config.env.example)" >&2; exit 1; }
    secret connect--GOOGLE_SECRET connect-run
  fi

  part "Rights"
  PERMISSIONS=run.services.create,run.services.get,run.services.list,run.services.update,run.services.delete,run.operations.get
  if there gcloud iam roles describe hubCells; then
    run gcloud iam roles update hubCells --permissions="${PERMISSIONS}" --project="${P}" --quiet --format=none
  else
    run gcloud iam roles create hubCells --title="hub: makes the cells" --permissions="${PERMISSIONS}" --project="${P}" --format=none
  fi
  only() { echo "title=$1-database-only,expression=resource.name == \"projects/${P}/databases/$1\""; }
  grant hub-run "projects/${P}/roles/hubCells"
  grant hub-run roles/run.invoker
  grant hub-run roles/datastore.user "$(only agent-hub)"
  grant hub-service-run roles/run.invoker
  grant hub-service-run roles/aiplatform.user
  grant hub-service-run roles/datastore.user "$(only agent-hub)"
  grant connect-run roles/datastore.user "$(only connect)"
  grant hub-build roles/run.admin
  grant hub-build roles/logging.logWriter
  grant hub-build roles/storage.objectViewer
  run gcloud artifacts repositories add-iam-policy-binding agent --location="${R}" --member="serviceAccount:$(sa hub-build)" --role=roles/artifactregistry.writer --project="${P}" --format=none
  run gcloud artifacts repositories add-iam-policy-binding agent --location="${R}" --member="serviceAccount:$(sa hub-run)" --role=roles/artifactregistry.reader --project="${P}" --format=none
  run gcloud iam service-accounts add-iam-policy-binding "$(sa cell-run)" --member="serviceAccount:$(sa hub-run)" --role=roles/iam.serviceAccountUser --project="${P}" --format=none
  for name in hub-run hub-service-run connect-run; do
    run gcloud iam service-accounts add-iam-policy-binding "$(sa "${name}")" --member="serviceAccount:$(sa hub-build)" --role=roles/iam.serviceAccountUser --project="${P}" --format=none
  done

  part "Build and deploy"
  run gcloud builds submit --config="${ROOT}/packages/agent-hub/deploy/cloudbuild.yaml" \
    --substitutions="^;^_REGION=${R};_ADMIN_EMAILS=${ADMINS};_APP_CLIENT=${C1};_ADMIN_CLIENT=${C2};_APP_URL=${APP_URL:-};_ADMIN_URL=${ADMIN_URL:-};_GOOGLE_CLIENT=${GOOGLE_CLIENT:-};_OPENWIKI_URL=${OPENWIKI_URL:-}" --project="${P}" "${ROOT}"
fi

part "Scheduler"
URL="https://hub-service-${NUM}.${R}.run.app"
verb=create
there gcloud scheduler jobs describe hub-tick --location="${R}" && verb=update
run gcloud scheduler jobs "${verb}" http hub-tick --location="${R}" --project="${P}" --format=none \
  --schedule="*/5 * * * *" --time-zone=Asia/Seoul --uri="${URL}/tick" --http-method=POST --attempt-deadline=5m \
  --oidc-service-account-email="$(sa hub-wake)" --oidc-token-audience="${URL}"

part "Then"
echo "  the app         ${APP_URL:-https://hub-${NUM}.${R}.run.app}"
echo "  connections, and for admins  ${ADMIN_URL:-https://hub-admin-${NUM}.${R}.run.app}"
