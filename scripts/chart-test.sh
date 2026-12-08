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

# Every render pins a dashboard tag: the chart has no default for it.
DASH=(--set dashboard.image.tag=0.1.0)
render() { out=$("$HELM" template t "$CHART" "${DASH[@]}" "$@"); }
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

# release-please bumps appVersion; the default core tag follows it.
app_version=$("$HELM" show chart "$CHART" | sed -n 's/^appVersion: *"\{0,1\}\([^"]*\)"\{0,1\}$/\1/p')
[ -n "$app_version" ] || { echo "FAIL: no appVersion in Chart.yaml" >&2; exit 1; }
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
has "image: ghcr.io/cheebun/hostledger-core:${app_version}"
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
render --set core.image.tag=9.9.9 --set core.image.digest=sha256:0123abcd \
  --set dashboard.image.digest=sha256:4567cdef
has 'image: ghcr.io/cheebun/hostledger-core@sha256:0123abcd'
has 'image: ghcr.io/cheebun/hostledger-dashboard@sha256:4567cdef'
hasnt 'hostledger-core:9.9.9'
hasnt 'hostledger-dashboard:0.1.0'

desc_prefix=dashboard
render
has 'initContainers:'
has 'image: ghcr.io/cheebun/hostledger-dashboard:0.1.0'
has 'mountPath: /target'
has 'mountPath: /dashboard'
has 'readOnly: true'
has 'name: HOSTLEDGER_DASHBOARD_DIR'
has 'value: /dashboard'
has 'memory: 16Mi'
desc="dashboard: init container runs the image default command"
check lacks 'command:' <<<"$out"
desc="dashboard: emptyDir volume named dashboard"
# shellcheck disable=SC2016 # $0 is awk, not shell
check awk 'prev ~ /- name: dashboard$/ && /emptyDir: \{\}/ { found = 1 } { prev = $0 } END { exit !found }' <<<"$out"
desc="dashboard: init container has the core securityContext"
check test "$(grep -c 'readOnlyRootFilesystem: true' <<<"$out")" -eq 2

desc_prefix=dashboard-off
render --set dashboard.enabled=false
hasnt 'initContainers:'
hasnt 'hostledger-dashboard'
hasnt 'HOSTLEDGER_DASHBOARD_DIR'
hasnt 'mountPath: /dashboard'
hasnt 'name: dashboard'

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
if err=$("$HELM" template t "$CHART" "${DASH[@]}" --set replicaCount=2 2>&1); then
  fail "$desc"
else
  check grep -qF 'replicaCount: 1' <<<"$err"
fi

desc="dashboard enabled without tag or digest fails to render"
if err=$("$HELM" template t "$CHART" 2>&1); then
  fail "$desc"
else
  check grep -qF 'set dashboard.image.tag or dashboard.image.digest, or dashboard.enabled=false' <<<"$err"
fi

desc="helm lint --strict (defaults with dashboard tag)"
check "$HELM" lint --strict "$CHART" --quiet "${DASH[@]}"
desc="helm lint --strict (postgres)"
check "$HELM" lint --strict "$CHART" --quiet "${DASH[@]}" --set database.existingSecret=hl-db
desc="helm lint --strict (dashboard off)"
check "$HELM" lint --strict "$CHART" --quiet --set dashboard.enabled=false

echo "${passes} passed, ${fails} failed"
[ "$fails" -eq 0 ]
