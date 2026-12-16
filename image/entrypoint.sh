#!/bin/sh
# Relay Pro Max's entrypoint (/usr/local/bin/relay-pro-max-entrypoint; tini runs it, it execs the CMD).
# Logs one line about the CPU before Relay starts: its model, the cores this container sees, the features that
# decide what the software encoders and CEF can use, and the x86-64 level. The image must run without AVX2
# (x86-64-v2 + AVX, e.g. Sandy Bridge Xeons); this line says at a glance which kind of machine a log came from.
#   relay-pro-max-entrypoint <command…>      (the image's CMD: node dist/server/src/index.js)
#   relay-pro-max-entrypoint --cpu-report    print the line and exit
set -eu

# The cpuinfo file is overridable for the tests only (image/test/entrypoint.test.sh).
CPUINFO="${RELAY_PRO_MAX_CPUINFO:-/proc/cpuinfo}"

cpu_report() {
	arch=$(uname -m)
	cores=$(nproc 2>/dev/null || echo "?")
	if [ ! -r "$CPUINFO" ]; then
		echo "[relay-pro-max] CPU: ${arch}, ${cores} cores (no /proc/cpuinfo)"
		return 0
	fi
	model=$(sed -n 's/^model name[[:space:]]*:[[:space:]]*//p' "$CPUINFO" | head -n1)
	[ -n "$model" ] || model=$(sed -n 's/^\(CPU part\|Hardware\)[[:space:]]*:[[:space:]]*//p' "$CPUINFO" | head -n1)
	flags=" $(sed -n 's/^\(flags\|Features\)[[:space:]]*:[[:space:]]*//p' "$CPUINFO" | head -n1) "
	case "$arch" in
	x86_64)
		found=""
		missing=""
		for f in sse4_2 popcnt ssse3 avx avx2 fma bmi2 f16c avx512f aes; do
			case "$flags" in
			*" $f "*) found="$found $f" ;;
			*) missing="$missing $f" ;;
			esac
		done
		has() { case "$flags" in *" $1 "*) return 0 ;; *) return 1 ;; esac; }
		level=x86-64
		if has cx16 && has lahf_lm && has popcnt && has sse4_1 && has sse4_2 && has ssse3; then
			level=x86-64-v2
			if has avx && has avx2 && has bmi1 && has bmi2 && has f16c && has fma && has movbe && has xsave; then
				level=x86-64-v3
				if has avx512f && has avx512bw && has avx512cd && has avx512dq && has avx512vl; then level=x86-64-v4; fi
			fi
		fi
		note=""
		has avx2 || note=" (no AVX2: software encoding takes the AVX/SSE paths)"
		echo "[relay-pro-max] CPU: ${model:-unknown}, ${cores} cores, ${level}; has:${found:- none}; lacks:${missing:- none}${note}"
		;;
	*)
		echo "[relay-pro-max] CPU: ${model:-unknown} (${arch}), ${cores} cores"
		;;
	esac
}

if [ "${1:-}" = "--cpu-report" ]; then
	cpu_report
	exit 0
fi
cpu_report || true
exec "$@"
