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
   `PI_HOST_WEBUI_PORT`). Its `LanWorkspaceDeps` adapter calls host-core,
   `RuntimeService` and the Agent Host directly instead of Desktop IPC
   channels. Projects are ordinary host-core projects, registered at start
   from `--project` / `--projects-root`; organization metadata stays in the
   same file under the Host data directory that Desktop uses.
3. **Pairing stays the one-time-code flow.** A headless host has no Settings
   screen, so the code is written to stdout as `PI_HOST_WEBUI_PAIRING_CODE`
   and can be reissued through the existing owner-only admin socket
   (`pi-host webui-code`). Devices, revoke and sign-out keep their current
   semantics and storage.
4. **Authentication is never optional.** Every API call needs a paired
   device on any address; there is no "open" mode. The existing Host/Origin
   checks, CSRF token, CSP and cookie rules apply. For a port mapping or a
   TLS reverse proxy, `--webui-origin` (`PI_HOST_WEBUI_ORIGINS`) lists extra
   bare `http(s)://host[:port]` origins: a request is admitted only when its
   `Host` names one of them and its `Origin`, when sent, equals it. An
   `https` origin marks the cookie `Secure`. Forwarded headers are never
   trusted. Path prefixes are out of scope because the page uses
   root-relative URLs.
   *Amended:* pi-host also admits any `Host` that is an IP literal or
   `localhost` (any port), with `Origin` equal to `http://` plus that `Host`.
   DNS rebinding can only produce the attacker's own hostname, so these names
   keep the rebinding guard, and a port-mapped container works with no origin
   list. Origins are now needed only for DNS names. Desktop does not enable
   this.
   *Amended (owner request, 2026-12-09):* pi-host offers two more sign-in
   modes, chosen by its owner through the environment. **Password**
   (`PI_HOST_WEBUI_USERNAME` + `PI_HOST_WEBUI_PASSWORD` or `_PASSWORD_FILE`,
   at least 8 characters): `POST /login` issues the same device cookie as
   pairing; credentials are compared as SHA-256 digests in constant time;
   5 failures lock every login for a minute (per Host, since a proxy hides
   addresses); a full device list evicts the least recently active sign-in.
   No pairing code is printed, though `pi-host webui-code` still works for the
   owner. **Open** (`PI_HOST_WEBUI_AUTH=off`): no sign-in; every admitted
   request acts as one in-memory device. It exists for a Host reachable only
   through an authenticating proxy (SSO); Host/Origin, CSRF and CSP checks
   still apply, the Host logs a warning at start, and the owner is
   responsible for not publishing the port beyond that proxy. A public
   `GET /auth` tells the page which screen to show; Desktop passes no access
   option, answers no `/auth` or `/login`, and keeps pairing only.
5. **Remote principals keep the permission ceiling.** Every WebUI turn is
   admitted as a LAN principal, so host-core enforces the per-turn ceiling
   exactly as for Desktop-hosted LAN turns.
6. **Providers are configured on the host** with the existing
   `pi-host provider-import` payload over the admin socket (a container can
   run it from a mounted file at start). Credentials stay in host-core's
   store; they are never sent to the browser.
   *Amended by 7:* the browser can now manage providers as well; the import
   path stays.
7. **Browser Settings on the headless Host.** `packages/lan-webui` gains a
   settings handler (`createLanSettings`) that the edge serves under
   `/v1/settings/*` only when a host passes it; pi-host passes it unless
   `--webui-settings off`, Desktop never does, so the Desktop LAN WebUI is
   unchanged. Any paired device may use it, because on pi-host only the owner
   can obtain a pairing code. The handler calls host-core's existing
   `providers.*` and `settings.*` RPCs; it adds no RPC or schema. Rules:
   - API keys and custom header values are write-only and never returned.
   - A typed key is accepted only over an `https` trusted origin or a loopback
     `Host`; plain HTTP to any other address gets `INSECURE_TRANSPORT`. A
     forged `Host` only affects the sender's own request.
   - `/v1/settings/general` accepts an allowlist of agent-behavior fields that
     host-core or the headless launch actually honors; renderer-only and
     Electron-only preferences are not writable from the browser.
   - The page script for Settings (`settings.js`) is loaded only when
     `/v1/me` advertises it.
   Further Desktop settings (skills, MCP, subagents, modes, config sync,
   network, appearance) follow the same pattern in later changes.
   *Extended (2026-12-09):* skills and subagents use the existing `skills.*`
   (global level) and `agents.*` RPCs, also only when the host passes them
   (`createLanSettings({ agents })`). MCP servers and custom modes are owned
   by Electron main and need a headless runner before they can be offered.
8. **Desktop Remote Hosts through the WebUI port.** A container usually
   publishes only the WebUI port, while pi-host's RACP listener binds
   loopback. The pi-host WebUI listener therefore forwards RACP-WS upgrades
   on `/v1/racp/ws` to that loopback listener (`racpUpgrade` in
   `createLanServer`; pi-host passes it unless `--webui-remote-hosts off`,
   Desktop never does). Rules (security spec §3.5):
   - Forward only for the `secure` (trusted `https://` origin behind a TLS
     proxy) or `loopback` (SSH tunnel, loopback port mapping) transport, the
     same rule as typed API keys; plain LAN HTTP gets `403`.
   - The RACP listener still authenticates the bearer token itself; the
     forward adds no credential and changes no RACP contract.
   - Pairing tokens come from the owner-only admin socket
     (`pi-host remote-pair`) or from WebUI Settings ("Connect PI Desktop"),
     the latter only over `secure` or `loopback`.
   - Desktop needs no change: its Remote Hosts form already takes a
     `ws://`/`wss://` URL and a pairing token.
   Rejected: publishing the RACP port itself (a second port, and plain `ws://`
   on the LAN would violate security §5.1); terminating TLS inside pi-host
   (certificate management belongs to the proxy the deployment already has).

## Consequences

- The container image can serve the WebUI directly (`docker run -p 8080:8080`)
  with no Electron, X server or VNC.
- One WebUI implementation serves both Desktop and pi-host, so fixes land once.
- New public surface: pi-host CLI flags, env vars, the pairing stdout line and
  the admin `webui pair` action. These need spec and E2E coverage
  (`E2E-WEBUI-headless-*`).
- Desktop-only features in the WebUI (renderer notifications, sidebar sync)
  become no-ops on pi-host, and the spec has to say so.
- A container starts with only `docker compose up`: no origin list and no
  providers file; providers are added in the browser over HTTPS or localhost.
- With password sign-in the password crosses the network as typed; over
  plain HTTP that means in clear text, so the docs recommend HTTPS beyond a
  trusted LAN. With sign-in off, anyone who reaches the port has full access,
  including Settings and Remote Host pairing.
- Settings that control the Desktop machine itself (voice dictation, keep
  awake, window/tray/macOS options, remote SSH hosts) are not offered headless.
- The same container can be added to PI Desktop as a Remote Host, so its
  conversations show in Desktop, without SSH, over HTTPS or an SSH tunnel.
  The RACP listener becomes reachable from outside the container through the
  WebUI port; it stays bearer-authenticated, and plain LAN HTTP is refused.

## Delivery

1. Extract `packages/lan-webui` with Desktop as its only consumer; existing
   LAN WebUI tests and E2E pass unchanged.
2. pi-host adapter, CLI flags, pairing output, trusted origins and project
   registration; unit tests and a headless E2E using a mock model.
3. Docker image that serves the WebUI by default, with provider import from a
   mounted file, and a GHCR build workflow.
