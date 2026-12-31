#!/usr/bin/env bash
# Smoke test for the Relay Max image (the root Dockerfile). Used by .github/workflows/image.yml; runs locally too:
#
#   image/test/smoke.sh relay-max:ci
#
# The container runs as it will in production: --shm-size 1g (CEF), --cap-drop ALL, no-new-privileges, uid 568.
# 1. Relay alone (RELAY_PRO_OBS=0, the one way to run without CTD OBS): GET /healthz answers {"ok": true} with no
#    "obs" (CTD OBS off means inert), and the entrypoint logged the CPU line. The licence texts are in the image
#    (docs/LICENSES.md says where).
# 2. Nothing set: Relay Max runs CTD OBS by itself. Relay's supervisor starts it (/opt/ctd-obs/bin/ctd-obs-server,
#    ctd-obs's own launcher) and Relay's /healthz reads "obs": "running"; CTD OBS's own /healthz answers on 127.0.0.1:4860.
# 3. CTD OBS listens on loopback only (4860 web, 4455 obs-websocket), and its log shows the CTD plugin, the vertical
#    canvas, the browser source, obs-websocket and x264 loaded.
# 4. Over obs-websocket, with the password Relay wrote ($DATA_DIR/obs-config/ws-password): a browser source draws, and
#    an encoder records (image/test/obs-check.mjs).
# 5. docker stop: Relay stops cleanly (with CTD OBS) within the grace period, and CTD OBS itself ended with code 0, no
#    signal and no crash or core dump (image/test/obs-stop-check.sh reads the container log).
# Never publishes a port beyond 127.0.0.1; no keys, no real platforms.
set -euo pipefail

IMAGE="${1:?usage: smoke.sh <image>}"
NAME="relay-max-smoke-$$"
HOST_PORT="${SMOKE_PORT:-18443}"
RELAY_TIMEOUT="${SMOKE_RELAY_TIMEOUT:-180}"
OBS_TIMEOUT="${SMOKE_OBS_TIMEOUT:-300}"
HERE="$(cd "$(dirname "$0")" && pwd)"
OBS_DATA=/data/obs

step() {
	echo "::group::$*"
	echo "== $*"
}
endstep() { echo "::endgroup::"; }
fail() {
	echo "::error::smoke: $*" >&2
	echo "--- container log (tail)" >&2
	docker logs --tail 120 "$NAME" >&2 2>&1 || true
	echo "--- CTD OBS log (tail)" >&2
	docker exec "$NAME" sh -c "f=\$(find $OBS_DATA -name '*.txt' -path '*logs*' -printf '%T@ %p\n' 2>/dev/null | sort -rn | head -n1 | cut -d' ' -f2-); [ -n \"\$f\" ] && tail -n 80 \"\$f\"" >&2 2>/dev/null || true
	exit 1
}
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

relay_health() { curl -fsS --max-time 5 "http://127.0.0.1:${HOST_PORT}/healthz" 2>/dev/null; }

start_container() {
	cleanup
	docker run -d --name "$NAME" \
		--shm-size 1g --cap-drop ALL --security-opt no-new-privileges \
		-e TLS_MODE=off \
		-p "127.0.0.1:${HOST_PORT}:8443" \
		"$@" \
		"$IMAGE" >/dev/null
}

