# Dev machine rerun: newest Max test image (stand-in CTD OBS) with main's simulation (2026-12-16)

**Result: 36 checks passed, 1 failed, 1 skipped.** The session stayed live for 600 s with the
server's own CTD OBS as the source, with no reconnect. The one failure is the simulation's own
`auto-go-live` check as it was at main 3a71b22: it was out of date for this build (see "The one failure").

> **This is still the stand-in.** The image under test holds a stand-in for CTD OBS: two ffmpeg test
> patterns and a small page. A pass proves the wiring between Relay Pro and CTD OBS. It says nothing
> about the real CTD OBS: its picture, its panels, or what it costs in CPU and memory.

## What was tested

- Image: `ghcr.io/itslimitlezz/relay-pro:max-stub-sha-4db7357`. Its title label reads "Relay Pro Max (test image, stand-in CTD OBS)".
  Version 0.2.120, API 1.23, build 4db7357, linux/amd64. The CTO named it as the head of relay-pro max.
- Simulation: `sim/` from main at 3a71b22, unchanged.
- Machine, container limits and method: the same as in the first report,
  [`../2026-12-16-devbox-max-stub/REPORT.md`](../2026-12-16-devbox-max-stub/REPORT.md). The dev machine has
  8 cores (AVX, **no AVX2**), 15 GiB of memory, no swap and no GPU. The network was sealed, nothing was
  published on the host, and the random admin was deleted with the instance data at the end.

```bash
SIM_OBS=1 SIM_SHM=2gb ./run-sim.sh ghcr.io/itslimitlezz/relay-pro:max-stub-sha-4db7357 600
```

## The one failure

`auto-go-live` at 3a71b22 turned auto go-live on with the confirmation and waited 90 s for the show to
start at once. On this build the show does not start. The dashboard now says: "Turn it on to go live the
next time CTD OBS starts sending; turning it on never starts a show by itself" (picture 01). So the
product changed and the check was out of date. Main's check was corrected in pull request 8 (f3cb23f)
while this run was going.

**Recheck with the corrected check:** the same image was run again with `sim/` from main at f3cb23f
(30 s soak). Result: 37 passed, 0 failed, 1 skipped. `auto-go-live` passed: "refused without the
confirmation (409, nothing changed); confirmed while CTD OBS was sending: still offline for 12 s, nothing
at the platform; live by itself 6 s after CTD OBS was started again". The full output is in
[`checks-recheck-f3cb23f.txt`](checks-recheck-f3cb23f.txt). The 600 s run was not repeated with it.

## The first report's points on this build

| First report (build e738946) | On build 4db7357 |
|---|---|
| 1. Turning auto go-live on with the confirmation went live at once | Closed. The session stays offline after the switch; see "The one failure". |
| 2. An outside OBS and CTD OBS took a linked input from each other | Closed. `bad-key` passes: a wrong key is disconnected, and so is the profile's own key. The feed cards say "Another OBS with this profile's stream key is refused here; unlink to send from another OBS" (picture 01). |
| 3. The restart counter stayed at 0 after an admin restart | Changed, not rechecked. The card shows "Restarts 0 (0 crashes)" and the status API has a `crashes` count (picture 02). Main's simulation has no check that restarts CTD OBS and reads the counter. |
| Phone layout: the "Extra feeds" heading overlapped its link | Gone (picture 06). |

New on this build, seen in the screenshots: on the phone layout the dashboard card "CTD OBS on this
server" has an empty gap of about 150 px between its subtitle and the status row (picture 02, phone).

## CPU and memory

All figures are for the whole server container. 100 % is one core; the machine has 8.

| Moment | This run (4db7357) | First run (e738946) |
|---|---|---|
| Idle, session offline, stand-in sending both canvases | average 76 %, peak 92 % of one core; memory 337 MiB (12 samples over 1 minute, on the screenshot instance) | average 78 %, peak 96 %; 338 MiB |
| Live for 600 s, CTD OBS stand-in as the source, two destinations | average 82 %, peak 99 % of one core; memory up to 365 MiB (98 samples) | average 86 %, peak 99 %; up to 365 MiB |
| One destination re-encoded to 540x960 with libx264 | average 129 %, peak 130 % of one core; memory up to 559 MiB (3 samples) | average 68 %, peak 70 %; up to 436 MiB |
| Whole run | average 83 %, peak 130 % of one core; memory up to 559 MiB (136 samples) | average 70 %, peak 121 %; up to 436 MiB |

The re-encoding row is not like for like. In this run CTD OBS in the server was the source during that
check, so its own encoding is in the figure. In the first run the source was the simulated outside OBS,
which runs in the other container.

Container state at the end: `oom=false restarts=0 exit=0`. Kernel events for illegal instruction or out of memory: 0.

