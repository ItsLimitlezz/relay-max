#!/usr/bin/env bash
# A repository check. It is not for the NAS and not for the test machine: run it in a checkout of
# this repository (CI runs it: .github/workflows/test-install-check.yml).
#
# It guards the two test-install files:
#   deploy/truenas/ctd-live-server-pro-test.yaml   (kind "truenas")
#   deploy/docker/compose.yaml                     (kind "docker")
# Each must stay a TEST install that can run next to the production install and never replace it,
# with nothing forbidden switched on. It also looks through the deploy files, the docs and the
# scripts for anything that looks like a real address, key, token or email address.
#
#   scripts/check-test-install.sh                  both files, then the docs
#   scripts/check-test-install.sh truenas FILE     one file, checked as the TrueNAS file
#   scripts/check-test-install.sh docker FILE      one file, checked as the Docker Compose file
#
# How it checks: the settings are read from the parsed JSON that "docker compose config" prints, not
# from text lines, so a setting cannot hide behind another way of writing it.
# What it prints: the file and the name of the item (or the line number), never the content of a
# line or the value of a setting.
# It is read-only: it writes no file, starts no container and pulls no image.
# Exit: 0 all good, 1 at least one problem, 2 a tool is missing (docker compose v2, jq).
# Its own test: scripts/check-test-install.test.sh.
#
# What it cannot see: a bare host name with no scheme in front (it knows addresses in URLs and IPv4
# addresses). A person still reads every change.
set -euo pipefail

SERVICE=ctd-live-server-pro-test
IMAGE='ghcr.io/itslimitlezz/relay-max:sha-<short>'
TRUENAS_FILE=deploy/truenas/ctd-live-server-pro-test.yaml
TRUENAS_DATA='/mnt/<pool>/apps/ctd-live-server-pro-test'
DOCKER_FILE=deploy/docker/compose.yaml
# The install file for beta testers is no test install: only its text is checked here. That it works, with its ports
# and its data, image/test/beta-install.sh tries (.github/workflows/beta.yml).
BETA_FILE=deploy/docker/beta.compose.yaml

fails=0
bad() { # bad FILE ITEM REASON
  printf 'FAIL %s: %s: %s\n' "$1" "$2" "$3"
  fails=$((fails + 1))
}

command -v jq >/dev/null 2>&1 || { echo "cannot check: jq is not installed"; exit 2; }
docker compose version >/dev/null 2>&1 || { echo "cannot check: docker compose (v2) is not installed"; exit 2; }

# The parsed file as JSON. --env-file /dev/null: no .env beside the file is read. With "raw" the
# variables are left as written, so the check can refuse them.
compose_json() { # compose_json FILE [raw]
  if [ "${2:-}" = raw ]; then
    docker compose --env-file /dev/null -f "$1" config --no-interpolate --format json 2>/dev/null
  else
    docker compose --env-file /dev/null -f "$1" config --format json 2>/dev/null
  fi
}

