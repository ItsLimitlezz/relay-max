# Dev machine run: the real CTD OBS in the server, build 67e8fa6 (2026-12-16)

**Result: 42 checks passed, 1 failed, 1 skipped. Not ready for a real show on a machine like this one.**
The session stayed live for 600 s with no reconnect, but CTD OBS itself rendered only 9 to 15 frames per second.

Three problems, most important first:

1. **Too slow without a GPU.** With landscape and vertical both on, CTD OBS renders 9 to 15 fps instead of 30 and
   the server uses about 7 of 8 cores.
2. **An input that is linked again stays silent.** After "unlink" and "link", CTD OBS does not send again until
   something else wakes it or it is restarted.
3. **CTD OBS crashes every time it is stopped**, 10 of 10 stops in two runs, and the server counts 0 crashes.

## What was tested

- Image: `ghcr.io/itslimitlezz/relay-pro:max-sha-67e8fa6`, digest `sha256:54291f40…f47d`. Title label "Relay Pro Max". Version 0.2.120, API 1.23,
  linux/amd64. This is the real headless CTD OBS, not the stand-in.
- Simulation: `sim/` from main at 67e8fa6, unchanged, with default container limits (1 GB shared memory, 10 GB memory).
- Machine: the dev machine of the earlier reports. 8 cores (AVX, **no AVX2**), 15 GiB of memory, no swap, no GPU.
- Sealed network, nothing published on the host, random admin deleted with the instance data at the end.

```bash
SIM_OBS=1 ./run-sim.sh ghcr.io/itslimitlezz/relay-pro:max-sha-67e8fa6 600
```

A 30 s trial of the same image ran first; its output is in `checks-trial-30s.txt`.

## 1. Too slow without a GPU

| Moment | CTD OBS frame rate | Whole server container (8 cores) |
|---|---|---|
| Feeding both inputs, session offline | 12.6 to 14.5 fps | average 7.1 cores, peak 7.1; memory 1.0 to 1.1 GiB (12 samples) |
| Live for 600 s, two destinations | 8.7 to 14.5 fps, 9898 skipped frames | average 7.0 cores, peak 7.2; memory up to 1143 MiB (98 samples) |
| One destination also re-encoded to 540x960 | not read | average 7.0 cores, peak 7.0; memory up to 1286 MiB (3 samples) |
| Both inputs unlinked, nothing sent | 30 fps | 6.6 to 6.8 cores; memory 680 MiB (4 samples) |
| Whole run | | average 6.6 cores, peak 7.2; memory up to 1286 MiB (154 samples) |

- The Stats panel says the same: 13.1 fps, 74.8 ms to render a frame (33 ms is the limit for 30 fps), 54 % of frames
  missed due to rendering lag, 0 skipped due to encoding lag (picture 03).
- The scene was the first-run one: a "Waiting for a camera" text and an empty feed source. No camera, no overlay and no
  browser source. A real show will cost more.
- Drawing alone nearly fills the machine: with nothing sent it reached 30 fps, but at about 6.7 cores. The log says
  "Mesa llvmpipe (software compositing)". When the two x264 encoders start, they compete with drawing for the same cores.
- Canvases: landscape 1280x720, vertical 1080x1920, both 30 fps.
- **The stream still reports 30 fps.** The destination gets 30 frames per second because OBS fills in
  missed frames by repeating the last one. Relay's own figures therefore look healthy (lowest 30.1 fps, speed 1.00x).
- No illegal-instruction event: the image runs on a processor without AVX2.

Not tried: landscape only, a smaller vertical canvas, a lower frame rate, or a machine with a GPU.

## 2. An input that is linked again stays silent

`obs-relink` failed in both runs (120 s timeout). `guest-route-in`, which hands the landscape input to a guest feed and
back, failed in the trial and passed in the full run, so there it depends on timing.

Repeated by hand on a separate instance:

| Time | Step | CTD OBS outputs | Inputs online |
|---|---|---|---|
| 4 s | Both inputs unlinked | live, then "unset" at 8 s | none |
| 37 s | Both inputs linked again | unset | none |
| 37 to 128 s | Waited | unset | none |
| 129 s | Added an extra feed, which makes Relay send the event `guest.feeds.changed` | unset | none |
| 131 s | | started again (CTD OBS log; the status page still said "unset") | **both** |

