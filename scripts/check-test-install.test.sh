#!/usr/bin/env bash
# The test of scripts/check-test-install.sh. A repository check, not for the NAS or the test machine.
#
# It proves two things:
#   1. the check passes on the two real files (and on the docs);
#   2. the check fails, for the right reason, on a copy of each file with one forbidden change.
# The copies are made in a temporary folder that is removed at the end. Nothing in the repository
# is changed, no container is started and no image is pulled.
#
# The address, token and email used for the bad copies are put together when the test runs, so
# this file holds none of them.
#
# Exit: 0 every case behaved, 1 a case did not, 2 a tool is missing (docker compose v2, jq).
set -euo pipefail

cd "$(dirname "$0")/.."
CHECK=scripts/check-test-install.sh
TRUENAS=deploy/truenas/ctd-live-server-pro-test.yaml
DOCKER=deploy/docker/compose.yaml

command -v jq >/dev/null 2>&1 || { echo "cannot test: jq is not installed"; exit 2; }
docker compose version >/dev/null 2>&1 || { echo "cannot test: docker compose (v2) is not installed"; exit 2; }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

cases=0
wrong=0
pass() { cases=$((cases + 1)); printf 'ok    %s\n' "$1"; }
fail() { cases=$((cases + 1)); wrong=$((wrong + 1)); printf 'WRONG %s: %s\n' "$1" "$2"; }

# 1. The real files pass.
if out=$("$CHECK" 2>&1); then
  pass "the two real files and the docs pass"
else
  fail "the two real files and the docs pass" "the check failed on the repository as it is"
  printf '%s\n' "$out" | sed 's/^/      /'
fi

# 2. Bad copies. expect_fail NAME KINDS EXPECT SECRET SED...
#   KINDS   "truenas docker", or one of them
#   EXPECT  a regex the check's output must match (the item it has to name)
#   SECRET  a string the output must NOT hold (the bad value itself), or "" when there is none
#   SED     one or more sed scripts that make the bad change
n=0
expect_fail() {
  local name=$1 kinds=$2 expect=$3 secret=$4 kind src copy out rc args=() script
  shift 4
  for script in "$@"; do args+=(-e "$script"); done
  for kind in truenas docker; do
    case " $kinds " in *" $kind "*) ;; *) continue ;; esac
    n=$((n + 1))
    if [ "$kind" = truenas ]; then src=$TRUENAS; else src=$DOCKER; fi
    mkdir -p "$tmp/$n"
    copy="$tmp/$n/$(basename "$src")"
    sed "${args[@]}" "$src" >"$copy"
    if cmp -s "$src" "$copy"; then
      fail "$kind: $name" "the change did not apply to the file: bring this test up to date"
      continue
    fi
    rc=0
    out=$("$CHECK" "$kind" "$copy" 2>&1) || rc=$?
    if [ "$rc" -ne 1 ]; then
      fail "$kind: $name" "the check ended with $rc, not 1"
    elif ! grep -Eq -- "$expect" <<<"$out"; then
      fail "$kind: $name" "the check failed, but did not name the item"
    elif [ -n "$secret" ] && grep -Fq -- "$secret" <<<"$out"; then
      fail "$kind: $name" "the check printed the bad value"
    else
      pass "$kind: $name"
    fi
  done
}

both="truenas docker"

# Ports that must never be published, each on another host port.
expect_fail "container port 1935 published on another host port" "$both" 'ports\[[0-9]+\]: container port 1935' "" \
  '/^    ports:$/a\      - "31935:1935"'
expect_fail "container port 4455 published on another host port" "$both" 'ports\[[0-9]+\]: container port 4455' "" \
  '/^    ports:$/a\      - "31455:4455"'
expect_fail "container port 4860 published on another host port" "$both" 'ports\[[0-9]+\]: container port 4860' "" \
  '/^    ports:$/a\      - "31860:4860"'
expect_fail "another container port published" "$both" 'ports\[[0-9]+\]: only 8443/tcp' "" \
  '/^    ports:$/a\      - "31848:4848"'
