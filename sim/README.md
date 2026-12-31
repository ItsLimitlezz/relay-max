# Sealed-network simulation

Tests one CTD Relay / Relay Pro image end to end with nothing external: no platform, no account,
no viewer, no internet.

## How it works

Two containers are made from the image under test and joined by a Docker network that has no route
outside (`internal: true`). No other image is pulled and no port is published on the host.

- `relay` is the server, started the way production starts it, with a fresh data folder.
- `sim` plays everything around it, using only tools already inside the image:
  - OBS: `ffmpeg` test patterns (1280x720 and 720x1280 at 30 fps, plus a 960x540 guest feed);
  - the platforms: the image's own MediaMTX, accepting any RTMP publish;
  - the operator: `sim.mjs` drives the server through the same web API the dashboard uses.

The first check proves the network is sealed. If anything outside is reachable, setup is not run.

## Run it

Needs Docker with Compose v2 and `sudo` without a password (the data folder belongs to user 568).

```bash
./run-sim.sh <image> [soak seconds]
```

```bash
SIM_OBS=1 ./run-sim.sh <max image> 120
```

`SIM_OBS=1` runs the server with CTD OBS inside it (Relay Max images) and adds its checks; without it the server is started with `RELAY_PRO_OBS=0`, the one way a Relay Max runs without CTD OBS. `SIM_KEEP=1` keeps the
instance data and the test admin after the run. `SIM_ONLY=id,id` runs only the named checks:
name the ones they build on too (such as `setup`), and a pass then says nothing about the rest.

**With a camera.** `SIM_CAMERA=cam720` (needs `SIM_OBS=1`) shows a 1280x720, 30 fps camera in CTD OBS's
scene for the whole soak. `SIM_CAMERA=cam1080` does the same with a 1920x1080, 30 fps camera. Without either, the
scene holds no camera, which costs far less than a show does:

```bash
SIM_OBS=1 SIM_CAMERA=cam720 ./run-sim.sh <max image> 300
SIM_OBS=1 SIM_CAMERA=cam1080 ./run-sim.sh <max image> 300
```

The camera is a ready-made clip sent to an extra feed. The image's own ffmpeg makes it before the server
starts, at about 4 Mbps for 720p and 6 Mbps for 1080p. `camera.mjs` puts that feed into CTD OBS's scene from
inside the server's container. Two checks are added: `camera` (the scene shows it at the camera's size) and
`camera-end` (it was still sending and online at the end of the soak, and the reconnecting card took its place at
most once in every 300 s). This camera sends before CTD OBS looks for it. One that starts later has a check of its
own in every run with `SIM_OBS=1`: `camera-late`.

What it costs: on 8 cores without a graphics card the server used **5.2 cores on average and 6.9 at the peak,
against 2.6 and 4.5 without a camera** (averages over the whole run, 600 s soak, pull request 18, 15a22ff,
2026-12-17). Run it on a machine with at least 8 free cores and with nothing else running, or the frame rate says
more about the machine than about the image.

**On a machine that also does other work**, let the simulation go first. `SIM_SLICE` puts both containers into a
systemd slice of that name, and the first line gives it the processor before everything else, until the machine
restarts. Relay Max uses about 7 cores during the show and 4 otherwise, and the rest of the work gets what is left. On a
machine whose cores are all taken it is not enough: on the same 12 cores 1.2 % of the pictures were late while the other
work used 3 of them, and 12.9 % (`soak` failed) while it wanted them all (2026-12-24). Wait for a calmer hour then.

```bash
sudo systemctl set-property --runtime relaysim.slice CPUWeight=3000
SIM_OBS=1 SIM_SLICE=relaysim.slice ./run-sim.sh <max image> 120
```

**On a small machine.** `SIM_LIGHT=1` (with `SIM_OBS=1`) makes CTD OBS draw 1024x576 with a quicker encoder setting and
asks for 20 fps of it in place of 25, so that a run fits a machine with 4 cores and no graphics card. Every check runs as
in a full run; how fast the image is at the size of a show, it doesn't say. CI does this after the end-to-end test, on the
image it just built (`e2e.yml`):

```bash
SIM_OBS=1 SIM_LIGHT=1 ./run-sim.sh <max image> 60
```

