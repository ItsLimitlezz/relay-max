# syntax=docker/dockerfile:1
#
# Relay Pro Max: CTD Relay + CTD Overlay (Relay Pro) and headless CTD OBS in one image (docs/PLAN.md).
#
# Stages 1-5 follow relay-pro/Dockerfile stage for stage (paths prefixed with relay-pro/): Relay's web UI + API,
# MediaMTX, FFmpeg, srtla_rec, cloudflared, Playwright Chromium, and Overlay run as Relay's supervised child.
# Stages 6-7 build CTD OBS (ctd-obs/, the OBS 33 fork with the CTD plugin and the vertical canvas) for Linux,
# headless-friendly, with the browser source (CEF), installed at /opt/ctd-obs. Its launcher,
# /opt/ctd-obs/bin/ctd-obs-server (image/ctd-obs-server), starts it under Xvfb with Mesa llvmpipe (OpenGL on the
# CPU) from the CTD_OBS_* environment; Relay Pro supervises it as a third child when RELAY_PRO_OBS=1.
#
# The runtime is Ubuntu 26.04, not Debian bookworm like relay-pro/Dockerfile: OBS 33 needs FFmpeg 8
# (ctd-obs/libobs/CMakeLists.txt), which Ubuntu ships from 26.04 on and Debian doesn't. Node is copied in from the
# same official image relay-pro/Dockerfile pins (NODE_IMAGE), so Relay runs on the very same Node build.
#
# Build from this repository's root with both submodules checked out:
#
#   git submodule update --init --recursive
#   DOCKER_BUILDKIT=1 docker build -t relay-pro-max .
#
# OBS is a big build (~30-60 min cold on 4 cores). It is cached three ways: the CTD OBS stage only reads ctd-obs/
# (a Relay change never rebuilds it), BuildKit layer caching (type=gha in CI), and a ccache cache mount
# (id=ctd-obs-ccache) that CI carries between runs, so a CTD OBS bump recompiles only what changed.
#
# Node >= 24.7 is required (node:sqlite, crypto.argon2). Bump the tag below for Node security releases:
# https://hub.docker.com/_/node/tags?name=24-bookworm-slim
ARG NODE_IMAGE=node:24.21.0-bookworm-slim
# The SRTLA receiver's pinned commit (BELABOX/srtla): built in the srtla stage, recorded in tools/versions.json.
ARG SRTLA_COMMIT=37862da3d0c13b46956efd3f88877053293d97d6
# CTD OBS's build and runtime base (see above).
ARG UBUNTU_IMAGE=ubuntu:26.04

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
# 6a. cef: the Chromium Embedded Framework build OBS pins (ctd-obs/CMakePresets.json, "cef"), checksum-verified.
#     The browser source links against it; a CTD OBS bump that moves the pin moves this download with it.
#     libcef.so ships with its symbols (1.9 GB): stripped to ~0.2 GB here, which keeps every later stage, the layer
#     cache, the runner's disk and the image small. Its dynamic symbols (what obs-browser links against) stay.
# ---------------------------------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM ${UBUNTU_IMAGE} AS cef
ARG TARGETARCH
ARG DEBIAN_FRONTEND=noninteractive
RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      arm64) binutils=binutils-aarch64-linux-gnu ;; \
      *) binutils=binutils-x86-64-linux-gnu ;; \
    esac; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl jq xz-utils "$binutils"; \
    rm -rf /var/lib/apt/lists/*
COPY ctd-obs/CMakePresets.json /tmp/CMakePresets.json
RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64) target=ubuntu-x86_64 ;; \
      arm64) target=ubuntu-aarch64 ;; \
      *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    spec='.configurePresets[] | select(.name=="dependencies") | .vendor["obsproject.com/obs-studio"].dependencies.cef'; \
    version=$(jq -r "$spec.version" /tmp/CMakePresets.json); \
    base=$(jq -r "$spec.baseUrl" /tmp/CMakePresets.json); \
    hash=$(jq -r --arg t "$target" "$spec.hashes[\$t]" /tmp/CMakePresets.json); \
    revision=$(jq -r --arg t "$target" "$spec.revision[\$t] // empty" /tmp/CMakePresets.json); \
    url="${base}/cef_binary_${version}_linux_${target#ubuntu-}${revision:+_v${revision}}.tar.xz"; \
    echo "CEF ${version} for ${target}: ${url}"; \
    curl -fsSL --retry 5 -o /tmp/cef.tar.xz "$url"; \
    echo "${hash}  /tmp/cef.tar.xz" | sha256sum -c -; \
    mkdir -p /cef; \
    XZ_OPT=-T0 tar --strip-components 1 -xJf /tmp/cef.tar.xz -C /cef; \
    rm /tmp/cef.tar.xz; \
    case "${TARGETARCH:-amd64}" in arm64) strip=aarch64-linux-gnu-strip ;; *) strip=x86_64-linux-gnu-strip ;; esac; \
    "$strip" --strip-unneeded /cef/Release/libcef.so; \
    du -sh /cef/Release/libcef.so

# ---------------------------------------------------------------------------------------------------
# 6b. ctd-obs: CTD OBS for Linux (amd64 first), headless-friendly: no Wayland, PipeWire, VLC, scripting, AJA, WebRTC.
#     Relocatable, installed under /opt/ctd-obs. Follows ctd-obs's own server image (server/Dockerfile on F7).
#     Release, not RelWithDebInfo: the install strips the binaries anyway, and debug info only fills the runner's disk.
# ---------------------------------------------------------------------------------------------------
FROM ${UBUNTU_IMAGE} AS ctd-obs
ARG DEBIAN_FRONTEND=noninteractive
# OBS's Linux build dependencies (ctd-obs/.github/scripts/utils.zsh/setup_ubuntu) without Wayland, PipeWire, VLC and
# scripting; the -dev packages of what CEF links against, so the browser source's helper links.
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential cmake ninja-build pkg-config git ccache file ca-certificates \
      libglib2.0-dev extra-cmake-modules libcurl4-openssl-dev \
      libavcodec-dev libavdevice-dev libavfilter-dev libavformat-dev libavutil-dev libswresample-dev libswscale-dev \
      libjansson-dev libx11-xcb-dev libgles2-mesa-dev libgl1-mesa-dev libglvnd-dev libegl-dev \
      libpulse-dev libx264-dev libmbedtls-dev uthash-dev libsimde-dev \
      libx11-dev libxcb-randr0-dev libxcb-shm0-dev libxcb-xinerama0-dev libxcb-composite0-dev libxinerama-dev \
      libxcb1-dev libxcb-xfixes0-dev libxss-dev libxkbcommon-dev libxcomposite-dev libxdamage-dev \
      libasound2-dev libfdk-aac-dev libfontconfig-dev libfreetype6-dev libjack-jackd2-dev libsndio-dev \
      libspeexdsp-dev libudev-dev libv4l-dev libva-dev libpci-dev libdrm-dev \
      nlohmann-json3-dev libwebsocketpp-dev libasio-dev libqrcodegencpp-dev \
      libffmpeg-nvenc-dev librist-dev libsrt-openssl-dev \
      qt6-base-dev libqt6svg6-dev qt6-base-private-dev libvpl-dev libssl-dev \
      libatk1.0-dev libatk-bridge2.0-dev libnss3-dev libcups2-dev libxrandr-dev libgbm-dev libpango1.0-dev \
      libdbus-1-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /src
# Only what the build reads, so docs or server/ changes in ctd-obs don't rebuild CTD OBS.
COPY ctd-obs/CMakeLists.txt ctd-obs/CMakePresets.json ctd-obs/CTD-VERSION ctd-obs/AUTHORS ctd-obs/COPYING ./
COPY ctd-obs/cmake/ cmake/
COPY ctd-obs/deps/ deps/
COPY ctd-obs/libobs/ libobs/
COPY ctd-obs/libobs-opengl/ libobs-opengl/
COPY ctd-obs/shared/ shared/
COPY ctd-obs/test/ test/
COPY ctd-obs/plugins/ plugins/
COPY ctd-obs/frontend/ frontend/
COPY --from=cef /cef /cef

# ON: the browser source (CEF), as the build contract asks. OFF builds without it (smaller, faster).
ARG CTD_OBS_BROWSER=ON
# OBS's version normally comes from `git describe`; the build context has no .git, so CI passes the commit.
ARG OBS_BASE_VERSION=33.0.1
ARG CTD_OBS_COMMIT=
ENV CCACHE_DIR=/ccache \
    CCACHE_MAXSIZE=5G \
    CCACHE_COMPRESS=1 \
    CCACHE_BASEDIR=/src \
    CCACHE_SLOPPINESS=time_macros,include_file_mtime,include_file_ctime
RUN --mount=type=cache,id=ctd-obs-ccache,target=/ccache \
    set -eu; \
    for sub in obs-websocket ctd-live-source ctd-vertical-canvas obs-browser; do \
      test -f "plugins/$sub/CMakeLists.txt" \
        || { echo "Submodule ctd-obs/plugins/$sub missing: run 'git submodule update --init --recursive' first" >&2; exit 1; }; \
    done; \
    ccache --zero-stats >/dev/null; \
    cmake --preset ubuntu -B /build \
      -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_INSTALL_PREFIX=/opt/ctd-obs \
      -DENABLE_RELOCATABLE=ON \
      -DOBS_VERSION_OVERRIDE="${OBS_BASE_VERSION}${CTD_OBS_COMMIT:+-g${CTD_OBS_COMMIT}}" \
      -DENABLE_BROWSER="${CTD_OBS_BROWSER}" \
      -DCEF_ROOT_DIR=/cef \
      -DENABLE_WAYLAND=OFF \
      -DENABLE_PIPEWIRE=OFF \
      -DENABLE_VLC=OFF \
      -DENABLE_SCRIPTING=OFF \
      -DENABLE_AJA=OFF \
      -DENABLE_WEBRTC=OFF \
      -DENABLE_CCACHE=ON; \
    cmake --build /build; \
    DESTDIR=/out cmake --install /build --strip; \
    ccache --show-stats | head -n 12; \
    rm -rf /build; \
    install -D -m 0644 COPYING /out/opt/ctd-obs/share/doc/ctd-obs/COPYING; \
    printf 'CTD OBS (OBS Studio %s fork) from https://github.com/ItsLimitlezz/ctd-obs at commit %s, GPL-2.0-or-later (see COPYING).\nThe browser source bundles the Chromium Embedded Framework (BSD-3-Clause, see the CEF distribution).\n' \
      "$OBS_BASE_VERSION" "${CTD_OBS_COMMIT:-unknown}" > /out/opt/ctd-obs/share/doc/ctd-obs/SOURCE

# The Ubuntu packages that hold the shared libraries the installed CTD OBS (and CEF) links against, so the runtime
# installs exactly those and no -dev packages. Libraries inside /opt/ctd-obs are its own and skipped.
COPY image/runtime-packages.sh /usr/local/bin/runtime-packages
RUN sh /usr/local/bin/runtime-packages /out/opt/ctd-obs > /out/runtime-packages.txt \
 && echo "CTD OBS runtime packages:" && cat /out/runtime-packages.txt \
 && LD_LIBRARY_PATH=/out/opt/ctd-obs/lib/x86_64-linux-gnu:/out/opt/ctd-obs/lib/aarch64-linux-gnu \
      /out/opt/ctd-obs/bin/obs --version

# ---------------------------------------------------------------------------------------------------
# 7. runtime
# ---------------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS node
FROM ${UBUNTU_IMAGE} AS runtime
ARG DEBIAN_FRONTEND=noninteractive

LABEL org.opencontainers.image.title="Relay Pro Max" \
      org.opencontainers.image.description="CTD Relay, CTD Overlay and headless CTD OBS as one server: multistreaming, chat, overlays, shows and server-side production." \
      org.opencontainers.image.licenses="AGPL-3.0-only AND GPL-2.0-or-later"

# OVERLAY_DIR: where Relay finds Overlay to run it. Overlay's own data and key live under DATA_DIR
# (DATA_DIR/overlay and DATA_DIR/overlay-config), made by Relay; its SKP_* settings come from Relay
# (an SKP_* set on the container is passed on: SKP_HOSTS, SKP_PUBLIC_URL …).
# CTD_OBS_BIN: the launcher Relay Pro's CTD OBS supervisor starts (off unless RELAY_PRO_OBS=1); it reads the
# CTD_OBS_* environment of the build contract (docs/PLAN.md) and keeps CTD OBS's data in CTD_OBS_DATA_DIR.
ENV NODE_ENV=production \
    DATA_DIR=/data \
    WEB_DIR=/app/dist/web \
    MEDIAMTX_BIN=/opt/ctd/tools/mediamtx \
    FFMPEG_BIN=/opt/ctd/tools/ffmpeg \
    SRTLA_BIN=/opt/ctd/tools/srtla_rec \
    CLOUDFLARED_BIN=/opt/ctd/tools/cloudflared \
    OVERLAY_DIR=/app/overlay \
    CTD_OBS_BIN=/opt/ctd-obs/bin/ctd-obs-server \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    CTD_IN_CONTAINER=1 \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    LANG=C.UTF-8

# Node, from the official image relay-pro/Dockerfile runs on (same version, same build).
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && node --version

# tini: PID 1 that forwards signals and reaps FFmpeg/MediaMTX/srtla_rec/cloudflared/Chromium/Overlay/CTD OBS children.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini ca-certificates fonts-liberation fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/*

# 568:568 is TrueNAS's "apps" user/group (both halves already run as it). Ubuntu's default user (uid 1000) goes.
RUN (userdel --remove ubuntu 2>/dev/null || true) \
 && groupadd --system --gid 568 ctd \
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

# CTD OBS's runtime: what it links against (listed by the ctd-obs stage), plus Xvfb (a screen in memory), Mesa
# (llvmpipe: OpenGL on the CPU, or a GPU when one is passed in), Qt's X11 platform and image plugins, fonts, xauth, procps.
COPY --from=ctd-obs /out/runtime-packages.txt /tmp/runtime-packages.txt
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      $(cat /tmp/runtime-packages.txt) \
      xvfb xauth libgl1 libegl1 libgl1-mesa-dri libglx-mesa0 libegl-mesa0 mesa-va-drivers \
      qt6-qpa-plugins libqt6svg6 qt6-image-formats-plugins \
      fonts-dejavu-core fonts-noto-core procps \
 && rm -rf /var/lib/apt/lists/* /tmp/runtime-packages.txt
COPY --from=ctd-obs /out/opt/ctd-obs /opt/ctd-obs
COPY --chmod=755 image/ctd-obs-server /opt/ctd-obs/bin/ctd-obs-server
COPY image/ctd-obs-healthz.mjs /opt/ctd-obs/share/ctd-obs-server/healthz.mjs
RUN /opt/ctd-obs/bin/obs --version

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

# Licences (docs/LICENSES.md, L3): each component's licence text and where its source is, and CTD OBS's own notice.
COPY LICENSES/ /usr/share/doc/ctd-live-server-pro/LICENSES/
COPY docs/LICENSES.md /usr/share/doc/ctd-live-server-pro/LICENSES.md
COPY --from=ctd-obs /out/opt/ctd-obs/share/doc/ctd-obs/ /usr/share/doc/ctd-obs/

ARG CTD_BUILD_COMMIT=""
ARG CTD_BUILD_DATE=""
ENV CTD_BUILD_COMMIT=${CTD_BUILD_COMMIT} \
    CTD_BUILD_DATE=${CTD_BUILD_DATE}

USER 568:568

# 8443 web UI (HTTPS unless TLS_MODE=off; the Studio at /studio/, CTD OBS Web at /obs/) · 8080 Let's Encrypt HTTP-01
# + redirect · 1935 RTMP (LAN only) · 8890/udp SRT · 5000/udp SRTLA
# · 4848 CTD Overlay's own port: OBS opens overlays there (http://<server>:4848/o/…); overlay URLs are
#   permanent, so it stays published (OVERLAY_PORT).
# Not exposed: 8090 (TUNNEL_PORT, cloudflared only), and CTD OBS's 4860 (web) and 4455 (obs-websocket), which are
# loopback only and reached through Relay Pro. No new forwarded ports.
EXPOSE 8443 8080 1935 8890/udp 5000/udp 4848
VOLUME ["/data"]

# Relay's health only: Overlay and CTD OBS are children Relay restarts, never a reason to restart the container.
HEALTHCHECK --interval=30s --timeout=10s --start-period=90s --retries=3 \
  CMD ["node", "/app/scripts/healthcheck.mjs"]

# Plain SIGTERM goes to Node only, which ends lives and stops FFmpeg/MediaMTX/Chromium/Overlay/CTD OBS itself.
ENTRYPOINT ["/usr/bin/tini", "-s", "--"]
CMD ["node", "dist/server/src/index.js"]
