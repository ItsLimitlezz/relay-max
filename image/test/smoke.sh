#!/usr/bin/env bash
# Smoke test for the Relay Pro Max image (the root Dockerfile). Used by .github/workflows/image.yml; runs locally too:
#
#   image/test/smoke.sh relay-pro-max:ci
#
# 1. Relay: the container starts and Relay's GET /healthz answers {"ok": true}.
# 2. RELAY_PRO_OBS=1: the CTD OBS child reaches "running".
#    - When Relay's /healthz reports an "obs" state (Relay Pro's CTD OBS supervisor, relay-pro `max`), it waits for that
#      to read "running" (the supervisor may run the real CTD OBS or the CTD OBS stub in its place).
#    - Until the supervisor is in the image, it starts the launcher (/opt/ctd-obs/bin/ctd-obs-server) itself inside
#      the container, exactly as the supervisor will, and waits for the launcher's GET /healthz to read "running":
#      CTD OBS up under Xvfb + llvmpipe, obs-websocket answering an authenticated GetStats.
#    It also checks the data dir is private, a browser source draws (image/test/browser-source-check.mjs), a
#    SIGTERM stops CTD OBS cleanly, and Relay
#    stays healthy throughout (a CTD OBS stop never stops Relay).
# Never publishes a port beyond 127.0.0.1; no keys, no real platforms.
set -euo pipefail

IMAGE="${1:?usage: smoke.sh <image>}"
NAME="relay-pro-max-smoke-$$"
HOST_PORT="${SMOKE_PORT:-18443}"
RELAY_TIMEOUT="${SMOKE_RELAY_TIMEOUT:-180}"
OBS_TIMEOUT="${SMOKE_OBS_TIMEOUT:-240}"
EXPECT_BROWSER="${SMOKE_EXPECT_BROWSER:-1}"
OBS_DATA=/data/obs

step() { echo "::group::$*" 2>/dev/null || true; echo "== $*"; }
endstep() { echo "::endgroup::" 2>/dev/null || true; }
fail() {
	echo "::error::smoke: $*" >&2
	echo "--- container log (tail)" >&2
	docker logs --tail 80 "$NAME" >&2 2>&1 || true
	echo "--- CTD OBS launcher log (tail)" >&2
	docker exec "$NAME" sh -c 'tail -n 60 /tmp/ctd-obs-server.log 2>/dev/null; tail -n 80 /data/obs/ctd-obs/logs/*.txt 2>/dev/null' >&2 || true
	exit 1
}
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

relay_health() {
	curl -fsS --max-time 5 "http://127.0.0.1:${HOST_PORT}/healthz" 2>/dev/null
}

start_container() {
	cleanup
	docker run -d --name "$NAME" \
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
		if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != "true" ]; then
			fail "the container stopped before Relay answered"
		fi
		sleep 1
	done
	fail "Relay's /healthz didn't answer ok within ${RELAY_TIMEOUT}s"
}

# The launcher's /healthz, from inside the container (it listens on 127.0.0.1 there only)
obs_health() {
	docker exec "$NAME" node -e '
		fetch("http://127.0.0.1:" + (process.env.CTD_OBS_WEB_PORT || 4860) + "/healthz", { signal: AbortSignal.timeout(5000) })
			.then((r) => r.text()).then((t) => process.stdout.write(t)).catch(() => process.exit(1));
	' 2>/dev/null
}

# --- 1. Relay ----------------------------------------------------------------------------------------------------------
step "1. Relay starts and /healthz answers"
start_container
wait_relay
docker exec "$NAME" /opt/ctd-obs/bin/ctd-obs-server --version || fail "CTD OBS --version failed"
echo "launcher mode: $(docker exec "$NAME" /opt/ctd-obs/bin/ctd-obs-server mode)"
health_status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$NAME")"
echo "docker health: ${health_status:-none yet}"
endstep

# --- 2. RELAY_PRO_OBS=1 --------------------------------------------------------------------------------------------------
step "2. RELAY_PRO_OBS=1: the CTD OBS child reaches running"
start_container -e RELAY_PRO_OBS=1
wait_relay
body="$(relay_health)"
if jq -e 'has("obs")' <<<"$body" >/dev/null; then
	echo "Relay reports CTD OBS: supervised by Relay Pro"
	state=""
	for _ in $(seq 1 "$OBS_TIMEOUT"); do
		state="$(relay_health | jq -r '.obs // empty' || true)"
		[ "$state" = "running" ] && break
		sleep 1
	done
	[ "$state" = "running" ] || fail "Relay's CTD OBS child didn't reach running within ${OBS_TIMEOUT}s (last: ${state:-none})"
	echo "Relay /healthz: $(relay_health)"
	obs_body="$(obs_health || true)"
	[ -n "$obs_body" ] && echo "CTD OBS /healthz: $obs_body"
	launched_here=0