**Without a graphics card.** There CTD OBS sends landscape only (software rendering, vertical
canvas off) and Relay makes the vertical input from the landscape one (relay-pro #15). The checks
follow what CTD OBS itself reports: when it says so, the vertical input must be made by Relay
(H.264 720x1280, not published by CTD OBS) and `obs-vertical-by-relay` checks it; otherwise that
check is skipped and CTD OBS must publish both inputs, as before. The real CTD OBS decides by
itself. A stand-in image (`max-stub-*`) is told with `SIM_NO_GPU=1`:

```bash
SIM_OBS=1 SIM_NO_GPU=1 ./run-sim.sh <max-stub image> 120
```

**With an NVIDIA card.** `SIM_GPU=1` passes the machine's cards to the server (it needs the NVIDIA Container Toolkit; Docker
finds the cards by their CDI names, so it needs no restart). CTD OBS then draws on the card and sends both inputs itself. The
run fails when CTD OBS draws in software after all:

```bash
SIM_OBS=1 SIM_GPU=1 SIM_CAMERA=cam720 ./run-sim.sh <max image> 120
```

The script exits 0 and prints `RESULT: PASS` only when every check passes. Each run leaves
`runs/<time>/out/report.txt`, `report-main.json`, `report-after-restart.json` and, with `SIM_OBS=1`,
`report-server-log.json`; `soak.json`, every sample of the soak (what each destination got, what its input
gave, how CTD OBS drew); and under `host/` the cleaned server log, CPU and memory samples and the
container state.

## What it proves

- First run: setup with the one-time code (wrong code refused, second setup refused), sign-in,
  the signed-out wall and the CSRF check.
- Ingest: both feeds over RTMP and over encrypted SRT; a wrong stream key is refused.
- Live safety: feeds arriving do not start a session while auto go-live is off, and test mode
  sends nothing to Custom RTMP destinations.
- Going live: two destinations reach "live" and the fake platform receives the right picture and
  sound; a soak with steady frame rate and no reconnects.
- Recovery: the OBS feed drops and returns; the platform drops and returns; stop.
- Auto go-live, thumbnails, live preview, pull links (RTMP and SRT; wrong and revoked keys refused).
- With `SIM_OBS=1` on a Relay Max image: Record, as the Studio's button does it (a file that grows, stops, downloads and deletes).
- Transcoding on the CPU, guest feeds, guest routes out to RTMP and into a profile input. Relay measures
  its encoders once, as it starts. When the machine was too busy just then, "Auto" is refused; the check
  then presses "Check again" once, and its line says REFUSED at first.
- API tokens and the v1 API (no token, wrong scope and revoked token all refused).
- Studio (CTD Overlay) running inside and listed as a connected app.
- After a container restart: no new setup, same admin, same stream keys, same destinations.
- Host side: no out-of-memory kill, no illegal-instruction event, CPU and memory use.

## Things to know

- Relay skips Custom RTMP destinations in test mode, so the simulation goes live with test mode
  **off**. That is safe only because the network is sealed. The script also refuses to go on if any
  destination is not its own fake platform. Do not copy its settings to a real instance.
- The admin is random, made at run time, stored at mode 0600 in the run folder, never printed, and
  deleted with the instance data when the run ends.
- Keys, passphrases, tokens, setup codes and addresses are masked in every report and log.
- With `SIM_OBS=1` a fresh instance must have auto go-live **off** by default; the run fails if it
  is on.
- With `SIM_OBS=1` on a Max image, **CTD OBS inside the server is the OBS that feeds the profile**.
  Relay marks both inputs as fed by it and refuses the profile's own key there, so the simulated
  desktop OBS is not used for those two inputs. The checks about OBS sending and stopping act on
  that child instead, the way an admin does in Settings:

  | Check | With CTD OBS in the server |
  | --- | --- |
  | `bad-key` | A wrong key is refused, and so is the profile's own right key: one publisher per input it feeds |
  | `feeds-rtmp` | Nothing is sent from the simulation; both inputs must come online fed by CTD OBS (Relay must see it publishing) |
  | `obs-drops` | CTD OBS is stopped mid-show and started again once both destinations noticed; they must be live again and it must be the same show |
  | `auto-go-live` | Turning it on without the confirmation must be refused (409) and change nothing. With the confirmation it is on and **the session must stay offline** though CTD OBS is sending (12 s, nothing at the platform): the switch never starts a show. Then CTD OBS is stopped and started, and the show must go live by itself |
  | `feeds-srt` | CTD OBS is stopped and started while offline; both inputs must come back fed by it and no show may start by itself |
  | `obs-restart-count` | Only in this mode. An admin's Restart gives a new process, adds 1 to `restarts` and nothing to `crashes`, both inputs are fed again, and no show starts by itself |
  | `guest-route-in` | The landscape input is unmarked for the guest picture and marked again afterwards; CTD OBS must feed it again |

  Picture sizes are then CTD OBS's own canvases: landscape must be wider than tall and vertical
  taller than wide; no exact size is required.

