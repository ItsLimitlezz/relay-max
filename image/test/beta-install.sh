#!/usr/bin/env bash
# Installs the beta the way docs/INSTALL.md says, with deploy/docker/beta.compose.yaml, and tries what the guide
# promises: the ports, the setup code, the sign-in, OBS running, an update that keeps everything, the removal.
#
#   image/test/beta-install.sh ghcr.io/itslimitlezz/relay-max:sha-<short>
#
# For a throwaway machine (GitHub's: .github/workflows/beta.yml): it uses the real ports 80, 443, 8890/udp and
# 5000/udp. Two things differ from the guide: the image, and TLS_MODE self-signed, so nothing is asked of Let's
# Encrypt. No camera, no platform, no account.
set -euo pipefail

IMAGE="${1:?usage: beta-install.sh <image>}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
GUIDE="$ROOT/docs/INSTALL.md"
WORK="$(mktemp -d)"
WEB=https://localhost

say() { printf '== %s\n' "$*"; }
fail() {
  echo "::error::beta install: $*" >&2
  docker compose ps >&2 || true
  # The setup code is a throwaway one, but nothing that looks like one belongs in a public log.
  docker compose logs --tail 80 2>/dev/null | sed -E 's/[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/[code]/g' >&2 || true
  exit 1
}
cleanup() {
  docker compose down -t 60 >/dev/null 2>&1 || true
  cd / && sudo rm -rf "${WORK:?}"
}
trap cleanup EXIT

# A command of the guide, run only if the guide still says it word for word.
guide() {
  grep -qF -- "$1" "$GUIDE" || fail "docs/INSTALL.md no longer says: $1"
  bash -euo pipefail -c "$1"
}
wait_for() { # wait_for SECONDS WHAT COMMAND...
  local end=$((SECONDS + $1)) what=$2
  shift 2
  until "$@"; do
    [ "$SECONDS" -lt "$end" ] || fail "not in time: $what"
    sleep 3
  done
}
healthy() { [ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q relay-max)" 2>/dev/null)" = healthy ]; }
obs_runs() { curl -fsk --max-time 5 "$WEB/healthz" | jq -e '.ok == true and .obs == "running"' >/dev/null; }
code() { guide "docker compose logs | grep -oE 'Setup code: +[A-Z0-9-]+' | tail -1" | awk '{print $NF}'; }
# Who listens on the guide's four ports on this machine. Nobody, before the start.
holders() { sudo ss -Hltnp '( sport = :80 or sport = :443 )'; sudo ss -Hlunp '( sport = :8890 or sport = :5000 )'; }
post() { # post PATH JSON: the status
  curl -sk -o /dev/null -w '%{http_code}' --max-time 20 -H 'content-type: application/json' -H "origin: $WEB" -d "$2" "$WEB$1"
}

cd "$WORK"
say "1. the install file of the guide, with $IMAGE"
grep -qF 'main/deploy/docker/beta.compose.yaml' "$GUIDE" || fail "docs/INSTALL.md names another install file"
sed -e "s#^\( *image: \).*#\1$IMAGE#" -e 's#^\( *TLS_MODE: \).*#\1self-signed#' "$ROOT/deploy/docker/beta.compose.yaml" >compose.yaml
[ "$(docker compose config --format json | jq -r '.services["relay-max"] | .image + " " + .environment.TLS_MODE')" = "$IMAGE self-signed" ] ||
  fail "the image or TLS_MODE line of the install file has changed"
docker compose pull -q

say "2. without the data folder it doesn't start"
if docker compose up -d >up.txt 2>&1; then fail "it started without the data folder"; fi
grep -qi 'bind source path' up.txt || fail "the error isn't the one the guide explains: $(tail -1 up.txt)"
docker compose down >/dev/null 2>&1

say "3. it starts, gets healthy, and OBS runs"
taken=$(holders)
[ -z "$taken" ] || fail "this machine already uses a port of the guide: $taken"
guide 'mkdir data && sudo chown 568:568 data'
guide 'docker compose up -d' || fail "it didn't start. The ports are held by: $(holders)"
wait_for 240 "the container is healthy" healthy
wait_for 240 "OBS is running" obs_runs

say "4. only the four ports, and http leads to https"
ports=$(docker inspect "$(docker compose ps -q relay-max)" |
  jq -r '.[0].HostConfig.PortBindings | to_entries | map("\(.value[0].HostPort)>\(.key)") | sort | join(" ")')
[ "$ports" = "443>8443/tcp 5000>5000/udp 80>8080/tcp 8890>8890/udp" ] || fail "the ports are: $ports"
location=$(curl -s -o /dev/null -w '%{redirect_url}' --max-time 5 http://localhost/)
case "$location" in https://*) ;; *) fail "http doesn't lead to https" ;; esac
[ "$(curl -sk -o /dev/null -w '%{http_code}' "$WEB/obs/")" = 401 ] || fail "OBS's page is open to somebody who isn't signed in"

say "5. the setup code makes the first user, once"
setup=$(code)
[ -n "$setup" ] || fail "the guide's command finds no setup code"
pass=$(openssl rand -hex 16)
status=$(post /api/setup "$(jq -n --arg c "$setup" --arg p "$pass" '{setupCode: $c, username: "tester", password: $p}')")
case "$status" in 200 | 201) ;; *) fail "the setup code was not taken: $status" ;; esac
status=$(post /api/setup "$(jq -n --arg c "$setup" --arg p "$pass" '{setupCode: $c, username: "second", password: $p}')")
case "$status" in 200 | 201) fail "the setup code worked a second time" ;; esac

say "6. an update keeps the user, and there is a copy"
guide 'docker compose stop'
# Twice: the copy of a second update on the same day must stand beside the first, not inside it.
for _ in 1 2; do
  # shellcheck disable=SC2016 # the guide's own text
  guide 'sudo cp -a data "data-$(date +%Y-%m-%d-%H%M%S)"'
  sleep 1
done
copies=(data-*)
[ "${#copies[@]}" -eq 2 ] || fail "two updates left ${#copies[@]} copies"
guide 'docker compose pull && docker compose up -d'
wait_for 240 "healthy again" healthy
wait_for 240 "OBS is running again" obs_runs
[ "$(post /api/auth/login "$(jq -n --arg p "$pass" '{username: "tester", password: $p}')")" = 200 ] || fail "the user can't sign in after the update"
for copy in "${copies[@]}"; do
  sudo test -s "$copy/app.db" || fail "a copy has no database"
done

say "7. going back to the copy"
guide 'docker compose down'
guide 'sudo mv data data-not-used'
sudo mv "${copies[1]}" data
guide 'docker compose up -d'
wait_for 240 "healthy on the copy" healthy
[ "$(post /api/auth/login "$(jq -n --arg p "$pass" '{username: "tester", password: $p}')")" = 200 ] || fail "the user can't sign in on the copy"
guide 'docker compose exec relay-max relay-pro cli list-users' | grep -q tester || fail "list-users doesn't show the user"

say "8. it goes away"
guide 'docker compose down'
[ -z "$(docker compose ps -aq)" ] || fail "a container is left"
echo "PASS: the beta installs as docs/INSTALL.md says ($IMAGE)"