# Every rule for one file. Input: the parsed file. Output: one "item<TAB>reason" line per problem.
# $kind is truenas or docker, $dirs the folder the file is in (as written, and with links
# followed), $raw the file parsed with its variables left as written.
# shellcheck disable=SC2016  # the $names below are jq's, not the shell's
RULES='
def bytes:
  if type == "number" then .
  elif type == "string" then
    (ascii_downcase | capture("^(?<n>[0-9]+(\\.[0-9]+)?) *(?<u>|b|k|kb|m|mb|g|gb)$")? // null) as $c
    | if $c == null then null
      else ($c.n | tonumber) * ({"": 1, "b": 1, "k": 1024, "kb": 1024, "m": 1048576, "mb": 1048576, "g": 1073741824, "gb": 1073741824}[$c.u])
      end
  else null end;
def seconds:
  if type == "number" then .
  elif type == "string" and test("^([0-9]+(\\.[0-9]+)?(h|ms|us|µs|ns|m|s))+$") then
    [scan("([0-9]+(?:\\.[0-9]+)?)(h|ms|us|µs|ns|m|s)")
     | (.[0] | tonumber) * ({"h": 3600, "m": 60, "s": 1, "ms": 0.001, "us": 0.000001, "µs": 0.000001, "ns": 0.000000001}[.[1]])]
    | add
  else null end;
def num: if type == "number" then . elif type == "string" and test("^[0-9]+$") then tonumber else null end;
def fail($item; $why): "\($item)\t\($why)";

($service) as $name
| (.services // {}) as $all
| ($all[$name] // {}) as $s
| ($raw.services // {} | .[$name] // {}) as $rs
| ($s.environment // {}) as $env
| ($env.SRT_PORT | num) as $srt
| ($s.ports // []) as $ports
| ($s.volumes // []) as $vols
| (($s.mem_limit // $s.deploy.resources.limits.memory) | bytes) as $mem
| ($s.pids_limit // $s.deploy.resources.limits.pids) as $pids
| (
  # One service, with the test name. On a Docker host the project has the same name.
  (if ($all | keys) != [$name] then fail("services"; "there must be exactly one service, named \($name)") else empty end),
  (if $kind == "docker" and .name != $name then fail("name"; "the project name must be \($name)") else empty end),

  # A Max build pinned to a commit, written as the placeholder. Never :latest, never the tag the
  # production install runs, never built on the spot.
  (if $s.image != $image then fail("image"; "must be the placeholder \($image)") else empty end),
  (if $s.build != null then fail("build"; "the test installs a published image, it never builds one") else empty end),
  (if $s.command != null then fail("command"; "the image runs its own command") else empty end),
  (if $s.entrypoint != null then fail("entrypoint"; "the image runs its own entry point") else empty end),

  # The unprivileged user, every capability dropped, no way to gain one.
  (if $s.user != "568:568" then fail("user"; "must be 568:568") else empty end),
  (if $s.privileged == true then fail("privileged"; "must never be on") else empty end),
  (if (($s.cap_drop // []) | index("ALL")) == null then fail("cap_drop"; "must drop ALL") else empty end),
  (if (($s.cap_add // []) | length) > 0 then fail("cap_add"; "no capability may be added") else empty end),
  (($s.security_opt // []) as $o
   | (if ($o | map(select(test("^no-new-privileges([:=]true)?$"))) | length) == 0
      then fail("security_opt"; "must hold no-new-privileges:true") else empty end),
     (if ($o | map(select(test("^no-new-privileges([:=]true)?$") | not)) | length) > 0
      then fail("security_opt"; "only no-new-privileges:true may be there") else empty end)),

  # Nothing of the host: its network, its processes, its devices, another container, a secret.
  (("network_mode", "pid", "ipc", "uts", "userns_mode", "cgroup", "cgroup_parent", "devices", "device_cgroup_rules",
    "volumes_from", "sysctls", "extra_hosts", "group_add", "runtime", "gpus", "secrets", "configs", "links",
    "external_links", "tmpfs") as $k
   | if ($s[$k] // null) != null and $s[$k] != [] and $s[$k] != {} then fail($k; "is not allowed in a test install file") else empty end),
  (if ($rs.env_file // null) != null then fail("env_file"; "is not allowed: every setting is written in the file") else empty end),
  (if (($s.networks // {}) | keys) != ["default"] then fail("networks"; "only the default network of the file itself") else empty end),
  (if ((.networks // {}) | keys) != ["default"] or (.networks.default.external // false) != false
   then fail("networks"; "only the default network of the file itself, never an outside one") else empty end),

  # Shared memory for the browser source, and time for CTD OBS to quit.
  (($s.shm_size | bytes) as $shm
   | if $shm == null then fail("shm_size"; "is required (at least 1 GiB)")
     elif $shm < 1073741824 then fail("shm_size"; "must be at least 1 GiB")
     else empty end),
  (($s.stop_grace_period | seconds) as $g
   | if $g == null then fail("stop_grace_period"; "is required (at least 60s)")
     elif $g < 60 then fail("stop_grace_period"; "must be at least 60s: CTD OBS needs up to 30 s to quit")
     else empty end),

  # Memory: a hard limit, and the same value for memory plus swap. On TrueNAS also a CPU limit, so
  # the test cannot starve the production install.
  (if $mem == null then fail("memory limit"; "is required (mem_limit, or deploy.resources.limits.memory)") else empty end),
  (if $mem != null and ($s.memswap_limit | bytes) != $mem then fail("memswap_limit"; "must be set, to the same value as the memory limit") else empty end),
  (if $kind == "truenas" and (($s.cpus // $s.deploy.resources.limits.cpus // 0) | tonumber) <= 0
   then fail("cpu limit"; "is required next to the production install") else empty end),
  (if $pids != null and $pids < 4096 then fail("pids limit"; "must be 4096 or more, or left out: it counts threads") else empty end),

  # Published ports: the web port and the SRT port, and nothing else.
  (if ($ports | map(select(.target == 8443 and .protocol == "tcp")) | length) != 1
   then fail("ports"; "the web port 8443/tcp must be published once") else empty end),
  (if $srt == null then fail("environment.SRT_PORT"; "must be a port number") else empty end),
  ($ports | to_entries[] | .key as $i | .value as $p | "ports[\($i)]" as $item
   | ($p.published | num) as $host
   | (if $p.target == 1935 then fail($item; "container port 1935 (RTMP) must never be published")
      elif $p.target == 4455 then fail($item; "container port 4455 (obs-websocket) is loopback only and must never be published")
      elif $p.target == 4860 then fail($item; "container port 4860 (CTD OBS Web) is loopback only and must never be published")
      elif ($p.target == 8443 and $p.protocol == "tcp") or ($srt != null and $p.target == $srt and $p.protocol == "udp") then empty
      else fail($item; "only 8443/tcp (web) and the SRT port (udp) may be published")
      end),
     (if $host == null then fail($item; "the host port must be one fixed number")
      elif ([80, 443, 1935, 4455, 4848, 4860, 5000, 8080, 8443, 8890, 30080, 30443] | index($host)) != null
      then fail($item; "the host port is one that Relay Pro, CTD OBS or TrueNAS uses elsewhere")
      elif $host < 10000 then fail($item; "the host port must be a high port (10000 or more)")
      else empty end),
     (if $p.protocol == "udp" and $host != null and $host != $p.target
      then fail($item; "the SRT port must be the same inside and out") else empty end),
     (if $p.target == 8443 and $host != null and ($env.PUBLIC_PORT | num) != $host
      then fail($item; "PUBLIC_PORT must be the host port of 8443") else empty end),
     (if $kind == "docker" and $p.host_ip != "127.0.0.1"
      then fail($item; "must be bound to 127.0.0.1 in the committed file") else empty end),
     (if $kind == "truenas" and ($p.host_ip // null) != null
      then fail($item; "no host address in the committed file") else empty end)),

  # Data: one folder, the one that belongs to the test, and nothing else mounted.
  (if ($vols | length) != 1 then fail("volumes"; "there must be exactly one, the test data on /data") else empty end),
  ($vols | to_entries[] | .key as $i | .value as $v | "volumes[\($i)]" as $item
   | (if $v.type != "bind" then fail($item; "must be a bind mount") else empty end),
     (if $v.target != "/data" then fail($item; "must be mounted on /data") else empty end),
     (if $v.read_only == true then fail($item; "must be writable") else empty end),
     (if $kind == "truenas" and $v.source != $truenas_data
      then fail($item; "the source must be the placeholder \($truenas_data)") else empty end),
     (if $kind == "docker" and ($dirs | map(. + "/data") | index($v.source)) == null
      then fail($item; "the source must be ./data, the folder beside the file") else empty end)),
  (if (($raw.volumes // {}) | length) > 0 then fail("volumes (top level)"; "no named volume") else empty end),

  # Settings: server mode on, LAN-only choices kept, and no place for a secret.
  (if $env.RELAY_PRO_OBS != "1" then fail("environment.RELAY_PRO_OBS"; "must be \"1\"") else empty end),
  (if $env.TLS_MODE != "self-signed" then fail("environment.TLS_MODE"; "must be self-signed") else empty end),
  (if $env.HTTP_PORT != "0" then fail("environment.HTTP_PORT"; "must be \"0\"") else empty end),
  (if $env.SRTLA_PORT != "0" then fail("environment.SRTLA_PORT"; "must be \"0\"") else empty end),
  ($env | keys[] as $k
   | if ($k | test("TOKEN|SECRET|PASS|KEY|CREDENTIAL|PRIVATE|AUTH|COOKIE|SESSION|SIGNATURE"; "i"))
     then fail("environment.\($k)"; "the name looks like a secret: no key, token or password belongs in this file")
     elif (["TZ", "RELAY_PRO_OBS", "TLS_MODE", "HTTP_PORT", "PUBLIC_PORT", "SRT_PORT", "SRTLA_PORT"] | index($k)) == null
     then fail("environment.\($k)"; "is not on the list of settings a test install carries (the list is in scripts/check-test-install.sh)")
     else empty end),

  # A health check, and on a Docker host log rotation.
  (if ($s.healthcheck.disable // false) == true or (($s.healthcheck.test // []) | length) == 0 or ($s.healthcheck.test // []) == ["NONE"]
   then fail("healthcheck"; "is required") else empty end),
  (if $kind == "docker" and (($s.logging.options // {})["max-size"] // null) == null
   then fail("logging"; "log rotation is required (options.max-size)") else empty end),

  # No ${VARIABLE}: the file says what it runs. Placeholders are in angle brackets only.
  ($raw | [paths(type == "string")] | .[] as $p
   | if ($raw | getpath($p) | test("\\$")) then fail($p | map(tostring) | join("."); "uses a variable: write the value, or a placeholder in angle brackets") else empty end)
)
'

check_compose() { # check_compose KIND FILE
  local kind=$1 file=$2 json raw dirs out item why
  if [ ! -f "$file" ]; then bad "$file" file "is missing"; return; fi
  # shellcheck disable=SC2016  # $a and $b are jq's
  dirs=$(cd "$(dirname "$file")" && jq -n --arg a "$(pwd)" --arg b "$(pwd -P)" '[$a, $b]')
  if ! json=$(compose_json "$file") || ! raw=$(compose_json "$file" raw); then
    bad "$file" file "is not a valid Compose file (docker compose config refused it)"
    return
  fi
  if ! out=$(jq -r --arg kind "$kind" --argjson dirs "$dirs" --arg service "$SERVICE" --arg image "$IMAGE" \
    --arg truenas_data "$TRUENAS_DATA" --argjson raw "$raw" "$RULES" <<<"$json"); then
    bad "$file" file "could not be checked (jq failed on the parsed file)"
    return
  fi
  while IFS=$'\t' read -r item why; do
    if [ -n "$item" ]; then bad "$file" "$item" "$why"; fi
  done <<<"$out"
}

# Text rules, for the comments in the deploy files and for the docs. Each prints file:line and the
# rule, never the text that matched.
scan() { # scan FILE WHAT REGEX [ALLOWED]   (ALLOWED: a regex for a whole match that is fine)
  local file=$1 what=$2 re=$3 ok=${4:-} hit line token
  while IFS= read -r hit; do
    [ -n "$hit" ] || continue
    line=${hit%%:*}
    token=${hit#*:}
    if [ -n "$ok" ] && grep -Eqx -- "$ok" <<<"$token"; then continue; fi
    bad "$file:$line" text "$what"
  done < <(grep -onE -- "$re" "$file" || true)
}

# Address hosts that may be written down: placeholders, variables, loopback, the example names, and
# the public sites the docs link to.
OK_HOST='(<[^>]*>?|\$[^/]*|\*|localhost|[0-9.]+|\[::1\]|([a-z0-9-]+\.)*example\.(com|net|org)|github\.com|ghcr\.io|raw\.githubusercontent\.com|docs\.docker\.com|docs\.nvidia\.com|sources\.debian\.org|gitlab\.freedesktop\.org)'
OK_IP='(127\.[0-9]+\.[0-9]+\.[0-9]+|0\.0\.0\.0|192\.0\.2\.[0-9]+|198\.51\.100\.[0-9]+|203\.0\.113\.[0-9]+)'
# Relay Max's own image is relay-max; relay-pro is what prod runs today and Relay-Pro's stand-in test builds.
# relay-max:latest is for an install that follows updates (docs/MOVING-OVER.md); the test files themselves can't use it
# (the image rule above), and neither can they use relay-max:beta (docs/INSTALL.md). "sha-" alone is the tag written with a shell variable after it (the runbook's paste blocks).
OK_TAG='relay-max:(latest|beta|sha-<short>|<version>|sha-)|relay-pro:(max-stub-sha-<short>|<prod-tag>)'

check_text() { # check_text FILE
  local file=$1
  if [ ! -f "$file" ]; then bad "$file" file "is missing"; return; fi
  scan "$file" "looks like a real IP address (use 192.0.2.x, 198.51.100.x, 203.0.113.x or a placeholder)" \
    '\b([0-9]{1,3}\.){3}[0-9]{1,3}\b' "$OK_IP"
  scan "$file" "an address with a host that is not a placeholder, an example.com name or a known public site" \
    '[a-z][a-z0-9+.-]*://[^][:space:]/"'"'"'`)|,;]*' "[a-z][a-z0-9+.-]*://([^@]*@)?(${OK_HOST})?(:.*)?"
  scan "$file" "looks like an email address" \
    '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' '.*@([a-z0-9-]+\.)*example\.(com|net|org)'
  scan "$file" "looks like a token" \
    'eyJ[A-Za-z0-9_-]{10,}|(ctd|skp)_pat_[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}'
  scan "$file" "looks like a private key" '-----BEGIN [A-Z ]*PRIVATE KEY-----'
  scan "$file" "looks like a key (64 or more hex digits)" '\b[0-9a-fA-F]{64,}\b'
  scan "$file" "a key, token or passphrase with a value (use a placeholder in angle brackets)" \
    '(passphrase|password|passwd|token|secret|key)=[^][:space:]&"'"'"'`<>$…)|,;.*]{8,}'
  scan "$file" "looks like a setup or pairing code" '\b[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}\b'
  scan "$file" "a relay-max or relay-pro image tag that is not a placeholder (relay-max:latest, relay-max:beta, relay-max:sha-<short>, relay-max:<version>, relay-pro:max-stub-sha-<short>, relay-pro:<prod-tag>)" \
    'relay-(max|pro):[A-Za-z0-9_<>*-]+(\.[A-Za-z0-9_<>*-]+)*' "$OK_TAG"
  scan "$file" "the production dataset written as a fact (use <prod-dataset>)" 'apps/relay[-]pro([^A-Za-z0-9-]|$)'
}

case "${1:-}" in
  truenas | docker)
    [ $# -eq 2 ] || { echo "usage: $0 [truenas|docker FILE]"; exit 2; }
    check_compose "$1" "$2"
    check_text "$2"
    ;;
  '')
    cd "$(dirname "$0")/.."
    check_compose truenas "$TRUENAS_FILE"
    check_compose docker "$DOCKER_FILE"
    for f in "$TRUENAS_FILE" "$DOCKER_FILE" "$BETA_FILE" README.md docs/*.md scripts/*.sh; do
      check_text "$f"
    done
    ;;
  *)
    echo "usage: $0 [truenas|docker FILE]"
    exit 2
    ;;
esac

if [ "$fails" -gt 0 ]; then
  echo "FAILED: $fails problem(s)"
  exit 1
fi
echo "OK: the test install files stay test installs, and no address, key, token or email address was found"
