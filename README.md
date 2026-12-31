# Relay Max

**Relay, Overlay and OBS as one app on the server, run from the browser.** For shows with no OBS computer. It runs remote and just works. Relay Pro (Relay and Overlay, with OBS on your own computer) ships next to it.

It was called Relay Pro Max while phase 1 was built; old reports and the phase 1 plan (`docs/PLAN.md`) keep that name. This repository was named ctd-live-server-pro until December 2026.

![The Studio of Relay Max during a show: OBS's picture with a clock over it, the scenes, sources, sound and transitions under it, the overlays and cameras beside it](docs/images/studio.webp)

*The Studio during a show: OBS on the server, run from the browser. All of it is real but what the camera sees, which is drawn.*

<details>
<summary><b>More screenshots</b></summary>

**The set-up guide.** A new server opens with it: a look, a camera, where the show goes.

![The first step of the set-up guide, where the template for the first overlay is chosen](docs/images/guide.png)

**Templates.** Overlay designs, ready to preview and use.

![The Templates page of the Library with the built-in overlay templates](docs/images/templates.png)

**The Status page.** What comes in, what goes out and how it is doing.

![The Status page during a show: live, with the landscape and the vertical feed online](docs/images/status.webp)

**Settings › Video.** OBS's picture, encoder, sound and recording.

![Settings, Video: OBS running, the size of the picture, the frame rate and the encoder](docs/images/settings-video.png)

**On a phone.**

<img src="docs/images/phone-studio.png" alt="The Studio on a phone" width="300"> <img src="docs/images/phone-status.png" alt="The Status page on a phone" width="300">

</details>

**Try it:** Relay Max is in a closed beta. [Install guide](docs/INSTALL.md) · [User guide](docs/GUIDE.md)

This repo pulls in everything it needs and holds the glue: the one image, the supervisor wiring, the end-to-end tests and the deploy files.

| Path | What | Source |
| --- | --- | --- |
| `relay-pro/` | Relay + Overlay (streaming, platforms, chat, overlays, shows, the Live console) | submodule → ItsLimitlezz/relay-pro (`main`, the one codebase; `max` merged into it 2026-12-20) |
| `ctd-obs/` | CTD OBS (OBS 33 fork), which itself pulls in the CTD plugin and the vertical canvas | submodule → ItsLimitlezz/ctd-obs (`ctd/main`) |
| `Dockerfile` | The one image: Relay Pro + headless CTD OBS (supervised mode) | here |
| `docker-bake.hcl`, `image/` | How the image is built (`docker buildx bake`: the root `Dockerfile` + ctd-obs's own CTD OBS stage), its entrypoint (logs the CPU's features) and its tests: smoke, no-AVX2; CI: `.github/workflows/image.yml` | here |
| `docs/INSTALL.md`, `deploy/docker/beta.compose.yaml` | **The beta: install guide and install file**, for a Docker server of your own. `image/test/beta-install.sh` installs it as the guide says, on GitHub's machine | here |
| `deploy/` | The **test** install files: `deploy/docker/compose.yaml` for a plain Docker host, `deploy/truenas/ctd-live-server-pro-test.yaml` for TrueNAS next to the production install | here |
| `e2e/` | SRT camera → MediaMTX → headless CTD OBS → back into Relay → test-mode restream; and the pages in a browser, with an overlay in the picture | here |
| `docs/PLAN.md` | The plan and the build contract | here |
| `docs/images/` | The README's screenshots, taken by the end-to-end test (`e2e/README.md`): no account, no real destination | here |
| `docs/GUIDE.md` | User guide: server mode vs hybrid | here |
| `docs/TEST-INSTALL.md` | Runbook: the test install, on a plain Docker host or on TrueNAS next to the production install | here |
| `sim/` | The sealed simulation: one image tested end to end on a network with no route outside. **The gate before any image is called ready.** CI runs it with a small picture on every change | here |
| `scripts/` | Repository checks: `check-test-install.sh` guards the test install files and the docs, `check-test-install.test.sh` tests it | here |
| `LICENSE` | This repository's own licence: AGPL-3.0, like Relay | here |
| `LICENSES/`, `docs/LICENSES.md` | Each component's licence, where its source is, and the source offer | here |
| `assets/icon.png` | The Relay Max icon, shown for this repository in code editors that pick up a project icon (T3 Code) | here |

```sh
git clone --recurse-submodules https://github.com/ItsLimitlezz/relay-max
git submodule update --remote   # move both to their branch heads
```

## Two ways to run it
- **Server:** CTD OBS runs headless (no screen) inside the image, as a child Relay Pro supervises (like Overlay). Cameras and phones send in over SRT/SRTLA, into Extra feeds. It is run from one page, the **Studio**: all of OBS, with your overlays, the chat, the destinations and the cameras beside it. The Live apps work with it too.
- **Hybrid:** CTD OBS runs on the production machine and dials out to the server (the OBS uplink). No port is opened on the OBS computer.

## Rules
- **Ports:** 443/80, 8890/udp SRT (encrypted), 5000/udp SRTLA. 1935 is never published and never forwarded. obs-websocket (4455) and CTD OBS Web (4860) are loopback only, never published.
- **Images:** `ghcr.io/itslimitlezz/relay-max:sha-<short>` is the product image with the real CTD OBS (built here, amd64 only); a released version will be `relay-max:<version>`. Relay Pro's own test builds with a stand-in for CTD OBS are `ghcr.io/itslimitlezz/relay-pro:max-stub-sha-<short>`. `relay-max:latest` is the newest build of `main` that passed the end-to-end test and its sealed simulation (`.github/workflows/latest.yml`): for an install that follows updates. `relay-max:beta` is the build the beta testers have. It moves only by hand (Actions › Beta), to a build that also passed on a graphics card. A test install stays pinned to a commit. No image is called ready before the sealed simulation (`sim/`) has passed on it.
- **Relay Pro or Relay Max:** Relay is one codebase for both. This image sets `RELAY_EDITION=max` (Dockerfile), which is the only thing that makes Relay a Relay Max; without it the same Relay is Relay Pro, with no CTD OBS, no `/obs/` and nothing of it on any page. It is not a setting for a person to change. The smoke test (`image/test/smoke.sh`) fails an image that doesn't say so.
- **Never commit:** server addresses, keys, tokens, pairing codes. Use `relay.example.com`.
- **Prod** (the production install, the one that runs the real shows): deploys only with Juan, while nothing is live; TrueNAS changes on the Apps page only. A test install never reads or opens prod, and has no platform account and no destination on a real platform.
- **Licences:** this repository, Relay and Overlay are AGPL-3.0-only ([LICENSE](LICENSE)). CTD OBS is under the GPL (version 2). Our reading: they are separate programs in one image, each with its source published. What is in the image, and what is still open: [docs/LICENSES.md](docs/LICENSES.md).

Owner: Lester (VP Server Software). CTD OBS parts: Lucia (VP Production Software). Team rules: the hub's `TEAM.md` (CTD-Software-Suite).