Cause, read in the source and matched by the CTD OBS log:

- When an input is unlinked, Relay gives CTD OBS no address for it and the plugin marks the output "unset". From then
  on it waits for an event or a restart (`supervised-core.h`, `sv_output_tick`).
- The plugin asks for the addresses again on `guest.feeds.changed`, `system.reset`, a new event stream, or a change of
  the profile's status (`sv_event_reasks_addresses`).
- Linking an input again (`setMarked` in `relay/server/src/media/obs-local.ts`) caused no such event in the test.

Possible fixes: Relay sends an event when the linked inputs change and the plugin asks again on it; or the plugin asks
again every few seconds while an output is "unset".

Until then: press "Restart CTD OBS", or add an extra feed. The stand-in image passes this check, so the stand-in does
not behave like the real one here.

## 3. CTD OBS crashes every time it is stopped

| Run | Stops | Ended by a crash | Exit code the server saw | Crashes shown |
|---|---|---|---|---|
| Trial, 30 s | 5 | 5 (4 abort, 1 segmentation fault) | 0 | 0 |
| Full, 600 s | 5 | 5 (5 abort) | 0 | 0 |

- It happens 1 to 2.5 s after the stop is asked for, at a stop, at "Restart CTD OBS" and at a server stop. Starting again
  always worked, and both inputs were fed again 6 to 9 s later.
- It stays hidden because the launcher (`server/ctd-obs-supervised.sh`) ignores how CTD OBS ended
  (`wait "$obs_pid" || true`) and then exits with 0. Only a warning line in the log shows it ("core dumped").
- Not checked: whether something is lost, such as settings changed just before the stop. No core file was kept.

## Seen in the screenshots

- The first-run picture shows two texts on top of each other: "CHOOSE A FEED" and "Waiting for a camera" (pictures 01
  and 04). This picture is what gets sent until a camera is added. On the vertical one the text is cut off at both sides.
- Phone, CTD OBS main view: the profile menu covers part of the TEST badge, and the "SENDING" timer covers the scene name
  (picture 01, phone).
- Phone, Stats: the "Dropped" column of the outputs table is cut off at the right edge (picture 03, phone).
- The empty gap on the phone's "CTD OBS on this server" card, reported on build 4db7357, is gone (picture 05, phone).

## What the simulation does not catch yet

- `soak` passes although CTD OBS rendered 9 to 15 fps: it reports that frame rate but has no lower limit for it.
- No check fails when CTD OBS crashes at a stop. `obs-restart-count` saw "crashes 0", because the server says 0.

## Checks

