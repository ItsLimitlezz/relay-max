#!/usr/bin/env bash
# Puts :beta on the published image of a commit (.github/workflows/beta.yml, by hand).
#   image/move-beta.sh IMAGE COMMIT          run in a full checkout, signed in to the registry, with gh (GH_TOKEN)
# Unlike :latest it never moves by itself, and it may go back to an older build. It takes only a commit of main whose
# image is published and whose end-to-end test (with the sealed simulation) passed.
set -euo pipefail

image=$1
sha=$(git rev-parse --verify --quiet "$2^{commit}") || { echo "$2 is not a commit of this repository" >&2; exit 1; }
from="$image:sha-$(git rev-parse --short=7 "$sha")"

git merge-base --is-ancestor "$sha" origin/main || { echo "$sha is not on main" >&2; exit 1; }
docker buildx imagetools inspect "$from" >/dev/null 2>&1 || { echo "$from is not published" >&2; exit 1; }
passed=$(gh run list --workflow e2e.yml --commit "$sha" --event push --status success --json databaseId --jq length)
[ "$passed" -gt 0 ] || { echo "the end-to-end test has not passed on $sha" >&2; exit 1; }

# The commit :beta was built from until now: the one to go back to.
before=none
if docker buildx imagetools inspect "$image:beta" >/dev/null 2>&1; then
  before=$(docker buildx imagetools inspect "$image:beta" --format '{{json .Image}}' |
    jq -r '[.. | .Env? // empty | .[] | select(startswith("CTD_BUILD_COMMIT="))][0] // "unknown" | sub("^CTD_BUILD_COMMIT="; "")')
fi

docker buildx imagetools create --tag "$image:beta" "$from"
echo "$image:beta is now $from (before: ${before:0:7})"
