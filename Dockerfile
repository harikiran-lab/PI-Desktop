# syntax=docker/dockerfile:1.7
#
# Headless PI-Desktop Remote Host image.
#
# The container runs an OpenSSH server as an unprivileged `pi` user. PI-Desktop's
# Settings -> Remote Hosts (Experimental) connects over SSH, installs or reuses
# the matching pi-host bundle under ~/.pi-desktop/pi-host and starts it on the
# container's loopback. A pi-host bundle built from this checkout is also baked
# in at /opt/pi-host for manual use (`pi-host --help`).
#
# Build:   docker build -t pi-desktop-host .
# Run:     see docker/README.md and docker/compose.yaml

ARG NODE_VERSION=24
ARG RUST_VERSION=1
ARG DEBIAN_RELEASE=bookworm

# ---------------------------------------------------------------------------
# host-core (Rust)
# ---------------------------------------------------------------------------
FROM rust:${RUST_VERSION}-${DEBIAN_RELEASE} AS host-core
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY .cargo ./.cargo
COPY crates ./crates
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/src/target,sharing=locked \
    cargo build --release --locked -p host-core \
 && install -D -m 0755 target/release/pi-desktop-host-core /out/pi-desktop-host-core

# ---------------------------------------------------------------------------
# pi-host bundle (Node workspace + agent sidecar)
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-${DEBIAN_RELEASE} AS bundle
ENV PNPM_HOME=/pnpm \
    CI=1 \
    ELECTRON_SKIP_BINARY_DOWNLOAD=1 \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
ENV PATH=$PNPM_HOME:$PATH
WORKDIR /src
COPY . .
RUN corepack enable \
 && corepack install
RUN --mount=type=cache,target=/pnpm/store,sharing=locked \
    pnpm config set store-dir /pnpm/store \
 && pnpm install --frozen-lockfile --filter "@pi-desktop/pi-host..."
RUN pnpm --filter "@pi-desktop/pi-host..." build \
 && pnpm --filter @pi-desktop/agent-runtime bundle
COPY --from=host-core /out/pi-desktop-host-core /tmp/host-core/pi-desktop-host-core
RUN node apps/pi-host/scripts/bundle.mjs \
      --host-core /tmp/host-core/pi-desktop-host-core \
      --out /out/pi-host \
 && sh /out/pi-host/install.sh --verify

# ---------------------------------------------------------------------------
# runtime
# ---------------------------------------------------------------------------
FROM debian:${DEBIAN_RELEASE}-slim AS runtime
ARG PI_UID=1000
ARG PI_GID=1000
# tar/curl/coreutils/util-linux(flock)/procps(ps) are what the desktop's SSH
# bootstrap script needs; git and ripgrep are for agent tools in /workspace.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git openssh-server procps ripgrep tar tini util-linux \
 && rm -rf /var/lib/apt/lists/* \
 && rm -f /etc/ssh/ssh_host_* \
 && groupadd --gid "${PI_GID}" pi \
 && useradd --uid "${PI_UID}" --gid pi --create-home --shell /bin/bash pi \
 && usermod -p '*' pi \
 && install -d -o pi -g pi -m 0700 /workspace

COPY --from=bundle /out/pi-host /opt/pi-host
RUN ln -s /opt/pi-host/bin/pi-host /usr/local/bin/pi-host \
 && ln -s /opt/pi-host/bin/pi-desktop-host-core /usr/local/bin/pi-desktop-host-core
COPY docker/sshd_config /etc/pi-host/sshd_config
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/pi-host-entrypoint

USER pi
WORKDIR /home/pi
ENV PI_HOST_BROWSE_ROOT=/workspace

# /home/pi holds ~/.pi-desktop (sessions, config, providers, plugins, the
# desktop-installed pi-host), ~/.ssh and the persisted SSH host keys.
VOLUME ["/home/pi", "/workspace"]
EXPOSE 2222

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD sh -c 'kill -0 "$(cat /tmp/pi-host-sshd.pid)"'

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/pi-host-entrypoint"]
CMD ["sshd"]

LABEL org.opencontainers.image.title="PI-Desktop Remote Host" \
      org.opencontainers.image.description="Headless pi-host for PI-Desktop Remote Hosts over SSH" \
      org.opencontainers.image.licenses="LGPL-3.0-or-later"
