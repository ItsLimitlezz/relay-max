# Sealed-network simulation

> **Record only.** This folder is the simulation exactly as it was run for the report one level up
> (2026-12-16, image `max-stub-sha-e738946`). It is not the current simulation: for new runs use
> `sim/` at the top of the repository.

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

`SIM_OBS=1` turns on CTD OBS inside the server (Relay Pro Max images) and adds the CTD OBS checks
below. `SIM_SHM=2gb` and `SIM_MEM=10g` set the shared memory and the memory limit. `SIM_KEEP=1`
keeps the instance data and the test admin after the run. `SIM_ONLY=id,id` runs only the named
checks.

The script exits 0 and prints `RESULT: PASS` only when every check passes. Each run leaves
`runs/<time>/out/report.txt`, `report-main.json`, `report-after-restart.json` and, under `host/`,
the cleaned server log, CPU and memory samples and the container state.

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
- Transcoding on the CPU, guest feeds, guest routes out to RTMP and into a profile input.
- API tokens and the v1 API (no token, wrong scope and revoked token all refused).
- Studio (CTD Overlay) running inside and listed as a connected app.
- After a container restart: no new setup, same admin, same stream keys, same destinations.
- Host side: no out-of-memory kill, no illegal-instruction event, CPU and memory use.

With `SIM_OBS=1` these run first, with CTD OBS inside the server as the feed source:

- CTD OBS runs under the supervisor, its own two ports are closed to other machines, and it feeds
  both inputs by itself over the loopback.
- `/obs/` opens only through Relay and only when signed in: page, API and WebSocket, with the
  WebSocket refused without Relay's own Origin.
- Live safety: CTD OBS sending does **not** start a session until Go live is pressed, and turning
  auto go-live on without the explicit confirm is refused.
- Go live, picture and sound at the fake platform, and the long soak, all with CTD OBS as the
  source; the soak also watches CTD OBS itself (state, outputs, frame rate, restarts).
- CTD OBS restarts while live and the destinations recover; stop leaves CTD OBS running.
- Auto go-live with the confirm; an outside OBS on an input CTD OBS feeds; unlinking the inputs.

The inputs are then unlinked, so every check in the list above runs with the simulated outside OBS
on the same instance (its soak is capped at 60 s). At the end the inputs are linked again, and
after the container restart CTD OBS must run and feed again with nothing going live by itself.

## Things to know

- Relay skips Custom RTMP destinations in test mode, so the simulation goes live with test mode
  **off**. That is safe only because the network is sealed. The script also refuses to go on if any
  destination is not its own fake platform. Do not copy its settings to a real instance.
- The admin is random, made at run time, stored at mode 0600 in the run folder, never printed, and
  deleted with the instance data when the run ends.
- Keys, passphrases, tokens, setup codes and addresses are masked in every report and log.
- With `SIM_OBS=1` a fresh instance must have auto go-live **off** by default; the run fails if it
  is on.
- The test images tagged `max-stub-sha-*` hold a stand-in for CTD OBS (two ffmpeg test patterns and
  a small page). A pass on them proves the wiring between Relay and CTD OBS, not CTD OBS itself.

## Not covered

- Bonded SRTLA sending: the image ships the receiver only. The receiver and its addresses are
  checked.
- Real platforms (sign-in, chat, titles, stream keys from a platform).
- The real CTD OBS: its picture, its panels and what it costs in CPU and memory. Run this again on
  a `max-sha-*` image when one exists.
