#!/usr/bin/env bash
# Run the sealed simulation against one image.
#
#   ./run-sim.sh [image] [soak seconds]
#   SIM_OBS=1 ./run-sim.sh ghcr.io/itslimitlezz/relay-max:sha-xxxxxxx 120     (Relay Max)
#   SIM_OBS=1 SIM_NO_GPU=1 ./run-sim.sh ghcr.io/itslimitlezz/relay-pro:max-stub-sha-xxxxxxx 120
#       (a stand-in image only: as on a server without a graphics card, Relay makes the vertical input)
#   SIM_OBS=1 SIM_CAMERA=cam720 ./run-sim.sh <max image> 300      (a 720p30 camera in CTD OBS's scene during the soak)
#   SIM_OBS=1 SIM_CAMERA=cam1080 ./run-sim.sh <max image> 300     (the same with a 1080p30 camera)
#   SIM_OBS=1 SIM_LIGHT=1 ./run-sim.sh <max image> 60      (a smaller picture in CTD OBS: for a machine with 4 cores)
#   SIM_OBS=1 SIM_GPU=1 ./run-sim.sh <max image> 120       (CTD OBS draws on the machine's NVIDIA card, README.md)
#
# Every run gets its own folder under runs/<time>/ : a fresh data folder, a throwaway admin made up
# here (mode 0600 in runs/<time>/secrets, never printed), the report and the cleaned server log.
# Nothing is published on the host and the network has no route outside, so no real platform,
# account or viewer can be reached. At the end the containers, the throwaway admin and the instance
# data are removed; the report and the cleaned log stay. SIM_KEEP=1 keeps data and admin.
set -uo pipefail
cd "$(dirname "$0")"

IMG="${1:-ghcr.io/itslimitlezz/relay-pro:sha-b58e131}"
SECS="${2:-60}"
# The camera's size and bitrate (sim.mjs has the same sizes).
CAM_SIZE="" CAM_KBPS=""
case "${SIM_CAMERA:-}" in
  "") ;;
  cam720) CAM_SIZE=1280x720 CAM_KBPS=4000 ;;
  cam1080) CAM_SIZE=1920x1080 CAM_KBPS=6000 ;;
  *) echo "SIM_CAMERA can only be cam720 or cam1080"; exit 2 ;;
esac
if [ -n "$CAM_SIZE" ] && [ -z "${SIM_OBS:-}" ]; then
  echo "SIM_CAMERA needs SIM_OBS=1: the camera goes into CTD OBS's scene"
  exit 2
fi
# A smaller picture for a small machine. Not 960x540: that is the size of the simulated guest, and one check tells the
# two apart by it.
if [ -n "${SIM_LIGHT:-}" ]; then
  export CTD_OBS_FRESH_LANDSCAPE=1024x576 CTD_OBS_FRESH_VERTICAL=576x1024 CTD_OBS_FRESH_X264_PRESET=superfast
  export SIM_OBS_MIN_FPS="${SIM_OBS_MIN_FPS:-20}" SIM_OBS_MAX_LATE="${SIM_OBS_MAX_LATE:-0.1}"
fi
STAMP="$(date -u +%Y%m%d-%H%M%S)"
RUN="$PWD/runs/$STAMP"
mkdir -p "$RUN/data" "$RUN/out" "$RUN/host" "$RUN/secrets" "$RUN/clip"
sudo -n chown 568:568 "$RUN/data" "$RUN/out" "$RUN/clip"
chmod 700 "$RUN/secrets"

( umask 077; printf 'SIM_USER=simadmin\nSIM_PASS=%s\n' "$(openssl rand -hex 16)" > "$RUN/secrets/sim.env" )

export SIM_IMAGE="$IMG" SIM_RUN="$RUN" SIM_SECONDS="$SECS"
dc() { docker compose -f compose.yml ${SIM_GPU:+-f compose.gpu.yml} "$@"; }
relay_id() { dc ps -q relay 2>/dev/null | head -1; }
cleanup() {
  [ -n "${SAMPLER:-}" ] && kill "$SAMPLER" 2>/dev/null
  [ -n "${CAMERA_JOB:-}" ] && kill "$CAMERA_JOB" 2>/dev/null
  sudo -n rm -rf "$RUN/clip"
  dc --profile tools down -t 30 >/dev/null 2>&1
  # Teardown: the throwaway admin and the instance data go away with the run (SIM_KEEP=1 keeps them).
  if [ "${SIM_KEEP:-0}" != 1 ] && [ -n "$STAMP" ] && [ -d "$RUN" ]; then
    rm -rf "$RUN/secrets"
    sudo -n rm -rf "$RUN/data"
    sudo -n rm -f "$RUN/out/state.json"
  fi
}
trap cleanup EXIT

