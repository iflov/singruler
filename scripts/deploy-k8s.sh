#!/bin/sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="$(dirname -- "$SCRIPT_DIR")"
K8S_ROOT="$REPO_ROOT/infra/k8s"
NAMESPACE=vocal-log
REGION="${REGION:-asia-northeast3}"
RAG_FAKE_PROVIDERS="${RAG_FAKE_PROVIDERS:-false}"

: "${GCP_PROJECT_ID:?set GCP_PROJECT_ID to the existing GKE project}"
: "${DEPLOY_TAG:?set DEPLOY_TAG to an immutable image tag such as a git SHA}"
: "${API_DOMAIN:?set API_DOMAIN to the DNS name used by the GKE managed certificate}"
: "${WEB_ORIGIN:?set WEB_ORIGIN to the public HTTPS web origin}"
: "${AUDIO_BUCKET_NAME:?set AUDIO_BUCKET_NAME to the Terraform-managed audio bucket}"

case "$RAG_FAKE_PROVIDERS" in
  true | false) ;;
  *)
    echo "RAG_FAKE_PROVIDERS must be true or false" >&2
    exit 1
    ;;
esac

API_IMAGE="${API_IMAGE:-$REGION-docker.pkg.dev/$GCP_PROJECT_ID/docker/singruler-api:$DEPLOY_TAG}"
WORKER_AUDIO_IMAGE="${WORKER_AUDIO_IMAGE:-$REGION-docker.pkg.dev/$GCP_PROJECT_ID/docker/singruler-worker-audio:$DEPLOY_TAG}"
WORKER_RAG_IMAGE="${WORKER_RAG_IMAGE:-$REGION-docker.pkg.dev/$GCP_PROJECT_ID/docker/singruler-worker-rag:$DEPLOY_TAG}"

for value in "$GCP_PROJECT_ID" "$API_DOMAIN" "$WEB_ORIGIN" "$AUDIO_BUCKET_NAME" "$API_IMAGE" "$WORKER_AUDIO_IMAGE" "$WORKER_RAG_IMAGE"; do
  case "$value" in
    *'|'* | *'&'*)
      echo "deployment values must not contain | or &: $value" >&2
      exit 1
      ;;
  esac
done

render_manifest() {
  sed \
    -e "s|asia-northeast3-docker.pkg.dev/PROJECT_ID/docker/singruler-api:CHANGE_ME|$API_IMAGE|g" \
    -e "s|asia-northeast3-docker.pkg.dev/PROJECT_ID/docker/singruler-worker-audio:CHANGE_ME|$WORKER_AUDIO_IMAGE|g" \
    -e "s|asia-northeast3-docker.pkg.dev/PROJECT_ID/docker/singruler-worker-rag:CHANGE_ME|$WORKER_RAG_IMAGE|g" \
    -e "s|api.singruler.example.com|$API_DOMAIN|g" \
    -e "s|https://singruler.example.com|$WEB_ORIGIN|g" \
    -e "s|singruler-prod-audio|$AUDIO_BUCKET_NAME|g" \
    -e "s|WORKER_RAG_FAKE_PROVIDERS: 'false'|WORKER_RAG_FAKE_PROVIDERS: '$RAG_FAKE_PROVIDERS'|g" \
    -e "s|WORKER_RAG_FAKE_PROVIDERS: \"false\"|WORKER_RAG_FAKE_PROVIDERS: \"$RAG_FAKE_PROVIDERS\"|g" \
    -e "s|@PROJECT_ID\.iam\.gserviceaccount\.com|@$GCP_PROJECT_ID.iam.gserviceaccount.com|g" \
    -e "s|/PROJECT_ID/|/$GCP_PROJECT_ID/|g" \
    -e "s|: PROJECT_ID\$|: $GCP_PROJECT_ID|g"
}

# PROJECT_ID is a substring of the GCS_PROJECT_ID key name, so every substitution
# above is anchored to a value position. This guards against an unanchored rule
# silently renaming a key (GCS_PROJECT_ID -> GCS_<project>) and leaving the
# variable unset in the pod.
assert_rendered() {
  if printf '%s\n' "$1" | grep -nE 'CHANGE_ME|/PROJECT_ID/|@PROJECT_ID\.|: PROJECT_ID$' >&2; then
    echo "unrendered placeholder remains in $2" >&2
    exit 1
  fi
}

apply_rendered() {
  rendered="$(render_manifest)"
  assert_rendered "$rendered" "$1"
  printf '%s\n' "$rendered" | kubectl apply -f -
}

apply_kustomization() {
  kubectl kustomize "$1" | apply_rendered "$1"
}

kubectl apply -f "$K8S_ROOT/namespace.yaml"

if ! kubectl get secret app-secret -n "$NAMESPACE" >/dev/null 2>&1; then
  echo "missing secret app-secret in namespace $NAMESPACE" >&2
  echo "create it from infra/k8s/api/app-secret.example.yaml before deployment" >&2
  exit 1
fi

if ! kubectl get secret pg-backup-secret -n "$NAMESPACE" >/dev/null 2>&1; then
  echo "missing secret pg-backup-secret in namespace $NAMESPACE" >&2
  echo "create it from infra/k8s/backup/pg-backup-secret.example.yaml before deployment" >&2
  exit 1
fi

apply_kustomization "$K8S_ROOT/postgres"
apply_kustomization "$K8S_ROOT/redis-queue"
apply_kustomization "$K8S_ROOT/redis-session"
kubectl rollout status statefulset/postgres -n "$NAMESPACE" --timeout=180s
kubectl rollout status deployment/redis-queue -n "$NAMESPACE" --timeout=120s
kubectl rollout status deployment/redis-session -n "$NAMESPACE" --timeout=120s

apply_rendered "api/configmap.yaml" <"$K8S_ROOT/api/configmap.yaml"
kubectl delete job db-migrate -n "$NAMESPACE" --ignore-not-found
apply_kustomization "$K8S_ROOT/migrate"
kubectl wait --for=condition=complete job/db-migrate -n "$NAMESPACE" --timeout=180s

apply_kustomization "$K8S_ROOT/api"
apply_kustomization "$K8S_ROOT/worker-audio"
apply_kustomization "$K8S_ROOT/worker-rag"
apply_kustomization "$K8S_ROOT/backup"
apply_kustomization "$K8S_ROOT/observability"

kubectl rollout status deployment/api -n "$NAMESPACE" --timeout=180s
kubectl rollout status deployment/worker-audio -n "$NAMESPACE" --timeout=300s
kubectl rollout status deployment/worker-rag -n "$NAMESPACE" --timeout=180s
kubectl get ingress api -n "$NAMESPACE"
kubectl get managedcertificate api-managed-certificate -n "$NAMESPACE"
