# RELAY PRO MAX: CTD OBS + Relay Pro in one (working name)

> **Phase 1 plan, kept as it was written.** The product is named **Relay Max** since 2026-12-17, and its image is `ghcr.io/itslimitlezz/relay-max`. Phase 2 is in the hub: `team/plans/RELAY-MAX.md`.

**Owner:** CTO · **Asked by:** Juan, 2026-12-16 ("integrate OBS and CTD Relay PRO in 1. We will call it RELAY PRO MAX for now")
**Status: BUILDING (Juan, 2026-12-16: "Make a swarm and BUILD IT RIGHT NOW. Stop at nothing until its ready.")** The input round is skipped; Lester and Lucia build in parallel against the contract below, each with their own agents. This is the ROADMAP **End goal: CTD Server**, now with a name and a start date.

## What it is

One product that holds everything CTD runs a show with:
- **Relay Pro:** Relay + Overlay, already one image, with streaming, platforms, chat, overlays, shows and the Live console.
- **CTD OBS:** the OBS 33 fork, plus the plugin and the vertical canvas.

Two ways to run it, one product:

| Mode | Where OBS runs | Today |
| --- | --- | --- |
| **Hybrid** | CTD OBS on the production machine, Relay Pro on the server | Mostly works already: the uplink (API 1.21, plugin #72), SRT send (#73), feeds, overlays and the Producer dock. Missing: it feels like one product (one install, one sign-in, setup in one step, scenes and shows owned by the server). |
| **Server** | CTD OBS **headless inside the Relay Pro Max image**, run as a third supervised child next to Overlay | **Already in progress as CTD OBS F7** (Lucia, spec ctd-obs `docs/ctd/headless.md`): CTD OBS Server (Linux container, headless) + CTD OBS Web (control page done, 55 browser checks; plugin #76 pairs over obs-websocket; server image in progress). For MAX it becomes a supervised child of Relay Pro, and its page is served under Relay Pro (like `/studio/`). That revisits Juan's 2026-12-16 F7 decision (own port) **for the MAX build only**; standalone F7 keeps its own port. Still needed: CPU/GPU sizing. |

## Hard rules carried over
- **Ports:** 443/80, 8890/udp SRT (encrypted), 5000/udp SRTLA; never 1935.
- **No inbound ports on the OBS computer:** in hybrid it dials out.
- **Overlay URLs are permanent.** A crash in one child never stops a stream.
- **TrueNAS changes:** Apps page only. Deploys only while nothing is live; prod involves Juan. Test mode for tests.
- **Licences:** OBS is GPL-2.0+ and Relay is AGPL. Bundling has to respect both; Lucia and Lester say how.

## Inputs requested (2026-12-16)
- **Lester** (Relay Pro): architecture, a third child process, the media path, server limits, contract changes, phases. → `report/relay-pro-max-lester` in ctd-overlay or Relay-Pro.
- **Lucia** (CTD OBS): headless Linux in a container, control when headless, CPU cost, hybrid gaps, phases. → `report/relay-pro-max-lucia` in ctd-obs-plugin.
- **Brian / Steve** (Live apps): covered by the CTO from `CTDRemoteLive/docs/CONTRACTS.md` and `PARITY.md` until their chats are up. The apps already speak obs-websocket + CTD vendor requests + Relay `/obs/socket`, so a server-side OBS should look the same to them.

## Questions for Juan
1. **Server hardware.** Server mode composites and encodes on the server: landscape 1080p30 plus vertical 1080x1920 with x264. The TrueNAS is CPU-only. Which CPU (cores), and is a GPU an option? This decides whether server mode runs on the NAS or needs other hardware.
2. **Which mode first.** The CTO's recommendation: **hybrid polish first** (small, ships fast, on code that's already merged), with the **server-mode spike** in parallel (headless CTD OBS in a container, measured on the NAS).

## Plan (draft; final once the inputs are in)
0. **Spike (Lucia + Lester, parallel):**
   - Headless CTD OBS in a Linux container (Xvfb/EGL, software GL), controlled over obs-websocket.
   - Measured CPU for the two canvases on Juan's NAS class of CPU.
   - Go/no-go per hardware.
1. **Hybrid as one product:** first-run setup pairs CTD OBS to Relay Pro in one step; scenes, overlays and shows live on the server; one sign-in; Relay Pro's web UI shows OBS state.
2. **Server mode MVP:**
   - CTD OBS supervised by Relay Pro, like Overlay, with health and restart.
   - Scene collection kept in `DATA_DIR`.
   - Media in from MediaMTX over loopback; outputs back into Relay's restream.
   - Controlled from the Live apps and the web UI.
3. **Failover between the two:** desktop and server OBS on the same show.
4. **Release:** image, TrueNAS app, moving over from Relay Pro, docs.

The roadmap items this absorbs: CTD OBS F7 (headless), Relay F4 (native, for the hybrid server on Mac/Windows), Relay F5 (done as Relay Pro).

## Build contract (CTO, 2026-12-16): both sides build to this, in parallel

**Repo:** ItsLimitlezz/Relay-Pro, branch **`max`**. It stays on `max` until the release check. Product name in the UI: "Relay Pro Max" (working name). Lester owns `max` and merges into it; Lucia sends PRs into `max` for anything inside Relay-Pro.

**CTD OBS supervised mode (Lucia builds it; the CTD OBS Server from F7):**
- Started by Relay Pro as a child process, the way Overlay is (`relay/server/src/studio/`), inside the same image.
- Environment: `CTD_OBS_SUPERVISED=1`, `CTD_OBS_DATA_DIR=$DATA_DIR/obs` (config, scene collections, profiles; 0700), `CTD_OBS_WEB_PORT` (loopback only, default 4860), `CTD_OBS_WEB_BASE_PATH=/obs`, `CTD_OBS_WS_PORT` (loopback only, default 4455), `CTD_OBS_WS_PASSWORD_FILE` (0600, written by Relay Pro), `CTD_OBS_IDENTITY_FILE` (the same signed-identity secret scheme as Overlay's `SKP_RELAY_IDENTITY_FILE`).
- Headless: Xvfb or EGL with software GL (llvmpipe). No Qt windows, no updater, no NDI, no vcam. The browser source works.
- `GET /healthz` on the web port: `{ok, obs: running|starting|crashed, outputs:{landscape,vertical}, fps, cpu, skippedFrames}`.
- **CTD OBS Web** is served under `/obs/` behind Relay Pro's sign-in. It trusts only the signed identity header, over loopback. Its own login is off in supervised mode.
- First run: a default scene collection with landscape + vertical, using CTD Relay Feed sources for the profile's feeds.
- **Licences:** OBS GPL-2.0+ in the same image as AGPL Relay: separate programs, each source published. Lucia confirms the notices and the source offer.

**Relay Pro side (Lester builds it):**
- **Third child:** a supervisor for CTD OBS. Backoff restart; a crash never stops Relay's restreams; health on Relay's status and in the dashboard; start/stop from the web UI; off unless enabled (`RELAY_PRO_OBS=1` / Settings).
- **Proxy** `/obs/` → CTD OBS Web, WebSockets included, adding the signed identity header and stripping any incoming one.
- **OBS control:** the Live apps' `/api/v1/apps/{appId}/obs/socket` and the uplink resolve to the **local** CTD OBS when server mode is on, through a loopback internal link with the password from the file. The apps see no difference.
- **Media in:** feeds reach OBS over loopback from MediaMTX (SRT or RTSP on 127.0.0.1, read credentials per feed), through the CTD Relay Feed source.
- **Media out:** OBS's landscape and vertical outputs go back into Relay over loopback SRT, into the profile's own inputs, so Relay's restreams, alerts, reports and test mode all work unchanged. OBS never streams to platforms directly.
- **Image:** the root Dockerfile gains a CTD OBS stage, amd64 first, arm64 if it builds. Image `ghcr.io/itslimitlezz/relay-pro` with a `max-*` tag line (`:max-sha-<short>`). `deploy/truenas/relay-pro-max.yaml`. No new forwarded ports.
- **Hybrid stays:** a desktop CTD OBS still connects through the uplink. Server mode and hybrid can be on the same show, with the desktop as backup. Failover is phase 3.

**Done = ready for Juan's test:**
- `max` builds the image in CI.
- An end-to-end test in CI: a stand-in camera over SRT → MediaMTX → headless CTD OBS composites → landscape + vertical back into Relay → test-mode restream received. The Live-app socket path reaches the local OBS, and `/obs/` loads signed in.
- Measured CPU/fps on the CI runner, published.
- Docs: `docs/relay-pro/MAX.md`.
- A paste block for a **test** install on TrueNAS next to prod (its own data dir and ports), never replacing prod. Prod stays Juan's call.
