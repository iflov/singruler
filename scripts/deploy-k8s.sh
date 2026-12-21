#!/bin/sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="$(dirname -- "$SCRIPT_DIR")"
K8S_ROOT="$REPO_ROOT/infra/k8s"
NAMESPACE=vocal-log
REGION="${REGION:-asia-northeast3}"
RAG_FAKE_PROVIDERS="${RAG_FAKE_PROVIDERS:-false}"
QUEUE_PRODUCERS_STOPPED="${QUEUE_PRODUCERS_STOPPED:-false}"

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

case "$QUEUE_PRODUCERS_STOPPED" in
  true | false) ;;
  *)
    echo "QUEUE_PRODUCERS_STOPPED must be true or false" >&2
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

parse_queue_config() {
  config="$1"
  case "$config" in
    *"$config_end") config="${config%"$config_end"}" ;;
    *)
      echo "could not read queue stream configuration: missing end marker" >&2
      return 1
      ;;
  esac

  # Reject ambiguous serialization before splitting fields. The literal end
  # marker keeps even a newline at the end of the last value visible here.
  case "$config" in
    *'
'* | *"$(printf '\r')"* | *'|'*'|'*'|'*'|'*)
      echo "could not read queue stream configuration: expected one line and exactly three delimiters" >&2
      return 1
      ;;
    *'|'*'|'*'|'*) ;;
    *)
      echo "could not read queue stream configuration: expected exactly three delimiters" >&2
      return 1
      ;;
  esac
  printf '%s' "$config"
}

check_stream_lengths() {
  config="$1"
  IFS='|' read -r analysis_stream feedback_stream redis_db key_prefix <<EOF
$config
EOF
  redis_db="${redis_db:-0}"
  case "$redis_db" in
    *[!0-9]*)
      echo "invalid queue Redis database" >&2
      exit 1
      ;;
  esac

  for stream in "${analysis_stream:-analysis:jobs}" "${feedback_stream:-feedback:jobs}"; do
    key="$key_prefix$stream"
    if ! length="$(kubectl exec deployment/redis-queue -n "$NAMESPACE" -- redis-cli --raw -n "$redis_db" XLEN "$key")"; then
      echo "XLEN failed for $key" >&2
      exit 1
    fi
    # redis-cli can print a Redis error even when its exit status is zero.
    case "$length" in
      '' | *[!0-9]*)
        echo "XLEN returned a nonnumeric response for $key" >&2
        exit 1
        ;;
    esac
    echo "Queue $key length: $length"
    if ! [ "$length" -lt 5000 ]; then
      queue_above_limit=true
    fi
  done
}

check_queue_before_rollout() {
  # Check old and incoming producer configuration before replacing app-config.
  # The default names are also used on first deployment without a ConfigMap.
  config_end='__SRT_QUEUE_CONFIG_END__'
  config_path='{.data.ANALYSIS_STREAM}{"|"}{.data.FEEDBACK_STREAM}{"|"}{.data.REDIS_DB}{"|"}{.data.REDIS_KEY_PREFIX}{"'"$config_end"'"}'
  if ! live_response="$(kubectl get configmap app-config -n "$NAMESPACE" --ignore-not-found -o "jsonpath=$config_path")"; then
    echo "could not read current app-config queue settings" >&2
    exit 1
  fi
  if ! desired_response="$(kubectl create --dry-run=client --validate=false -f "$K8S_ROOT/api/configmap.yaml" -o "jsonpath=$config_path")"; then
    echo "could not read incoming app-config queue settings" >&2
    exit 1
  fi

  # An absent live ConfigMap is the only intentionally empty response.
  if [ -z "$live_response" ]; then
    live_config='analysis:jobs|feedback:jobs|0|'
  else
    live_config="$(parse_queue_config "$live_response")" || exit 1
  fi
  desired_config="$(parse_queue_config "$desired_response")" || exit 1

  queue_above_limit=false
  check_stream_lengths "$live_config"
  if [ "$desired_config" != "$live_config" ]; then
    check_stream_lengths "$desired_config"
  fi

  if [ "$QUEUE_PRODUCERS_STOPPED" = true ]; then
    if ! replicas="$(kubectl get deployment api -n "$NAMESPACE" -o 'jsonpath={.spec.replicas}')" ||
       ! pods="$(kubectl get pods -n "$NAMESPACE" -l app=api -o name)" ||
       [ "$replicas" != 0 ] || [ -n "$pods" ]; then
      echo "QUEUE_PRODUCERS_STOPPED requires api replicas=0 and no api Pods" >&2
      exit 1
    fi
  elif [ "$queue_above_limit" = true ]; then
    echo "Queue length >= 5000; stop API producers before rollout (see ADR-003)" >&2
    exit 1
  fi
}

refresh_prometheus_config() {
  config_file="$K8S_ROOT/observability/prometheus/configmap.yaml"
  if command -v sha256sum >/dev/null 2>&1; then
    checksum_output="$(sha256sum "$config_file")"
  else
    checksum_output="$(shasum -a 256 "$config_file")"
  fi
  checksum="${checksum_output%% *}"
  kubectl patch deployment prometheus -n observability --type merge \
    -p "{\"spec\":{\"template\":{\"metadata\":{\"annotations\":{\"singruler.io/prometheus-config-checksum\":\"$checksum\"}}}}}"
  kubectl rollout status deployment/prometheus -n observability --timeout=180s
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
check_queue_before_rollout

apply_rendered "api/configmap.yaml" <"$K8S_ROOT/api/configmap.yaml"
kubectl delete job db-migrate -n "$NAMESPACE" --ignore-not-found
apply_kustomization "$K8S_ROOT/migrate"
kubectl wait --for=condition=complete job/db-migrate -n "$NAMESPACE" --timeout=180s

apply_kustomization "$K8S_ROOT/api"
kubectl rollout status deployment/api -n "$NAMESPACE" --timeout=180s
apply_kustomization "$K8S_ROOT/worker-audio"
apply_kustomization "$K8S_ROOT/worker-rag"
apply_kustomization "$K8S_ROOT/backup"
apply_kustomization "$K8S_ROOT/observability"

kubectl rollout status deployment/worker-audio -n "$NAMESPACE" --timeout=300s
kubectl rollout status deployment/worker-rag -n "$NAMESPACE" --timeout=180s
refresh_prometheus_config
kubectl get ingress api -n "$NAMESPACE"
kubectl get managedcertificate api-managed-certificate -n "$NAMESPACE"
