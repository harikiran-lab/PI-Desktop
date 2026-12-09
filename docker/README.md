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
  -e PI_HOST_WEBUI_ORIGINS=http://nas.local:8080 \
  -v pi-data:/data -v "$HOME/projects:/workspace" \
  --cap-drop ALL --security-opt no-new-privileges:true \
  ghcr.io/harikiran-lab/pi-desktop-webui:latest

docker logs pi-webui | grep PAIRING_CODE      # PI_HOST_WEBUI_PAIRING_CODE {"code":"123456",...}
docker exec pi-webui pi-host webui-code       # a fresh code at any time
```

Open the origin in a browser and enter the six-digit code. Each browser pairs
once; a code is single-use and expires. [compose.yaml](compose.yaml) is the
same setup for Docker Compose.

## Authentication and origins

Pairing is always required, and there is no way to turn it off. The WebUI
listens on `0.0.0.0` inside the container. The Host refuses to start on a
wildcard address unless `PI_HOST_WEBUI_ORIGINS` names every origin browsers use.
Requests whose `Host`/`Origin` match none of them are rejected, which blocks DNS
rebinding.

- Published port: `http://<machine>:<published port>` (the default only covers
  `http://localhost:8080` and `http://127.0.0.1:8080` on the Docker host).
- Reverse proxy with TLS: its public origin, for example `https://pi.example.com`.
  Keep the proxy's `Host` header unchanged. The device cookie is `Secure` on
  https origins. The WebUI must be served at the root of that origin, because
  path prefixes are not supported.
- `X-Forwarded-*` headers are ignored.

Do not publish the port to the internet without a TLS proxy in front of it.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PI_HOST_WEBUI_ORIGINS` | `http://localhost:8080,http://127.0.0.1:8080` | Browser origins, comma-separated |
| `PI_HOST_WEBUI_PORT` | `8080` | Port inside the container |
| `PI_HOST_WEBUI_BIND` | `0.0.0.0` | Bind address inside the container |
| `PI_HOST_PROJECTS_ROOT` | `/workspace` | Each direct subfolder is registered as a project at start |
| `PI_HOST_PROJECTS` | (none) | Extra project folders, comma-separated |
| `PI_HOST_PROVIDERS_FILE` | (none) | Provider import file applied at start (see below) |
| `PI_HOST_LOG_LEVEL` | `info` | `info`, `warn` or `error` |
| `PI_DESKTOP_DATA_DIR` | `/data` | Host data directory |

## Volumes

- `/data` holds sessions, settings, providers, paired devices and the Host's
  admin socket. It must be owned by the container user (uid 1000) with mode
  0700. A named volume gets this automatically. For a bind mount, run
  `chown 1000:1000 <dir> && chmod 700 <dir>` first, or start the container with
  `--user` set to the folder's owner.
- `/workspace` holds the projects the agent may read and change. Mount only
  what it should reach, and make it writable by the container user.

## Providers and models

Providers are configured on the Host and never from the browser. Mount a
version-1 provider import payload and point `PI_HOST_PROVIDERS_FILE` at it.
A Docker secret works well, because the file holds API keys.
[providers.example.json](providers.example.json) shows the format.

The import runs each time the container starts. It only adds providers, and an
unchanged payload reuses what it imported before. If the import fails, the
container stops, so a bad file is noticed. To import by hand into a running
container:

```sh
docker exec -i pi-webui pi-host provider-import < providers.json
```

## Build locally

```sh
docker build -t pi-desktop-webui .
IMAGE_TAG=pi-desktop-webui sh docker/smoke-test.sh
```

The smoke test checks the bundle, the non-root user, the owner-only `/data`,
the served page, the Host guard, pairing with the logged code, project
registration, `pi-host webui-code` and a clean stop. The
`.github/workflows/docker-image.yml` workflow runs it on every build. It
builds on pull requests, and pushes to GHCR on `main` and `v*` tags.
