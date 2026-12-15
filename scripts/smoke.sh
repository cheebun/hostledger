#!/usr/bin/env bash
# Smoke-test a hostledger-core image (no dashboard mounted) for one platform.
# Usage: scripts/smoke.sh <core-image> <platform> [version]
# Without [version], only the "hostledger-core " prefix of the version output (and a non-empty
# /api/version) is checked.
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 ]]; then
  echo "usage: $0 <image> <platform> [version]" >&2
  exit 2
fi
image=$1
platform=$2
want_version=${3:-}

name=hostledger-smoke-$$
volume=hostledger-smoke-$$
tmp=$(mktemp -d)

cleanup() {
  status=$?
  if [[ $status -ne 0 ]]; then
    echo "--- container logs ($name) ---" >&2
    docker logs "$name" >&2 || true
  fi
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm -f "$volume" >/dev/null 2>&1 || true
  rm -rf "$tmp"
  exit "$status"
}
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# SPEC-foundation base policy; without a dashboard core sends it unchanged.
base_csp="default-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; script-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'"

# Image metadata: non-root user and the platform that was asked for.
user=$(docker image inspect "$image" --format '{{.Config.User}}')
[[ $user == 65532:65532 ]] || fail "image user is '$user', want 65532:65532"
got_platform=$(docker image inspect "$image" --format '{{.Os}}/{{.Architecture}}{{with .Variant}}/{{.}}{{end}}')
# arm64 images may carry the implicit v8 variant.
[[ ${got_platform%/v8} == "$platform" ]] || fail "image platform is '$got_platform', want '$platform'"
echo "ok: user $user, platform $got_platform"

version=$(docker run --rm --platform "$platform" "$image" version)
if [[ -n $want_version ]]; then
  [[ $version == "hostledger-core $want_version" ]] || fail "version output '$version', want 'hostledger-core $want_version'"
else
  [[ $version == "hostledger-core "?* ]] || fail "version output '$version', want 'hostledger-core <version>'"
fi
echo "ok: $version"

docker volume create "$volume" >/dev/null
docker run -d --name "$name" --platform "$platform" \
  --read-only --tmpfs /tmp \
  -v "$volume:/data" \
  -e HOSTLEDGER_RATES_URL= \
  -p 127.0.0.1::8080 \
  "$image" >/dev/null
hostport=$(docker port "$name" 8080/tcp | head -n1)
base=http://$hostport
echo "container $name listening on $base"

# Emulated platforms start slowly under QEMU.
deadline=$((SECONDS + 120))
until curl -fsS --max-time 2 "$base/healthz" >/dev/null 2>&1; do
  [[ $(docker inspect -f '{{.State.Running}}' "$name") == true ]] || fail "container exited before /healthz answered"
  ((SECONDS < deadline)) || fail "/healthz not ready after 120 s"
  sleep 2
done

health=$(curl -fsS --max-time 5 "$base/healthz")
[[ $health == ok ]] || fail "/healthz body '$health', want 'ok'"
echo "ok: /healthz"

code=$(curl -sS --max-time 10 -D "$tmp/root.headers" -o "$tmp/root.txt" -w '%{http_code}' "$base/")
[[ $code == 404 ]] || fail "/ status $code, want 404 (no dashboard configured)"
[[ $(cat "$tmp/root.txt") == "UI not configured: set HOSTLEDGER_DASHBOARD_DIR" ]] ||
  fail "/ body '$(cat "$tmp/root.txt")', want the HOSTLEDGER_DASHBOARD_DIR hint"
csp=$(sed -n 's/^[Cc]ontent-[Ss]ecurity-[Pp]olicy: //p' "$tmp/root.headers" | tr -d '\r')
[[ $csp == "$base_csp" ]] || fail "CSP '$csp', want the base policy"
[[ $csp != *sha256* ]] || fail "CSP has script hashes without a dashboard: '$csp'"
echo "ok: / 404 hint, base CSP"

curl -fsS --max-time 10 -D "$tmp/version.headers" -o "$tmp/version.json" "$base/api/version"
grep -qi '^content-type: application/json' "$tmp/version.headers" || fail "/api/version is not application/json"
jq -e '.name == "hostledger-core" and (.version | type == "string" and length > 0)' "$tmp/version.json" >/dev/null ||
  fail "/api/version body: $(cat "$tmp/version.json")"
if [[ -n $want_version ]]; then
  jq -e --arg v "$want_version" '.version == $v' "$tmp/version.json" >/dev/null ||
    fail "/api/version body $(cat "$tmp/version.json"), want version $want_version"
fi
echo "ok: /api/version $(cat "$tmp/version.json")"

# Signed out, every non-public /api path is 401, unknown ones included.
code=$(curl -sS --max-time 10 -o "$tmp/nope.json" -w '%{http_code}' "$base/api/nope")
[[ $code == 401 ]] || fail "/api/nope status $code, want 401 (signed out)"
jq -e '.error == "unauthorized"' "$tmp/nope.json" >/dev/null || fail "/api/nope body is not the 401 JSON error: $(cat "$tmp/nope.json")"
echo "ok: /api/nope 401 JSON"

# Distroless has no shell; read modes from the tar stream docker cp produces.
docker cp "$name:/data" - | tar -tvf - >"$tmp/data.list"
# GNU tar -tv columns: mode owner/group size date time name.
field_of() { awk -v p="$1" -v f="$2" '$NF == p { print $f }' "$tmp/data.list"; }
dir_mode=$(field_of data/ 1)
dir_owner=$(field_of data/ 2)
db_mode=$(field_of data/hostledger.db 1)
[[ $dir_mode == drwx------ ]] || fail "/data mode '$dir_mode', want drwx------ (0700)"
[[ $dir_owner == 65532/65532 ]] || fail "/data owner '$dir_owner', want 65532/65532"
[[ $db_mode == -rw------- ]] || fail "/data/hostledger.db mode '$db_mode', want -rw------- (0600)"
echo "ok: /data 0700, hostledger.db 0600"

docker cp "$name:/usr/share/doc/hostledger-core" - | tar -tvf - >"$tmp/doc.list"
for f in LICENSE THIRD_PARTY_NOTICES.md; do
  size=$(awk -v p="hostledger-core/$f" '$NF == p { print $3 }' "$tmp/doc.list")
  [[ ${size:-0} -gt 0 ]] || fail "/usr/share/doc/hostledger-core/$f missing or empty"
  echo "ok: /usr/share/doc/hostledger-core/$f ($size bytes)"
done

echo "smoke passed: $image ($platform)"