These numbers are a floor. The stand-in encodes two test patterns with x264 and renders nothing. The real
CTD OBS composes scenes and browser sources, so it will cost more. The no-AVX2 result also covers only
Relay Pro, ffmpeg and MediaMTX, not the real CTD OBS program.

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
| `feeds-rtmp` Simulated OBS sends landscape and vertical over RTMP | PASS | fed by CTD OBS in the server, nothing sent from here: landscape h264 1280x720@? + aac 2677 kbps; vertical h264 720x1280@? + aac 2513 kbps |
| `no-auto-live` Feeds arriving do not start the session while auto go-live is off | PASS | both feeds online for 15 s, the session stayed offline and the simulated platform received nothing (auto go-live off by default with CTD OBS on) |
| `test-mode` Test mode sends nothing to Custom RTMP destinations | PASS | start answered HTTP 200; destination phases disabled/disabled; simulated platform received nothing |
| `go-live` Session goes live and both destinations reach "live" | PASS | live after 5.1 s; session status live |
| `platform-gets` Simulated platform receives the right picture and sound | PASS | landscape: h264 1280x720@30 + aac 48000Hz 1ch; vertical: h264 720x1280@30 + aac 48000Hz 1ch |
| `soak` Stays live for 600 s with steady frame rate and no reconnects | PASS | 240 samples: lowest 30.1 fps, lowest speed 1.00x, average 2647 kbps per destination, 0 reconnects |
| `obs-drops` OBS feed drops and returns: destination waits, then recovers | PASS | CTD OBS stopped -> destinations "waiting-for-feed/waiting-for-feed"; started again: both live 6 s later, the same show |
| `platform-drops` Platform drops and returns: destination retries, then recovers | PASS | platform gone -> "retrying"; OBS feeds stayed online; live again 6 s after it returned (most retries seen: 1) |
| `stop` Stop ends the session and the platform stops receiving | PASS | session offline; destination phases idle; simulated platform receives nothing |
| `auto-go-live` Auto go-live starts the session when OBS starts sending | FAIL | timed out after 90 s waiting for the session to go live once auto go-live was confirmed |
| `feeds-srt` Simulated OBS sends both feeds over SRT (encrypted) | PASS | CTD OBS in the server stopped and started: landscape h264 1280x720; vertical h264 720x1280 over loopback SRT, no show started by itself; SRT passphrase on: yes |
| `thumbnail` Dashboard thumbnails for both feeds | PASS | landscape 16 KB, vertical 44 KB; signed-out request refused (401) |
| `live-preview` Live preview (Watch) playlist for the landscape feed | PASS | playlist served, 6 lines |
| `pull-link` Pull link: read a feed back over RTMP and SRT; wrong and revoked keys refused | PASS | RTMP read h264 1280x720@30 + aac 48000Hz 1ch; SRT read h264 1280x720@30 + aac 48000Hz 1ch; wrong key refused; revoked link refused (limit 2 readers) |
| `transcode` A destination re-encoded smaller on the server CPU (no GPU) | PASS | platform receives h264 540x960@30 + aac 48000Hz 1ch; encoder libx264, speed ?x; working encoders: libx264, libx265, libsvtav1 |
| `guest-feed` Extra (guest) feed: make a slot and send to it | PASS | guest online: h264 960x540; limit 4 slots |
| `guest-route-out` Guest feed sent on to a custom RTMP target | PASS | loopback target refused (400); platform receives h264 960x540@30 + aac 48000Hz 2ch |
| `guest-route-in` Guest feed used as the profile's landscape input | PASS | landscape handed to the guest picture (960x540) and given back to CTD OBS in the server (1280x720); route and slot removed again |
| `api-token` API token: v1 answers with it, refuses without it and outside its scope | PASS | version 0.2.120, API 1.23, build 4db7357; 1 profile(s); no token 401; stream keys without the scope 403 |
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

## Warnings in the server log

12 warning lines, no error lines. Each one was caused by a step of the test:

| Lines | Message | Cause |
|---|---|---|
| 2 | could not discover the public IP address | The network is sealed. Once at start, once after the restart. |
| 2 | first-run setup banner; new master key made | Fresh data folder. |
| 1 | setup attempt with a wrong setup code | The setup check tries a wrong code on purpose. |
| 1 | rejected media publish request | The wrong-stream-key check. |
| 2 | push exited (demuxing error), retrying | `obs-drops` stopped CTD OBS while live; both destinations lost their source for a moment. |
| 2 | push exited (platform closed the connection), retrying | `platform-drops` stopped the fake platform on purpose. |
| 1 | rejected media read request | The pull-link check with a wrong key. |
| 1 | rejected media publish request | `guest-route-in` unmarked the landscape input; the stand-in's next publish there was refused, as it should be. |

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
| Dashboard: the "Extra feeds" card | not taken | [phone](screenshots/06-dashboard-extra-feeds--phone-390x844-2x.png) |

![Dashboard on build 4db7357, stand-in](screenshots/01-dashboard--desktop-1440x900.png)

Blurred on purpose: the example addresses in Settings, the ingest addresses and keys on the OBS setup
tab, and the identity block on the `/obs/` page. The `/obs/` page is the stand-in's own page. The real
CTD OBS main view, Settings and Stats panels do not exist in this image, so there are no pictures of them.

## Not covered

- The real CTD OBS: main view, Settings and Stats panels, scene rendering, and its CPU and memory. No
  `max-sha-*` image with the real CTD OBS had reached the dev machine when this was written.
- A CTD OBS restart while live, the `/obs/` WebSocket rules, unlinking both inputs, and CTD OBS after a
  server restart: main's simulation at 3a71b22 has no checks for these. They passed on build e738946 in
  the first report.
- Bonded SRTLA sending: the image ships the receiver only.
- Real platforms: sign-in, chat, titles, stream keys from a platform.
- A stop while CTD OBS is on was not timed. The run script stops the server with a 30 s limit; the
  container ended with exit code 0.
