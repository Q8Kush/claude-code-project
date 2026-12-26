#!/usr/bin/env bash
# Database + uploaded files + checksums, in the format scripts/restore.sh reads. Keeps 7 days in /var/backups/zol-jockey.
set -Eeuo pipefail; cd "$(dirname "$0")"; umask 077
OUT="${OUT:-/var/backups/zol-jockey}"; NAME="jockey-$(date -u +%Y%m%d-%H%M%S)"; TMP="$OUT/.$NAME"; mkdir -p "$TMP"; trap 'rm -rf "$TMP"' EXIT
docker compose -f compose.yml exec -T db pg_dump -U jockey --format=custom --no-owner --no-privileges jockey > "$TMP/db.dump"
docker compose -f compose.yml exec -T app sh -c 'mkdir -p /data/files && tar -czf - -C /data/files .' > "$TMP/files.tar.gz"
(cd "$TMP" && sha256sum db.dump files.tar.gz > SHA256SUMS); tar -cf "$OUT/$NAME.tar" -C "$TMP" .
find "$OUT" -maxdepth 1 -name 'jockey-*.tar' -mtime +7 -delete; echo "$OUT/$NAME.tar"
