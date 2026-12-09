# syntax=docker/dockerfile:1.7
#
# Self-hosted PI-Desktop LAN WebUI.
#
# Runs the headless pi-host (Rust host-core + Node agent runtime) with the LAN
# WebUI enabled, as an unprivileged user, with no Electron, X server, Docker
# socket or extra capabilities. Every browser must pair with a one-time code
# printed to the container log (`docker exec <ctr> pi-host webui-code` prints
# a fresh one). See docker/README.md.
#
# Build:   docker build -t pi-desktop-webui .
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
# pi-host bundle (Node workspace, agent sidecar, WebUI assets)
# ---------------------------------------------------------------------------
# The bundle is owned by root in the runtime image and only read by `pi`, so
# every file is made world-readable (some build outputs are written 0700).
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
 && chmod -R a+rX,go-w /out/pi-host \
 && sh /out/pi-host/install.sh --verify \
 && test -f /out/pi-host/webui/index.html

# ---------------------------------------------------------------------------
# runtime
# ---------------------------------------------------------------------------
FROM debian:${DEBIAN_RELEASE}-slim AS runtime
ARG PI_UID=1000
ARG PI_GID=1000
# git and ripgrep are for agent tools working in /workspace.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git ripgrep tini \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --gid "${PI_GID}" pi \
 && useradd --uid "${PI_UID}" --gid pi --create-home --shell /bin/bash pi \
 && usermod -p '*' pi \
 && install -d -o pi -g pi -m 0700 /data \
 && install -d -o pi -g pi -m 0755 /workspace

COPY --from=bundle /out/pi-host /opt/pi-host
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/pi-webui-entrypoint

USER pi
WORKDIR /home/pi
# The WebUI answers the machine's IP addresses and localhost on any published
# port; PI_HOST_WEBUI_ORIGINS is only needed for a hostname or an HTTPS proxy.
# The launcher finds its node next to itself, so it is put on PATH, not symlinked.
# HOME is inside /data: the agent keeps the user's global AGENTS.md
# (~/.pi/agent), skills and subagents (~/.agents) under HOME, and they must
# survive the container being recreated, as on an image update.
ENV PATH=/opt/pi-host/bin:$PATH \
    HOME=/data/home \
    PI_DESKTOP_DATA_DIR=/data \
    PI_HOST_WEBUI=1 \
    PI_HOST_WEBUI_BIND=0.0.0.0 \
    PI_HOST_WEBUI_PORT=8080 \
    PI_HOST_PROJECTS_ROOT=/workspace \
    PI_HOST_BROWSE_ROOT=/workspace

# /data: sessions, settings, providers, paired devices and the user's home
# (instructions, skills, subagents); owner-only, 0700.
# /workspace: project folders the agent may read and change.
VOLUME ["/data", "/workspace"]
EXPOSE 8080

# Any HTTP answer means the WebUI is listening; unpaired requests get 4xx.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["/opt/pi-host/bin/node", "-e", "fetch(`http://127.0.0.1:${process.env.PI_HOST_WEBUI_PORT}/`).then(() => process.exit(0), () => process.exit(1))"]

ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/usr/local/bin/pi-webui-entrypoint"]
CMD ["webui"]

LABEL org.opencontainers.image.title="PI-Desktop WebUI" \
      org.opencontainers.image.description="Headless pi-host serving the PI-Desktop LAN WebUI for self-hosting" \
      org.opencontainers.image.licenses="LGPL-3.0-or-later"
