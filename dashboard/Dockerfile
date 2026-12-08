# syntax=docker/dockerfile:1

# hostledger-dashboard: the built SPA on busybox, copied into a shared volume by an init container
# (`cp -R /dashboard/. /target/`, the default CMD) and served by hostledger-core from HOSTLEDGER_DASHBOARD_DIR.

# Newest busybox.net *stable* release (1.37.0 and 1.38.0 are marked unstable) whose musl image has all six platforms.
# The tag is also written into BUSYBOX.md; bump tag and digest together.
ARG BUSYBOX_VERSION=1.36.1

# The SPA output is platform-independent: build it once, natively.
FROM --platform=$BUILDPLATFORM node:26.14.0-trixie-slim AS web
ARG BUSYBOX_VERSION
# Node 25+ no longer bundles corepack, so pnpm comes from npm at the pinned version.
RUN npm install -g pnpm@12.26.0
WORKDIR /app/dashboard
COPY dashboard/package.json dashboard/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY dashboard/ ./
# Prerender fetches its own preview server on "localhost"; in the BuildKit sandbox the listener and the
# fetch otherwise resolve it to different loopback families (ECONNREFUSED). Pin both to IPv4.
RUN NODE_OPTIONS=--dns-result-order=ipv4first pnpm build
# Notices for the packages in the client bundle (dist/meta/bundled-packages.json from the build);
# fails on a licence outside the about.toml allow-list.
COPY about.toml LICENSE /app/
RUN set -eu; \
    pnpm licenses list --prod --json > /tmp/licenses.json; \
    node scripts/web-notices.mjs /tmp/licenses.json /app/about.toml dist/meta/bundled-packages.json > /tmp/web-notices.md; \
    mkdir -p /out/doc; \
    cp /app/LICENSE /out/doc/LICENSE; \
    { printf '# Third-party notices\n\nhostledger-dashboard includes the following third-party software.\n'; \
      printf 'The busybox base image is covered by BUSYBOX.md.\n\n'; \
      cat /tmp/web-notices.md; } > /out/doc/THIRD_PARTY_NOTICES.md; \
    printf '%s\n' '# BusyBox' '' \
      "This image is based on the official busybox:${BUSYBOX_VERSION}-musl image, which contains BusyBox ${BUSYBOX_VERSION}." \
      '' 'BusyBox is licensed under the GNU General Public License version 2 (GPL-2.0-only).' \
      "Its source code is available from https://busybox.net/downloads/busybox-${BUSYBOX_VERSION}.tar.bz2" \
      '(all releases: https://busybox.net/downloads/).' > /out/doc/BUSYBOX.md; \
    # Mount point for the init container's copy; a fresh Docker volume inherits its owner.
    install -d -m 0755 /out/rootfs/target

FROM busybox:${BUSYBOX_VERSION}-musl@sha256:3c6ae8008e2c2eedd141725c30b20d9c36b026eb796688f88205845ef17aa213
ARG HOSTLEDGER_VERSION=dev
ARG HOSTLEDGER_REVISION=unknown
LABEL org.opencontainers.image.title="hostledger-dashboard" \
      org.opencontainers.image.source="https://github.com/cheebun/hostledger" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="$HOSTLEDGER_VERSION" \
      org.opencontainers.image.revision="$HOSTLEDGER_REVISION"
COPY --from=web /app/dashboard/dist/client /dashboard
COPY --from=web /out/doc/ /usr/share/doc/hostledger-dashboard/
COPY --from=web --chown=65532:65532 /out/rootfs/ /
USER 65532:65532
CMD ["cp", "-R", "/dashboard/.", "/target/"]
