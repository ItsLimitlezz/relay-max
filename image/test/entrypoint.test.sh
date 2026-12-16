#!/bin/sh
# Tests for image/entrypoint.sh's CPU line, on fixed cpuinfo files: the first test box (Xeon E5-2690, Sandy Bridge:
# AVX, no AVX2) must read as x86-64-v2 without AVX2; a Haswell-class CPU as x86-64-v3. And the CMD still runs.
#   sh image/test/entrypoint.test.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
entry="$here/../entrypoint.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fails=0
check() { # <name> <output> <expected substring>
	case "$2" in
	*"$3"*) echo "ok - $1" ;;
	*)
		echo "not ok - $1: expected '$3' in: $2"
		fails=$((fails + 1))
		;;
	esac
}

printf 'model name\t: Intel(R) Xeon(R) CPU E5-2690 0 @ 2.90GHz\nflags\t\t: fpu vme de pse tsc msr pae mce cx8 apic sep mtrr pge mca cmov pat pse36 clflush mmx fxsr sse sse2 ss ht syscall nx pdpe1gb rdtscp lm constant_tsc rep_good nopl xtopology cpuid pni pclmulqdq ssse3 cx16 pcid sse4_1 sse4_2 x2apic popcnt tsc_deadline_timer aes xsave avx hypervisor lahf_lm pti xsaveopt\n' >"$tmp/sandybridge"
printf 'model name\t: Intel(R) Xeon(R) CPU E5-2680 v3 @ 2.50GHz\nflags\t\t: fpu sse sse2 ssse3 fma cx16 pcid sse4_1 sse4_2 movbe popcnt aes xsave avx f16c rdrand lahf_lm abm bmi1 avx2 bmi2 erms\n' >"$tmp/haswell"

out=$(RELAY_PRO_MAX_CPUINFO="$tmp/sandybridge" sh "$entry" --cpu-report)
check "Sandy Bridge: model" "$out" "E5-2690"
check "Sandy Bridge: level" "$out" "x86-64-v2;"
check "Sandy Bridge: AVX found" "$out" "has: sse4_2 popcnt ssse3 avx aes"
check "Sandy Bridge: no AVX2" "$out" "lacks: avx2 fma bmi2 f16c avx512f (no AVX2"

out=$(RELAY_PRO_MAX_CPUINFO="$tmp/haswell" sh "$entry" --cpu-report)
check "Haswell: level" "$out" "x86-64-v3;"
check "Haswell: AVX2 found" "$out" "avx avx2 fma bmi2 f16c aes"

out=$(RELAY_PRO_MAX_CPUINFO="$tmp/missing" sh "$entry" --cpu-report)
check "no cpuinfo" "$out" "(no /proc/cpuinfo)"

# shellcheck disable=SC2016 # the inner shell expands them
out=$(RELAY_PRO_MAX_CPUINFO="$tmp/sandybridge" sh "$entry" sh -c 'echo "cmd ran: $0 $1"' a b)
check "execs the CMD after the line" "$out" "cmd ran: a b"

[ "$fails" -eq 0 ] || {
	echo "$fails failed"
	exit 1
}
echo "all passed"
