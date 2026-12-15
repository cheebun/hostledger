# hostledger
Self-hosted inventory of servers, domains and hosting services: prices, due dates, and how much each deal saves

## Versions

hostledger ships as two components, released separately:

| Component | Image | Git tag | What it is |
|---|---|---|---|
| core | `ghcr.io/cheebun/hostledger-core:X.Y.Z` | `core-vX.Y.Z` | the server: `/api`, `/healthz`, and the dashboard files from a directory |
| dashboard | `ghcr.io/cheebun/hostledger-dashboard:A.B.C` | `dashboard-vA.B.C` | the web UI as static files (also on its GitHub Release as `hostledger-dashboard-A.B.C.tar.gz`) |

A dashboard-only change releases only the dashboard, so core `1.0.2` with dashboard `1.0.0` is normal.
The Helm chart is released with core and shares its version (`X.Y.Z`).
Images are tagged `X.Y.Z` and `sha-<commit>`, never `latest`, and are built for
`linux/amd64`, `linux/arm64`, `linux/arm/v7`, `linux/riscv64`, `linux/ppc64le` and `linux/s390x`.

## Run with Docker

The core image stores its SQLite database in `/data`; keep that on a volume.
The admin account is created on first run from `HOSTLEDGER_ADMIN_EMAIL` (default `admin@localhost`)
and `HOSTLEDGER_ADMIN_PASSWORD` (8 to 72 bytes). Both are read on first run only.

Core alone serves the API only (`/` answers `404 UI not configured`):

```bash
docker volume create hostledger-data
# -e NAME without a value passes the variable from your shell, keeping the password out of the command line.
export HOSTLEDGER_ADMIN_PASSWORD='...'
docker run -d --name hostledger -p 127.0.0.1:8080:8080 \
  -v hostledger-data:/data \
  -e HOSTLEDGER_ADMIN_EMAIL=you@example.com -e HOSTLEDGER_ADMIN_PASSWORD \
  ghcr.io/cheebun/hostledger-core:X.Y.Z
curl http://127.0.0.1:8080/api/version
```

With the dashboard, the way the Helm chart does it: the dashboard image's default command copies its
files into a volume, and core serves that volume read-only from `HOSTLEDGER_DASHBOARD_DIR`:

```bash
docker volume create hostledger-dashboard
docker run --rm -v hostledger-dashboard:/target ghcr.io/cheebun/hostledger-dashboard:A.B.C

docker volume create hostledger-data
docker run -d --name hostledger -p 127.0.0.1:8080:8080 \
  -v hostledger-data:/data \
  -v hostledger-dashboard:/dashboard:ro \
  -e HOSTLEDGER_DASHBOARD_DIR=/dashboard \
  -e HOSTLEDGER_ADMIN_EMAIL=you@example.com -e HOSTLEDGER_ADMIN_PASSWORD \
  ghcr.io/cheebun/hostledger-core:X.Y.Z
```

Open http://127.0.0.1:8080/. Core reads the dashboard once at startup: to change the dashboard version,
remove the `hostledger-dashboard` volume, run the copy again with the new image, and restart core.
Instead of the dashboard image you can extract `hostledger-dashboard-A.B.C.tar.gz` from the dashboard's GitHub
Release into a directory and bind-mount that at `/dashboard` (its third-party notices are under `licenses/`).

Behind a TLS-terminating reverse proxy, also set `HOSTLEDGER_BEHIND_TLS_PROXY=true` (Secure cookies, HSTS).
The proxy must pass the original `Host` header (nginx: `proxy_set_header Host $host;`): sign-in compares the
browser's `Origin` with `Host` and refuses a mismatch with `403`. With `HOSTLEDGER_BEHIND_TLS_PROXY` set, the
client IP used for sign-in throttling and the login log is the right-most `X-Forwarded-For` entry, so the proxy
must append the client address there.
For PostgreSQL instead of SQLite, set `DATABASE_URL=postgres://user:pass@host:5432/db`.

Exchange rates are fetched once a day from `HOSTLEDGER_RATES_URL` (default
`https://api.frankfurter.dev/v1/latest?base=USD`, European Central Bank rates, no key) and stored in the database.
The request carries no data about your inventory. Set `HOSTLEDGER_RATES_URL=` (empty) to never fetch; another
source must be `https` and answer `{"date":"YYYY-MM-DD","rates":{"EUR":0.92,…}}` against USD, without redirects.
HTTPS uses the system's CA certificates (the core image ships them). With the chart, set it through `extraEnv`.

## Install with Helm

The chart installs core plus the dashboard (copied by an init container). Two sources, same chart:

```bash
# OCI registry
helm install hostledger oci://ghcr.io/cheebun/charts/hostledger --version X.Y.Z

# or the Helm repository
helm repo add hostledger https://cheebun.github.io/hostledger
helm repo update
helm install hostledger hostledger/hostledger --version X.Y.Z
```

A released chart pins core by digest and the newest dashboard released before it by tag and digest, so no
image values are needed. `helm install` prints how to reach the service and where the admin password comes from.

Key values (see `values.yaml` in the chart for all of them):

| Value | Default | Purpose |
|---|---|---|
| `core.image.repository` / `tag` / `digest` | `ghcr.io/cheebun/hostledger-core` / chart `appVersion` / pinned at release | core image; `digest` wins over `tag` |
| `dashboard.enabled` | `true` | `false`: API only (no init container) |
| `dashboard.image.tag` / `digest` | pinned at release | run another dashboard version: set `tag` **and** clear `digest` (`--set dashboard.image.digest=`) |
| `persistence.enabled` / `size` / `storageClass` / `existingClaim` | `true` / `1Gi` / cluster default / none | SQLite volume at `/data` |
| `database.existingSecret` / `existingSecretKey` | none / `url` | Secret holding a `postgres://` `DATABASE_URL`; switches to PostgreSQL (no PVC) |
| `admin.email` | `admin@localhost` | first-run admin account |
| `admin.existingSecret` / `existingSecretKey` | none / `password` | Secret with the first-run admin password; never put the password in values |
| `behindTlsProxy` | `false` | set `true` behind a TLS-terminating Ingress or Gateway (Secure cookies, HSTS) |
| `httpRoute.enabled` / `ingress.enabled` | `false` | expose through Gateway API or Ingress |
| `replicaCount` | `1` | must stay `1` with SQLite |

Example: admin password from a Secret, exposed through a Gateway API HTTPRoute with TLS at the gateway.

```bash
kubectl create secret generic hostledger-admin --from-literal=password="$HOSTLEDGER_ADMIN_PASSWORD"
```

```yaml
# values.yaml
admin:
  email: you@example.com
  existingSecret: hostledger-admin
behindTlsProxy: true
httpRoute:
  enabled: true
  parentRefs:
    - name: edge-gw
      namespace: edge
  hostnames:
    - hostledger.example.com
```

```bash
helm install hostledger oci://ghcr.io/cheebun/charts/hostledger --version X.Y.Z -f values.yaml
```

**SQLite runs a single replica.** In the default SQLite mode the chart refuses to render with `replicaCount`
above 1 and uses the `Recreate` strategy, so two pods never open the same file. Put the volume on block
storage, not NFS-like network storage (SQLite file locking is unreliable there). To run more replicas, set
`database.existingSecret` to a Secret with a PostgreSQL `DATABASE_URL`; then there is no PVC and any `replicaCount`
works.
