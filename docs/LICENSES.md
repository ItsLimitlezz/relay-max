# Licences and source

CTD Live Server Pro is **one image holding separate programs**. They run as separate processes and
talk over sockets, HTTP and pipes on loopback (Relay supervises Overlay and CTD OBS as child
processes; it runs MediaMTX, FFmpeg, srtla_rec and cloudflared the same way). None is linked into
another. Each keeps its own licence, and each one's complete source is published, as below. Being
in the same image ("mere aggregation") puts no program under another's licence.

The licence texts are in [`LICENSES/`](../LICENSES/). The image carries the same texts (the
components' own copies are listed per row below).

## Components

| Component | What it does in the image | Licence | Text | Where its source is |
| --- | --- | --- | --- | --- |
| **CTD OBS** (OBS Studio 33.0.1 fork, with the CTD plugin and the vertical canvas built in) | Headless compositor in server mode | **GPL-2.0-or-later** | [GPL-2.0](../LICENSES/GPL-2.0.txt) | [ItsLimitlezz/ctd-obs](https://github.com/ItsLimitlezz/ctd-obs) at the `ctd-obs/` submodule commit of this repo's commit that built the image; its submodules: [ctd-obs-plugin](https://github.com/ItsLimitlezz/ctd-obs-plugin) (`plugins/ctd-live-source`) and [ctd-vertical-canvas](https://github.com/ItsLimitlezz/ctd-vertical-canvas) (`plugins/ctd-vertical-canvas`, based on Aitum Vertical, GPL-2.0), obs-browser and obs-websocket (upstream OBS projects, GPL-2.0-or-later). Changes from OBS Studio: `ctd-obs/CTD-CHANGES.md` |
| **Relay** (CTD Relay) | Web UI, API, restreaming, the supervisor | **AGPL-3.0** | [AGPL-3.0](../LICENSES/AGPL-3.0.txt) | [ItsLimitlezz/relay-pro](https://github.com/ItsLimitlezz/relay-pro) (`relay/`) at the `relay-pro/` submodule commit |
| **Overlay** (CTD Overlay) | Overlays and shows (`/studio/`) | **AGPL-3.0** | [AGPL-3.0](../LICENSES/AGPL-3.0.txt) | [ItsLimitlezz/relay-pro](https://github.com/ItsLimitlezz/relay-pro) (`overlay/`) at the `relay-pro/` submodule commit |
| **MediaMTX** v1.21.2 | SRT/RTMP media server (feeds in, OBS outputs back) | **MIT** | [MIT](../LICENSES/MIT.txt) | [bluenviron/mediamtx v1.21.2](https://github.com/bluenviron/mediamtx/tree/v1.21.2); unmodified release binary, pinned and checksum-checked in `relay-pro/relay/scripts/setup-tools.mjs` |
| **FFmpeg** n8.1.3 (static, BtbN `gpl` build) | Restream pushes, transcoding, thumbnails | **GPL-3.0-or-later, as built** (FFmpeg is LGPL-2.1-or-later; this build enables GPL and version-3 parts, so the binary as a whole is GPL-3.0-or-later; `ffmpeg -L` in the image prints the build's licence) | [GPL-3.0](../LICENSES/GPL-3.0.txt) | FFmpeg [n8.1.3-9-g29e619e767](https://github.com/FFmpeg/FFmpeg) and the build scripts with every library's source revision: [BtbN/FFmpeg-Builds, autobuild-2026-09-30-13-08](https://github.com/BtbN/FFmpeg-Builds/releases/tag/autobuild-2026-09-30-13-08); unmodified, pinned in `setup-tools.mjs`. Also covered by the written offer below |
| **srtla** (`srtla_rec`, commit 37862da) | SRTLA receiver (bonded cellular SRT) | **AGPL-3.0** | [AGPL-3.0](../LICENSES/AGPL-3.0.txt); in the image `/usr/share/doc/srtla/LICENSE` | [BELABOX/srtla @ 37862da3d0c13b46956efd3f88877053293d97d6](https://github.com/BELABOX/srtla/tree/37862da3d0c13b46956efd3f88877053293d97d6); built from it unmodified (`/usr/share/doc/srtla/SOURCE`) |
| **cloudflared** 2026.11.2 | Optional Cloudflare tunnel (off unless a token is set) | **Apache-2.0** | [Apache-2.0](../LICENSES/Apache-2.0.txt); in the image `/usr/share/doc/cloudflared/LICENSE` | [cloudflare/cloudflared 2026.11.2](https://github.com/cloudflare/cloudflared/tree/2026.11.2); unmodified release binary |
| **Mesa** (llvmpipe, from Debian) | Software OpenGL for headless CTD OBS | **MIT** (main licence; some parts under other permissive licences, listed in its copyright file) | [MIT](../LICENSES/MIT.txt); in the image `/usr/share/doc/libgl1-mesa-dri/copyright` | Debian's `mesa` source package for the image's Debian release (`apt-get source mesa`, or [sources.debian.org/src/mesa](https://sources.debian.org/src/mesa/)); upstream [gitlab.freedesktop.org/mesa/mesa](https://gitlab.freedesktop.org/mesa/mesa). llvmpipe uses LLVM (Apache-2.0 WITH LLVM-exception), also from Debian |

### Also in the image

Not part of the list above but shipped all the same, each under its own licence with its notice in
the image:

- **Node.js** (MIT) and Relay's and Overlay's npm dependencies (their licences in `node_modules/*/`).
- **Chromium** from Playwright (BSD-3-Clause and others; Relay's browser-driven platforms) and OBS's
  browser source (CEF, BSD-3-Clause), if the CTD OBS stage includes it.
- **Qt** (LGPL-3.0), if the headless CTD OBS build links it, dynamically.
- **Debian** base packages (each under `/usr/share/doc/<package>/copyright`; sources at
  [sources.debian.org](https://sources.debian.org/)), including Xvfb if the CTD OBS stage uses it
  (MIT/X11).

## Source offer

**Where:** the complete corresponding source of every GPL and AGPL program in an image is published
at the links above, at the commits that image was built from. The image's own commit is in its tag
(`max-sha-<short>`) and label (`CTD_BUILD_COMMIT`); this repo at that commit pins `ctd-obs/` and
`relay-pro/` to the exact submodule commits, and its Dockerfile pins the tool versions. Build it
from source with:

```sh
git clone --recurse-submodules https://github.com/ItsLimitlezz/ctd-live-server-pro
cd ctd-live-server-pro && git checkout <the image's commit> && git submodule update --init --recursive
docker build -t ctd-live-server-pro .
```

**AGPL network use (Relay, Overlay, srtla):** anyone using the server over the network is entitled
to its source. It is the relay-pro repository at the image's `relay-pro/` commit (and srtla at the
commit above), linked from the web UI's About/footer, which names the build's commit.

**Written offer (GPL: CTD OBS, FFmpeg as built; and the other components above):** for at least
three years after we last distribute a given image, CTD will give anyone who has it,
on request, the complete corresponding source code for the GPL- and AGPL-licensed programs in it,
on a medium customarily used for software interchange, for no more than the cost of doing so. To
ask, open an issue in the repository the image came from (ItsLimitlezz/ctd-live-server-pro) naming
the image tag. The links above remain the first place to get it, at no cost.

**Our own changes** are published with the source: CTD OBS's in `ctd-obs/CTD-CHANGES.md`; Relay's
and Overlay's are the relay-pro repository itself. MediaMTX, FFmpeg, srtla, cloudflared and Mesa are
used unmodified.

## For maintainers

- The image's Dockerfile (L1) copies `LICENSES/` and this page into
  `/usr/share/doc/ctd-live-server-pro/`, and the CTD OBS stage copies CTD OBS's `COPYING` and
  `CTD-CHANGES.md` next to it.
- When a pinned version changes (`setup-tools.mjs`, the srtla commit, the Debian release, OBS's base),
  update its row here in the same pull request.
- The licence texts in `LICENSES/` are verbatim: GPL-2.0 from `ctd-obs/COPYING`, AGPL-3.0 from
  `relay-pro/LICENSE`, GPL-3.0 and Apache-2.0 from the FSF and Apache texts. MIT carries the
  shared terms; each component's own copyright notice is authoritative.
- Not legal advice: Lucia confirms the notices and this offer before the release (build contract).
