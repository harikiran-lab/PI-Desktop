#!/bin/sh
# Entry point for the PI-Desktop WebUI container.
#
#   webui (default)  run pi-host with the LAN WebUI; configuration comes from
#                    the PI_HOST_* / PI_DESKTOP_DATA_DIR environment
#   pi-host [...]    run the bundled pi-host CLI (e.g. `pi-host webui-code`)
#   anything else    exec as given
#
# PI_HOST_PROVIDERS_FILE: optional path to a version-1 provider import payload
# (a mounted file or Docker secret). It is imported once the Host is up, through
# the owner-only admin socket; imports are additive and identical payloads are
# reused, so it is safe on every start.
set -eu
umask 077

data_dir="${PI_DESKTOP_DATA_DIR:-$HOME/.pi-desktop}"

prepare_data_dir() {
  if [ ! -d "$data_dir" ]; then
    install -d -m 0700 "$data_dir"
  elif [ -O "$data_dir" ]; then
    chmod 0700 "$data_dir"
  else
    echo "pi-webui: $data_dir must be owned by uid $(id -u); chown the volume or run with --user matching its owner" >&2
    exit 1
  fi
  # The image sets HOME inside the data directory so the agent's global
  # instructions, skills and subagents persist with it.
  if [ ! -d "$HOME" ]; then
    install -d -m 0700 "$HOME"
  fi
}

import_providers() {
  file="$1"
  [ -r "$file" ] || { echo "pi-webui: PI_HOST_PROVIDERS_FILE is not readable: $file" >&2; return 1; }
  socket="$data_dir/pi-host/admin.sock"
  i=0
  while [ ! -S "$socket" ]; do
    kill -0 "$host_pid" 2>/dev/null || return 1
    i=$((i + 1))
    [ "$i" -le 120 ] || { echo "pi-webui: admin socket did not appear" >&2; return 1; }
    sleep 0.5
  done
  # The socket can exist a moment before the Host accepts imports; only
  # ADMIN_UNAVAILABLE / ADMIN_BUSY are retried, a bad payload fails at once.
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if out="$(/opt/pi-host/bin/pi-host provider-import < "$file")"; then
      printf '%s\n' "$out"
      return 0
    fi
    printf '%s\n' "$out"
    case "$out" in *'"ADMIN_UNAVAILABLE"'*|*'"ADMIN_BUSY"'*) ;; *) return 1 ;; esac
    kill -0 "$host_pid" 2>/dev/null || return 1
    sleep 1
  done
  return 1
}

case "${1:-webui}" in
  webui)
    shift || true
    prepare_data_dir
    # A socket left by an unclean stop would answer nothing; the Host makes a new one.
    rm -f "$data_dir/pi-host/admin.sock"
    if [ -n "${PI_HOST_PROVIDERS_FILE:-}" ]; then
      # The import runs beside the Host; exec keeps pi-host as this PID so it
      # receives signals directly and its exit status is the container's.
      host_pid=$$
      (
        if ! import_providers "$PI_HOST_PROVIDERS_FILE"; then
          echo "pi-webui: provider import failed; stopping" >&2
          kill -TERM "$host_pid" 2>/dev/null || true
        fi
      ) &
    fi
    exec /opt/pi-host/bin/pi-host "$@"
    ;;
  pi-host)
    shift
    exec /opt/pi-host/bin/pi-host "$@"
    ;;
  *)
    exec "$@"
    ;;
esac
