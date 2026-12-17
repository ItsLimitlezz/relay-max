#!/usr/bin/env bash
# Did CTD OBS stop cleanly? Reads a Relay Pro Max container's log (docker logs) on stdin, after a docker stop of a
# container that ran CTD OBS (RELAY_PRO_OBS=1). Used by image/test/smoke.sh; tested by obs-stop-check.test.sh.
#
#   docker logs <container> 2>&1 | image/test/obs-stop-check.sh
#
# Fails (exit 1, one line per finding) when:
#   - Relay logged CTD OBS's own end ("CTD OBS stopped" / "CTD OBS exited") with a signal or a non-zero code;
#   - the log has no such line at all (the stop wasn't seen: nothing to judge);
#   - anything says CTD OBS crashed or was killed at stop: a core dump, "Aborted", "Segmentation fault", or the
#     launcher's obs-stop-failed / obs-killed / obs-exited events (Relay re-logs launcher lines by their msg only,
#     so they are matched by text: "didn't quit cleanly", "didn't quit in 25 s", "CTD OBS exited; starting it again").
# The container's own exit code (Relay's) is checked by smoke.sh; this is about the CTD OBS child.
set -uo pipefail

log="$(cat)"
fails=0
bad() {
	echo "obs-stop: $*"
	fails=$((fails + 1))
}

ends="$(grep -E '"mod":"obs"' <<<"$log" | grep -E '"msg":"CTD OBS (stopped|exited)"' || true)"
if [ -z "$ends" ]; then
	bad "Relay logged no end of CTD OBS (\"CTD OBS stopped\" or \"CTD OBS exited\"): the stop wasn't seen"
else
	while IFS= read -r line; do
		code="$(jq -r '.code // "null"' <<<"$line" 2>/dev/null || echo '?')"
		signal="$(jq -r '.signal // "null"' <<<"$line" 2>/dev/null || echo '?')"
		if [ "$code" != "0" ] || [ "$signal" != "null" ]; then
			bad "CTD OBS ended with code ${code}, signal ${signal}: $(cut -c1-200 <<<"$line")"
		fi
	done <<<"$ends"
fi

while IFS= read -r line; do
	[ -n "$line" ] && bad "crash or forced stop in the log: $(cut -c1-200 <<<"$line")"
done < <(grep -E 'core dumped|Aborted|Segmentation fault|"(event|msg)":"[^"]*(obs-stop-failed|obs-killed|obs-exited)|didn.t quit cleanly|didn.t quit in 25 s|CTD OBS exited; starting it again' <<<"$log" || true)

[ "$fails" -eq 0 ] || exit 1
echo "obs-stop: CTD OBS stopped cleanly ($(wc -l <<<"$ends") end line(s), code 0, no signal, no crash)"
