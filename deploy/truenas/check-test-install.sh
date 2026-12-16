#!/usr/bin/env bash
# Guards deploy/truenas/ctd-live-server-pro-test.yaml (L3): it must stay a TEST install that runs next
# to prod and never replaces it. Run from the repository root: deploy/truenas/check-test-install.sh
set -euo pipefail
f=deploy/truenas/ctd-live-server-pro-test.yaml
fail=0
bad() { echo "FAIL: $*"; fail=1; }

# 1. Valid compose once the placeholders are filled in.
tmp=$(mktemp); trap 'rm -f "$tmp"' EXIT
sed -e 's#<pool>#pool#g' -e 's#<short>#0000000#g' "$f" > "$tmp"
cfg=$(docker compose -f "$tmp" config --format json)

# 2. Its own app name and dataset, never prod's.
jq -e '.services | keys == ["ctd-live-server-pro-test"]' <<<"$cfg" >/dev/null || bad "service must be ctd-live-server-pro-test only"
src=$(jq -r '.services[].volumes[] | select(.target=="/data") | .source' <<<"$cfg")
[ "$src" = "/mnt/pool/apps/ctd-live-server-pro-test" ] || bad "/data must be the -test dataset (got $src)"

# 3. A max test image pinned to a commit: never :latest, never prod's sha-b58e131.
grep -Eq '^\s*image: ghcr\.io/itslimitlezz/relay-pro:max-sha-<short>\s*$' "$f" || bad "image must be relay-pro:max-sha-<short>"

# 4. Host ports: none of prod's, no 1935, no 80/443, high ports only.
for p in $(jq -r '.services[].ports[]? | .published' <<<"$cfg"); do
  case "$p" in 80|443|1935|30443|30080|8890|5000|4848) bad "host port $p belongs to prod/TrueNAS or is forbidden";; esac
  [ "$p" -ge 10000 ] || bad "host port $p is not a high port"
done
grep -q '1935:' "$f" && bad "1935 must never be published"

# 5. Server mode on, resource limits, a healthcheck.
jq -e '.services[].environment.RELAY_PRO_OBS == "1"' <<<"$cfg" >/dev/null || bad "RELAY_PRO_OBS must be 1"
jq -e '.services[].deploy.resources.limits | (.cpus != null) and (.memory != null)' <<<"$cfg" >/dev/null || bad "cpu and memory limits required"
jq -e '.services[].healthcheck.test | length > 0' <<<"$cfg" >/dev/null || bad "healthcheck required"

# 6. No addresses, keys or tokens in the deploy file and the L3 docs.
files="$f docs/TEST-INSTALL.md docs/MOVING-OVER.md docs/GUIDE.md docs/LICENSES.md"
if grep -nE '\b([0-9]{1,3}\.){3}[0-9]{1,3}\b' $files | grep -vE '\b(127\.0\.0\.1|0\.0\.0\.0)\b'; then bad "IP address found"; fi
if grep -nE 'eyJ[A-Za-z0-9_-]{10,}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}|passphrase=[^.…<]' $files; then bad "token, email or passphrase found"; fi

[ "$fail" = 0 ] && echo "OK: $f is a test install next to prod"
exit "$fail"
