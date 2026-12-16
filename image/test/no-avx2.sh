#!/usr/bin/env bash
# No-AVX2 check for the Relay Pro Max image: it must run on x86-64 CPUs with AVX but without AVX2 (the first test box is
# a Xeon E5-2690, Sandy Bridge). Used by .github/workflows/image.yml; runs locally too:
#
#   image/test/no-avx2.sh relay-pro-max:ci /usr/bin/qemu-x86_64-static
#
# 1. Static: no ELF file in the image is marked as needing x86-64-v3 or v4 (the GNU property "x86 ISA needed", which
#    glibc's loader enforces: such a library refuses to load on a Sandy Bridge), and there is no glibc-hwcaps
#    x86-64-v3/v4 library variant that a newer build machine could have picked.
# 2. Dynamic: every program starts, and the encoders run, while the CPU reports itself as a Sandy Bridge (qemu user mode,
#    -cpu SandyBridge: CPUID says AVX, no AVX2, no FMA). Code that picks its instructions from CPUID (x264, FFmpeg,
#    glibc, V8, Chromium) takes its AVX/SSE paths, and x264 reports the capabilities it uses, which must not list AVX2.
#
# What this does NOT prove: qemu's user mode executes AVX2 instructions even with -cpu SandyBridge (checked with qemu
# 8.2 and 10.2), so a binary compiled for x86-64-v3 throughout, with no ISA marker, would pass here. Intel SDE (-snb)
# would catch that; its download isn't scriptable here. The last word is the real machine: run
#   docker run --rm --entrypoint /usr/local/bin/relay-pro-max-entrypoint <image> --cpu-report
# and image/test/smoke.sh there.
set -euo pipefail

IMAGE="${1:?usage: no-avx2.sh <image> <qemu-x86_64 (static)>}"
QEMU="${2:?usage: no-avx2.sh <image> <qemu-x86_64 (static)>}"
CPU_MODEL="${NO_AVX2_CPU:-SandyBridge}"
fails=0
bad() {
	echo "::error::no-avx2: $*"
	fails=$((fails + 1))
}

# --- 1. Static: ISA markers and hwcaps variants ----------------------------------------------------------------------------
echo "::group::1. No ELF file needs x86-64-v3/v4; no glibc-hwcaps v3/v4 variants"
root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
cid="$(docker create "$IMAGE")"
docker export "$cid" | tar -x -C "$root" --exclude='dev/*' --exclude='proc/*' --exclude='sys/*' 2>/dev/null || true
docker rm "$cid" >/dev/null
hwcaps="$(find "$root" -path '*glibc-hwcaps/x86-64-v[34]*' 2>/dev/null | sed "s|^$root||" | head -n 20)"
[ -z "$hwcaps" ] || bad "glibc-hwcaps x86-64-v3/v4 libraries in the image:
$hwcaps"
elves=0
marked=0
while IFS= read -r -d '' f; do
	[ "$(head -c 4 "$f" 2>/dev/null | od -An -tx1 | tr -d ' \n')" = "7f454c46" ] || continue
	elves=$((elves + 1))
	isa="$(readelf -n --wide "$f" 2>/dev/null | grep -i 'x86 ISA needed' || true)"
	[ -n "$isa" ] || continue
	marked=$((marked + 1))
	if grep -qiE 'x86-64-v[34]|AVX2|AVX512' <<<"$isa"; then
		bad "${f#"$root"} needs more than this CPU has: ${isa#*: }"
	fi
done < <(find "$root/opt" "$root/usr" "$root/app" "$root/ms-playwright" "$root/lib" -type f \
	\( -name '*.so' -o -name '*.so.*' -o -name '*.node' -o -perm -u+x \) -size +1k -print0 2>/dev/null)
echo "${elves} ELF files scanned, ${marked} carry an x86 ISA marker, none above x86-64-v2: $([ "$fails" -eq 0 ] && echo yes || echo NO)"
echo "::endgroup::"

# --- 2. Dynamic: run with a Sandy Bridge CPUID -----------------------------------------------------------------------------
echo "::group::2. Programs start and encoders run on a ${CPU_MODEL} CPUID (qemu user mode)"
# (x264's capability line below shows what CPUID reported: it must list AVX and not AVX2)

# run <label> <program> [args…]: the program under qemu -cpu <model>, as the image's user, with the production flags
run() {
	local label=$1
	shift
	local out
	if out="$(timeout 300 docker run --rm --shm-size 1g --cap-drop ALL --security-opt no-new-privileges \
		--entrypoint /qemu -v "$(readlink -f "$QEMU"):/qemu:ro" "$IMAGE" -cpu "$CPU_MODEL" "$@" 2>&1)"; then
		echo "ok - ${label}: $(head -n1 <<<"$out" | cut -c1-140)"
	else
		bad "${label} failed on a ${CPU_MODEL} CPUID: $(tail -n 5 <<<"$out")"
	fi
	LAST_OUT="$out"
}

LAST_OUT=""
run "node" /usr/local/bin/node -e \
	'const c=require("crypto"),z=require("zlib");c.createHash("sha256").update(Buffer.alloc(1<<20)).digest();z.gzipSync(Buffer.alloc(1<<20));console.log(process.version,"crypto+zlib ok")'
run "ffmpeg" /opt/ctd/tools/ffmpeg -hide_banner -version
run "ffprobe" /opt/ctd/tools/ffprobe -hide_banner -version
run "ffmpeg x264 encode (720p30, 2 s)" /opt/ctd/tools/ffmpeg -hide_banner -nostats -f lavfi -i testsrc2=size=1280x720:rate=30 \
	-t 2 -c:v libx264 -preset veryfast -f null -
caps="$(grep -m1 -i 'using cpu capabilities' <<<"$LAST_OUT" || true)"
echo "  x264: ${caps:-no capability line}"
if [ -z "$caps" ]; then
	bad "x264 printed no capability line"
elif grep -q 'AVX2' <<<"$caps"; then
	bad "x264 uses AVX2 on a ${CPU_MODEL} CPUID: ${caps}"
fi
run "mediamtx" /opt/ctd/tools/mediamtx --version
run "cloudflared" /opt/ctd/tools/cloudflared --version
run "CTD OBS" /opt/ctd-obs/bin/obs --version
for xvfb in /opt/ctd-obs/bin/Xvfb /opt/ctd-obs/libexec/Xvfb /opt/ctd-obs/lib/Xvfb; do
	if docker run --rm --entrypoint /bin/sh "$IMAGE" -c "test -x $xvfb" 2>/dev/null; then
		run "Xvfb (CTD OBS's; -help loads it and its libraries)" "$xvfb" -help
		break
	fi
done
shell="$(docker run --rm --entrypoint /bin/sh "$IMAGE" -c 'ls /ms-playwright/chromium_headless_shell-*/chrome-*/chrome-headless-shell 2>/dev/null | head -n1' || true)"
[ -z "$shell" ] || run "Chromium (Playwright headless shell)" "$shell" --version
echo "::endgroup::"

if [ "$fails" -ne 0 ]; then
	echo "no-avx2: ${fails} problem(s)"
	exit 1
fi
echo "no-avx2: OK (see the header for what this proves and what it doesn't)"