expect_fail "the web port on a host port used elsewhere" "$both" 'ports\[[0-9]+\]: the host port is one that' "" \
  's/31443:8443/30443:8443/'
expect_fail "a port open to every address on a Docker host" docker 'ports\[[0-9]+\]: must be bound to 127\.0\.0\.1' "" \
  's/"127\.0\.0\.1:31443:8443"/"31443:8443"/'

# Protections taken away.
expect_fail "cap_drop removed" "$both" ': cap_drop: must drop ALL' "" \
  '/^    cap_drop:$/,/^      - ALL$/d'
expect_fail "a capability added" "$both" ': cap_add: ' "" \
  '/^    cap_drop:$/i\    cap_add:\n      - NET_ADMIN'
expect_fail "security_opt removed" "$both" ': security_opt: must hold no-new-privileges' "" \
  '/^    security_opt:$/,/^      - no-new-privileges:true$/d'
expect_fail "security_opt relaxed" "$both" ': security_opt: only no-new-privileges' "" \
  '/^      - no-new-privileges:true$/a\      - seccomp:unconfined'
expect_fail "privileged: true" "$both" ': privileged: must never be on' "" \
  '/^    image:/a\    privileged: true'
expect_fail "network_mode: host" "$both" ': network_mode: is not allowed|not a valid Compose file' "" \
  '/^    image:/a\    network_mode: host'
expect_fail "the host's process list" "$both" ': pid: is not allowed' "" \
  '/^    image:/a\    pid: host'
expect_fail "another user" "$both" ': user: must be 568:568' "" \
  's/^    user: .*/    user: "0:0"/'

# Shared memory, the time to quit, memory.
expect_fail "shm_size removed" "$both" ': shm_size: is required' "" \
  '/^    shm_size:/d'
expect_fail "shm_size below 1 GiB" "$both" ': shm_size: must be at least 1 GiB' "" \
  's/^    shm_size: .*/    shm_size: 512mb/'
expect_fail "stop_grace_period below 60s" "$both" ': stop_grace_period: must be at least 60s' "" \
  's/^    stop_grace_period: .*/    stop_grace_period: 30s/'
expect_fail "stop_grace_period removed" "$both" ': stop_grace_period: is required' "" \
  '/^    stop_grace_period:/d'
expect_fail "memory plus swap above the memory limit" "$both" ': memswap_limit: must be set, to the same value' "" \
  's/^    memswap_limit: .*/    memswap_limit: 12g/'
expect_fail "memswap_limit removed" "$both" ': memswap_limit: must be set' "" \
  '/^    memswap_limit:/d'
expect_fail "a low pids limit" truenas ': pids limit: must be 4096 or more' "" \
  's/^          pids: .*/          pids: 1024/'

# Data.
expect_fail "a second volume" "$both" ': volumes: there must be exactly one' "" \
  '/^        target: \/data$/a\      - type: bind\n        source: /mnt/<pool>/apps/<prod-app>\n        target: /prod'
expect_fail "the data on another dataset" truenas 'volumes\[0\]: the source must be the placeholder' "<prod-dataset>" \
  's#^        source: .*#        source: /mnt/<pool>/<prod-dataset>#'
expect_fail "the data in another folder" docker 'volumes\[0\]: the source must be \./data' "" \
  's#^        source: .*#        source: /srv/other#'

# Settings.
expect_fail "a secret-looking variable name" "$both" 'environment\.[A-Z_]+: the name looks like a secret' "placeholder-value" \
  '/^    environment:$/a\      API_TOKEN: "placeholder-value"'
expect_fail "another secret-looking variable name" "$both" 'environment\.[A-Z_]+: the name looks like a secret' "" \
  '/^    environment:$/a\      MASTER_KEY: "<never>"'
expect_fail "a variable that is not on the list" "$both" 'environment\.LOG_LEVEL: is not on the list' "" \
  '/^    environment:$/a\      LOG_LEVEL: debug'
