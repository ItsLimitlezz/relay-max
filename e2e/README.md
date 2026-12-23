# End-to-end test (L2)

The whole product, black box: Relay Pro is started and driven only over HTTP and WebSocket, as a
person or a Live app would. Every step is timed, and the logs and ffprobe results are kept.

```
FFmpeg camera ──SRT + passphrase──▶ Relay (MediaMTX): an extra feed
     ──loopback SRT (the feed's pull link)──▶ CTD OBS (server mode): composites landscape + vertical
     ──loopback SRT + passphrase──▶ the profile's own Landscape / Vertical inputs
     ──Relay's restream──▶ two local RTMP sinks (test targets, never a platform) ──▶ ffprobe
```

With the built image (mode 2) it also opens the product's own pages in a browser and works them by
their buttons, the way a person does: the set-up guide, the Studio with OBS in it, an overlay on air.
Whether what the page says is true is then asked of CTD OBS itself.

## The steps

| Step | What it checks |
| --- | --- |
| 0 | Relay Pro starts. The setup code is read from its log and the first admin is created (signed in). Auto go-live is turned off. |
| 1 | **Camera.** An FFmpeg test pattern publishes SRT to an extra feed with the address the set-up guide gives a camera's app, passphrase included. The same publish without the passphrase is refused. |
| 2 | **CTD OBS** reads the camera over loopback (the feed's SRT pull link) and composites a landscape and a vertical canvas. Its `/healthz` reports `obs: running` with both outputs. |
| 2b | Relay Pro supervises CTD OBS itself and shows its health (`RELAY_PRO_OBS=1`). |
| 3 | **The outputs go back into the profile's inputs.** Both feeds are online at the canvas sizes (`/api/session`). |
| 3g | *Mode 2.* **The set-up guide** opens by itself on a new server. Gone through in a browser (the "Text & Clock" look, the camera of step 1, no destination), it ends in the Studio, and CTD OBS has the camera and one overlay in its first scene, each once. The address on its camera page is the one that camera connected with, and nothing there speaks of RTMP, a port this product never opens. |
| 3o | *Mode 2.* **An overlay in the picture.** The overlay is CTD OBS's own Overlay source (`ctd_overlay_source`), with no address or key in its settings. CTD OBS says it is drawing, and its picture is not empty. OBS inside the Studio lists it and its Program moves. The Studio hides it, shows it, and makes a second one from a template. Going on air it never covers the camera, not for one picture. In the simple view the stream itself plays. |
| 3h | *Mode 2.* **A camera that sends H.265**, as a phone's app may until somebody changes it. CTD OBS shows its picture moving, and Relay says that only a browser can't play it. The camera is taken away again. |
| 3v | *Mode 2, without a graphics card.* **The vertical canvas** is off there, and Relay makes the vertical picture from the landscape one. Turned on in Settings › Video, CTD OBS's own arrives at Relay, and the camera is in it. Turned off again, Relay makes it as before. |
| 3p | *Mode 2.* **Every page** of the menu, the Library and Settings opens, and some of them at a phone's width. Nothing is judged here except step 8's rules; the pictures are for a person. |
| 4a | **Test mode.** With test mode on, Relay sends nothing to a target that has no private mode. The custom sink destinations are skipped and the sinks get 0 bytes. |
| 4 | **Restream.** Test mode is off and both destinations point at local sinks only. Relay pushes landscape and vertical to them, and **ffprobe on each sink** checks h264 + aac, the canvas size and the recorded duration. |
| 4p | *Mode 2.* The Studio that was left open says the show is live. |
| 5 | **Live-app path** `/api/v1/apps/{appId}/obs/socket` (bearer token) reaches the local CTD OBS: `GetVersion` and `GetSceneList` answer. |
| 5-today | Today's Live-app socket, `/api/v1/obs/socket`, pointed at the local OBS on loopback: `GetSceneList` comes through Relay, and the app never sees OBS's auth challenge. |
| 6 | **`/obs/`** (CTD OBS Web) loads signed in. It is refused without sign-in (302 to `/login` or 401), also when the request carries a forged `x-relaypro-identity` header. |
| 7 | **Killing the CTD OBS child** (SIGKILL) doesn't stop the restream: the session stays live with the same session id, and no destination ends or errors. Once OBS is back, both feeds have a new sender, both destinations are live again, the new picture arrives at the sinks, and ffprobe passes again. Two times are recorded: how long the sinks got no new picture (what viewers miss), and until Relay says live on both again. |
| 7b | Relay Pro restarted the child itself (its status shows a restart). |
| 7c | *Mode 2.* After that kill **what was changed last is still so** (8 s before it an overlay was hidden and the camera turned down, and nothing else happened), **the overlays draw again**, never over the camera (Program is filmed from the kill on), and the Studio that was open all the time is back without a press. |
| 8 | *Mode 2.* On the whole way **no page threw an error, and none showed a secret** of the run in the clear (the passphrase, a stream key, a token, a password). |
| (end) | **No secrets in the artifacts.** Every log is scrubbed of every secret the run learnt (passphrase, stream keys, setup code, session, token, OBS password), then checked. A leak fails the run. |

A step in the browser that fails doesn't end the run: the rest is still tested, and the run fails at
its end.

### Pending steps
A step that needs a piece the product doesn't have yet is reported **PENDING**, with the reason, instead
of failing. This is how the test runs while the pieces land in parallel; it finds each piece by itself:

| Pending | Until relay-pro (`max`) has | Found by |
| --- | --- | --- |
| 2b, 7b | the CTD OBS supervisor (Lester) | `obs` on `GET /healthz`, or `GET /api/system/obs` |
| 5 | `/api/v1/apps/{appId}/obs/socket` resolving to the local OBS | the route stops answering 404 |
| 6 | the `/obs/` proxy adding the signed identity | `/obs/` signed in serves CTD OBS Web |

While Relay has no supervisor, **the harness runs the CTD OBS child itself**. It uses the contract's
environment and loopback ports, and restarts the child 1 s after it exits. Step 7 then proves that
Relay's restream survives an OBS crash and picks the picture back up; 7b stays pending. Set
`E2E_STRICT=1` (or `strict` on a manual workflow run) to turn pending steps into failures: that is the
release check.

**Test mode, honestly.** Relay's test mode streams each platform with its private setting and *skips*
anything without one, custom RTMP included (`Skipped — Custom RTMP has no test mode`). So a loopback
sink can't receive anything while test mode is on. Step 4a proves that skip. Step 4 then streams with
test mode off, to destinations that are all local sinks inside the runner (the run has no platform
accounts at all). Nothing can reach a real platform or a real audience.

## The CTD OBS stand-in

[`stub/ctd-obs-stub.mjs`](stub/ctd-obs-stub.mjs) is a minimal stand-in for headless CTD OBS, written
here because R5's (`relay-pro: relay/tools/ctd-obs-stub`) isn't merged yet. It is **not OBS**: one
FFmpeg does the compositing (each canvas gets a coloured bar as the overlay stand-in). It speaks the
contract's side of every joint, so the test exercises Relay's side:

- **Environment:** `CTD_OBS_SUPERVISED`, `CTD_OBS_DATA_DIR` (0700), `CTD_OBS_WEB_PORT`, `CTD_OBS_WEB_BASE_PATH`,
  `CTD_OBS_WS_PORT`, `CTD_OBS_WS_PASSWORD_FILE`, `CTD_OBS_IDENTITY_FILE`. Both ports listen on 127.0.0.1 only.
- **`GET /healthz`:** `{ok, obs, outputs:{landscape,vertical}, fps, cpu, skippedFrames}` (plus `pid`, `stub`).
- **CTD OBS Web under `/obs`:** answers only a valid `x-relaypro-identity`, the scheme of relay-pro's
  `studio/identity.ts` (HMAC, expiry, method + path, one-time `jti`).
- **obs-websocket 5.x:** standard password auth. `GetVersion`, `GetSceneList` (Landscape, Vertical),
  `Get/SetCurrentProgramScene`, `GetStats`, `GetStreamStatus`, `GetOutputList`, and `CallVendorRequest` (`ctd` `GetHealth`).
- **Media:** what to read and where to send it comes from `$CTD_OBS_DATA_DIR/stub-media.json`
  (`{input, landscape, vertical}`), re-read at every FFmpeg restart. The harness writes it from Relay's own
  API. In the real product the CTD Relay Feed source gets this from Relay. The compositor dies with the
  stub (`setpriv --pdeathsig`), the way OBS's canvases die with OBS.

Switch to R5's stub with `E2E_OBS_STUB=r5` (or `auto`: R5's if present, else ours), or give any path.
In mode 1 Relay is also told `RELAY_PRO_OBS=1` and `CTD_OBS_COMMAND=<node> <stub>`, so a Relay that
supervises CTD OBS can run the stub itself.