wait_relay() {
	local body=""
	for _ in $(seq 1 "$RELAY_TIMEOUT"); do
		if body="$(relay_health)" && [ "$(jq -r '.ok' <<<"$body")" = "true" ]; then
			echo "Relay /healthz: $body"
			return 0
		fi
		[ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" = "true" ] || fail "the container stopped before Relay answered"
		sleep 1
	done
	fail "Relay's /healthz didn't answer ok within ${RELAY_TIMEOUT}s"
}

# GET <url> from inside the container (CTD OBS listens on its loopback only)
inside_get() {
	# shellcheck disable=SC2016 # JavaScript
	docker exec "$NAME" node -e '
		fetch(process.argv[1], { signal: AbortSignal.timeout(5000) })
			.then((r) => r.text()).then((t) => process.stdout.write(t)).catch(() => process.exit(1));
	' "$1" 2>/dev/null
}

# The LISTEN sockets on a port inside the container: their local addresses (hex) from /proc/net/tcp{,6}
listeners() {
	local hexport
	hexport=$(printf '%04X' "$1")
	docker exec "$NAME" sh -c 'cat /proc/net/tcp; [ ! -r /proc/net/tcp6 ] || cat /proc/net/tcp6' |
		awk -v p="$hexport" '$4 == "0A" { split($2, a, ":"); if (a[2] == p) print a[1] }'
}

# --- 1. Relay alone -------------------------------------------------------------------------------------------------------
step "1. RELAY_PRO_OBS=0: Relay starts; /healthz answers; CTD OBS is off"
start_container -e RELAY_PRO_OBS=0
wait_relay
jq -e 'has("obs") | not' <<<"$(relay_health)" >/dev/null || fail "CTD OBS should be off (no \"obs\" on /healthz) with RELAY_PRO_OBS=0"
# The programs in the image may only be passed on with their notices (docs/LICENSES.md).
for f in ctd-live-server-pro/LICENSES.md ctd-live-server-pro/LICENSES/AGPL-3.0.txt ctd-live-server-pro/LICENSES/GPL-3.0.txt \
	ctd-obs/COPYING.ctd-obs ctd-obs/COPYING.ctd-obs-plugin ctd-obs/COPYING.vertical-canvas ctd-obs/LICENSE.cef ctd-obs/CREDITS.cef.html.gz \
	ctd-obs/NOTICES.md ctd-obs/SOURCES.txt ctd-obs/packages.txt srtla/LICENSE srtla/SOURCE cloudflared/LICENSE; do
	docker exec "$NAME" test -s "/usr/share/doc/$f" || fail "the image has no /usr/share/doc/$f (a licence notice)"
done
# The image says which product it is (ENV RELAY_EDITION=max), and Relay's page carries the name and the tag.
[ "$(docker exec "$NAME" printenv RELAY_EDITION 2>/dev/null)" = "max" ] || fail "the image doesn't set RELAY_EDITION=max: Relay would run as Relay Pro, with no CTD OBS"
page="$(curl -fsS --max-time 5 "http://127.0.0.1:${HOST_PORT}/" 2>/dev/null || true)"
grep -q 'name="relay-edition" content="max"' <<<"$page" || fail "Relay's page doesn't say it is Relay Max (no relay-edition tag)"
grep -q '<title>Relay Max</title>' <<<"$page" || fail "Relay's page isn't titled Relay Max"
cpu_line="$(grep -m1 '^\[relay-max\] CPU:' <<<"$(docker logs "$NAME" 2>&1)" || true)"
[ -n "$cpu_line" ] || fail "the entrypoint didn't log the CPU line"
echo "$cpu_line"
docker exec "$NAME" /opt/ctd-obs/bin/obs --version || fail "CTD OBS --version failed"
endstep

# --- 2. Nothing set: always on ------------------------------------------------------------------------------------------
step "2. Nothing set: Relay Max runs CTD OBS by itself, and it reaches running"
start_container
wait_relay
jq -e 'has("obs")' <<<"$(relay_health)" >/dev/null || fail "Relay's /healthz has no \"obs\" with RELAY_PRO_OBS not set: Relay Max must run CTD OBS always"
state=""
for _ in $(seq 1 "$OBS_TIMEOUT"); do
	state="$(relay_health | jq -r '.obs // empty' || true)"
	[ "$state" = "running" ] && break
	sleep 1
done
[ "$state" = "running" ] || fail "Relay's CTD OBS child didn't reach running within ${OBS_TIMEOUT}s (last: ${state:-none})"
echo "Relay /healthz: $(relay_health)"
# Relay says "running" once CTD OBS's web server answers; CTD OBS itself (and obs-websocket) can still be starting.
obs_body=""
for _ in $(seq 1 "$OBS_TIMEOUT"); do
	obs_body="$(inside_get http://127.0.0.1:4860/healthz || true)"
	[ "$(printf '%s' "$obs_body" | jq -r '.obs // empty' 2>/dev/null)" = "running" ] && break
	sleep 1
done
[ -n "$obs_body" ] || fail "CTD OBS's /healthz on 127.0.0.1:4860 didn't answer"
echo "CTD OBS /healthz: $obs_body"
[ "$(jq -r '.obs // empty' <<<"$obs_body")" = "running" ] || fail "CTD OBS's own /healthz didn't reach running within ${OBS_TIMEOUT}s"
endstep

# --- 3. Listeners and modules ---------------------------------------------------------------------------------------------
step "3. CTD OBS listens on loopback only; its modules loaded"
for port in 4860 4455; do
	addrs=""
	for _ in $(seq 1 60); do
		addrs="$(listeners "$port")"
		[ -n "$addrs" ] && break
		sleep 1
	done
	[ -n "$addrs" ] || fail "nothing listens on ${port}"
	echo "port ${port}: $(tr '\n' ' ' <<<"$addrs")"
	# 0100007F = 127.0.0.1; 00000000000000000000000001000000 = ::1
	while read -r a; do
		case "$a" in
		0100007F | 00000000000000000000000001000000) ;;
		*) fail "port ${port} listens on a non-loopback address (${a}): it must be 127.0.0.1 only" ;;
		esac
	done <<<"$addrs"
