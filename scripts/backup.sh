#!/usr/bin/env bash
# Full backup: database + private uploads, checked, with a checksum. Usage: scripts/backup.sh [folder]
# Needs DATABASE_URL and STORAGE_DIR (read from .env when present). Copy the result to another machine: a backup beside the server is not a backup.
set -euo pipefail; cd "$(dirname "$0")/.."; umask 077
if [ -f .env ]; then DATABASE_URL="${DATABASE_URL:-$(sed -n 's/^DATABASE_URL=//p' .env)}"; STORAGE_DIR="${STORAGE_DIR:-$(sed -n 's/^STORAGE_DIR=//p' .env)}"; fi
DATABASE_URL="${DATABASE_URL:-postgres://jockey:jockey@127.0.0.1:5432/jockey}"; STORAGE_DIR="${STORAGE_DIR:-data/files}"; OUT="${1:-backups}"; KEEP="${BACKUP_KEEP_DAYS:-30}"; NAME="jockey-$(date -u +%Y%m%d-%H%M%S)"; TMP="$OUT/.$NAME"; mkdir -p "$TMP" "$STORAGE_DIR"
pg_dump --format=custom --no-owner --no-privileges --dbname="$DATABASE_URL" --file="$TMP/db.dump"; pg_restore --list "$TMP/db.dump" >/dev/null
tar -czf "$TMP/files.tar.gz" -C "$STORAGE_DIR" .; (cd "$TMP" && sha256sum db.dump files.tar.gz > SHA256SUMS); tar -cf "$OUT/$NAME.tar" -C "$TMP" .; rm -r "$TMP"
find "$OUT" -maxdepth 1 -name 'jockey-*.tar' -mtime +"$KEEP" -delete; echo "$OUT/$NAME.tar"
