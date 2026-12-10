#!/bin/bash
# The dashboard server calls GitHub through the Airtel proxy and applies main.
# GitHub-hosted runners cannot open N1VL-PA-SRE02, so the connection starts
# on the server, in the same direction as the Teams relay.
# Solace, backend/.env, github_relay.env, the database, and ffmpeg stay put.

set -u
ROOT="${UDP_ROOT:-/home/brp_user/AUTOMATION_DIR/UDP_Sanity_dashboard}"
PROXY="${UDP_PROXY:-http://appproxy.airtel.com:4145}"
REPO="arifsaifi7/UDP_Sanity_dashboard"
BRANCH="main"
INTERVAL="${UDP_SYNC_INTERVAL:-60}"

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
  echo "$(date '+%Y-%m-%d %H:%M:%S') $*"
}

remote_sha() {
  curl -fsS --retry 2 --max-time 25 -x "$PROXY" \
    -H "Accept: application/vnd.github+json" \
    -H "User-Agent: udp-server-sync" \
    "https://api.github.com/repos/${REPO}/commits/${BRANCH}" \
    | sed -n 's/.*"sha": *"\([0-9a-f]\{40\}\)".*/\1/p' | head -n 1
}

apply_sha() {
  local sha="$1"
  local work archive src backend_deps old
  work="$(mktemp -d /tmp/udp-sync.XXXXXX)"
  archive="$work/src.tgz"
  if ! curl -fL --retry 2 --max-time 180 -x "$PROXY" -o "$archive" \
      "https://github.com/${REPO}/archive/refs/heads/${BRANCH}.tar.gz"; then
    log "download of ${BRANCH} failed"
    rm -rf "$work"
    return 1
  fi
  tar -xzf "$archive" -C "$work"
  src="$work/UDP_Sanity_dashboard-${BRANCH}"
  if [ ! -f "$src/frontend/package.json" ] || [ ! -f "$src/backend/src/server.js" ]; then
    log "archive layout was not the dashboard"
    rm -rf "$work"
    return 1
  fi
  if ! command -v npm >/dev/null 2>&1; then
    log "npm is not installed, so the page bundle cannot be rebuilt"
    rm -rf "$work"
    return 1
  fi
  if ! (cd "$src/frontend" && npm ci && npm run build); then
    log "frontend build failed; live pages were left unchanged"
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
      --exclude=.git \
      . | tar -C "$ROOT" -xf -
  fi
  if [ "$backend_deps" = "1" ]; then
    if ! (cd "$ROOT/backend" && npm ci --omit=dev); then
      log "backend dependency install failed; process was not restarted"
      rm -rf "$work"
      return 1
    fi
  fi
  if command -v chmod >/dev/null 2>&1 && [ -f "$ROOT/backend/bin/ffmpeg" ]; then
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
  local sha have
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
  log "main is ${sha}"
  apply_sha "$sha"
}

if [ "${1:-}" = "--once" ]; then
  once
  exit $?
fi

log "watching ${REPO} ${BRANCH} every ${INTERVAL}s"
while true; do
  once || true
  sleep "$INTERVAL"
done