done
docker exec "$NAME" sh -c "stat -c '%a %U %n' $OBS_DATA /data/obs-config /data/obs-config/ws-password"
[ "$(docker exec "$NAME" stat -c '%a' "$OBS_DATA")" = "700" ] || fail "$OBS_DATA should be 0700"
[ "$(docker exec "$NAME" stat -c '%a' /data/obs-config/ws-password)" = "600" ] || fail "the obs-websocket password file should be 0600"
# the newest CTD OBS log that lists its modules (log names have spaces: "2026-12-16 08-50-35.txt")
obs_log="$(docker exec "$NAME" sh -c "find $OBS_DATA -name '*.txt' -path '*logs*' -printf '%T@ %p\n' 2>/dev/null | sort -rn | cut -d' ' -f2- | while IFS= read -r f; do if grep -q 'Loaded Modules' \"\$f\"; then echo \"\$f\"; break; fi; done")"
[ -n "$obs_log" ] || fail "no CTD OBS log with its loaded modules under $OBS_DATA"
modules="$(docker exec "$NAME" grep -A60 'Loaded Modules:' "$obs_log" | grep -E '\.so$' || true)"
tr -s ' ' <<<"$modules" | tr '\n' ' '
echo
# ctd-live-source.so is the CTD plugin, vertical-canvas.so the vertical canvas
for module in ctd-live-source vertical-canvas obs-browser obs-websocket obs-x264; do
	grep -q "${module}\.so" <<<"$modules" || fail "CTD OBS didn't load ${module}"
done
docker exec "$NAME" grep -m3 -E "OpenGL loaded|adapter|CEF Version" "$obs_log" || true
endstep

# --- 4. Browser source and encoder ----------------------------------------------------------------------------------------
step "4. A browser source draws; an encoder records"
docker exec -i "$NAME" node --input-type=module - <"$HERE/obs-check.mjs" || fail "the obs-websocket checks failed"
[ "$(jq -r '.ok' <<<"$(relay_health)")" = "true" ] || fail "Relay unhealthy with CTD OBS running"
endstep

# --- 5. Clean stop --------------------------------------------------------------------------------------------------------
step "5. docker stop: Relay and CTD OBS stop cleanly"
start=$(date +%s)
docker stop -t 60 "$NAME" >/dev/null
took=$(($(date +%s) - start))
code="$(docker inspect -f '{{.State.ExitCode}}' "$NAME")"
docker logs --tail 8 "$NAME" 2>&1
echo "stopped in ${took}s, exit code ${code}"
[ "$took" -lt 60 ] || fail "the container needed the whole grace period (killed, not stopped)"
case "$code" in 0 | 143) ;; *) fail "the container exited with ${code} on docker stop" ;; esac
# Relay's exit code says nothing about how CTD OBS ended: check its own end in the log.
docker logs "$NAME" 2>&1 | "$HERE/obs-stop-check.sh" || fail "CTD OBS didn't stop cleanly (signal, core dump or non-zero exit)"
endstep

echo "smoke: OK"
