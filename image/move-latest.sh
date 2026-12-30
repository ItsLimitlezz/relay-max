#!/usr/bin/env bash
# Puts :latest on the published image of a commit (.github/workflows/latest.yml).
#   image/move-latest.sh IMAGE COMMIT        run in a full checkout, signed in to the registry
# It waits for :sha-<short> (its build may still be running), and leaves :latest alone when that is already on the same
# commit or a newer one. WAIT_TRIES and WAIT_SECONDS: how often and how long it waits (default: an hour).
set -euo pipefail

image=$1
sha=$2
from="$image:sha-$(git rev-parse --short=7 "$sha")"

tries=${WAIT_TRIES:-60}
until docker buildx imagetools inspect "$from" >/dev/null 2>&1; do
  tries=$((tries - 1))
  if [ "$tries" -le 0 ]; then
    echo "$from is not published: :latest stays where it is" >&2
    exit 1
  fi
  sleep "${WAIT_SECONDS:-60}"
done

# The commit :latest was built from (the image carries it as CTD_BUILD_COMMIT). No :latest yet: nothing to compare.
if docker buildx imagetools inspect "$image:latest" >/dev/null 2>&1; then
  now=$(docker buildx imagetools inspect "$image:latest" --format '{{json .Image}}' |
    jq -r '[.. | .Env? // empty | .[] | select(startswith("CTD_BUILD_COMMIT="))][0] // "" | sub("^CTD_BUILD_COMMIT="; "")')
  if [ -n "$now" ] && git merge-base --is-ancestor "$sha" "$now" 2>/dev/null; then
    echo ":latest is already on $now, the same as $sha or newer: nothing to do"
    exit 0
  fi
fi

docker buildx imagetools create --tag "$image:latest" "$from"
echo "$image:latest is now $from"
