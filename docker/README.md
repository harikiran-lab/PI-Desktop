# PI-Desktop WebUI container

A single-user, self-hosted PI-Desktop you use from a browser. The image runs
the headless `pi-host` (Rust host-core and the Node agent runtime) with the LAN
WebUI (`pi-host --webui`). There is no Electron or X server. It runs as an
unprivileged user and needs no Docker socket, `--privileged` or extra
capabilities.

Image: `ghcr.io/harikiran-lab/pi-desktop-webui` (linux/amd64). Tags:
`latest` (main), `main`, `sha-<short>` and `<version>` for `v*` tags.

## Run

```sh
docker run -d --name pi-webui -p 8080:8080 \
  -v pi-data:/data -v "$HOME/projects:/workspace" \
  --cap-drop ALL --security-opt no-new-privileges:true \
  ghcr.io/harikiran-lab/pi-desktop-webui:latest

docker logs pi-webui | grep PAIRING_CODE      # PI_HOST_WEBUI_PAIRING_CODE {"code":"123456",...}
docker exec pi-webui pi-host webui-code       # a fresh code at any time
```

Prefer a username and password over pairing codes? See [Sign-in](#sign-in).

1. Open `http://<machine IP>:8080` (or `http://localhost:8080` on the machine
   itself) and enter the six-digit code. Each browser pairs once; a code is
   single-use and expires after 5 minutes, so if the one from the start-up log
   has expired, run `pi-host webui-code` for a new one. On Unraid or
   Portainer, the code is in the container's log view and the command runs
   in its console.
2. Open **Settings → Providers & models**, add a provider with its API key
   and models, and start a conversation.

That is the whole setup: no origin list and no providers file.
[compose.yaml](compose.yaml) is the same setup for Docker Compose
(`docker compose -f docker/compose.yaml up -d`).

## Authentication and origins

### Sign-in

By default each browser pairs once with a six-digit code from the log. To use
a username and password instead, set both:

```sh
-e PI_HOST_WEBUI_USERNAME=hari -e PI_HOST_WEBUI_PASSWORD='a long passphrase'
```

`PI_HOST_WEBUI_PASSWORD_FILE` reads the password from a file instead (a Docker
secret). The password needs at least 8 characters. After 5 wrong attempts,
sign-in pauses for a minute. Over plain HTTP the password crosses the network
unencrypted, so use HTTPS when the Host is reachable beyond your own LAN.

Behind a proxy that already authenticates users (SSO such as Authelia,
Authentik or Cloudflare Access), set `PI_HOST_WEBUI_AUTH=off` to skip the
sign-in screen. Anyone who reaches the port then has full access, so publish
it only to that proxy (for example on an internal Docker network, or
`-p 127.0.0.1:8080:8080`), never to the LAN or the internet.

### Origins

The WebUI listens on `0.0.0.0` inside the container and answers the machine's IP
addresses and `localhost` on any published port without configuration. A
request that names the WebUI by a DNS name is rejected unless that origin is
listed in `PI_HOST_WEBUI_ORIGINS`, which blocks DNS rebinding.

- Hostname, for example `http://nas.local:8080`: add it to
  `PI_HOST_WEBUI_ORIGINS`.
- Reverse proxy with TLS: its public origin, for example `https://pi.example.com`.
  Keep the proxy's `Host` header unchanged. The device cookie is `Secure` on
  https origins. The WebUI must be served at the root of that origin, because
  path prefixes are not supported.
- `X-Forwarded-*` headers are ignored.

Do not publish the port to the internet without a TLS proxy in front of it.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PI_HOST_WEBUI_ORIGINS` | (none) | Extra browser origins by DNS name (hostname, HTTPS proxy), comma-separated |
| `PI_HOST_WEBUI_SETTINGS` | on | `0` hides the browser Settings pages |
| `PI_HOST_WEBUI_REMOTE_HOSTS` | on | `0` refuses PI Desktop Remote Hosts on the WebUI port |
| `PI_HOST_WEBUI_USERNAME` | (none) | Sign-in name; with a password, replaces pairing codes |
| `PI_HOST_WEBUI_PASSWORD` | (none) | Sign-in password, at least 8 characters |
| `PI_HOST_WEBUI_PASSWORD_FILE` | (none) | Read the password from this file instead |
| `PI_HOST_WEBUI_AUTH` | (auto) | `off` disables sign-in (behind an SSO proxy only); `pairing` forces codes |
| `PI_HOST_WEBUI_PORT` | `8080` | Port inside the container |
| `PI_HOST_WEBUI_BIND` | `0.0.0.0` | Bind address inside the container |
| `PI_HOST_PROJECTS_ROOT` | `/workspace` | Each direct subfolder is registered as a project at start |
| `PI_HOST_PROJECTS` | (none) | Extra project folders, comma-separated |
| `PI_HOST_PROVIDERS_FILE` | (none) | Provider import file applied at start (see below) |
| `PI_HOST_LOG_LEVEL` | `info` | `info`, `warn` or `error` |
| `PI_DESKTOP_DATA_DIR` | `/data` | Host data directory |

## Volumes

- `/data` holds sessions, settings, providers, paired devices, the Host's
  admin socket, and the container user's home (`/data/home`: global
  instructions, skills and subagents), so all of it survives recreating the
  container. It must be owned by the container user (uid 1000) with mode
  0700. A named volume gets this automatically. For a bind mount, run
  `chown 1000:1000 <dir> && chmod 700 <dir>` first, or start the container with
  `--user` set to the folder's owner.
- `/workspace` holds the projects the agent may read and change. Mount only
  what it should reach, and make it writable by the container user.

## Providers and models

Add providers in the browser under **Settings → Providers & models**. Keys are
stored on the Host and never shown again. A key can only be typed over HTTPS
(a TLS reverse proxy) or from the machine itself (`http://localhost:8080`, or
an SSH tunnel such as `ssh -L 8080:localhost:8080 nas`); over plain HTTP to a
LAN address the page refuses it, because the key would cross the network
unencrypted. Everything else in Settings works over plain HTTP.

