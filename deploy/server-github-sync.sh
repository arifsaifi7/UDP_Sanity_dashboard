#!/bin/bash
# The dashboard server calls GitHub through the Airtel proxy and applies main.
# GitHub-hosted runners cannot open N1VL-PA-SRE02, so the connection starts
# on the server, in the same direction as the Teams relay.
#
# github_relay.env (mode 600) keeps the Teams token on udp-teams-relay.
# Add a separate line only if you want the sync calls authenticated:
#   GITHUB_SYNC_TOKEN=<fine-grained token for UDP_Sanity_dashboard, Contents: Read>
# The Teams token is never sent to the dashboard repository.
# The page bundle is the server-sync branch tip. Download it by commit id.
# archive/refs/heads/... returns 404, and the release-asset host returns 403.
# Solace, backend/.env, github_relay.env, the database, and ffmpeg stay put.

set -u
ROOT="${UDP_ROOT:-/home/brp_user/AUTOMATION_DIR/UDP_Sanity_dashboard}"
PROXY="${UDP_PROXY:-http://appproxy.airtel.com:4145}"
REPO="arifsaifi7/UDP_Sanity_dashboard"
BRANCH="main"
INTERVAL="${UDP_SYNC_INTERVAL:-90}"
SYNC_TOKEN=""
TOKEN_WARNED=0
umask 077

export http_proxy="$PROXY"
export https_proxy="$PROXY"
export HTTP_PROXY="$PROXY"
export HTTPS_PROXY="$PROXY"
export no_proxy="localhost,127.0.0.1"
export NO_PROXY="localhost,127.0.0.1"

if [ "$(basename "$0")" != "udp-server-github-sync.sh" ]; then
  cp "$0" /tmp/udp-server-github-sync.sh
  chmod 700 /tmp/udp-server-github-sync.sh
  exec /tmp/udp-server-github-sync.sh "$@"
fi

mkdir -p "$ROOT"
exec 9>"$ROOT/.github-sync.lock"
if command -v flock >/dev/null 2>&1; then
  flock -n 9 || { echo "udp sync already running"; exit 0; }
fi

log() {
  echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >&2
}

