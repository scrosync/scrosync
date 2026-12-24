#!/bin/sh
# Writes .env for a new server, with fresh secrets. Never changes a .env that exists.
# Usage: scripts/init-env.sh [domain]     (default: localhost)
set -eu
cd "$(dirname "$0")/.."
domain="${1:-localhost}"
case "$domain" in
  *[!A-Za-z0-9.:-]*) echo "Not a host name: $domain" >&2; exit 1 ;;
esac
if [ -e .env ]; then
  echo ".env exists already. Nothing changed." >&2
  exit 1
fi
umask 077
db=$(openssl rand -hex 32)
pepper=$(openssl rand -hex 32)
jwt=$(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 2>/dev/null | openssl base64 -A)
sed -e "s|^SCROSYNC_DOMAIN=.*|SCROSYNC_DOMAIN=$domain|" \
    -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$db|" \
    -e "s|^SCROSYNC_EMAIL_PEPPER=.*|SCROSYNC_EMAIL_PEPPER=$pepper|" \
    -e "s|^SCROSYNC_JWT_KEY_B64=.*|SCROSYNC_JWT_KEY_B64=$jwt|" .env.example > .env.new
mv .env.new .env
echo "Wrote .env for $domain. Back it up with your database: SCROSYNC_EMAIL_PEPPER must never change."