Settings also covers the default model, agent behavior (default mode,
permissions, command shell, retries, code mode), global instructions, skills
and subagents.

### Providers file (optional)

To configure providers without the browser, mount a version-1 provider import
payload and point `PI_HOST_PROVIDERS_FILE` at it. A Docker secret works well,
because the file holds API keys.
[providers.example.json](providers.example.json) shows the format.

The import runs each time the container starts. It only adds providers, and an
unchanged payload reuses what it imported before. If the import fails, the
container stops, so a bad file is noticed. To import by hand into a running
container:

```sh
docker exec -i pi-webui pi-host provider-import < providers.json
```

## Use it from PI Desktop (Remote Hosts)

PI Desktop can add this container as a Remote Host, so its projects and
conversations show in the Desktop app next to your local ones. It uses the
same port as the browser; no second port is published.

Desktop sends an access token, so it connects only over an encrypted path:

- **HTTPS proxy.** Put a TLS reverse proxy in front that passes WebSocket
  upgrades (Caddy does by default; nginx needs `proxy_http_version 1.1` and the
  `Upgrade`/`Connection` headers), and list its address in
  `PI_HOST_WEBUI_ORIGINS`, e.g. `https://pi.example.com`. Desktop's address is
  `wss://pi.example.com/v1/racp/ws`.
- **SSH tunnel.** On the Desktop machine run
  `ssh -L 8080:localhost:8080 <server>` and use
  `ws://localhost:8080/v1/racp/ws`.

Plain `ws://` to a LAN address is refused.

To pair, open the web UI through that same HTTPS address or tunnel, go to
**Settings → Connect PI Desktop** and choose **Create pairing token**; or run

```sh
docker exec pi-webui pi-host remote-pair
```

Then in PI Desktop open **Settings → Remote Hosts → Add host** and paste the
address and the token. The token works once and expires after 10 minutes.

## Build locally

```sh
docker build -t pi-desktop-webui .
IMAGE_TAG=pi-desktop-webui sh docker/smoke-test.sh
```

The smoke test starts the image with no origin list and checks the bundle, the
non-root user, the owner-only `/data`, the served page, the Host guard, a
port-mapped LAN address, pairing with the logged code, project registration,
the Settings API, the Remote Hosts forward (refused for a LAN address),
`pi-host remote-pair`, `pi-host webui-code` and a clean stop. The
`.github/workflows/docker-image.yml` workflow runs it on every build. It
builds on pull requests, and pushes to GHCR on `main` and `v*` tags.
