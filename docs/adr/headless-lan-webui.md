# ADR: Serve the LAN WebUI from the headless `pi-host`

- Status: Proposed
- Date: 2026-12-09
- Related: [LAN WebUI MVP](../spec/01-product/03-lan-webui-mvp.md), [A one-time code pairs a LAN WebUI device directly](lan-webui-code-pairing.md), [Host-core enforces the remote permission ceiling per turn](turn-permission-ceiling.md), [ADR 0284](0284-headless-runtime-boundary.md), issue vastsa/PI-Desktop#2779

## Context

People want to run PI-Desktop on an always-on machine (home server, NAS, VPS,
container) and use it from a browser on any device. The LAN WebUI already
covers the browser side, but its server lives in
`apps/desktop/electron/main/lan-webui/` and is started from Desktop Settings.
It runs only while the Electron app is open on a machine with a display.

The headless `pi-host` already composes everything a LAN turn needs without
Electron: host-core, the agent sidecar under `RuntimeSupervisor`,
`RuntimeService`, and the Agent Host module (ADR 0284). It lacks the HTTP edge,
pairing, project catalog, and a way to configure providers without the Desktop
UI.

## Decision

1. **Extract the Electron-independent LAN WebUI into `packages/lan-webui`.**
   It holds `server`, `workspace`, `state`, `multipart`, `attachments`,
   `tool-approvals`, `models` and the static assets. It depends on `shared`,
   `agent-host` and `host-runtime` only, never on `electron` or `apps/desktop`.
   Desktop keeps a thin adapter (`electron/main/lan-webui/`) that supplies
   `LanWorkspaceDeps` from its IPC handlers, the renderer notifier and the
   sidebar-backed organization store. Desktop behavior does not change.
2. **`pi-host` gains an opt-in WebUI listener**: `--webui`, `--webui-host`,
   `--webui-port` (env `PI_HOST_WEBUI`, `PI_HOST_WEBUI_BIND`,
   `PI_HOST_WEBUI_PORT`). Its `LanWorkspaceDeps` adapter calls host-core and
   `RuntimeService` directly instead of Desktop IPC channels, and keeps the
   project catalog in a pi-host-owned file under the data directory.
3. **Pairing stays the one-time-code flow.** A headless host has no Settings
   screen, so the code is written to stdout as `PI_HOST_WEBUI_PAIRING_CODE`
   and can be reissued through the existing admin socket
   (`pi-host webui pair`). Devices, revoke and sign-out keep their current
   semantics and storage.
4. **Authentication is never optional off loopback.** The listener refuses a
   non-loopback bind unless pairing is active; there is no "open" mode. The
   existing Host/Origin checks, CSRF token, CSP and cookie rules apply
   unchanged. Behind a reverse proxy, `--webui-trusted-origin` adds allowed
   origins and `--webui-base-path` sets a path prefix; nothing trusts
   forwarded headers by default.
5. **Remote principals keep the permission ceiling.** Every WebUI turn is
   admitted as a LAN principal, so host-core enforces the per-turn ceiling
   exactly as for Desktop-hosted LAN turns.
6. **Providers are configured on the host.** pi-host reads an optional
   pre-seeded provider file (`PI_HOST_PROVIDERS_FILE`) at start and accepts the
   existing provider-import payload over the admin socket. Credentials stay in
   host-core's store; they are never sent to the browser.

## Consequences

- The container image can serve the WebUI directly (`docker run -p 8080:8080`)
  with no Electron, X server or VNC.
- One WebUI implementation serves both Desktop and pi-host, so fixes land once.
- New public surface: pi-host CLI flags, env vars, the pairing stdout line and
  the admin `webui pair` action. These need spec and E2E coverage
  (`E2E-WEBUI-headless-*`).
- Desktop-only features in the WebUI (renderer notifications, sidebar sync)
  become no-ops on pi-host, and the spec has to say so.

## Delivery

1. Extract `packages/lan-webui` with Desktop as its only consumer; existing
   LAN WebUI tests and E2E pass unchanged.
2. pi-host adapter, CLI flags, pairing output and loopback-only default; unit
   tests and a headless E2E using a mock model.
3. Non-loopback bind, trusted origins and base path; security review against
   `05-security/02-remote-control-security.md`.
4. Provider seeding; Docker image serves the WebUI by default.