| Check | Result | What was seen |
|---|---|---|
| `sealed` Nothing outside is reachable from the test network | PASS | two outside connections and one outside name lookup all failed, as they must |
| `health` Server answers its health check | PASS | version 0.2.120, studio=running, obs=running |
| `setup` First-run setup creates the admin with the one-time code | PASS | wrong code refused (403), right code made the admin, second setup refused (409) |
| `auth` Sign-out, sign-in and the signed-out wall | PASS | signed in as an admin; signed-out read 401; change without CSRF token 403 |
| `ingest` OBS setup lists RTMP, SRT and SRTLA addresses for both feeds | PASS | RTMP on 1935, SRT on (port 8890), SRTLA on (port 5000) |
| `sink` Simulated platform starts (local MediaMTX, any publisher) | PASS | listening for RTMP on port 1935 inside the test network only |
| `destinations` Two Custom RTMP destinations point at the simulated platform | PASS | 2 destinations, both Custom RTMP to the simulated platform |
| `defaults` Fresh-instance defaults; auto go-live is off before OBS starts sending | PASS | session offline; auto go-live default is off; test mode default is off; left untouched, because off is the required default when CTD OBS is on |
| `bad-key` A wrong stream key is refused | PASS | a wrong key was disconnected, and so was the profile's own key: CTD OBS in the server is the one publisher of this input |
| `feeds-rtmp` Simulated OBS sends landscape and vertical over RTMP | PASS | fed by CTD OBS in the server, nothing sent from here: landscape h264 1280x720@? + aac 6130 kbps; vertical h264 1080x1920@? + aac 6231 kbps |
| `obs-state` CTD OBS runs inside the server under the supervisor | PASS | state running, switched on by the container setting, feeds profile "default", restarts 0, crashes 0; inside: 14.06 fps, cpu 84.2, both outputs live; its own two ports are closed to other machines |
| `obs-proxy` CTD OBS Web opens only through Relay and only when signed in | PASS | signed in: page 200; signed out: page redirects to sign-in, API 401; WebSocket: no Origin 403, foreign Origin 403, signed out 401, own page HTTP 101; identity and control API not checked (not the stand-in image) |
| `no-auto-live` Feeds arriving do not start the session while auto go-live is off | PASS | both feeds online for 15 s, the session stayed offline and the simulated platform received nothing (auto go-live off by default with CTD OBS on) |
| `test-mode` Test mode sends nothing to Custom RTMP destinations | PASS | start answered HTTP 200; destination phases disabled/disabled; simulated platform received nothing |
| `go-live` Session goes live and both destinations reach "live" | PASS | live after 6.1 s; session status live |
| `platform-gets` Simulated platform receives the right picture and sound | PASS | landscape: h264 1280x720@30 + aac 48000Hz 2ch; vertical: h264 1080x1920@30 + aac 48000Hz 2ch |
| `soak` Stays live for 600 s with steady frame rate and no reconnects | PASS | 240 samples: lowest 30.1 fps, lowest speed 1.00x, average 6016 kbps per destination, 0 reconnects; CTD OBS itself: 8.71 to 14.52 fps, cpu up to 85.9, 9898 skipped frames, 0 restarts |
| `obs-drops` OBS feed drops and returns: destination waits, then recovers | PASS | CTD OBS stopped -> destinations "waiting-for-feed/waiting-for-feed"; started again: both live 9 s later, the same show |
| `platform-drops` Platform drops and returns: destination retries, then recovers | PASS | platform gone -> "retrying"; OBS feeds stayed online; live again 6 s after it returned (most retries seen: 1) |
| `stop` Stop ends the session and the platform stops receiving | PASS | session offline; destination phases idle; simulated platform receives nothing |
| `auto-go-live` Auto go-live starts the session when OBS starts sending | PASS | refused without the confirmation (409, nothing changed); confirmed while CTD OBS was sending: still offline for 12 s, nothing at the platform; live by itself 9 s after CTD OBS was started again |
| `feeds-srt` Simulated OBS sends both feeds over SRT (encrypted) | PASS | CTD OBS in the server stopped and started: landscape h264 1280x720; vertical h264 1080x1920 over loopback SRT, no show started by itself; SRT passphrase on: yes |
| `obs-restart-count` Restart CTD OBS: the restart is counted, it is not a crash, and no show starts | PASS | restarts 0 -> 1, crashes 0 -> 0; a new process, both inputs fed again 7 s after the restart was pressed, no show started by itself |
| `thumbnail` Dashboard thumbnails for both feeds | PASS | landscape 10 KB, vertical 30 KB; signed-out request refused (401) |
| `live-preview` Live preview (Watch) playlist for the landscape feed | PASS | playlist served, 6 lines |
| `pull-link` Pull link: read a feed back over RTMP and SRT; wrong and revoked keys refused | PASS | RTMP read h264 1280x720@30 + aac 48000Hz 2ch; SRT read h264 1280x720@30 + aac 48000Hz 2ch; wrong key refused; revoked link refused (limit 2 readers) |
| `transcode` A destination re-encoded smaller on the server CPU (no GPU) | PASS | platform receives h264 540x960@30 + aac 48000Hz 2ch; encoder libx264, speed ?x; working encoders: libx264, libx265, libsvtav1 |
| `guest-feed` Extra (guest) feed: make a slot and send to it | PASS | guest online: h264 960x540; limit 4 slots |
| `guest-route-out` Guest feed sent on to a custom RTMP target | PASS | loopback target refused (400); platform receives h264 960x540@30 + aac 48000Hz 2ch |
| `guest-route-in` Guest feed used as the profile's landscape input | PASS | landscape handed to the guest picture (960x540) and given back to CTD OBS in the server (1280x720); route and slot removed again |
| `obs-unlink` Unlinked inputs are free for an outside OBS; CTD OBS keeps running | PASS | both inputs offline and unmarked, and they stayed free for 8 s; CTD OBS keeps running; an outside OBS with the profile's own key was accepted on the landscape input after 2 s |
| `obs-relink` Linking the inputs again makes CTD OBS the source again | FAIL | timed out after 120 s waiting for CTD OBS in the server to feed both inputs again |
| `api-token` API token: v1 answers with it, refuses without it and outside its scope | PASS | version 0.2.120, API 1.23, build 67e8fa6; 1 profile(s); no token 401; stream keys without the scope 403 |
| `studio` Studio (CTD Overlay) runs inside and is linked to Relay | PASS | Studio running, restarts 0; /studio/ signed in 200, signed out 401; connected app "CTD Overlay" 0.25.0 online |
| `token-revoke` A revoked API token stops working | PASS | the revoked token is refused (401) |
| `srtla` SRTLA receiver is up and every feed has a bonded address | PASS | receiver on UDP 5000, up to 4 bonded senders |
| `srtla-send` Bonded send over several links | SKIP | the image has no bonded sender (srtla_send), so this is not simulated; plain SRT covers the same key and passphrase path |
| `obs-in-server` CTD OBS inside the server (Relay Pro Max only) | PASS | switched on: health says obs="running", /obs/ signed in 200, signed out 401 |
| `save-state` Remember settings for the restart check | PASS | 2 destinations and 2 stream keys noted (as fingerprints only) |
| `r-health` Server is healthy after a restart | PASS | version 0.2.120 |
| `r-setup` No new first-run setup after a restart | PASS | the admin account survived |
| `r-login` The same admin can sign in | PASS | signed in |
| `r-settings` Stream keys, SRT passphrase and destinations are unchanged | PASS | 2 destinations, both stream keys and the SRT passphrase identical; session offline |
| `r-obs` After a server restart CTD OBS runs and feeds again, and nothing goes live by itself | PASS | CTD OBS running and feeding both inputs 2 s into the check; auto go-live still off; the session stayed offline for 15 s with the feeds online |

