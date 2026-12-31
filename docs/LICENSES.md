# Licences and source

> **This is the team's reading, not legal advice.** Lucia, who owns CTD OBS, and Lester confirm the
> notices and the source offer before a release. What is still missing is
> [at the end](#still-missing). Checked against the image `sha-6bd02f5` on 31 December 2026.

Relay Max is one image that holds several programs. They run as separate processes and
talk over sockets, HTTP and pipes on loopback (inside the server). Relay supervises Overlay and CTD
OBS as child processes. It runs MediaMTX, FFmpeg, srtla_rec and cloudflared the same way.

**Our reading:** none of these programs is linked into another, so the image is an aggregate of
separate works. Each program keeps its own licence, and being in the same image puts no program
under another's licence. (GPL-2.0 calls this "mere aggregation". GPL-3.0 and AGPL-3.0 call it an
"aggregate".) We publish the complete source of each one all the same, as set out below.

The licence texts are in [`LICENSES/`](../LICENSES/).

**This repository's own files** (the Dockerfile, the scripts, the tests, the install files, the docs) are
under **AGPL-3.0-only**, like Relay: [`LICENSE`](../LICENSE). That says nothing about the programs below.
Each keeps its own.

## Components

| Component | What it does in the image | Licence | Text | Where its source is |
| --- | --- | --- | --- | --- |
| **CTD OBS** (OBS Studio 33.0.1 fork, with the CTD plugin built in) | Compositor inside the server, in server mode | **GPL-2.0-or-later** | [GPL-2.0](../LICENSES/GPL-2.0.txt) | [ItsLimitlezz/ctd-obs](https://github.com/ItsLimitlezz/ctd-obs), at the `ctd-obs/` submodule commit of this repository's commit that built the image. The CTD plugin's source is in it (`plugins/ctd-live-source/`). Its own submodules include obs-browser and obs-websocket (upstream OBS projects, GPL-2.0-or-later). Changes from OBS Studio: `ctd-obs/CTD-CHANGES.md` |
| **The vertical canvas** (built into CTD OBS) | The vertical canvas of CTD OBS | **GPL-2.0**, treated as GPL-2.0-only (see below) | [GPL-2.0](../LICENSES/GPL-2.0.txt) | The same repository and commit as CTD OBS, in `plugins/ctd-vertical-canvas/`: a fork of Aitum Vertical |
| **Relay** (CTD Relay) | Web UI, API, restreaming, the supervisor | **AGPL-3.0-only** | [AGPL-3.0](../LICENSES/AGPL-3.0.txt) | [ItsLimitlezz/relay-pro](https://github.com/ItsLimitlezz/relay-pro) (`relay/`), at the `relay-pro/` submodule commit |
| **Overlay** (CTD Overlay) | Overlays and shows (`/studio/`) | **AGPL-3.0-only** | [AGPL-3.0](../LICENSES/AGPL-3.0.txt) | [ItsLimitlezz/relay-pro](https://github.com/ItsLimitlezz/relay-pro) (`overlay/`), at the `relay-pro/` submodule commit |
| **MediaMTX** v1.23.0 | SRT and RTMP media server (feeds in, CTD OBS's outputs back) | **MIT** | [MIT](../LICENSES/MIT.txt) | [bluenviron/mediamtx v1.23.0](https://github.com/bluenviron/mediamtx/tree/v1.23.0). Unmodified release binary, pinned and checksum-checked in `relay-pro/relay/scripts/setup-tools.mjs` |
| **FFmpeg** n8.1.3 (static, BtbN `gpl` build) | Restream pushes, transcoding, thumbnails | **GPL-3.0-or-later, as built.** Our reading: FFmpeg itself is LGPL-2.1-or-later, this build turns on GPL parts and version-3 parts, and so the binary as a whole is under GPL-3.0-or-later. `ffmpeg -L` in the image prints the build's own statement | [GPL-3.0](../LICENSES/GPL-3.0.txt) | FFmpeg [n8.1.3-27-g8dca1586f4](https://github.com/FFmpeg/FFmpeg), and the build scripts with every library's source revision: [BtbN/FFmpeg-Builds, autobuild-2026-10-31-12-59](https://github.com/BtbN/FFmpeg-Builds/releases/tag/autobuild-2026-10-31-12-59). Unmodified, pinned in `setup-tools.mjs`. Also covered by the written offer below |
| **srtla** (`srtla_rec`, commit 37862da) | SRTLA receiver (bonded cellular SRT) | **AGPL-3.0** | [AGPL-3.0](../LICENSES/AGPL-3.0.txt). In the image: `/usr/share/doc/srtla/LICENSE` | [BELABOX/srtla @ 37862da3d0c13b46956efd3f88877053293d97d6](https://github.com/BELABOX/srtla/tree/37862da3d0c13b46956efd3f88877053293d97d6). Built from it unmodified (`/usr/share/doc/srtla/SOURCE`) |
| **cloudflared** 2026.12.2 | Optional Cloudflare tunnel (off unless a token is set) | **Apache-2.0** | [Apache-2.0](../LICENSES/Apache-2.0.txt). In the image: `/usr/share/doc/cloudflared/LICENSE` | [cloudflare/cloudflared 2026.12.2](https://github.com/cloudflare/cloudflared/tree/2026.12.2). Unmodified release binary |
| **Mesa** (llvmpipe, from Debian), if the CTD OBS stage uses it | Software OpenGL for CTD OBS without a screen | **MIT** (main licence. Some parts are under other permissive licences, listed in its copyright file) | [MIT](../LICENSES/MIT.txt). In the image: `/usr/share/doc/libgl1-mesa-dri/copyright` | Debian's `mesa` source package for the image's Debian release (`apt-get source mesa`, or [sources.debian.org/src/mesa](https://sources.debian.org/src/mesa/)). Upstream: [gitlab.freedesktop.org/mesa/mesa](https://gitlab.freedesktop.org/mesa/mesa). llvmpipe uses LLVM (Apache-2.0 WITH LLVM-exception), also from Debian |

### The vertical canvas: what is checked and what is not

- Checked on 31 December 2026, in `plugins/ctd-vertical-canvas/` at `ctd-obs` commit `fdb53ff8`: its licence
  file is the text of GPL-2.0. Four of its files, which come from OBS, say "either version 2 of the License, or
  (at your option) any later version". The others, its main file among them, say nothing about a version.
- Not known: whether its authors (Aitum) mean "or later" for those. Only they can say.
- So it is **treated as GPL-2.0-only**, the stricter reading.

What follows. Our reading: CTD OBS with the vertical canvas built in is passed on under GPL-2.0 only, and the
"or later" in the CTD OBS row holds for its other parts, not for the whole. The source is published either way.

### Also in the image

Not in the table above, but shipped all the same, each under its own licence:

- **Node.js** (MIT), and Relay's and Overlay's npm dependencies (their licences are in
  `node_modules/*/`).
- **The browser for Relay's browser-driven platforms**, installed by Playwright (`/ms-playwright`). It is **Google
  Chrome**, not Chromium, and holds Google's Widevine module: neither is free software.
  [Still open](#still-missing), point 1.
- **Debian** base packages. Each has its notice under `/usr/share/doc/<package>/copyright`. Their
  sources are at [sources.debian.org](https://sources.debian.org/).
- **Everything under `/opt/ctd-obs`** (CTD OBS and what it links and ships: Qt, FFmpeg's libraries, x264, Mesa,
  Xvfb and more, from Ubuntu). The image has the notices in `/usr/share/doc/ctd-obs/`: `NOTICES.md` (each program
  and its licence), `SOURCES.txt` (the CTD OBS commit and the source offer), `packages.txt` (every Ubuntu package
  with its exact version) and the licence texts. ctd-obs's `server/write-notices.sh` writes them.

## Source offer

**Where.** The complete corresponding source of every GPL and AGPL program in an image is published
at the links above, at the commits that image was built from. An image's own commit is in its tag
(`sha-<short>`) and in the environment variable `CTD_BUILD_COMMIT` inside the image. This
repository at that commit pins `ctd-obs/` and `relay-pro/` to the exact submodule commits, and the
image's Dockerfile pins the tool versions. The image is built from source with:

```sh
git clone --recurse-submodules https://github.com/ItsLimitlezz/relay-max
cd relay-max && git checkout <the image's commit> && git submodule update --init --recursive
docker buildx bake
```

**People who use the server over a network (Relay, Overlay, srtla).** Our reading of AGPL-3.0,
section 13: people who use a changed version of such a program over a network must be offered its
source. We offer it to everyone who uses the server, changed or not. It is the relay-pro repository
at the image's `relay-pro/` commit, and srtla at the commit above. In the web UI, the build in the bottom line of
every page and **Settings › About › Source code** lead to this repository, which names both commits. (Images up to
`d183510` have a build link that leads nowhere: [still open](#still-missing), point 2.)

**Written offer (CTD OBS and the other GPL-2.0 programs).** In the words of GPL-2.0, section 3(b):
this is a written offer, valid for at least three years from the day we last distribute a given
image, to give any third party, for a charge no more than our cost of physically performing source
distribution, a complete machine-readable copy of the corresponding source code of the GPL-licensed
programs in that image, on a medium customarily used for software interchange. We extend the same
offer to the GPL-3.0 and AGPL-3.0 programs in the image (FFmpeg as built, Relay, Overlay, srtla).
To ask, open an issue in the repository the image came from (ItsLimitlezz/relay-max) and
name the image tag. The links above stay the first place to get the source, at no charge.

**Our own changes** are published with the source. CTD OBS's are in `ctd-obs/CTD-CHANGES.md`.
Relay's and Overlay's are the relay-pro repository itself. MediaMTX, FFmpeg, srtla, cloudflared and
Mesa are used unmodified.

## For maintainers

- The image's Dockerfile copies `LICENSES/` and this page into
  `/usr/share/doc/ctd-live-server-pro/`. The CTD OBS stage writes its notices with
  `write-notices.sh` into `/usr/share/doc/ctd-obs/`.
- When a pinned version changes (`setup-tools.mjs`, the srtla commit, the Debian release, OBS's
  base), update its row here in the same pull request.
- The licence texts in `LICENSES/` are verbatim: GPL-2.0 from `ctd-obs/COPYING`, AGPL-3.0 from
  `relay-pro/LICENSE`, GPL-3.0 and Apache-2.0 from the FSF and Apache texts. MIT carries the shared
  terms. Each component's own copyright notice is the one that counts.

## Still missing

1. **Google Chrome and Widevine.** Playwright's "chromium" has been Google's own build for some time: its `ABOUT` file
   says "Google Chrome. All rights reserved", and Widevine's licence says that it may not be distributed without an
   agreement with Google. Our reading: they don't belong in an image that we publish. The way out: a Chromium that is
   free software (Debian's package), in Relay Pro's image too. Relay's browser-driven platforms (Instagram, TikTok, X,
   Facebook profiles) have to be tried again with it. **Before the beta goes to people outside the team.**
2. **The link to the source in the web UI** (AGPL-3.0, section 13). Fixed in relay-pro (pull request 82). It is in the
   first image built with that commit.
3. **The notices of CEF** (the browser inside CTD OBS, BSD-3-Clause, and what Chromium holds): `NOTICES.md` names it, but
   CEF's own `LICENSE.txt` and credits are not in the image. ctd-obs's `write-notices.sh` can copy them.
4. **The wording of the written offer,** read by Lucia and Lester before a release.