- `SIM_OBS=1` also adds checks of what Relay must guarantee around the CTD OBS it runs. On an image
  that is not a Max image they are skipped; without `SIM_OBS=1` they are not listed at all.

  | Check | What it proves |
  | --- | --- |
  | `obs-state` | CTD OBS runs under the supervisor, healthy, both outputs live, and its own web and WebSocket ports cannot be reached from another machine |
  | `obs-proxy` | `/obs/` opens only when signed in: signed out, a page load is sent to sign-in and anything else gets 401; a WebSocket without Relay's own Origin gets 403. On the stand-in image also: it accepts the identity Relay signs, the page's own WebSocket is accepted, and its control API cannot be reached through Relay |
  | `soak` | Also reads CTD OBS's own health every sample: running, both outputs live, no restart and no crash. Its own frame rate may not fall below 25 fps over any 5 s (`SIM_OBS_MIN_FPS` sets another limit, e.g. 20 for a 24 fps canvas), and at most 2 % of all its pictures may be late (`SIM_OBS_MAX_LATE`, e.g. `0.05`): the destination always gets 30, because OBS repeats the last picture when it is late. Both come from CTD OBS's own count of late pictures, which misses none. Until 24 December 2026 one second out of every five was read instead, so a stutter was found or missed by luck. Each destination must also get at least 75 % of its input's target bitrate on average |
  | `feed-starts` | CTD OBS is restarted 6 times (`SIM_FEED_STARTS` sets another number), which starts the encoders of both inputs again. Neither input may stay below 75 % of its target bitrate for more than 10 s: 4500 kbps landscape, and 4000 kbps for a vertical made by Relay or 3500 for CTD OBS's own. An encoder that starts wrong gives a blocky picture while the frame rate and everything else look fine |
  | `record` | Record, as the Studio's button does it, real CTD OBS only (skipped on a stand-in): the recording's file must start growing within 30 s and still grow 6 s later, it cannot be downloaded while it is written, Stop ends it within 30 s, the list gives its length, the download is the whole file with a landscape picture and sound, signed out neither the list nor the file can be read, and Delete removes it. CTD OBS stays up, both inputs stay fed and no show starts. A data folder the engine cannot write to (seen on a network share) gives a 0-byte file that never stops: this check fails there |
  | `camera-late` | The order a person does it in, real CTD OBS only (skipped on a stand-in): an extra feed is put into CTD OBS's scene, and only 24 s later a 960x540 camera starts to send to it. CTD OBS must show it within 15 s and read it over RTSP, and in the 45 s after that the reconnecting card may take its place once at most. HLS is only the way out for when RTSP fails: over it a camera was gone up to 11 times a minute. The line says how long it took |
  | `camera-sync` | The camera of `camera-late` claps once a second: three white pictures and a tone. CTD OBS records it for 24 s, and the recording says how far its sound is from its picture. At most 50 ms before it (`SIM_SOUND_EARLY_MS`) and 80 ms after it (`SIM_SOUND_LATE_MS`). On a machine with too much to do CTD OBS draws every picture late, and that counts here too |
  | `camera-failover` | A phone on program loses its network in the middle of a show, real CTD OBS only (skipped on a stand-in). Camera failover must be off in a new CTD OBS; here it is switched on with two backup scenes, the first with a camera that doesn't send and the second plain green. Then the phone is gone without a goodbye. The first backup must be passed over and the second be on within 10 s. When the phone sends again it must be back on by itself within 20 s, and failover may switch no more often than those two times. CTD OBS records all of it: the recording must show the phone, with its last picture until the backup is on (never the reconnecting card), then the backup and then the phone again. At the end the phone is lost once more with only the dead backup left: now the reconnecting card has to come within 4 s, and stay. The line says how long each took |
  | `failure-picture` | A capture card doesn't go quiet when its camera is gone: it sends a "no signal" screen of its own. Real CTD OBS only (skipped on a stand-in). A camera shows such a screen (blue with a white sign), which is saved as its failure picture, and then its picture again; the backup is a second phone, plain green, which failover has to keep playing. For 30 s CTD OBS compares every picture of the camera with the saved one, with no more late pictures than `soak` allows, and once both inputs are taken away and given back. Then the screen comes in the middle of a recording. The recording must show at most 5 pictures of it, then the backup at once (a hard cut: no fade, no reconnecting card), and the camera again within 20 s after it has its picture. CTD OBS may not crash or be restarted. The line says how many pictures of the screen viewers saw |
  | `obs-unlink` | Both inputs unlinked: they go offline and stay free, CTD OBS keeps running, and an outside OBS with the profile's own key is accepted again |
  | `obs-relink` | Linked again: CTD OBS feeds both inputs and no show starts by itself |
  | `obs-take-give` | The landscape taken away alone (as when a guest gets it): the vertical CTD OBS makes stays on. Both taken away and given back 8 times: each time both are live again within 30 s, CTD OBS neither crashed nor restarted, and its memory grew by at most 300 MB. Without a card CTD OBS's vertical canvas is switched on for this check only |
  | `r-obs` | After the server restart: CTD OBS runs and feeds again, auto go-live is still off, and the session stays offline |
  | `obs-clean-stop` | Runs last, over the server log of the whole run: every time CTD OBS was stopped it quit without a crash, without being killed and with a normal exit, and it did not crash at any other time. It reads the log because the status can call a crash at a stop a normal stop |

