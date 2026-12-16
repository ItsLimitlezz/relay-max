#!/bin/sh
# Relay Pro Max image (the root Dockerfile), ctd-obs stage: lists the Ubuntu packages that hold the shared libraries
# the installed CTD OBS (and the CEF it bundles) links against, so the runtime stage installs exactly those (and no
# -dev packages). Libraries under the install root are CTD OBS's own and are skipped. After ctd-obs's
# server/runtime-packages.sh (F7).
#   runtime-packages.sh <install root> > packages.txt
set -eu
root=$1
arch_dirs="$root/lib/x86_64-linux-gnu:$root/lib/aarch64-linux-gnu"
find "$root" -type f \( -name '*.so' -o -name '*.so.*' -o -perm -u+x \) -print0 |
	xargs -0 -r env LD_LIBRARY_PATH="$arch_dirs" ldd 2>/dev/null |
	awk -v root="$root" '$2 == "=>" && $3 ~ /^\// && index($3, root) != 1 { print $3 }' |
	sort -u |
	while read -r lib; do
		real=$(realpath "$lib")
		# usr-merged paths: dpkg may know the file under /lib or /usr/lib
		for path in "$real" "$lib" "${real#/usr}" "/usr${lib}"; do
			if pkg=$(dpkg -S "$path" 2>/dev/null); then
				echo "$pkg" | head -n1 | cut -d: -f1
				break
			fi
		done
	done |
	sort -u
