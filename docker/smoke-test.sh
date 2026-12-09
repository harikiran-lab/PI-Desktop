#!/bin/sh
# Smoke test for the PI-Desktop WebUI image.
#
#   IMAGE_TAG=pi-desktop-webui sh docker/smoke-test.sh
#
# Starts the image with a published port, checks the bundle, the non-root
# user, owner-only /data, the served page, the Host guard, that the API needs
# pairing, pairing with the logged code, browser Settings, the Remote Hosts
# forward, `pi-host remote-pair`, `pi-host webui-code`, and that what Settings
# saves under HOME survives recreating the container. No origin list or
# providers file is given: the zero-configuration start is what is under test.
set -eu

tag="${IMAGE_TAG:?set IMAGE_TAG to the image to test}"
port="${SMOKE_PORT:-18080}"
origin="http://127.0.0.1:$port"
name="pi-webui-smoke-$$"
jar="$(mktemp)"
workspace="$(mktemp -d)"
mkdir -p "$workspace/demo"
chmod -R a+rwx "$workspace"

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then docker logs "$name" 2>&1 | tail -n 80 || true; fi
  docker rm -f "$name" >/dev/null 2>&1 || true
  rm -rf "$jar" "$workspace"
  exit "$status"
}
trap cleanup EXIT
fail() { echo "smoke: $*" >&2; exit 1; }

docker run --rm --entrypoint /opt/pi-host/install.sh "$tag" --verify
docker run --rm "$tag" pi-host --help | grep -q -- '--webui'

docker run -d --name "$name" -p "127.0.0.1:$port:8080" \
  -v "$workspace:/workspace" \
  --cap-drop ALL --security-opt no-new-privileges:true --tmpfs /tmp \
  "$tag" >/dev/null

code=""
for _ in $(seq 1 60); do
  code="$(docker logs "$name" 2>/dev/null | sed -n 's/^PI_HOST_WEBUI_PAIRING_CODE {"code":"\([0-9]\{6\}\)".*/\1/p' | tail -n1)"
  [ -n "$code" ] && break
  docker inspect -f '{{.State.Running}}' "$name" | grep -q true || fail "container exited"
  sleep 1
done
[ -n "$code" ] || fail "no pairing code in the log"
docker logs "$name" 2>/dev/null | grep -q '^PI_HOST_WEBUI_READY ' || fail "no ready line"

[ "$(docker exec "$name" id -u)" != 0 ] || fail "runs as root"
[ "$(docker exec "$name" stat -c %a /data)" = 700 ] || fail "/data is not 0700"

status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
[ "$(status "$origin/")" = 200 ] || fail "page not served on the trusted origin"
curl -fsS "$origin/" | grep -qi '<html' || fail "page is not HTML"
[ "$(status -H 'Host: rebind.example:8080' "$origin/")" = 403 ] || fail "foreign Host accepted"
[ "$(status -H 'Host: 192.168.1.10:8080' "$origin/")" = 200 ] || fail "port-mapped LAN address refused"
[ "$(status "$origin/v1/me")" = 401 ] || fail "API readable before pairing"
[ "$(status -X POST -H "Origin: $origin" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: smoke-bad' --data '{"code":"000000","label":"smoke"}' "$origin/pair")" = 403 ] \
  || fail "wrong code accepted"
[ "$(status -c "$jar" -X POST -H "Origin: $origin" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: smoke-pair' --data "{\"code\":\"$code\",\"label\":\"smoke\"}" "$origin/pair")" = 200 ] \
  || fail "pairing with the logged code failed"
[ "$(status -b "$jar" -H "Origin: $origin" "$origin/v1/me")" = 200 ] || fail "paired cookie rejected"
curl -fsS -b "$jar" -H "Origin: $origin" "$origin/v1/projects?q=" | grep -q '"demo"' \
  || fail "/workspace/demo not registered as a project"

curl -fsS -b "$jar" -H "Origin: $origin" "$origin/v1/me" | grep -q '"transport":"loopback"' \
  || fail "Settings not offered"
curl -fsS -b "$jar" -H "Origin: $origin" "$origin/v1/settings/providers" | grep -q '"presets"' \
  || fail "Settings providers not readable"
curl -fsS "$origin/settings.js" | grep -q 'createLanSettings' || fail "settings.js not served"
csrf="$(curl -fsS -b "$jar" -H "Origin: $origin" "$origin/v1/me" | sed -n 's/.*"csrf":"\([^"]*\)".*/\1/p')"
[ "$(status -b "$jar" -X POST -H "Origin: $origin" -H "X-CSRF-Token: $csrf" -H 'Content-Type: application/json' \
  --data '{"content":"SMOKE_INSTRUCTIONS\n"}' "$origin/v1/settings/instructions")" = 200 ] \
  || fail "global instructions not saved"
[ "$(docker exec "$name" sh -c 'echo "$HOME"')" = /data/home ] || fail "HOME is not in /data"
[ "$(docker exec "$name" stat -c %a /data/home)" = 700 ] || fail "/data/home is not 0700"

# Desktop Remote Hosts through the same port: refused for a LAN Host (plain
# HTTP), forwarded for loopback to the RACP listener, which checks the token.
upgrade() { status --max-time 5 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H 'Sec-WebSocket-Protocol: pi-racp.v1.jsonrpc' \
  -H 'Authorization: Bearer ppt1.not-a-real-token' "$@" "$origin/v1/racp/ws"; }
[ "$(upgrade -H 'Host: 192.168.1.10:8080')" = 403 ] || fail "Remote Host upgrade accepted over plain LAN HTTP"
[ "$(upgrade)" = 401 ] || fail "Remote Host upgrade not forwarded to the RACP listener"
docker exec "$name" pi-host remote-pair | grep -Eq '^PI_HOST_PAIRING_TOKEN \{"token":"ppt1\.' \
  || fail "remote-pair did not print a token"

docker exec "$name" pi-host webui-code | grep -Eq '^PI_HOST_WEBUI_PAIRING_CODE \{"code":"[0-9]{6}"' \
  || fail "webui-code did not print a code"

docker stop -t 20 "$name" >/dev/null
[ "$(docker inspect -f '{{.State.ExitCode}}' "$name")" = 0 ] || fail "unclean shutdown"
# A recreated container (an image update) sees what Settings saved under HOME.
docker run --rm --volumes-from "$name" "$tag" cat /data/home/.pi/agent/AGENTS.md | grep -q SMOKE_INSTRUCTIONS \
  || fail "global instructions lost when the container is recreated"
echo "PASS docker smoke: bundle, non-root, /data 0700, page, Host guard, zero-config origins, pairing, projects, Settings, Remote Hosts, webui-code, clean stop, HOME persists"
