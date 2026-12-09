#!/bin/sh
# Entry point for the PI-Desktop Remote Host container.
#
#   sshd (default)  start the SSH server PI-Desktop's Remote Hosts connects to
#   pi-host [...]   run the baked pi-host directly (loopback only)
#   anything else   exec as given
set -eu
umask 077

prepare_ssh() {
  install -d -m 0700 "$HOME/.ssh" "$HOME/.ssh-host" "$HOME/.pi-desktop"
  chmod 0700 "$HOME"
  key="$HOME/.ssh-host/ssh_host_ed25519_key"
  if [ ! -f "$key" ]; then
    ssh-keygen -q -t ed25519 -N '' -f "$key"
  fi
  keys="$HOME/.ssh/authorized_keys"
  touch "$keys"
  chmod 0600 "$keys"
  # PI_SSH_AUTHORIZED_KEYS: newline-separated public keys.
  # PI_SSH_AUTHORIZED_KEYS_FILE: a mounted file (for example a Docker secret).
  add_keys() {
    printf '%s\n' "$1" | while IFS= read -r line; do
      case "$line" in ''|'#'*) continue ;; esac
      grep -qxF "$line" "$keys" || printf '%s\n' "$line" >> "$keys"
    done
  }
  if [ -n "${PI_SSH_AUTHORIZED_KEYS:-}" ]; then
    add_keys "$PI_SSH_AUTHORIZED_KEYS"
  fi
  if [ -n "${PI_SSH_AUTHORIZED_KEYS_FILE:-}" ]; then
    [ -r "$PI_SSH_AUTHORIZED_KEYS_FILE" ] || { echo "PI_SSH_AUTHORIZED_KEYS_FILE is not readable: $PI_SSH_AUTHORIZED_KEYS_FILE" >&2; exit 1; }
    add_keys "$(cat "$PI_SSH_AUTHORIZED_KEYS_FILE")"
  fi
  # Authentication is required: refuse to listen with no authorized key.
  if ! grep -q '[^[:space:]]' "$keys"; then
    echo "No SSH public key configured. Set PI_SSH_AUTHORIZED_KEYS or PI_SSH_AUTHORIZED_KEYS_FILE." >&2
    exit 1
  fi
  echo "pi-host SSH host key fingerprint:" >&2
  ssh-keygen -l -f "$key.pub" >&2
}

case "${1:-sshd}" in
  sshd)
    shift || true
    prepare_ssh
    exec /usr/sbin/sshd -D -e -f /etc/pi-host/sshd_config "$@"
    ;;
  pi-host)
    shift
    install -d -m 0700 "$HOME/.pi-desktop"
    exec /opt/pi-host/bin/pi-host "$@"
    ;;
  *)
    exec "$@"
    ;;
esac
