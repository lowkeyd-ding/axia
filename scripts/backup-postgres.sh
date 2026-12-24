#!/usr/bin/env bash
set -euo pipefail

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL is required" >&2
  exit 1
fi

backup_root="${BACKUP_DIR:-./backups}"
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$backup_root"
output="$backup_root/axia-$timestamp.dump"

pg_dump --format=custom --no-owner --no-acl --file="$output" "$DATABASE_URL"
shasum -a 256 "$output" > "$output.sha256"
echo "Backup created: $output"
echo "Copy this dump to a separate COS/OSS bucket with versioning enabled."