else
	echo "Relay has no CTD OBS supervisor yet: starting the launcher the way the supervisor will"
	docker exec -d \
		-e CTD_OBS_SUPERVISED=1 \
		-e CTD_OBS_DATA_DIR="$OBS_DATA" \
		-e CTD_OBS_WEB_PORT=4860 \
		-e CTD_OBS_WEB_BASE_PATH=/obs \
		-e CTD_OBS_WS_PORT=4455 \
		-e CTD_OBS_WS_PASSWORD_FILE="$OBS_DATA/obs-websocket-password" \
		"$NAME" sh -c 'exec /opt/ctd-obs/bin/ctd-obs-server > /tmp/ctd-obs-server.log 2>&1'
	launched_here=1
	obs_body=""
	state=""
	for _ in $(seq 1 "$OBS_TIMEOUT"); do
		obs_body="$(obs_health || true)"
		state="$(printf '%s' "$obs_body" | jq -r '.obs // empty' 2>/dev/null || true)"
		[ "$state" = "running" ] && break
		[ "$state" = "crashed" ] && fail "CTD OBS crashed: $obs_body"
		sleep 1
	done
	[ "$state" = "running" ] || fail "CTD OBS didn't reach running within ${OBS_TIMEOUT}s (last: ${obs_body:-no answer})"
	echo "CTD OBS /healthz: $obs_body"
	docker exec "$NAME" /opt/ctd-obs/bin/ctd-obs-server health || fail "ctd-obs-server health disagrees with /healthz"
fi
[ "$(jq -r '.ok' <<<"$(relay_health)")" = "true" ] || fail "Relay unhealthy with CTD OBS running"
endstep

step "3. CTD OBS's data dir is private; the browser source loaded"
perms="$(docker exec "$NAME" stat -c '%a %U' "$OBS_DATA")"
echo "$OBS_DATA: $perms"
[ "${perms%% *}" = "700" ] || fail "$OBS_DATA should be 0700 (is ${perms})"
if docker exec "$NAME" test -f "$OBS_DATA/obs-websocket-password"; then
	pw_perms="$(docker exec "$NAME" stat -c '%a' "$OBS_DATA/obs-websocket-password")"
	[ "$pw_perms" = "600" ] || fail "the obs-websocket password file should be 0600 (is ${pw_perms})"
fi
obs_log="$(docker exec "$NAME" sh -c "ls -t $OBS_DATA/ctd-obs/logs/*.txt 2>/dev/null | head -n1")"
[ -n "$obs_log" ] || fail "CTD OBS wrote no log under $OBS_DATA/ctd-obs/logs"
docker exec "$NAME" grep -E "Loaded Modules|obs-websocket|ctd|obs-browser|Renderer|OpenGL" "$obs_log" | head -n 40 || true
if [ "$EXPECT_BROWSER" = "1" ]; then
	docker exec "$NAME" grep -q "obs-browser" "$obs_log" || fail "the browser source (obs-browser) didn't load"
	echo "browser source: loaded"
	if [ -f "$(dirname "$0")/browser-source-check.mjs" ]; then
		docker exec -i \
			-e CTD_OBS_WS_PORT=4455 \
			-e CTD_OBS_WS_PASSWORD_FILE="$OBS_DATA/obs-websocket-password" \
			"$NAME" node --input-type=module - <"$(dirname "$0")/browser-source-check.mjs" \
			|| fail "the browser source didn't draw"
	fi
fi
endstep

if [ "$launched_here" = "1" ]; then
	step "4. SIGTERM stops CTD OBS cleanly; Relay keeps running"
	docker exec "$NAME" pkill -TERM -f '/opt/ctd-obs/bin/ctd-obs-server' || fail "couldn't signal the launcher"
	for _ in $(seq 1 40); do
		docker exec "$NAME" pgrep -f '/opt/ctd-obs/bin/obs' >/dev/null 2>&1 || break
		sleep 1
	done
	if docker exec "$NAME" pgrep -f '/opt/ctd-obs/bin/obs' >/dev/null 2>&1; then
		fail "CTD OBS still running 40s after SIGTERM"
	fi
	docker exec "$NAME" tail -n 5 /tmp/ctd-obs-server.log
	if docker exec "$NAME" grep -q "didn't quit in 25 s" /tmp/ctd-obs-server.log; then
		fail "CTD OBS didn't quit on SIGTERM and was killed"
	fi
	[ "$(jq -r '.ok' <<<"$(relay_health)")" = "true" ] || fail "Relay unhealthy after CTD OBS stopped"
	echo "Relay /healthz after the stop: $(relay_health)"
	endstep
fi

echo "smoke: OK"
