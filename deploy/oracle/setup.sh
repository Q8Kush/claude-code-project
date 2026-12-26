#!/usr/bin/env bash
# Installs the Zol Jockey DEMO on a new Ubuntu server (made for Oracle Cloud, x86 or Arm). Run as root; safe to run again to update.
# Optional: DOMAIN=my.domain.com (default: a free name made from the server's address).  Progress: /var/log/zol-jockey.log
set -Eeuo pipefail
REPO="${REPO:-https://github.com/Q8Kush/claude-code-project.git}"; DIR="${DIR:-/opt/zol-jockey}"; LOG="${LOG:-/var/log/zol-jockey.log}"
[ "$(id -u)" = 0 ] || { echo "Run with sudo"; exit 1; }
exec > >(tee -a "$LOG") 2>&1; umask 022
step() { echo "== $(date -u +%H:%M:%S) $*"; }; trap 'step "FAILED at line $LINENO. Fix the cause and run this script again."' ERR
retry() { local n; for n in 1 2 3 4 5 6; do "$@" && return 0; sleep $((n * 5)); done; return 1; }
command -v apt-get >/dev/null || { echo "This script needs Ubuntu"; exit 1; }

# One function, so the script also works when piped into bash (nothing inside can swallow the rest of it).
main() {
step "memory"
if [ "$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)" -lt 3000 ] && [ ! -e /swapfile ]; then fallocate -l 2G /swapfile; chmod 600 /swapfile; mkswap /swapfile; swapon /swapfile; echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi

step "firewall: open 80 and 443 above Oracle's closing rule, and keep them after a restart"
for p in 443 80; do iptables -C INPUT -p tcp --dport $p -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport $p -j ACCEPT; done
if ! command -v docker >/dev/null && command -v netfilter-persistent >/dev/null; then netfilter-persistent save; fi

step "packages"
export DEBIAN_FRONTEND=noninteractive; APT="apt-get -o DPkg::Lock::Timeout=300"
retry $APT update -q; PK="git curl openssl cron"; docker compose version >/dev/null 2>&1 || PK="docker.io docker-compose-v2 docker-buildx $PK"
# shellcheck disable=SC2086
retry $APT install -yq $PK; systemctl enable --now docker cron

step "application"
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull --ff-only; else retry git clone --depth 1 "$REPO" "$DIR"; fi
cd "$DIR/deploy/oracle"

step "settings"
if [ ! -f .env ]; then (umask 077; printf 'DB_PASSWORD=%s\nAPP_SECRET=%s\nAPP_ENV=staging\nDEMO_MODE=true\n' "$(openssl rand -hex 24)" "$(openssl rand -hex 32)" > .env); fi
SITE="${DOMAIN:-}"
if [ -z "$SITE" ]; then for _ in $(seq 30); do IP="$(curl -4fsS -m 5 https://checkip.amazonaws.com || curl -4fsS -m 5 https://api.ipify.org || true)"; [[ "$IP" =~ ^[0-9]+(\.[0-9]+){3}$ ]] && break; IP=""; sleep 5; done; [ -n "$IP" ] || { echo "No public address found: does the server have a public IPv4?"; false; }; SITE="${IP//./-}.sslip.io"; OLD="$(sed -n 's/^SITE=//p' .env)"; case "$OLD" in ''|*.sslip.io) ;; *) SITE="$OLD" ;; esac; fi
sed -i '/^SITE=/d' .env; echo "SITE=$SITE" >> .env

step "build and start (a few minutes)"
retry docker compose -f compose.yml pull -q db web; retry docker compose -f compose.yml build -q app; docker compose -f compose.yml up -d
for _ in $(seq 90); do docker compose -f compose.yml exec -T app node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" && OK=1 && break; sleep 2; done; [ "${OK:-}" = 1 ] || { docker compose -f compose.yml logs --tail 30 app; false; }

step "daily backup at 02:20 UTC, last 7 kept"
printf '20 2 * * * root bash %s/deploy/oracle/backup.sh >> %s 2>&1\n' "$DIR" "$LOG" > /etc/cron.d/zol-jockey; chmod 644 /etc/cron.d/zol-jockey

step "READY  https://$SITE"
}
main < /dev/null
