# PI-Desktop Remote Host container

A headless image for running PI-Desktop's agent workspace on an always-on
machine (home server, NAS, VPS). PI-Desktop connects to it through
**Settings → Remote Hosts (Experimental)** over SSH, exactly as it would to any
Linux host. This is a first step toward issue #2779; it does not yet serve the
LAN WebUI without the desktop app.

## What runs

- An unprivileged OpenSSH server on port 2222, user `pi`, public-key login only.
  It refuses to start until at least one authorized key is configured.
- PI-Desktop's SSH bootstrap installs (or reuses) the pi-host bundle that matches
  the desktop version under `~/.pi-desktop/pi-host` and starts it on the
  container's loopback. Model credentials and transcripts stay on the desktop.
- A pi-host bundle built from this checkout (Rust host-core + Node runtime) is
  baked in at `/opt/pi-host` for manual use: `docker exec -it <ctr> pi-host --help`.

The container has no Docker socket, no `--privileged`, runs as a non-root user,
and sees only the volumes you mount.

## Quick start

```sh
docker run -d --name pi-host \
  -p 2222:2222 \
  -e PI_SSH_AUTHORIZED_KEYS="$(cat ~/.ssh/id_ed25519.pub)" \
  -v pi-home:/home/pi \
  -v "$HOME/projects:/workspace" \
  --cap-drop ALL --security-opt no-new-privileges:true \
  ghcr.io/harikiran-lab/pi-desktop-host:latest
docker logs pi-host   # prints the SSH host key fingerprint to verify on first connect
```

Or use [`compose.yaml`](compose.yaml). In PI-Desktop add an SSH host with port
`2222`, user `pi` and your key, then create a project in `/workspace/...`.

## Configuration

| Variable | Purpose |
| --- | --- |
| `PI_SSH_AUTHORIZED_KEYS` | Newline-separated SSH public keys added to `~pi/.ssh/authorized_keys`. |
| `PI_SSH_AUTHORIZED_KEYS_FILE` | Path to a mounted file (for example a Docker secret) with public keys. |
| `PI_HOST_BROWSE_ROOT` | Folder-picker root for the baked `pi-host` (default `/workspace`). |

Build args: `PI_UID` / `PI_GID` (default 1000) to match the owner of your
workspace bind mount, `NODE_VERSION`, `RUST_VERSION`, `DEBIAN_RELEASE`.

## Volumes

- `/home/pi`: `~/.pi-desktop` (host data and the installed pi-host), SSH
  authorized keys and the persisted SSH host key. Keep it across upgrades.
- `/workspace`: the project folders agent tools may read and change.

## Exposure

Publish port 2222 only where you need it, for example on a Tailscale or LAN
address (`-p 100.x.y.z:2222:2222`). pi-host itself never listens outside the
container's loopback; access is only through the SSH port forward.

## Images

`.github/workflows/docker-image.yml` builds the image on pull requests and pushes
to `ghcr.io/<owner>/pi-desktop-host` on `main` and `v*` tags (linux/amd64).
