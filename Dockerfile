# syntax=docker/dockerfile:1
#
# Relay Max: CTD Relay + CTD Overlay (Relay Pro) and headless CTD OBS in one image (docs/PLAN.md).
#
# This follows relay-pro/Dockerfile (Relay-Pro `max`) stage for stage, paths prefixed with relay-pro/: Relay's web UI
# + API, MediaMTX, FFmpeg, srtla_rec, cloudflared, Playwright Chromium, and Overlay as Relay's supervised child, on
# Relay Pro's own runtime base (node bookworm-slim). Where relay-pro picks a CTD OBS variant (none or the stand-in),
# this image takes the real one: ctd-obs's own stage (ctd-obs/server/Dockerfile, target ctd-obs; Lucia's build),
# a self-contained /opt/ctd-obs, passed in as the named build context "ctd-obs". CTD OBS is built in one place only.
#
# Build from this repository's root with both submodules checked out, with Buildx bake (docker-bake.hcl wires the
# ctd-obs stage in):
#
#   git submodule update --init --recursive
#   docker buildx bake --load                      # -> relay-max:local
#
# Without bake: build the stage first, then pass it in:
#   docker build --target ctd-obs -f ctd-obs/server/Dockerfile -t ctd-obs-stage ctd-obs
#   docker buildx build --build-context ctd-obs=docker-image://ctd-obs-stage -t relay-max .
#
# amd64 first. It must run on CPUs without AVX2 (x86-64-v2 with AVX, e.g. Sandy Bridge Xeons): CI starts every
# binary on an emulated Sandy Bridge (image/test/no-avx2.sh), and the entrypoint logs the CPU's features.
#
# Node >= 24.7 is required (node:sqlite, crypto.argon2). Bump the tag below for Node security releases:
# https://hub.docker.com/_/node/tags?name=24-bookworm-slim
ARG NODE_IMAGE=node:24.21.0-bookworm-slim
# The SRTLA receiver's pinned commit (BELABOX/srtla): built in the srtla stage, recorded in tools/versions.json.
ARG SRTLA_COMMIT=37862da3d0c13b46956efd3f88877053293d97d6

# ---------------------------------------------------------------------------------------------------
# 1. deps: Relay's dependencies (dev included) for the build, on the build machine's architecture.
# ---------------------------------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY relay-pro/relay/package.json relay-pro/relay/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund

# ---------------------------------------------------------------------------------------------------
# 2. build: Relay's server -> dist/server, web UI -> dist/web
# ---------------------------------------------------------------------------------------------------
FROM deps AS build
COPY relay-pro/relay/tsconfig.json relay-pro/relay/vite.config.ts ./
COPY relay-pro/relay/shared ./shared
COPY relay-pro/relay/server ./server
COPY relay-pro/relay/web ./web
RUN npm run build

# ---------------------------------------------------------------------------------------------------
# 3. prod-deps: Relay's runtime dependencies, installed on the TARGET architecture.
# ---------------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
COPY relay-pro/relay/package.json relay-pro/relay/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --no-audit --no-fund

# ---------------------------------------------------------------------------------------------------
# 4. tools: pinned, checksum-verified MediaMTX + FFmpeg/ffprobe static builds and cloudflared (with its
#    Apache-2.0 LICENSE) for the TARGET architecture (downloaded and extracted only, so this runs on the build machine).
# ---------------------------------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS tools
ARG TARGETARCH
ARG SRTLA_COMMIT
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates tar xz-utils \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY relay-pro/relay/scripts/setup-tools.mjs ./scripts/setup-tools.mjs
RUN set -eu; \
    arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "$arch" in \
      amd64) arch=x64 ;; \
      arm64) arch=arm64 ;; \
      *) echo "Unsupported architecture: $arch (supported: amd64, arm64)" >&2; exit 1 ;; \
    esac; \
    node scripts/setup-tools.mjs --os linux --arch "$arch" --dest /opt/ctd/tools --skip-srtla --srtla-built "$SRTLA_COMMIT"

