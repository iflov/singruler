#!/usr/bin/env bash
set -euo pipefail

: "${BACKUP_BUCKET:?Set BACKUP_BUCKET to the GCS backup bucket name}"
: "${SOURCE_DSN:?Set SOURCE_DSN to the source Postgres DSN}"
: "${RESTORE_TARGET_DSN:?Set RESTORE_TARGET_DSN to the restore-test Postgres DSN}"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "${tmp_dir}"' EXIT

latest_backup="$(gsutil ls "gs://${BACKUP_BUCKET}/backups/*.sql.gz" | sort | tail -n 1)"
if [[ -z "${latest_backup}" ]]; then
  echo "No backup found in gs://${BACKUP_BUCKET}/backups/" >&2
  exit 1
fi

gsutil cp "${latest_backup}" "${tmp_dir}/latest.sql.gz"
gunzip -c "${tmp_dir}/latest.sql.gz" | psql "${RESTORE_TARGET_DSN}" -v ON_ERROR_STOP=1

for table in users sessions; do
  source_count="$(psql "${SOURCE_DSN}" -Atc "SELECT count(*) FROM ${table}")"
  restored_count="$(psql "${RESTORE_TARGET_DSN}" -Atc "SELECT count(*) FROM ${table}")"

  if [[ "${source_count}" != "${restored_count}" ]]; then
    echo "Row count mismatch for ${table}: source=${source_count} restored=${restored_count}" >&2
    exit 1
  fi
done

echo "Restore rehearsal passed for ${latest_backup}"
