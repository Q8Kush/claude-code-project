#!/usr/bin/env bash
# Restores a backup into an EMPTY database and folder, then checks the books. Usage: scripts/restore.sh backup.tar postgres://…/new_db /path/to/new_files
set -euo pipefail; [ $# -eq 3 ] || { echo "usage: restore.sh backup.tar DATABASE_URL STORAGE_DIR"; exit 2; }; SRC="$(realpath "$1")"; URL="$2"; DIR="$3"; cd "$(dirname "$0")/.."
[ "$(psql "$URL" -Atc "select count(*) from information_schema.tables where table_schema='public'")" = 0 ] || { echo "Stopped: the target database is not empty. Create a new one; this script never overwrites data."; exit 1; }
mkdir -p "$DIR"; [ -z "$(ls -A "$DIR")" ] || { echo "Stopped: $DIR is not empty."; exit 1; }
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT; tar -xf "$SRC" -C "$TMP"; (cd "$TMP" && sha256sum -c --quiet SHA256SUMS); pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$TMP/db.dump"; tar -xzf "$TMP/files.tar.gz" -C "$DIR"
JOCKEY_NO_ENV_FILE=1 DATABASE_URL="$URL" node scripts/check-books.js