# ---------------------------------------------------------------------------------------------------
# 5. srtla: the SRTLA receiver, built from source at a pinned commit (same pin as setup-tools.mjs).
# ---------------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS srtla
ARG SRTLA_COMMIT
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git gcc libc6-dev make \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src/srtla
RUN set -eu; \
    git init -q; \
    git fetch -q --depth 1 https://github.com/BELABOX/srtla.git "$SRTLA_COMMIT"; \
    git -c advice.detachedHead=false checkout -q FETCH_HEAD; \
    test "$(git rev-parse HEAD)" = "$SRTLA_COMMIT"; \
    make srtla_rec VERSION="$(printf %.7s "$SRTLA_COMMIT")"; \
    mkdir -p /opt/srtla; \
    install -m 0755 srtla_rec /opt/srtla/srtla_rec; \
    cp LICENSE /opt/srtla/LICENSE; \
    printf 'srtla_rec from https://github.com/BELABOX/srtla at commit %s (AGPL-3.0, see LICENSE). Unmodified.\n' "$SRTLA_COMMIT" > /opt/srtla/SOURCE

# ---------------------------------------------------------------------------------------------------
# 6. runtime
# ---------------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime

LABEL org.opencontainers.image.title="Relay Max" \
      org.opencontainers.image.description="CTD Relay, CTD Overlay and headless CTD OBS as one server: multistreaming, chat, overlays, shows and server-side production." \
      org.opencontainers.image.licenses="AGPL-3.0-only AND GPL-2.0-or-later"

# OVERLAY_DIR: where Relay finds Overlay to run it. Overlay's own data and key live under DATA_DIR
# (DATA_DIR/overlay and DATA_DIR/overlay-config), made by Relay; its SKP_* settings come from Relay
# (an SKP_* set on the container is passed on: SKP_HOSTS, SKP_PUBLIC_URL …).
ENV NODE_ENV=production \
    DATA_DIR=/data \
    WEB_DIR=/app/dist/web \
    MEDIAMTX_BIN=/opt/ctd/tools/mediamtx \
    FFMPEG_BIN=/opt/ctd/tools/ffmpeg \
    SRTLA_BIN=/opt/ctd/tools/srtla_rec \
    CLOUDFLARED_BIN=/opt/ctd/tools/cloudflared \
    OVERLAY_DIR=/app/overlay \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    CTD_IN_CONTAINER=1 \
    NPM_CONFIG_UPDATE_NOTIFIER=false

# This image is Relay Max: Relay, Overlay and the video engine (CTD OBS, under /opt/ctd-obs). Relay is one codebase
# for Relay Pro and Relay Max and asks only this (relay-pro: docs/relay-pro/OBS.md, "Relay Pro or Relay Max"). Without
# it the same Relay is Relay Pro: no engine, no /obs/, nothing of it on any page. Not for a person to change.
ENV RELAY_EDITION=max

# tini: PID 1 that forwards signals and reaps FFmpeg/MediaMTX/srtla_rec/cloudflared/Chromium/Overlay children.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini ca-certificates fonts-liberation fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/*

# 568:568 is TrueNAS's "apps" user/group (both halves already run as it).
RUN groupadd --system --gid 568 ctd \
 && useradd --system --uid 568 --gid ctd --create-home --home-dir /home/ctd --shell /usr/sbin/nologin ctd \
 && mkdir -p /data \
 && chown ctd:ctd /data

WORKDIR /app

COPY --from=prod-deps /app/node_modules ./node_modules
COPY relay-pro/relay/package.json ./

