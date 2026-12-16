# Dev machine test: Relay Pro Max test image with a stand-in for CTD OBS (2026-12-16)

**Result: 51 checks passed, 0 failed, 1 skipped.** The session stayed live for 600 s with the server's own CTD OBS as the source, with no reconnect.

> **This is the stand-in run.** The image under test holds a stand-in for CTD OBS: two ffmpeg test
> patterns and a small page. A pass proves the wiring between Relay Pro and CTD OBS. It says nothing
> about the real CTD OBS: its picture, its panels, or what it costs in CPU and memory.

## What was tested

- Image: `ghcr.io/itslimitlezz/relay-pro:max-stub-sha-e738946` (version 0.2.120, API 1.23, build e738946, linux/amd64).
- Machine: the dev machine, a virtual machine with 8 cores (AVX, **no AVX2**), 15 GiB of memory, no swap,
  no GPU, Ubuntu 24.04, Docker 29.
- Container: 10 GiB memory limit with the same value for memory plus swap, 2 GiB shared memory, all
  capabilities dropped, `no-new-privileges`, user 568, `RELAY_PRO_OBS=1`.
- Method: the sealed simulation as it was when this run was made. That copy is in [`as-run/`](as-run/);
  it is not the `sim/` on main today (see "Since this run"). Two containers from the image under test
  on a Docker network with no route outside. Nothing was published on the host. No real platform,
  account, key or viewer was involved. The admin was random, made at run time, and deleted with the
  instance data at the end.

```bash
# from as-run/
SIM_OBS=1 SIM_SHM=2gb ./run-sim.sh ghcr.io/itslimitlezz/relay-pro:max-stub-sha-e738946 600
```

## Since this run

Main changed while this report was being written (commit 6e1812c, pull request 7). Read the report with
that in mind:

- **Main's `sim/` now handles `SIM_OBS=1` its own way**, written against newer stand-in images. This
  pull request does not change `sim/`. The script that produced the numbers here is kept in `as-run/`,
  so the run can be repeated exactly.
- **Point 2 under "Three things for the CTO to decide" describes build e738946 only.** The message of
  commit 6e1812c says that from relay-pro max 68372ff Relay refuses the profile's own stream key on an
  input CTD OBS feeds. If so, the fight over a linked input is already closed in newer builds. This was
  not checked here: the run has not been repeated on a newer image.
- **`as-run/` expects the e738946 behaviour.** Its `obs-takeover` check expects an outside OBS to take the
  input, so it should fail on an image that refuses the key. Use `sim/` from main for newer images.
- **Checks that exist only in `as-run/`** and could be moved into main's script: `obs-proxy` (the `/obs/`
  page, API and WebSocket when signed in, signed out and with a foreign Origin), `obs-state` (CTD OBS's
  own two ports are closed to other machines), the CTD OBS health readings during the soak (frame rate,
  CPU, skipped frames, restarts), `obs-unlink` and `obs-relink` for both inputs, and `r-obs` (after a
  server restart CTD OBS feeds again and nothing goes live).

## CPU and memory

All figures are for the whole server container. 100 % is one core; the machine has 8.

| Moment | CPU and memory |
|---|---|
| Idle, session offline, stand-in sending both canvases | average 78 %, peak 96 % of one core; memory 338 MiB (12 samples over 1 minute, on the screenshot instance) |
| Live for 600 s, CTD OBS stand-in as the source, two destinations | average 86 %, peak 99 % of one core; memory up to 365 MiB (98 samples) |
| Live, simulated outside OBS as the source, two destinations | average 7 %, peak 8 % of one core; memory up to 236 MiB (9 samples) |
| One destination re-encoded to 540x960 with libx264 | average 68 %, peak 70 % of one core; memory up to 436 MiB (2 samples) |
| Whole run | average 70 %, peak 121 % of one core; memory up to 436 MiB (147 samples) |

Container state at the end: `oom=false restarts=0 exit=0`. Kernel events for illegal instruction or out of memory: 0.

These numbers are a floor. The stand-in encodes two test patterns with x264 and renders nothing. The real
CTD OBS composes scenes and browser sources, so it will cost more. The no-AVX2 result also covers only
Relay Pro, ffmpeg and MediaMTX, not the real CTD OBS program.

## What the run shows

1. **Live safety holds.** With CTD OBS on, a fresh instance has auto go-live off. CTD OBS fed both inputs
   and no session started until Go live was pressed, before and after a server restart. Turning auto
   go-live on without the confirm is refused (HTTP 409 `confirm_required`).
