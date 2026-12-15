#!/usr/bin/env bash
# Install the chart on a kind cluster with locally loaded images, probe it, restart it and check the
# SQLite file survived on the PVC.
# Usage: scripts/kind-test.sh <kind-cluster> <core-image:tag> <dashboard-image:tag>
set -euo pipefail

CLUSTER=$1
CORE=$2
DASH=$3
REL=hostledger
CHART="$(cd "$(dirname "$0")/.." && pwd)/charts/hostledger"
PORT=18080
URL=http://127.0.0.1:$PORT
pf=""

dump() {
  echo "::group::cluster state"
  kubectl get all,pvc,pv,events -A || true
  kubectl describe pod -l app.kubernetes.io/instance=$REL || true
  kubectl logs -l app.kubernetes.io/instance=$REL -c dashboard --tail=100 || true
  kubectl logs -l app.kubernetes.io/instance=$REL -c hostledger --tail=200 || true
  kubectl logs -l app.kubernetes.io/instance=$REL -c hostledger --previous --tail=100 || true
  echo "::endgroup::"
}
cleanup() {
  status=$?
  [ -n "$pf" ] && kill "$pf" 2>/dev/null
  [ "$status" -ne 0 ] && dump
  exit "$status"
}
trap cleanup EXIT

die() { echo "FAIL: $*" >&2; exit 1; }

forward() {
  [ -n "$pf" ] && kill "$pf" 2>/dev/null
  kubectl port-forward "svc/$REL" "$PORT:80" >/dev/null 2>&1 &
  pf=$!
  for _ in $(seq 30); do
    curl -fsS --max-time 2 "$URL/healthz" >/dev/null 2>&1 && return
    sleep 1
  done
  die "port-forward to svc/$REL never answered /healthz"
}

probe() {
  local body headers
  body=$(curl -fsS --max-time 5 "$URL/healthz")
  [ "$body" = ok ] || die "/healthz body: '$body'"
  body=$(curl -fsS --max-time 5 "$URL/api/version")
  grep -qF '"name":"hostledger-core"' <<<"$body" || die "/api/version body: '$body'"
  headers=$(mktemp)
  body=$(curl -fsS --max-time 5 -D "$headers" "$URL/")
  grep -qF '<title>hostledger</title>' <<<"$body" || die "/ does not serve the dashboard shell"
  grep -i '^content-security-policy:' "$headers" | grep -qF "'sha256-" || die "/ CSP lacks 'sha256-: $(cat "$headers")"
  rm -f "$headers"
  echo "PASS: /healthz, /api/version, / (shell + CSP hashes)"
}

pod_uid() { kubectl get pod -l app.kubernetes.io/instance=$REL -o jsonpath='{.items[*].metadata.uid}'; }

# "<inode> <birth time>" of the DB file, read on the kind node from the PV's hostPath (local-path provisioner).
# The core image is distroless (no shell to exec into); the node container has coreutils.
db_stat() {
  local pv path
  pv=$(kubectl get pvc "$REL" -o jsonpath='{.spec.volumeName}')
  path=$(kubectl get pv "$pv" -o jsonpath='{.spec.hostPath.path}{.spec.local.path}')
  [ -n "$path" ] || die "PV $pv has no hostPath/local path"
  docker exec "$CLUSTER-control-plane" stat -c '%i %w' "$path/hostledger.db"
}

kind load docker-image "$CORE" "$DASH" --name "$CLUSTER"

helm install "$REL" "$CHART" \
  --set core.image.repository="${CORE%:*}" --set core.image.tag="${CORE##*:}" --set core.image.pullPolicy=Never \
  --set dashboard.image.repository="${DASH%:*}" --set dashboard.image.tag="${DASH##*:}" \
  --set dashboard.image.pullPolicy=Never \
  --set 'extraEnv[0].name=HOSTLEDGER_RATES_URL' --set-string 'extraEnv[0].value='
kubectl rollout status "deploy/$REL" --timeout 3m
forward
probe

before=$(db_stat) || die "hostledger.db is not on the PVC after the first start"
uid_before=$(pod_uid)
echo "before restart: pod $uid_before, db inode/birth $before"
case $before in *' -') die "no birth time from stat; the identity check would be inode-only" ;; esac

kubectl rollout restart "deploy/$REL"
kubectl rollout status "deploy/$REL" --timeout 3m
uid_after=$(pod_uid)
[ "$uid_after" != "$uid_before" ] || die "rollout restart did not replace the pod"
forward
probe

after=$(db_stat) || die "hostledger.db is gone after the restart"
echo "after restart:  pod $uid_after, db inode/birth $after"
# Same inode and birth time: the new pod opened the existing file rather than creating a new database.
[ "$after" = "$before" ] || die "DB file changed identity across the restart ($before -> $after)"
echo "PASS: restart kept the database file on the PVC"