wait_healthy() {
  local s=none
  for _ in $(seq 1 48); do
    s="$(docker inspect -f '{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{else}}nohealth{{end}}' "$(relay_id)" 2>/dev/null || echo none)"
    case "$s" in running/healthy) return 0 ;; exited/*|dead/*) break ;; esac
    sleep 5
  done
  echo "relay is not healthy: $s"; return 1
}

mask() { sed -E 's/"setupCode":"[^"]*"/"setupCode":"<hidden>"/g; s/[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/<setup-code>/g; s/(key|passphrase|token|secret)=[^&" ,]+/\1=<hidden>/g; s/ctd_pat_[A-Za-z0-9_-]+/<token>/g; s/[0-9]{1,3}(\.[0-9]{1,3}){3}/<ip>/g'; }

echo "image: $IMG"
echo "run:   runs/$STAMP"
[ -n "${SIM_LIGHT:-}" ] && echo "light: CTD OBS draws $CTD_OBS_FRESH_LANDSCAPE, at $SIM_OBS_MIN_FPS fps or more"
dc --profile tools down -t 10 >/dev/null 2>&1
if [ -n "${SIM_CAMERA:-}" ]; then
  # The camera: 20 s at its size (1280x720 or 1920x1080) and 30 fps with noise in it, H.264 at about 4 or 6 Mbps, made
  # before the server starts so that it costs nothing while the server is measured.
  docker run --rm --network none -u 568 -v "$RUN/clip:/clip" --entrypoint /opt/ctd/tools/ffmpeg "$IMG" \
    -nostdin -v error -f lavfi -i "testsrc2=size=$CAM_SIZE:rate=30,noise=alls=12:allf=t" -f lavfi -i "sine=frequency=330:sample_rate=48000" \
    -t 20 -c:v libx264 -preset veryfast -pix_fmt yuv420p -b:v "${CAM_KBPS}k" -maxrate "${CAM_KBPS}k" -bufsize "$((CAM_KBPS * 2))k" -g 60 -keyint_min 60 -sc_threshold 0 \
    -c:a aac -b:a 128k -ac 2 -f flv "/clip/$SIM_CAMERA.flv" || { echo "could not make the camera clip"; exit 2; }
fi
dc up -d relay >/dev/null 2>&1 || { echo "could not start the relay container"; exit 2; }
T0=$(date +%s)
if ! wait_healthy; then docker logs "$(relay_id)" 2>&1 | mask | tail -25; exit 2; fi
echo "relay healthy after $(( $(date +%s) - T0 )) s"

CODE="$(docker logs "$(relay_id)" 2>&1 | grep -oE '"setupCode":"[^"]+"' | tail -1 | cut -d'"' -f4)"
( umask 077; printf 'SIM_SETUP_CODE=%s\n' "$CODE" >> "$RUN/secrets/sim.env" )

RID="$(relay_id)"
( while :; do
    docker stats --no-stream --format '{{.CPUPerc}},{{.MemUsage}},{{.PIDs}}' "$RID" 2>/dev/null | sed "s/^/$(date -u +%H:%M:%S),/" >> "$RUN/host/stats.csv"
    sleep 5
  done ) &
SAMPLER=$!

# The checks with a camera tell CTD OBS which feed to show and read its log, and both can be done only inside the server's
# container: camera.mjs runs there for each question sim.mjs writes (out/camera-ask-1, -2, ...), and its answer goes beside it.
CAMERA_JOB=""
if [ -n "${SIM_OBS:-}" ]; then
  ( n=1
    while :; do
      until sudo -n test -s "$RUN/out/camera-ask-$n"; do sleep 1; done
      read -ra ASK <<< "$(sudo -n cat "$RUN/out/camera-ask-$n")"
      docker exec -i -u 568 "$RID" node --input-type=module - "${ASK[@]}" < camera.mjs 2>&1 | tail -1 | mask | sudo -n tee "$RUN/out/camera-answer-$n.part" >/dev/null
      sudo -n mv "$RUN/out/camera-answer-$n.part" "$RUN/out/camera-answer-$n"
      n=$((n + 1))
    done ) &
  CAMERA_JOB=$!
fi

dc --profile tools run --rm --use-aliases -e SIM_PHASE=main sim; RC1=$?
[ -n "$CAMERA_JOB" ] && kill "$CAMERA_JOB" 2>/dev/null; CAMERA_JOB=""

echo "restarting the relay container to check that settings survive"
docker restart -t 30 "$RID" >/dev/null 2>&1
if wait_healthy; then
  dc --profile tools run --rm --use-aliases -e SIM_PHASE=after-restart sim; RC2=$?
else
  RC2=2
fi

kill "$SAMPLER" 2>/dev/null; SAMPLER=""
docker logs "$RID" 2>&1 | mask > "$RUN/host/relay.log"
docker inspect -f 'oom={{.State.OOMKilled}} restarts={{.RestartCount}} exit={{.State.ExitCode}}' "$RID" > "$RUN/host/state.txt" 2>&1
sudo -n dmesg 2>/dev/null | grep -Eic 'invalid opcode|illegal instruction|out of memory|oom-kill' > "$RUN/host/kernel-bad-events.txt" 2>/dev/null

# The checks that read the server log of the whole run, the restart included (Relay Max only).
RC3=0
if [ -n "${SIM_OBS:-}" ]; then dc --profile tools run --rm --use-aliases -e SIM_PHASE=server-log sim; RC3=$?; fi

echo
echo "relay container: $(cat "$RUN/host/state.txt") | kernel bad events: $(cat "$RUN/host/kernel-bad-events.txt" 2>/dev/null)"
awk -F, 'NR>0{gsub("%","",$2); c=$2+0; if(c>m)m=c; s+=c; n++} END{if(n)printf "relay cpu: avg %.0f%% peak %.0f%% over %d samples (100%% = one core)\n", s/n, m, n}' "$RUN/host/stats.csv" 2>/dev/null
echo "relay memory, last sample: $(tail -1 "$RUN/host/stats.csv" 2>/dev/null | cut -d, -f3)"
echo "warning or error lines in the relay log: $(grep -cE '"level":(4|5|6)0' "$RUN/host/relay.log")"
echo "report: runs/$STAMP/out/report.txt"
[ "$RC1" = 0 ] && [ "$RC2" = 0 ] && [ "$RC3" = 0 ] && { echo "RESULT: PASS"; exit 0; }
echo "RESULT: FAIL (main=$RC1 after-restart=$RC2 server-log=$RC3)"; exit 1
