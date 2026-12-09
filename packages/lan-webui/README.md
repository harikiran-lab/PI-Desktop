# @pi-desktop/lan-webui

The Electron-independent part of the LAN WebUI: the HTTP edge with pairing,
CSRF and CSP (`server`), the browser workspace over the Agent Host and
host-core (`workspace`), saved device state, uploads, tool approvals, model
options and the project organization store.

Hosts supply `LanWorkspaceDeps` and the static assets. Desktop adapts it in
`apps/desktop/electron/main/lan-webui/`. See the
[LAN WebUI spec](../../docs/spec/01-product/03-lan-webui-mvp.md).

Depends only on `shared`, `agent-host` and `host-runtime`; never on
`electron` or `apps/desktop`.