## Run it

Node ≥ 24.7. From the repository root:

```sh
git submodule update --init relay-pro
(cd relay-pro/relay && npm ci && npm run setup-tools -- --skip-srtla --skip-cloudflared)
cd e2e && npm ci
npm test                                 # the stub's contract surface (seconds)
node run.mjs                             # mode 1: Relay Pro from source (~1 min)
E2E_IMAGE=relay-max:local node run.mjs   # mode 2: a built image (docker run --network host)
```

| Setting | Default | |
| --- | --- | --- |
| `E2E_MODE` | `source`, or `image` when `E2E_IMAGE` is set | |
| `E2E_IMAGE` | | the image to test in mode 2 |
| `E2E_STRICT` | `0` | `1`: pending steps fail |
| `E2E_RELAY_DIR` | `../relay-pro/relay` | Relay's source (mode 1) |
| `E2E_TOOLS_DIR` | `<relay>/tools` | `ffmpeg`, `ffprobe`, `mediamtx` (or `FFMPEG_BIN`, `FFPROBE_BIN`, `MEDIAMTX_BIN`) |
| `E2E_OBS_STUB` | `e2e` | `e2e`, `r5`, `auto`, or a path |
| `E2E_SIZE` | `720p` | canvases 1280x720 + 720x1280; `1080p` = 1920x1080 + 1080x1920 |
| `E2E_HOLD_SEC` | `8` | how long the sinks record before ffprobe |
| `E2E_TIMEOUT_SEC` | `600` | the whole run |
| `E2E_ARTIFACTS` | `artifacts/<mode>` | where the report goes |
| `E2E_KEEP_MEDIA` | `0` | `1`: keep the sink recordings (`sinks/*.ts`) |
| `E2E_README` | `0` | `1`: also take the README's pictures (mode 2, below) |
| `E2E_BROWSER` | Google Chrome | mode 2: another Chromium to open the pages with (the path of its program) |
| `E2E_VERTICAL_SWITCH_MS` | `5000` | step 3s: how long CTD OBS's `/healthz` may take to report the vertical canvas off |
| `E2E_VERTICAL_SWITCH_AFTER_MS` | `0` | step 3s: switch the vertical canvas off only once both inputs have been online this long (`0`: in CTD OBS's first seconds; `10000`: later in a show, another path in Relay) |

Every port is a free random one, and the data dir is a fresh temp dir, deleted afterwards. Mode 2
mounts it at `/data` and runs the container as the current user. Nothing listens on 1935.

## Artifacts

`artifacts/<mode>/`, uploaded by CI as `e2e-mode1-source` and `e2e-mode2-image`:

- `summary.md`: the step table, timings, and OBS fps/CPU (also in the job summary).
- `report.json`: every step with its time and detail, timings (Relay boot, camera online, OBS running,
  feeds online, restream live, OBS recovery), 2-second samples of OBS health, the ffprobe results, and
  Relay's health.
- `ffprobe-sinks.json`: what the sinks received.
- `pages/*.png` (mode 2): every page the browser stopped at, numbered in order, and `…-program.png`,
  the picture CTD OBS makes. A step that failed leaves `failed-<step>.png` and what the page said in
  `failed-<step>.txt`. What a person has to judge is in `report.json` under `pages.notes`: console
  errors, answers of 500 and up, words Relay Max doesn't use, pages wider than their window.
- `logs/*.log`: Relay, the camera, CTD OBS (in mode 2 its own log files), each sink. Secrets are
  scrubbed and checked. A picture can't be scrubbed: step 8 reads what each page shows instead.

### The README's pictures

`docs/images/` comes from this run, so what is on the pictures is the real thing. Start it by hand with `readme`
on (`gh workflow run e2e.yml --ref <branch> -f readme=true`; with `-f image=…` nothing has to be built). The
camera then shows a drawn stage (`assets/readme-camera.jpg`) instead of the test pattern, and step 4r takes the
pictures while the show is live, twice as sharp: `pages/*-readme-*` (WebP where the camera is on it, PNG otherwise).
Look at them, then copy them to `docs/images/` without the number and `readme-`.

The fps and CPU numbers are the stub's (FFmpeg), measured on the CI runner. They are a smoke signal,
not CTD OBS's cost: L4 owns the benchmark.

## CI: `.github/workflows/e2e.yml`

- **unit:** `npm test`.
- **mode 1:** the relay-pro submodule from source, with the media tools from `setup-tools` (pinned and
  checksum-verified, cached).
- **mode 2:** the image to test is chosen in this order:
  1. an image given by hand (`image` input);
  2. L1's combined image, built from the root `Dockerfile` once it exists;
  3. until then, relay-pro's own `Dockerfile` (Relay Pro without CTD OBS, so the harness runs the stub
     next to it).

  The camera, stub, sinks and ffprobe run on the runner, with `--network host`, and so does the
  browser: the Google Chrome GitHub's runners come with.
- **The sealed simulation** ([`sim/`](../sim/README.md)) follows in the same job, on the same image, with a small
  picture and 60 s of soak (`SIM_LIGHT=1`). Its report is in the job summary and in the artifact `sim-mode2-image`.
- **Triggers:** pull requests and pushes to `main` use the pinned submodule. The nightly run uses
  relay-pro `main`. A manual run takes `relay_ref`, `image`, `strict` and `readme`.
- **Private repositories:** if relay-pro is private, add a read-only token as the `SUBMODULES_TOKEN`
  secret (the workflow falls back to its own token).
