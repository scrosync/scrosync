#!/bin/sh
set -eu
export BAO_ADDR="${BAO_ADDR:-http://127.0.0.1:8200}"
KEY_DIR="${OPENBAO_KEY_DIR:-/openbao/keys}"
mkdir -p "$KEY_DIR"
mkdir -p /openbao/file 2>/dev/null || true
# The very first start stopped before the unseal key was saved. The store was never opened, so it holds nothing: start over.
if [ -e "$KEY_DIR/init-started" ] && [ ! -s "$KEY_DIR/app-token" ]; then
  rm -rf /openbao/file/* "$KEY_DIR/unseal" "$KEY_DIR/root-token"
fi
chown -R openbao:openbao "$KEY_DIR" /openbao/file 2>/dev/null || true
chmod 755 "$KEY_DIR" 2>/dev/null || true

su-exec openbao:openbao bao server -config=/openbao/config.hcl &
SERVER_PID=$!
cleanup() {
  kill "$SERVER_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
}
trap cleanup INT TERM

status_json=""
i=0
while [ "$i" -lt 90 ]; do
  status_json="$(bao status -format=json 2>/dev/null || true)"
  if printf '%s' "$status_json" | grep -q '"initialized"'; then break; fi
  i=$((i + 1))
  sleep 1
done
if ! printf '%s' "$status_json" | grep -q '"initialized"'; then
  echo "openbao did not become ready" >&2
  exit 1
fi

if ! printf '%s' "$status_json" | grep -q '"initialized": true'; then
  if [ -s "$KEY_DIR/unseal" ] || [ -s "$KEY_DIR/app-token" ]; then
    echo "$KEY_DIR belongs to an openbao store that is missing. Restore the data volume, or empty both volumes to start over" >&2
    exit 1
  fi
  : > "$KEY_DIR/init-started"
  sync
  init_json=""
  i=0
  while [ "$i" -lt 30 ]; do
    init_json="$(bao operator init -key-shares=1 -key-threshold=1 -format=json 2>/dev/null || true)"
    if printf '%s' "$init_json" | grep -q '"root_token"'; then break; fi
    i=$((i + 1))
    sleep 1
  done
  unseal_key="$(printf '%s\n' "$init_json" | awk '/unseal_keys_b64/{getline; gsub(/[ \t",]/, ""); print; exit}')"
  root_token="$(printf '%s\n' "$init_json" | awk -F'"' '/"root_token"/{print $4; exit}')"
  if [ -z "$unseal_key" ] || [ -z "$root_token" ]; then
    echo "failed to parse openbao init output" >&2
    exit 1
  fi
  umask 077
  printf '%s' "$unseal_key" > "$KEY_DIR/unseal"
  printf '%s' "$root_token" > "$KEY_DIR/root-token"
  # Only once both files are on disk, and before the store is opened.
  sync
  rm "$KEY_DIR/init-started"
  sync
fi

if bao status -format=json 2>/dev/null | grep -q '"sealed": true'; then
  if [ ! -s "$KEY_DIR/unseal" ]; then
    echo "openbao is sealed and $KEY_DIR/unseal is missing" >&2
    exit 1
  fi
  i=0
  while [ "$i" -lt 20 ]; do
    if bao operator unseal "$(cat "$KEY_DIR/unseal")" >/dev/null 2>&1; then break; fi
    i=$((i + 1))
    sleep 1
  done
fi

# Also finishes a first start that stopped between the unseal key and the app token: every step can run twice.
if [ ! -s "$KEY_DIR/app-token" ]; then
  if [ ! -s "$KEY_DIR/root-token" ]; then
    echo "openbao app token missing at $KEY_DIR/app-token" >&2
    exit 1
  fi
  umask 077
  BAO_TOKEN="$(cat "$KEY_DIR/root-token")"
  export BAO_TOKEN
  for attempt in 1 2 3 4 5 6 7 8 9 10; do
    if bao secrets enable -path=transit transit >/dev/null 2>&1; then break; fi
    if bao secrets list 2>/dev/null | grep -q '^transit/'; then break; fi
    sleep 1
  done
  for attempt in 1 2 3 4 5 6 7 8 9 10; do
    if bao write -f transit/keys/scrosync-dek derived=true >/dev/null 2>&1; then break; fi
    sleep 1
  done
  bao policy write scrosync-app - <<'EOF' >/dev/null
path "transit/encrypt/scrosync-dek" { capabilities = ["update"] }
path "transit/decrypt/scrosync-dek" { capabilities = ["update"] }
path "transit/rewrap/scrosync-dek"  { capabilities = ["update"] }
EOF
  app_token="$(bao token create -orphan -policy=scrosync-app -ttl=87600h -field=token)"
  printf '%s' "$app_token" > "$KEY_DIR/app-token"
  chown 65532:65532 "$KEY_DIR/app-token" 2>/dev/null || true
  unset BAO_TOKEN
fi

chmod 600 "$KEY_DIR"/* 2>/dev/null || true
chown 65532:65532 "$KEY_DIR/app-token" 2>/dev/null || true
chmod 600 "$KEY_DIR/app-token" 2>/dev/null || true
wait "$SERVER_PID"