- Every row in `report-*.json` has `at`, the UTC time the check started, so the CPU and memory
  samples under `host/` can be matched to a check.

## Not covered

- Bonded SRTLA sending: the image ships the receiver only. The receiver and its addresses are
  checked.
- Real platforms (sign-in, chat, titles, stream keys from a platform).
- A real show in the real CTD OBS: its scene holds no overlay here, and a camera only with
  `SIM_CAMERA=cam720` or `cam1080`, so it costs less than a show does.

Results with `SIM_OBS=1`:

- Stand-in CTD OBS (`max-stub-sha-4db7357`), 60 s soak, 2026-12-16: 44 passed, 0 failed, 1 skipped.
- Real CTD OBS (`max-sha-67e8fa6`) on 8 cores without a GPU, 60 s soak, 2026-12-16: 41 passed, 3 failed, 1 skipped. The three
  are real problems of that build, not of the simulation: `soak` (CTD OBS draws 12 to 14 fps),
  `obs-relink` (a linked input stays silent) and `obs-clean-stop` (a crash in 5 of 5 stops).
- Real CTD OBS, pull request 18 (15a22ff), same machine, 600 s soak, 2026-12-17: 45 passed, 0 failed, 1 skipped.
- Real CTD OBS, pull request 22 (2fd3841), held to 8 cores of a 12-core machine, 300 s soak, 2026-12-17:
  - With `SIM_CAMERA=cam720`: 48 passed, 0 failed, 1 skipped.
  - With `SIM_CAMERA=cam1080`: 48 passed, 0 failed, 1 skipped. Lowest 30.1 fps, 5 skipped frames, 4.3 cores on
    average. The 1080p camera is drawn into CTD OBS's 1280x720 canvas.
- Real CTD OBS, `sha-6c1c1f2`, `SIM_CAMERA=cam720`, 300 s soak, on 12 cores that had twice as much to do as they could
  (other work on the machine), 2026-12-24: 42 passed, 1 failed, 1 skipped. `soak` found a real problem: the encode of
  Relay's vertical picture could not keep up, and the media server cut it off once (relay-pro #71 fixes it). A soak of
  120 s is too short to show it every time: it took 71 to 180 s.
- The same on `sha-bf77734`, with that fixed, 2026-12-24: 42 passed, 1 failed, 1 skipped. Nothing was cut off any more.
  For one minute another job on the machine left the server 3.3 to 3.9 cores, and the vertical stream went down to
  0.93x (`soak`). Since then CTD OBS runs at a lower priority than the streams (relay-pro #72): in such a minute it
  draws fewer pictures, and both streams keep up.
- Real CTD OBS, `sha-dab3463`, `SIM_CAMERA=cam720`, 120 s soak, with `SIM_SLICE` on 12 cores while other work used 2 of
  them, 2026-12-24: 51 passed, 0 failed, 1 skipped (all three parts together). CTD OBS drew 30 fps and none of 3601
  pictures was late; a camera's sound came 7 ms after its picture (`camera-sync`).
- The same on `sha-98e13f4` (ctd-obs #169, 2026-12-24) and on `sha-6171622` (ctd-obs #170, 2026-12-25), other work used 3
  cores: 51 passed, 0 failed, 1 skipped, both times. CTD OBS drew 30 fps and none of 3600 pictures was late; a camera's
  sound came 32 ms after its picture.
