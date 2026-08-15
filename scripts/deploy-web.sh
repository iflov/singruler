#!/bin/sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="$(dirname -- "$SCRIPT_DIR")"

: "${WEB_BUCKET_NAME:?set WEB_BUCKET_NAME to the Terraform-managed web bucket}"
: "${NEXT_PUBLIC_API_BASE_URL:?set NEXT_PUBLIC_API_BASE_URL to the public HTTPS API origin}"

(
  cd "$REPO_ROOT/apps/web"
  corepack yarn install --frozen-lockfile
  corepack yarn build
)

gcloud storage rsync \
  --recursive \
  --delete-unmatched-destination-objects \
  "$REPO_ROOT/apps/web/out" \
  "gs://$WEB_BUCKET_NAME"

gcloud storage objects update \
  "gs://$WEB_BUCKET_NAME/index.html" \
  --cache-control='no-cache,max-age=0'

if [ -f "$REPO_ROOT/apps/web/out/404.html" ]; then
  gcloud storage objects update \
    "gs://$WEB_BUCKET_NAME/404.html" \
    --cache-control='no-cache,max-age=0'
fi