RUN npx --no playwright install --with-deps chromium \
 && chmod -R a+rX /ms-playwright \
 && rm -rf /var/lib/apt/lists/* /root/.npm /root/.cache /tmp/*

COPY --from=tools /opt/ctd/tools /opt/ctd/tools
COPY --from=tools /opt/ctd/tools/cloudflared.LICENSE /usr/share/doc/cloudflared/LICENSE
COPY --from=srtla /opt/srtla/srtla_rec /opt/ctd/tools/srtla_rec
COPY --from=srtla /opt/srtla/LICENSE /opt/srtla/SOURCE /usr/share/doc/srtla/
COPY --from=build /app/dist ./dist
COPY relay-pro/relay/scripts/healthcheck.mjs ./scripts/healthcheck.mjs
# `relay-pro import …` (moving over from regular Relay and Overlay, docs/relay-pro/MOVING-OVER.md) and `relay-pro cli …`.
COPY --chmod=755 relay-pro/relay/scripts/relay-pro /usr/local/bin/relay-pro
COPY relay-pro/relay/LICENSE ./LICENSE

# CTD Overlay, as it is (no install step: no npm packages). The template manifest's schema is read
# at runtime (templates/package.js), so it comes along.
COPY relay-pro/overlay/package.json ./overlay/package.json
COPY relay-pro/overlay/src ./overlay/src
COPY relay-pro/overlay/templates ./overlay/templates
COPY relay-pro/overlay/scripts ./overlay/scripts
COPY relay-pro/overlay/docs/standard/schemas ./overlay/docs/standard/schemas

# CTD OBS: ctd-obs's own stage (ctd-obs/server/Dockerfile, target ctd-obs), passed in as the named build context
# "ctd-obs" (docker-bake.hcl). It holds /opt/ctd-obs, self-contained down to glibc and its loader, with its launcher
# at /opt/ctd-obs/bin/ctd-obs-server (Relay's RELAY_PRO_OBS_CMD default), and /usr/share/doc/ctd-obs (its licence
# notices and source offer). Relay Max runs it always (RELAY_PRO_OBS=0 is the one way to run the container without
# it). It needs shm_size 1gb (CEF).
COPY --from=ctd-obs /out/ /

# This repository's licences page (docs/LICENSES.md) and the licence texts it points to.
COPY LICENSES/ /usr/share/doc/ctd-live-server-pro/LICENSES/
COPY docs/LICENSES.md /usr/share/doc/ctd-live-server-pro/LICENSES.md

# Logs the CPU's model and the features that matter (AVX2 or not, the x86-64 level) once at start, then runs CMD.
COPY --chmod=755 image/entrypoint.sh /usr/local/bin/relay-max-entrypoint

ARG CTD_BUILD_COMMIT=""
ARG CTD_BUILD_DATE=""
ENV CTD_BUILD_COMMIT=${CTD_BUILD_COMMIT} \
    CTD_BUILD_DATE=${CTD_BUILD_DATE}

USER 568:568

# 8443 web UI (HTTPS unless TLS_MODE=off; the Studio at /studio/, CTD OBS Web at /obs/) · 8080 Let's Encrypt
# HTTP-01 + redirect · 8890/udp SRT · 5000/udp SRTLA
# · 4848 CTD Overlay's own port: OBS opens overlays there (http://<server>:4848/o/…); overlay URLs are
#   permanent, so it stays published (OVERLAY_PORT).
# Not exposed: 1935 (RTMP: never published for Relay Max, so `docker run -P` can't publish it either);
# 8090 (TUNNEL_PORT, cloudflared only); CTD OBS's 4860 (web) and 4455 (obs-websocket), loopback only.
EXPOSE 8443 8080 8890/udp 5000/udp 4848
VOLUME ["/data"]

# Relay's health only: Overlay and CTD OBS are children Relay restarts, never a reason to restart the container.
HEALTHCHECK --interval=30s --timeout=10s --start-period=90s --retries=3 \
  CMD ["node", "/app/scripts/healthcheck.mjs"]

# Plain SIGTERM goes to Node only (the entrypoint execs it), which ends lives and stops
# FFmpeg/MediaMTX/Chromium/Overlay/CTD OBS itself.
ENTRYPOINT ["/usr/bin/tini", "-s", "--", "/usr/local/bin/relay-max-entrypoint"]
CMD ["node", "dist/server/src/index.js"]