2. **CTD OBS feeds Relay by itself.** Both outputs arrived on the profile's inputs over the loopback
   (1280x720 and 720x1280, 30 fps, H.264 with AAC). Go live took 6 s. The fake platform received the right
   picture and sound for both.
3. **`/obs/` is closed unless signed in to Relay.** Signed out, the page redirects to sign-in and the API
   answers 401. The WebSocket is accepted only with a session and Relay's own Origin. CTD OBS's own two
   ports cannot be reached from another machine. The stand-in's control API cannot be reached through
   `/obs/` (404).
4. **A CTD OBS restart while live recovers.** A new process was feeding both inputs and both destinations
   were live again 7 s after the restart. The destinations dropped and reconnected in between.
5. **Linking works both ways.** Unlinked inputs stay free for an outside OBS and CTD OBS keeps running.
   Linked again, CTD OBS fed both inputs after 3 s and nothing went live.
6. **Everything else still passes on this image** with the simulated outside OBS as the source: the same
   checks that pass on `sha-b58e131`.

## Three things for the CTO to decide

1. **Turning auto go-live on goes live at once.** With the confirm, the session started 4 s after the
   switch, because CTD OBS was already sending. CTD OBS sends all the time, so on a profile it feeds the
   switch acts like the Go live button. The dashboard text says "go live the moment CTD OBS starts
   sending", which reads as a later moment. Either the confirm should say "this goes live now", or the
   switch should wait for the next time CTD OBS starts. Main's own `auto-go-live` check now expects the
   show to start at once, so the open part is the wording.
2. **An outside OBS and CTD OBS fight over a linked input (build e738946; see "Since this run").** An
   outside sender with the normal stream key
   took the landscape input after 1 s. The stand-in took it back and the outside sender was disconnected
   at 4 s. The newest sender wins in both directions, so the picture flips each time one of them
   reconnects. This was the stand-in; the real CTD OBS decides the timing by how its output reconnects.
   Options: refuse outside senders on a linked input, or let the outside sender hold the input until it
   leaves.
3. **The restart counter does not count a restart asked for by an admin.** After "Restart CTD OBS" the
   status still said 0 restarts. That may be intended (it counts crashes), but the card then shows
   "Restarts 0" right after a restart.

## Seen in the screenshots