load_sync_token() {
  SYNC_TOKEN=""
  local envfile="$ROOT/github_relay.env"
  [ -f "$envfile" ] || return 0
  local line key value sync=""
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in
      ''|\#*) continue ;;
    esac
    key="${line%%=*}"
    value="${line#*=}"
    key="${key#export }"
    key="${key#"${key%%[![:space:]]*}"}"
    key="${key%"${key##*[![:space:]]}"}"
    value="${value#"${value%%[![:space:]]*}"}"
    value="${value%"${value##*[![:space:]]}"}"
    case "$value" in
      \"*\") value="${value#\"}"; value="${value%\"}" ;;
      \'*\') value="${value#\'}"; value="${value%\'}" ;;
    esac
    case "$key" in
      GITHUB_SYNC_TOKEN) sync="$value" ;;
    esac
  done < "$envfile"
  if [ -z "$sync" ]; then
    log "sync uses the public repository; the udp-teams-relay token stays on Teams"
    return 0
  fi
  SYNC_TOKEN="$sync"
  log "sync token length ${#SYNC_TOKEN}"
}

github_get() {
  local url="$1"
  local cfg body code try
  body="$(mktemp /tmp/udp-sync-body.XXXXXX)"
  for try in token public; do
    if [ "$try" = "token" ] && { [ -z "$SYNC_TOKEN" ] || [ "$TOKEN_WARNED" = "1" ]; }; then
      continue
    fi
    cfg="$(mktemp /tmp/udp-sync-cfg.XXXXXX)"
    if [ "$try" = "token" ]; then
      printf 'header = "Authorization: Bearer %s"\n' "$SYNC_TOKEN" > "$cfg"
    else
      : > "$cfg"
    fi
    chmod 600 "$cfg"
    code="$(curl --config "$cfg" --silent --show-error --http1.1 --max-time 25 --connect-timeout 12 \
      -x "$PROXY" \
      -H "Accept: application/vnd.github+json" \
      -H "X-GitHub-Api-Version: 2022-11-28" \
      -H "User-Agent: udp-server-sync" \
      -o "$body" -w '%{http_code}' \
      --url "$url" 2>/dev/null || true)"
    rm -f "$cfg"
    if [ "$code" = "200" ]; then
      cat "$body"
      rm -f "$body"
      return 0
    fi
    if [ "$try" = "token" ] && [ "$TOKEN_WARNED" != "1" ] && { [ "$code" = "401" ] || [ "$code" = "404" ]; }; then
      TOKEN_WARNED=1
      log "sync token got HTTP ${code} for ${REPO}; using the public repository"
    fi
  done
  rm -f "$body"
  return 1
}

json_field() {
  local field="$1"
  node -e '
    let s = "";
    process.stdin.on("data", (d) => { s += d; });
    process.stdin.on("end", () => {
      try {
        const data = JSON.parse(s);
        const value = String(data[process.argv[1]] || "").trim();
        if (/^[0-9a-f]{40}$/.test(value)) process.stdout.write(value);
      } catch (err) { /* not the commit payload */ }
    });
  ' "$field"
}

remote_sha() {
  local json
  json="$(github_get "https://api.github.com/repos/${REPO}/commits/${BRANCH}")" || return 1
  printf '%s' "$json" | json_field sha
}

bundle_sha() {
  local json
  json="$(github_get "https://api.github.com/repos/${REPO}/contents/SERVER_SYNC_SHA?ref=server-sync")" || return 1
  printf '%s' "$json" | node -e '
    let s = "";
    process.stdin.on("data", (d) => { s += d; });
    process.stdin.on("end", () => {
      try {
        const data = JSON.parse(s);
        const raw = Buffer.from(String(data.content || "").replace(/\s/g, ""), "base64").toString("utf8").trim();
        if (/^[0-9a-f]{40}$/.test(raw)) process.stdout.write(raw);
      } catch (err) { /* bundle file is not published yet */ }
    });
  '
}

apply_sha() {
  local sha="$1"
  local work archive src backend_deps old packed tip
  work="$(mktemp -d /tmp/udp-sync.XXXXXX)"
  archive="$work/src.tgz"
  tip="$(github_get "https://api.github.com/repos/${REPO}/commits/server-sync" | json_field sha || true)"
  if [ -z "$tip" ]; then
    log "page bundle commit was not found"
    rm -rf "$work"
    return 1
  fi
  if ! curl --silent --show-error --fail --location --retry 2 --max-time 180 -x "$PROXY" -o "$archive" \
      "https://github.com/${REPO}/archive/${tip}.tar.gz"; then
    log "download of the page bundle failed"
    rm -rf "$work"
    return 1
  fi
  tar -xzf "$archive" -C "$work"
  src="$(find "$work" -mindepth 1 -maxdepth 1 -type d -name 'UDP_Sanity_dashboard-*' | head -n 1)"
  packed=""
  if [ -n "$src" ] && [ -f "$src/SERVER_SYNC_SHA" ]; then
    packed="$(tr -d '[:space:]' < "$src/SERVER_SYNC_SHA")"
  fi
  if [ -z "$src" ] || [ ! -f "$src/backend/src/server.js" ] || [ "$packed" != "$sha" ] || [ ! -f "$src/frontend/dist/index.html" ]; then
    log "page bundle for ${sha} is not in the archive"
    rm -rf "$work"
    return 1
  fi
  backend_deps=0
  if [ -f "$ROOT/backend/package-lock.json" ] && [ -f "$src/backend/package-lock.json" ] \
      && ! cmp -s "$src/backend/package-lock.json" "$ROOT/backend/package-lock.json"; then
    backend_deps=1
  fi
  if command -v rsync >/dev/null 2>&1; then
    rsync -a \
      --exclude 'backend/src/services/solace.js' \
      --exclude 'backend/.env' \
      --exclude 'github_relay.env' \
      --exclude 'backend/data/' \
      --exclude 'backend/node_modules/' \
      --exclude 'backend/bin/' \
      --exclude 'frontend/node_modules/' \
      --exclude 'SERVER_SYNC_SHA' \
      --exclude '.git/' \
      "$src/" "$ROOT/"
  else
    tar -C "$src" -cf - \
      --exclude=backend/src/services/solace.js \
      --exclude=backend/.env \
      --exclude=github_relay.env \
      --exclude=backend/data \
      --exclude=backend/node_modules \
      --exclude=backend/bin \
      --exclude=frontend/node_modules \
      --exclude=SERVER_SYNC_SHA \
      --exclude=.git \
      . | tar -C "$ROOT" -xf -
  fi
  if [ "$backend_deps" = "1" ]; then
    if ! command -v npm >/dev/null 2>&1 || ! (cd "$ROOT/backend" && npm ci --omit=dev); then
      log "backend dependency install failed; process was not restarted"
      rm -rf "$work"
      return 1
    fi
  fi
  if [ -f "$ROOT/backend/bin/ffmpeg" ]; then
    chmod +x "$ROOT/backend/bin/ffmpeg" || true
  fi
  old="$(ss -lptn 'sport = :4000' 2>/dev/null | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -n 1)"
  if [ -n "$old" ]; then
    kill "$old" 2>/dev/null || true
    sleep 2
    kill -9 "$old" 2>/dev/null || true
  fi
  (
    cd "$ROOT/backend" || exit 1
    nohup node src/server.js > "$ROOT/server.log" 2>&1 &
    echo $! > "$ROOT/backend.pid"
  )
  printf '%s\n' "$sha" > "$ROOT/.github-sync-sha"
  log "applied ${sha}"
  rm -rf "$work"
  return 0
}

once() {
  local sha have published
  sha="$(remote_sha || true)"
  if [ -z "${sha}" ]; then
    log "GitHub did not return a commit through the proxy"
    return 1
  fi
  have=""
  if [ -f "$ROOT/.github-sync-sha" ]; then
    have="$(tr -d '[:space:]' < "$ROOT/.github-sync-sha")"
  fi
  if [ "$sha" = "$have" ]; then
    log "already on ${sha}"
    return 0
  fi
  published="$(bundle_sha || true)"
  if [ "$published" != "$sha" ]; then
    log "page bundle for ${sha} is not published yet"
    return 0
  fi
  log "main is ${sha}"
  apply_sha "$sha"
}

reload_if_changed() {
  local installed="$ROOT/deploy/server-github-sync.sh"
  if [ -f "$installed" ] && [ -f "$0" ] && ! cmp -s "$installed" "$0"; then
    log "reloading the sync script"
    exec "$installed"
  fi
}

load_sync_token

if [ "${1:-}" = "--once" ]; then
  once
  exit $?
fi

log "watching ${REPO} ${BRANCH} every ${INTERVAL}s"
while true; do
  reload_if_changed
  once || true
  sleep "$INTERVAL"
done
