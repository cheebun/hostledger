# syntax=docker/dockerfile:1

# Base images are pinned by tag, not digest, so upstream security fixes arrive on rebuild.

# The SPA output is platform-independent: build it once, natively.
FROM --platform=$BUILDPLATFORM node:26.14.0-trixie-slim AS dashboard
# Node 25+ no longer bundles corepack, so pnpm comes from npm at the pinned version.
RUN npm install -g pnpm@12.26.0
WORKDIR /app/dashboard
COPY dashboard/package.json dashboard/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY dashboard/ ./
# Prerender fetches its own preview server on "localhost"; in the BuildKit sandbox the listener and the
# fetch otherwise resolve it to different loopback families (ECONNREFUSED). Pin both to IPv4.
RUN NODE_OPTIONS=--dns-result-order=ipv4first pnpm build
# Licence notices for the web dependencies; fails on a licence outside the about.toml allow-list.
COPY about.toml /app/about.toml
RUN pnpm licenses list --prod --json > /tmp/licenses.json \
 && node scripts/web-notices.mjs /tmp/licenses.json /app/about.toml > /app/web-notices.md

# Third-party notices: Rust graph (cargo-about) plus the web notices from the dashboard stage.
FROM --platform=$BUILDPLATFORM rust:1.100.1-slim-trixie AS notices
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    cargo install cargo-about --version 0.9.3 --locked --features cli
WORKDIR /app
COPY rust-toolchain.toml Cargo.toml Cargo.lock about.toml about.hbs ./
COPY crates ./crates
COPY --from=dashboard /app/web-notices.md /tmp/web-notices.md
# cargo-about exits non-zero on a licence outside the about.toml allow-list.
# sharing=locked: the notices and build stages run in parallel and must not unpack crates into the shared registry at once.
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    set -eu; \
    cargo about generate --fail about.hbs > /tmp/rust-notices.md; \
    mkdir -p /out; \
    { printf '# Third-party notices\n\nhostledger includes the following third-party software.\n\n'; \
      cat /tmp/rust-notices.md; printf '\n'; cat /tmp/web-notices.md; } > /out/THIRD_PARTY_NOTICES.md

# Cross-compile on the build host; rustc under QEMU is far too slow.
FROM --platform=$BUILDPLATFORM rust:1.100.1-slim-trixie AS build
ARG TARGETPLATFORM
WORKDIR /app

# Toolchain and C cross compilers first, so they stay cached across source changes.
# libsqlite3-sys (bundled) and ring compile C, so the target needs a gcc and ar, not just a linker.
COPY rust-toolchain.toml ./
RUN set -eu; \
    case "$TARGETPLATFORM" in \
      linux/amd64)   t=x86_64-unknown-linux-gnu;      deb=amd64;   gnu=x86_64-linux-gnu ;; \
      linux/arm64)   t=aarch64-unknown-linux-gnu;     deb=arm64;   gnu=aarch64-linux-gnu ;; \
      linux/arm/v7)  t=armv7-unknown-linux-gnueabihf; deb=armhf;   gnu=arm-linux-gnueabihf ;; \
      linux/riscv64) t=riscv64gc-unknown-linux-gnu;   deb=riscv64; gnu=riscv64-linux-gnu ;; \
      linux/ppc64le) t=powerpc64le-unknown-linux-gnu; deb=ppc64el; gnu=powerpc64le-linux-gnu ;; \
      linux/s390x)   t=s390x-unknown-linux-gnu;       deb=s390x;   gnu=s390x-linux-gnu ;; \
      *) echo "unsupported TARGETPLATFORM: $TARGETPLATFORM" >&2; exit 1 ;; \
    esac; \
    rustup target add "$t"; \
    if [ "$t" = "$(rustc -vV | sed -n 's/^host: //p')" ]; then \
      cc=gcc; ar=ar; \
    else \
      apt-get update; \
      # Debian package names use '-' where the gcc triple has '_' (x86_64 -> x86-64).
      apt-get install -y --no-install-recommends "gcc-$(echo "$gnu" | tr _ -)" "libc6-dev-$deb-cross"; \
      rm -rf /var/lib/apt/lists/*; \
      cc="$gnu-gcc"; ar="$gnu-ar"; \
    fi; \
    echo "$t $cc $ar" > /target

COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
# rust-embed reads ../../dashboard/dist/client/ relative to the crate at compile time.
COPY --from=dashboard /app/dashboard/dist/client ./dashboard/dist/client
ARG HOSTLEDGER_VERSION=dev
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/app/target \
    set -eu; \
    read -r t cc ar < /target; \
    tu=$(echo "$t" | tr - _); \
    export "CC_$tu=$cc" "AR_$tu=$ar" "CARGO_TARGET_$(echo "$tu" | tr a-z A-Z)_LINKER=$cc"; \
    HOSTLEDGER_VERSION="$HOSTLEDGER_VERSION" cargo build --release --locked --target "$t"; \
    # target/ is a cache mount and vanishes after this RUN, so copy the binary out.
    install -D "target/$t/release/hostledger-core" /out/hostledger-core; \
    # COPY of a directory creates the target dir 0755, so ship /data as an entry of a staging root
    # to keep its 0700 mode.
    install -d -m 0700 /out/rootfs/data

# Same Debian 13 glibc as the builder, so no GLIBC version mismatch at startup.
FROM gcr.io/distroless/cc-debian13:nonroot AS runtime
ARG HOSTLEDGER_VERSION=dev
ARG HOSTLEDGER_REVISION=unknown
LABEL org.opencontainers.image.title="hostledger" \
      org.opencontainers.image.source="https://github.com/cheebun/hostledger" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="$HOSTLEDGER_VERSION" \
      org.opencontainers.image.revision="$HOSTLEDGER_REVISION"
COPY --from=build /out/hostledger-core /usr/local/bin/hostledger-core
COPY --from=build --chown=65532:65532 /out/rootfs/ /
COPY LICENSE /usr/share/doc/hostledger/LICENSE
COPY --from=notices /out/THIRD_PARTY_NOTICES.md /usr/share/doc/hostledger/THIRD_PARTY_NOTICES.md
USER 65532:65532
EXPOSE 8080
ENV HOSTLEDGER_ADDR=[::]:8080 \
    DATABASE_URL=sqlite:///data/hostledger.db
ENTRYPOINT ["/usr/local/bin/hostledger-core"]