- On the phone layout (390 px), the "Extra feeds" card heading on the dashboard overlaps its "How to send
  video to an extra feed" link. See the bottom of the phone picture of the CTD OBS card.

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
| `obs-state` CTD OBS runs inside the server under the supervisor | PASS | state running, switched on by the container setting, feeds profile "default", restarts 0; inside: obs running, 30 fps, cpu 3.2; its own two ports are closed to other machines |
| `obs-feeds` CTD OBS feeds both inputs by itself over the loopback | PASS | landscape h264 1280x720 + aac, fed by ctd-obs-server; vertical h264 720x1280 + aac, fed by ctd-obs-server |
| `obs-proxy` CTD OBS Web opens only through Relay and only when signed in | PASS | signed in: page 200, identity accepted, role admin; signed out: page redirects to sign-in, API 401; WebSocket: own page 101, no Origin 403, foreign Origin 403, signed out 401; stand-in control API HTTP 404 |
| `obs-no-auto-live` CTD OBS sending does not go live until someone presses Go live | PASS | CTD OBS fed both inputs for 15 s, the session stayed offline and the simulated platform received nothing; turning auto go-live on without the confirm is refused (409) |
| `obs-go-live` Go live with CTD OBS as the source: both destinations reach "live" | PASS | live after 6.1 s; session status live |
| `obs-platform-gets` Simulated platform receives the CTD OBS picture and sound | PASS | landscape: h264 1280x720@30 + aac 48000Hz 1ch; vertical: h264 720x1280@30 + aac 48000Hz 1ch |
| `obs-soak` CTD OBS as the source stays live for 600 s with no reconnects | PASS | 240 samples: lowest 30.1 fps, lowest speed 1.01x, average 2646 kbps per destination, 0 reconnects; CTD OBS reported 30 to 30 fps, cpu up to 3.2, 0 skipped frames, 0 restarts |
| `obs-restart` CTD OBS restarts while live: feeds return and destinations recover | PASS | a new CTD OBS process was feeding both inputs and both destinations were live 7 s after the restart; destinations dropped and reconnected; the platform keeps receiving |
| `obs-stop` Stop ends the session while CTD OBS keeps running | PASS | session offline; destination phases idle; simulated platform receives nothing; CTD OBS still running |
| `obs-auto-go-live` With the explicit confirm, auto go-live starts the session when CTD OBS sends | PASS | went live by itself right after the switch, because CTD OBS was already sending (4 s) |
| `obs-takeover` An outside OBS with the stream key on an input CTD OBS feeds | PASS | the outside OBS took the input after 1 s, then CTD OBS took it back and the outside OBS was disconnected at 4 s: the newest sender wins, so the two fight until the input is unlinked |
| `obs-unlink` Unlinking both inputs frees them for an outside OBS | PASS | both inputs offline and unmarked, and they stayed free; CTD OBS keeps running |
| `bad-key` A wrong stream key is refused | PASS | the sender was disconnected and no feed came online |
| `feeds-rtmp` Simulated OBS sends landscape and vertical over RTMP | PASS | landscape h264 1280x720@? + aac 3256 kbps; vertical h264 720x1280@? + aac 2807 kbps |
| `no-auto-live` Feeds arriving do not start the session while auto go-live is off | PASS | both feeds online for 15 s, the session stayed offline and the simulated platform received nothing (auto go-live off by default with CTD OBS on) |
| `test-mode` Test mode sends nothing to Custom RTMP destinations | PASS | start answered HTTP 200; destination phases disabled/disabled; simulated platform received nothing |
| `go-live` Session goes live and both destinations reach "live" | PASS | live after 5 s; session status live |
| `platform-gets` Simulated platform receives the right picture and sound | PASS | landscape: h264 1280x720@30 + aac 48000Hz 2ch; vertical: h264 720x1280@30 + aac 48000Hz 2ch |
| `soak` Stays live for 60 s with steady frame rate and no reconnects | PASS | 24 samples: lowest 30.7 fps, lowest speed 1.04x, average 2926 kbps per destination, 0 reconnects |
| `obs-drops` OBS feed drops and returns: destination waits, then recovers | PASS | feed gone -> "retrying"; vertical stayed live; back to live 8 s after the feed returned |
| `platform-drops` Platform drops and returns: destination retries, then recovers | PASS | platform gone -> "retrying"; OBS feeds stayed online; live again 6 s after it returned (most retries seen: 1) |
| `stop` Stop ends the session and the platform stops receiving | PASS | session offline; destination phases idle; simulated platform receives nothing |
| `auto-go-live` Auto go-live starts the session when OBS starts sending | PASS | live 8 s after OBS started sending, with nobody pressing Go live |
| `feeds-srt` Simulated OBS sends both feeds over SRT (encrypted) | PASS | landscape h264 1280x720; vertical h264 720x1280; address carries a passphrase: yes |
| `thumbnail` Dashboard thumbnails for both feeds | PASS | landscape 15 KB, vertical 41 KB; signed-out request refused (401) |
| `live-preview` Live preview (Watch) playlist for the landscape feed | PASS | playlist served, 6 lines |
| `pull-link` Pull link: read a feed back over RTMP and SRT; wrong and revoked keys refused | PASS | RTMP read h264 1280x720@30 + aac 48000Hz 2ch; SRT read h264 1280x720@30 + aac 48000Hz 2ch; wrong key refused; revoked link refused (limit 2 readers) |
| `transcode` A destination re-encoded smaller on the server CPU (no GPU) | PASS | platform receives h264 540x960@30 + aac 48000Hz 2ch; encoder libx264, speed ?x; working encoders: libx264, libx265, libsvtav1 |
| `guest-feed` Extra (guest) feed: make a slot and send to it | PASS | guest online: h264 960x540; limit 4 slots |
| `guest-route-out` Guest feed sent on to a custom RTMP target | PASS | loopback target refused (400); platform receives h264 960x540@30 + aac 48000Hz 2ch |
| `guest-route-in` Guest feed used as the profile's landscape input | PASS | landscape input now shows the guest picture (960x540); route and slot removed again |
| `api-token` API token: v1 answers with it, refuses without it and outside its scope | PASS | version 0.2.120, API 1.23, build e738946; 1 profile(s); no token 401; stream keys without the scope 403 |
| `studio` Studio (CTD Overlay) runs inside and is linked to Relay | PASS | Studio running, restarts 0; /studio/ signed in 200, signed out 401; connected app "CTD Overlay" 0.25.0 online |
| `token-revoke` A revoked API token stops working | PASS | the revoked token is refused (401) |
| `srtla` SRTLA receiver is up and every feed has a bonded address | PASS | receiver on UDP 5000, up to 4 bonded senders |
| `srtla-send` Bonded send over several links | SKIP | the image has no bonded sender (srtla_send), so this is not simulated; plain SRT covers the same key and passphrase path |
| `obs-in-server` CTD OBS inside the server (Relay Pro Max only) | PASS | switched on: state running, restarts since the server started 0; /obs/ signed in 200, signed out 401 |
| `obs-relink` Linking the inputs again makes CTD OBS the source again | PASS | CTD OBS fed both inputs again 3 s after linking; session still offline |
| `save-state` Remember settings for the restart check | PASS | 2 destinations and 2 stream keys noted (as fingerprints only) |
| `r-health` Server is healthy after a restart | PASS | version 0.2.120 |
| `r-setup` No new first-run setup after a restart | PASS | the admin account survived |
| `r-login` The same admin can sign in | PASS | signed in |
| `r-settings` Stream keys, SRT passphrase and destinations are unchanged | PASS | 2 destinations, both stream keys and the SRT passphrase identical; session offline |
| `r-obs` After a server restart CTD OBS runs and feeds again, and nothing goes live by itself | PASS | CTD OBS running and feeding both inputs 0 s into the check; auto go-live still off; session stayed offline for 15 s with the feeds online |

