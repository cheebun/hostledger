#!/usr/bin/env bash
# Render-time assertions for charts/hostledger. Needs only helm, grep and awk.
# Usage: scripts/chart-test.sh   (HELM=/path/to/helm to override the binary)
set -euo pipefail

HELM=${HELM:-helm}
CHART="$(cd "$(dirname "$0")/.." && pwd)/charts/hostledger"
fails=0
passes=0
out=""

pass() { echo "PASS: $1"; passes=$((passes + 1)); }
fail() { echo "FAIL: $1"; fails=$((fails + 1)); }
check() { if "$@"; then pass "$desc"; else fail "$desc"; fi; }

render() { out=$("$HELM" template t "$CHART" "$@"); }
has() { desc="${desc_prefix}: has '$1'"; check grep -qF -- "$1" <<<"$out"; }
lacks() { ! grep -qF -- "$1"; }
hasnt() { desc="${desc_prefix}: no '$1'"; check lacks "$1" <<<"$out"; }
# The env entry named $1 is followed (within 4 lines) by a secretKeyRef.
# shellcheck disable=SC2016 # $0 is awk, not shell
env_from_secret() {
  desc="${desc_prefix}: $1 from secretKeyRef"
  check awk -v n="$1" '
    $0 ~ "- name: " n "$" { at = NR }
    at && NR <= at + 4 && /secretKeyRef:/ { found = 1 }
    END { exit !found }' <<<"$out"
}

# Defaults: SQLite on a PVC, Recreate, no optional resources.
desc_prefix=defaults
render
has 'kind: Deployment'
has 'kind: PersistentVolumeClaim'
has 'kind: Service'
has 'type: Recreate'
has 'value: sqlite:///data/hostledger.db'
has 'mountPath: /data'
has 'mountPath: /tmp'
has 'ipFamilyPolicy: PreferDualStack'
has 'type: ClusterIP'
has 'image: ghcr.io/cheebun/hostledger:'
has 'automountServiceAccountToken: false'
has 'readOnlyRootFilesystem: true'
has 'fsGroupChangePolicy: OnRootMismatch'
has 'startupProbe:'
hasnt 'kind: HTTPRoute'
hasnt 'kind: Ingress'
hasnt 'kind: PodDisruptionBudget'
hasnt 'HOSTLEDGER_ADMIN_PASSWORD'
hasnt 'secretKeyRef'

desc_prefix=httproute
render --set httpRoute.enabled=true --set 'httpRoute.hostnames[0]=hl.example.com' --set 'httpRoute.parentRefs[0].name=gw'
has 'kind: HTTPRoute'
has 'apiVersion: gateway.networking.k8s.io/v1'
has '- hl.example.com'
has 'name: gw'

desc_prefix=ingress
render --set ingress.enabled=true --set ingress.className=nginx --set 'ingress.hosts[0].host=hl.example.com' \
  --set 'ingress.hosts[0].paths[0].path=/' --set 'ingress.hosts[0].paths[0].pathType=Prefix' \
  --set 'ingress.tls[0].secretName=hl-tls' --set 'ingress.tls[0].hosts[0]=hl.example.com'
has 'kind: Ingress'
has 'ingressClassName: nginx'
has 'host: "hl.example.com"'
has 'secretName: hl-tls'

desc_prefix=pdb
render --set podDisruptionBudget.enabled=true
has 'kind: PodDisruptionBudget'
has 'minAvailable: 1'

desc_prefix=loadbalancer
render --set service.type=LoadBalancer
has 'type: LoadBalancer'

desc_prefix=digest
render --set image.tag=9.9.9 --set image.digest=sha256:0123abcd
has 'image: ghcr.io/cheebun/hostledger@sha256:0123abcd'
hasnt 'hostledger:9.9.9'

desc_prefix=admin-secret
render --set admin.existingSecret=hl-admin
env_from_secret HOSTLEDGER_ADMIN_PASSWORD
has 'name: hl-admin'
has 'key: password'

desc_prefix=postgres
render --set database.existingSecret=hl-db --set replicaCount=3
hasnt 'kind: PersistentVolumeClaim'
hasnt 'sqlite://'
hasnt 'mountPath: /data'
has 'type: RollingUpdate'
has 'replicas: 3'
env_from_secret DATABASE_URL
has 'name: hl-db'
has 'key: url'

desc="sqlite + replicaCount=2 fails to render"
if err=$("$HELM" template t "$CHART" --set replicaCount=2 2>&1); then
  fail "$desc"
else
  check grep -qF 'replicaCount: 1' <<<"$err"
fi

desc="helm lint --strict (defaults)"
check "$HELM" lint --strict "$CHART" --quiet
desc="helm lint --strict (postgres)"
check "$HELM" lint --strict "$CHART" --quiet --set database.existingSecret=hl-db

echo "${passes} passed, ${fails} failed"
[ "$fails" -eq 0 ]