expect_fail "server mode switched off" "$both" 'environment\.RELAY_PRO_OBS: must be' "" \
  's/^      RELAY_PRO_OBS: .*/      RELAY_PRO_OBS: "0"/'
# shellcheck disable=SC2016  # the ${TAG} is meant to reach the file as written
expect_fail "a variable in place of a value" "$both" ': services\..*\.image: uses a variable|: image: must be the placeholder' "" \
  's/^    image: .*/    image: ghcr.io\/itslimitlezz\/relay-pro:${TAG}/'
expect_fail "a file of variables" "$both" ': env_file: is not allowed' "" \
  '/^    image:/a\    env_file:\n      - path: .env\n        required: false'

# The image. (The tags are put together here, so that this file holds no tag the check refuses.)
latest=latest
prod_like="sha-$(printf '%s' 0000000)"
expect_fail "the image on :latest" "$both" ': image: must be the placeholder' "" \
  "s/^    image: .*/    image: ghcr.io\\/itslimitlezz\\/relay-pro:${latest}/"
expect_fail "the Relay Max image on :latest" "$both" ': image: must be the placeholder' "" \
  "s/^    image: .*/    image: ghcr.io\\/itslimitlezz\\/relay-max:${latest}/"
expect_fail "a stand-in build as the image" "$both" ': image: must be the placeholder' "" \
  's/^    image: .*/    image: ghcr.io\/itslimitlezz\/relay-pro:max-stub-sha-<short>/'
expect_fail "the health check switched off" "$both" ': healthcheck: is required' "" \
  '/^    healthcheck:$/,/^      retries: 3$/c\    healthcheck:\n      disable: true'
expect_fail "no log rotation on a Docker host" docker ': logging: log rotation is required' "" \
  '/^    logging:$/,/^        max-file: /d'

# Real-looking values in a comment. Each is put together here, at run time.
ip="$(printf '%s.' 10 20 30)40"
host="nas.$(printf '%s.%s' home lan)"
mail="$(printf '%s@%s.%s' someone mail-host io)"
token="$(printf 'ey%s' J)$(printf 'a%.0s' 1 2 3 4 5 6 7 8 9 10 11 12).x.y"
phrase="$(printf 'pass%s=' phrase)$(printf 'b%.0s' 1 2 3 4 5 6 7 8 9 10 11 12)"
expect_fail "a real-looking IP address" "$both" ':1: text: looks like a real IP address' "$ip" \
  "1i\\# reach it at ${ip}"
expect_fail "a real-looking address" "$both" ':1: text: an address with a host' "$host" \
  "1i\\# reach it at https://${host}:31443"
expect_fail "a real-looking email address" "$both" ':1: text: looks like an email address' "$mail" \
  "1i\\# ask ${mail}"
expect_fail "a token" "$both" ':1: text: looks like a token' "$token" \
  "1i\\# ${token}"
expect_fail "an SRT passphrase" "$both" ':1: text: a key, token or passphrase with a value' "$phrase" \
  "1i\\# srt://<host>:31890?streamid=publish:guest/<slot>\\&${phrase}"
expect_fail "an image tag that is not a placeholder" "$both" ':1: text: a relay-max or relay-pro image tag' "$prod_like" \
  "1i\\# prod runs relay-pro:${prod_like}"
expect_fail "a Relay Max image tag that is not a placeholder" "$both" ':1: text: a relay-max or relay-pro image tag' "$prod_like" \
  "1i\\# tested on relay-max:${prod_like}"
old_name="relay-$(printf '%s' pro):max-sha-<short>"
expect_fail "the old name of the Relay Max image" "$both" ':1: text: a relay-max or relay-pro image tag' "" \
  "1i\\# the image was ${old_name}"

echo
if [ "$wrong" -gt 0 ]; then
  echo "FAILED: $wrong of $cases cases did not behave"
  exit 1
fi
echo "OK: $cases cases (the real files pass, every bad copy is refused for the right reason)"