## Warnings in the server log

14 warning lines, no error lines. Each one was caused by a step of the test:

| Lines | Message | Cause |
|---|---|---|
| 2 | could not discover the public IP address | The network is sealed. Once at start, once after the restart. |
| 2 | first-run setup banner; new master key made | Fresh data folder. |
| 1 | setup attempt with a wrong setup code | The setup check tries a wrong code on purpose. |
| 2 | push exited (demuxing error), retrying | The check restarted CTD OBS while live; both destinations lost their source for a moment. |
| 2 | rejected media publish request (both inputs) | The check unlinked the inputs; the stand-in's next publish was refused, as it should be. |
| 1 | rejected media publish request | The wrong-stream-key check. |
| 1 | push exited (demuxing error), retrying | The check stopped the outside OBS feed on purpose. |
| 2 | push exited (platform closed the connection), retrying | The check stopped the fake platform on purpose. |
| 1 | rejected media read request | The pull-link check with a wrong key. |

## Screenshots

Taken from a second, separate instance of the same image on the dev machine: sealed Docker network, no
published port, fresh data folder, throwaway admin, test mode on, removed afterwards. The pictures are the
stated size; the red bar under each one is a label added afterwards and is not part of the product.

| Page | Desktop 1440x900 | Phone 390x844 at 2x |
|---|---|---|
| Dashboard | [desktop](screenshots/01-dashboard--desktop-1440x900.png) | [phone](screenshots/01-dashboard--phone-390x844-2x.png) |
| Dashboard: the "CTD OBS on this server" card | [desktop](screenshots/02-dashboard-ctd-obs-card--desktop-1440x900.png) | [phone](screenshots/02-dashboard-ctd-obs-card--phone-390x844-2x.png) |
| Settings | [desktop](screenshots/03-settings--desktop-1440x900.png) | [phone](screenshots/03-settings--phone-390x844-2x.png) |
| Settings: "CTD OBS on this server" | [desktop](screenshots/04-settings-ctd-obs--desktop-1440x900.png) | [phone](screenshots/04-settings-ctd-obs--phone-390x844-2x.png) |
| The `/obs/` page, signed in | [desktop](screenshots/05-obs-page-signed-in--desktop-1440x900.png) | [phone](screenshots/05-obs-page-signed-in--phone-390x844-2x.png) |

![Dashboard with the CTD OBS card, stand-in](screenshots/02-dashboard-ctd-obs-card--desktop-1440x900.png)

Blurred on purpose: the example addresses in Settings, the ingest addresses and keys on the OBS setup
tab, and the identity block on the `/obs/` page. The `/obs/` page is the stand-in's own page. The real
CTD OBS main view, Settings and Stats panels do not exist in this image, so there are no pictures of them.

## Not covered

- The real CTD OBS: main view, Settings and Stats panels, scene rendering, and its CPU and memory. No
  image with the real CTD OBS existed on 2026-12-16. Run `sim/` from main on a `max-sha-*` image when
  one exists.
- Newer stand-in images. This run was on build e738946 only.
- Bonded SRTLA sending: the image ships the receiver only.
- Real platforms: sign-in, chat, titles, stream keys from a platform.
- A stop while CTD OBS is on was not timed against the 60 s grace period.
