#!/usr/bin/env bash
set -euo pipefail

: "${AUDIO_BUCKET:?Set AUDIO_BUCKET to the GCS audio bucket name}"
: "${BACKUP_BUCKET:?Set BACKUP_BUCKET to the GCS backup bucket name}"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

audio_lifecycle="${tmp_dir}/audio-lifecycle.json"
backup_lifecycle="${tmp_dir}/backup-lifecycle.json"

cat >"${audio_lifecycle}" <<'JSON'
{
  "rule": [
    {
      "action": {
        "type": "SetStorageClass",
        "storageClass": "NEARLINE"
      },
      "condition": {
        "age": 7
      }
    },
    {
      "action": {
        "type": "Delete"
      },
      "condition": {
        "age": 30
      }
    }
  ]
}
JSON

cat >"${backup_lifecycle}" <<'JSON'
{
  "rule": [
    {
      "action": {
        "type": "Delete"
      },
      "condition": {
        "age": 90
      }
    }
  ]
}
JSON

gsutil lifecycle set "${audio_lifecycle}" "gs://${AUDIO_BUCKET}"
gsutil lifecycle set "${backup_lifecycle}" "gs://${BACKUP_BUCKET}"
gsutil lifecycle get "gs://${AUDIO_BUCKET}"
gsutil lifecycle get "gs://${BACKUP_BUCKET}"