Container state at the end: `oom=false restarts=0 exit=0`. Kernel events for illegal instruction or out of memory: 0.
The server log has 16 warning lines and no error lines: 5 are the crashes above, the other 11 were caused by test steps
(sealed network, first setup, wrong code and keys on purpose, and the dropped-connection checks).

## Screenshots

Taken from a second, separate instance of the same image: sealed network, no published port, fresh data, throwaway admin,
test mode on, removed afterwards. The red bar under each picture is a label and not part of the product.

| Page | Desktop 1440x900 | Phone 390x844 at 2x |
|---|---|---|
| CTD OBS Web: main view | [desktop](screenshots/01-obs-main--desktop-1440x900.png) | [phone](screenshots/01-obs-main--phone-390x844-2x.png) |
| CTD OBS Web: Settings | [desktop](screenshots/02-obs-settings--desktop-1440x900.png) | [phone](screenshots/02-obs-settings--phone-390x844-2x.png) |
| CTD OBS Web: Stats | [desktop](screenshots/03-obs-stats--desktop-1440x900.png) | [phone](screenshots/03-obs-stats--phone-390x844-2x.png) |
| Relay dashboard | [desktop](screenshots/04-dashboard--desktop-1440x900.png) | [phone](screenshots/04-dashboard--phone-390x844-2x.png) |
| Relay dashboard: the "CTD OBS on this server" card | [desktop](screenshots/05-dashboard-ctd-obs-card--desktop-1440x900.png) | [phone](screenshots/05-dashboard-ctd-obs-card--phone-390x844-2x.png) |
| Relay Settings: "CTD OBS on this server" | [desktop](screenshots/06-relay-settings-ctd-obs--desktop-1440x900.png) | [phone](screenshots/06-relay-settings-ctd-obs--phone-390x844-2x.png) |

![CTD OBS Web main view, real CTD OBS](screenshots/01-obs-main--desktop-1440x900.png)

## Not covered

- A real camera, overlays or browser sources in the scene.
- Other canvas sizes or frame rates, and a machine with a GPU.
- Bonded SRTLA sending: the image ships the receiver only.
- Real platforms: sign-in, chat, titles, stream keys from a platform.
