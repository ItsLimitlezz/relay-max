#!/bin/sh
# Tests for image/test/obs-stop-check.sh on example container logs.
#   sh image/test/obs-stop-check.test.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
check="$here/obs-stop-check.sh"
fails=0
expect() { # <name> <want: pass|fail> <log>
	if printf '%s\n' "$3" | "$check" >/dev/null 2>&1; then got=pass; else got=fail; fi
	if [ "$got" = "$2" ]; then echo "ok - $1"; else
		echo "not ok - $1: expected $2, got $got"
		fails=$((fails + 1))
	fi
}
clean='{"level":30,"mod":"obs","component":"ctd-obs-supervised","msg":"stopped"}
{"level":30,"mod":"obs","code":0,"signal":null,"msg":"CTD OBS stopped"}'
expect "clean stop" pass "$clean"
expect "no end line" fail '{"level":30,"mod":"http","msg":"Server listening"}'
expect "non-zero code" fail '{"level":40,"mod":"obs","code":134,"signal":null,"msg":"CTD OBS exited"}'
expect "signal" fail '{"level":40,"mod":"obs","code":null,"signal":"SIGABRT","msg":"CTD OBS exited"}'
expect "core dump text, clean exit code" fail "$clean
{\"level\":40,\"mod\":\"obs\",\"component\":\"ctd-obs-supervised\",\"msg\":\"line 212: 4242 Aborted (core dumped) obs --ctd-headless\"}"
expect "launcher obs-stop-failed" fail "$clean
{\"level\":50,\"mod\":\"obs\",\"component\":\"ctd-obs-supervised\",\"msg\":\"CTD OBS didn't quit cleanly\"}"
expect "launcher obs-killed" fail "$clean
{\"level\":40,\"mod\":\"obs\",\"component\":\"ctd-obs-supervised\",\"msg\":\"CTD OBS didn't quit in 25 s: killing it\"}"
expect "segfault" fail "$clean
Segmentation fault (core dumped)"
expect "crash inside the launcher, restarted" fail "$clean
{\"level\":50,\"mod\":\"obs\",\"component\":\"ctd-obs-supervised\",\"msg\":\"CTD OBS exited; starting it again\"}"
[ "$fails" -eq 0 ] || { echo "$fails failed"; exit 1; }
echo "all passed"
