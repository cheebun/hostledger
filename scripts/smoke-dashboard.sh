#!/usr/bin/env bash
# Smoke-test a hostledger-dashboard image for one platform, then serve it from a hostledger-core image
# the way the chart does: the dashboard's default command copies its files into a shared volume,
# core mounts that volume read-only at HOSTLEDGER_DASHBOARD_DIR.
# Usage: scripts/smoke-dashboard.sh <dashboard-image> <core-image> <platform>
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo "usage: $0 <dashboard-image> <core-image> <platform>" >&2
  exit 2
fi
dashboard=$1
core=$2
platform=$3

name=hostledger-smoke-dashboard-$$
created=hostledger-smoke-dashboard-files-$$
web_volume=hostledger-smoke-dashboard-web-$$
data_volume=hostledger-smoke-dashboard-data-$$
tmp=$(mktemp -d)

cleanup() {
  status=$?
  if [[ $status -ne 0 ]]; then
    echo "--- container logs ($name) ---" >&2
    docker logs "$name" >&2 || true
  fi
  docker rm -f "$name" "$created" >/dev/null 2>&1 || true
  docker volume rm -f "$web_volume" "$data_volume" >/dev/null 2>&1 || true
  rm -rf "$tmp"
  exit "$status"
}
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# Image metadata: non-root user and the platform that was asked for.
user=$(docker image inspect "$dashboard" --format '{{.Config.User}}')
[[ $user == 65532:65532 ]] || fail "dashboard image user is '$user', want 65532:65532"
got_platform=$(docker image inspect "$dashboard" --format '{{.Os}}/{{.Architecture}}{{with .Variant}}/{{.}}{{end}}')
# arm64 images may carry the implicit v8 variant.
[[ ${got_platform%/v8} == "$platform" ]] || fail "dashboard image platform is '$got_platform', want '$platform'"
echo "ok: user $user, platform $got_platform"

# Files and notices, read from a created (never started) container.
docker create --name "$created" --platform "$platform" "$dashboard" >/dev/null
docker cp "$created:/usr/share/doc/hostledger-dashboard" - | tar -tvf - >"$tmp/doc.list"
for f in LICENSE THIRD_PARTY_NOTICES.md BUSYBOX.md; do
  size=$(awk -v p="hostledger-dashboard/$f" '$NF == p { print $3 }' "$tmp/doc.list")
  [[ ${size:-0} -gt 0 ]] || fail "/usr/share/doc/hostledger-dashboard/$f missing or empty"
  echo "ok: /usr/share/doc/hostledger-dashboard/$f ($size bytes)"
done
docker cp "$created:/dashboard" - | tar -tvf - >"$tmp/dashboard.list"
for f in _shell.html csp-script-hashes.txt; do
  grep -q " dashboard/$f\$" "$tmp/dashboard.list" || fail "/dashboard/$f missing"
done
echo "ok: /dashboard has _shell.html and csp-script-hashes.txt"

# As the chart's init container: the default command copies /dashboard into the volume.
docker volume create "$web_volume" >/dev/null
docker run --rm --platform "$platform" -v "$web_volume:/target" "$dashboard"
echo "ok: default command copied the dashboard"

docker volume create "$data_volume" >/dev/null
docker run -d --name "$name" --platform "$platform" \
  --read-only --tmpfs /tmp \
  -v "$data_volume:/data" \
  -v "$web_volume:/dashboard:ro" \
  -e HOSTLEDGER_DASHBOARD_DIR=/dashboard \
  -e HOSTLEDGER_RATES_URL= \
  -p 127.0.0.1::8080 \
  "$core" >/dev/null
hostport=$(docker port "$name" 8080/tcp | head -n1)
base=http://$hostport
echo "container $name listening on $base"

# Emulated platforms start slowly under QEMU.
deadline=$((SECONDS + 120))
until curl -fsS --max-time 2 "$base/healthz" >/dev/null 2>&1; do
  [[ $(docker inspect -f '{{.State.Running}}' "$name") == true ]] || fail "core exited before /healthz answered"
  ((SECONDS < deadline)) || fail "/healthz not ready after 120 s"
  sleep 2
done

# header_of <headers-file> <lowercase-name>
header_of() { { grep -i "^$2:" "$1" || true; } | head -n1 | sed 's/^[^:]*: *//' | tr -d '\r'; }

code=$(curl -sS --max-time 10 -D "$tmp/root.headers" -o "$tmp/root.html" -w '%{http_code}' "$base/")
[[ $code == 200 ]] || fail "/ status $code, want 200"
grep -q '<title>hostledger</title>' "$tmp/root.html" || fail "/ is not the dashboard shell"
csp=$(header_of "$tmp/root.headers" content-security-policy)
[[ $csp == *"'sha256-"* ]] || fail "CSP has no script hashes: '$csp'"
echo "ok: / shell, CSP with script hashes"

asset=$(grep -oE '/assets/[^"'\''?#]+' "$tmp/root.html" | head -n1)
[[ -n $asset ]] || fail "shell references no /assets/ file"
code=$(curl -sS --max-time 10 -D "$tmp/asset.headers" -o /dev/null -w '%{http_code}' "$base$asset")
[[ $code == 200 ]] || fail "$asset status $code, want 200"
cache=$(header_of "$tmp/asset.headers" cache-control)
[[ $cache == "public, max-age=31536000, immutable" ]] || fail "$asset cache-control '$cache', want immutable"
echo "ok: $asset 200, $cache"

# The hashes file must not be served; the path falls back to the shell.
hash=$(grep -oE "'sha256-[^']+'" <<<"$csp" | head -n1 | tr -d "'")
curl -sS --max-time 10 -o "$tmp/hashes.txt" "$base/csp-script-hashes.txt"
if grep -qF "$hash" "$tmp/hashes.txt"; then fail "/csp-script-hashes.txt serves the hashes"; fi
echo "ok: /csp-script-hashes.txt not served"

echo "smoke passed: $dashboard + $core ($platform)"
