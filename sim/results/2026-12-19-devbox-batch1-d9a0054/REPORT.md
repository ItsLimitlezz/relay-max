# Dev machine run: batch 1, Relay Max d9a0054 and Relay Pro 697f2f8 (2026-12-18/19)

**Result: PASS for both images.**

| Image | Result |
|---|---|
| Relay Max `relay-max:local-d9a0054` | PASS: build, no-AVX2, smoke, the smoke's negative check, 3 simulations, E2E with both step 3s |
| Relay Pro `relay-pro:local-697f2f8` | PASS: build, smoke, simulation, E2E mode 1, and nothing of the engine found |

Batch 1 is Lester's steps 2 to 5: the wording, Relay's page at `/obs/`, the Video chip with Settings › Health and logs,
and Settings › Video. The engine did not change.
- **Relay Max** is relay-max pull request 32 at d9a0054. It pins relay-pro 697f2f8 (Relay-Pro pull request 28) and
  ctd-obs 9b2d03c, the same engine as main. CTD OBS reports 0.10.0 (9b2d03c).
- **Relay Pro** is built from relay-pro's own Dockerfile at 697f2f8 with `CTD_OBS=none`.

Both images were built on the dev machine and not published. The baseline is the one-codebase gate, Relay Max 5812ba6
and Relay Pro f4280a9 (`../2026-12-18-devbox-onecode-5812ba6/`).

**`sim/` is from main 253a325.** Its code is byte for byte the same as main 6e3dfc3, which the baseline used; only report
folders were added in between. One local line differs and is not committed: `compose.yml` has `cpuset: "0-7"` on each of
its two services.

Machine: 12 cores, about 20 GB of memory, AVX but **no AVX2**, no GPU. The simulations and the E2E harness were held to
8 cores: the simulations by that `cpuset`, the harness with `taskset -c 0-7`. The machine did not restart during the run.

Another project also uses this machine. Each measured part started only after 5 quiet minutes: other work under 0.8 of a
core, over 8 GB free, and no other containers. A part was stopped and repeated if other work stayed over 0.8 of a core
for a minute. `queue-and-load.txt` has every load sample.

## Gate: Relay Max d9a0054

| Step | Result |
|---|---|
| shellcheck, entrypoint tests, obs-check parse | OK |
| Build | OK, 3 min 2 s from a warm cache; 1,112,631,329 bytes, title Relay Max |
| No-AVX2 check | OK, 60 s |
| Smoke test | OK in 23 s; stopped in 3 s with exit code 0; CTD OBS stopped cleanly; 0 core dumps |
| Smoke test on the same image with `RELAY_EDITION` emptied | Fails, as it must: "the image doesn't set RELAY_EDITION=max: Relay would run as Relay Pro, with no CTD OBS" |
| Simulation, `SIM_OBS=1`, 300 s soak, no camera | PASS: 46 passed, 0 failed, 1 skipped (main 40, after the restart 5, server log 1) |
| The same with `SIM_CAMERA=cam720` | PASS: 48 passed, 0 failed, 1 skipped, on the third try (see below) |
| The same with `SIM_CAMERA=cam1080` | PASS: 48 passed, 0 failed, 1 skipped, on the first try |
| E2E harness: unit tests, mode 1, mode 2 light, mode 2 defaults, step 3s early and later | All pass: unit tests 6 of 6, every mode exit 0, 0 routes out of the sealed network |

All three simulations ended with no out-of-memory kill, 0 restarts, exit code 0 and 0 kernel events. Settings survived a
restart each time. The one skip is bonded sending, which the image cannot simulate.

**The 720p camera simulation was stopped twice** because the other project used the machine: at 23:30 (13 of 51 samples
over 0.8 of a core, up to 8.5 cores) and at 23:39 (up to 7.5 cores). The guard removed only that run's own containers each
time. The third try, from 23:45, ran with other work at 0.2 of a core at most, and its numbers are the ones below.

## Gate: Relay Pro 697f2f8

| Step | Result |
|---|---|
| Build | OK, 9 s from a warm cache; 721,098,070 bytes, title Relay Pro |
| Smoke test | OK (in `gate-run.txt`) |
| Simulation, no `SIM_OBS`, 300 s soak | PASS: 36 passed, 0 failed, 3 skipped (main 32 / 0 / 3, after the restart 4 / 0 / 0) |
| E2E harness: unit tests, mode 1 | Pass: unit tests 6 of 6, mode 1 exit 0 in 50 s, 0 routes out |

The simulation ended with no out-of-memory kill, 0 restarts, exit code 0 and 0 kernel events. Its soak: lowest 30.1 fps,
lowest speed 1.01x, 2,923 kbps per destination on average, 0 reconnects. The 3 skips are the same as the baseline's: the
CTD OBS restart check, bonded sending, and "CTD OBS inside the server (Relay Max only)".

## Nothing of the engine in Relay Pro

| Check | Seen |
|---|---|
| `/healthz` | keys `ok`, `studio`, `version`; no `obs` |
| `RELAY_EDITION` in the image | not set |
| Page title | `Relay Pro`, no edition tag |
| `/obs/` | no page of its own: `/obs/`, `/obs/whoami` and a made-up path all return the same page, the app's fallback for unknown paths |
| `/api/obs/status` | 404 |
| Websocket upgrade on `/obs/ws` | answered `HTTP/1.1 200 OK` (that fallback page), not 101 |
| `/opt/ctd-obs` | not in the image |
| `/data` in the smoke test | 24 entries, 0 about the engine |
| `/data` after the full simulation | 9 files; 0 files that mention `ctd-obs`, `obs-websocket` or `obs_engine` |
| Screens | no Video chip, no Switcher, no Video or Health and logs tab; the OBS setup tab is there |

The gate's own search of the simulation's data folder printed "about the engine: 2". Both are `blobs` and `blobs/tmp`:
that search still matches "obs" inside `blobs`, the bug the baseline report describes. The smoke test's corrected search
found 0, and no file's content mentions the engine.

## Relay Max against 5812ba6

Same machine, same `sim/` code, same 8-core limit, same quiet rule. 5812ba6's figure is in brackets.

| | d9a0054 | 5812ba6 |
|---|---|---|
| Image size | 1,112,631,329 bytes | (1,112,610,622) |
| Build | 3 min 2 s, warm cache | (15 min 12 s, empty cache): not comparable |
| No-AVX2 | 60 s | (76 s) |
| Smoke | 23 s, stopped in 3 s | (21 s, stopped in 3 s) |
| No camera: checks | 46 / 0 / 1 | (46 / 0 / 1) |
| No camera: soak | 30.1 fps at 1.01x, 4,265 kbps, 0 skipped frames | (30.1 fps at 1.01x, 4,264 kbps, 0) |
| No camera: Relay CPU average / peak | 216 % / 402 % | (221 % / 343 %) |
| No camera: highest memory | 849 MiB | (845 MiB) |
| 720p: checks | 48 / 0 / 1 | (48 / 0 / 1) |
| 720p: soak | 30.1 fps at 1.01x, 4,431 kbps, 1 skipped frame | (30.1 fps at 1.00x, 4,439 kbps, 0) |
| 720p: Relay CPU average / peak | 421 % / 623 % | (417 % / 639 %) |
| 720p: highest memory | 881 MiB | (1,265 MiB) |
| 1080p: checks | 48 / 0 / 1, first try | (48 / 0 / 1, first try) |
| 1080p: soak | 30.1 fps at 1.01x, 4,440 kbps, CTD OBS 30 to 30 fps, 0 skipped frames | (30.1 fps at 1.01x, 4,362 kbps, 30 to 30 fps, 4) |
| 1080p: Relay CPU average / peak | 430 % / 635 % | (406 % / 649 %) |
| 1080p: highest memory | 881 MiB | (972 MiB) |
| Feed starts, all three runs | landscape 4,467 to 4,619, vertical 4,034 to 4,108 kbps | (4,534 to 4,621 and 4,030 to 4,097) |
| E2E step 3s, early / later | 3.2 s / 3.9 s | (3.2 s / 3.9 s) |

Relay Pro against f4280a9: 36 / 0 / 3 (36 / 0 / 3), 2,923 kbps (2,925), CPU 10 % average (10 %) and 91 % peak (66 %),
highest memory 392 MiB (432 MiB), image 721,098,070 bytes (721,074,088).

The baseline's 1,265 MiB at 720p was one sample during its restart checks. This run's highest is 881 MiB in all three
camera settings, and the last sample of each run was 630 to 641 MiB.

**The step 3s ran at reduced size**, as in the baseline: the E2E harness sends 960x540 and 540x960 at 25 fps.

## Numbers the load may have touched

| Part | Other work while it ran | What it may have touched |
|---|---|---|
| Relay Max no camera, 23:02 to 23:14 | 0.6 of a core on average; over 0.8 in 9 of 69 samples: 4.6 and 2.9 cores at 23:09:37 to 23:09:47, then 5.0 to 8.6 cores from 23:13:27 to 23:14:07, at the end of the run | the CPU peak (402 %), the memory peak (849 MiB at 23:12:43), and the lowest feed start (4,467 kbps); the soak itself passed with 30.1 fps at its lowest |
| Every other part, 23:45 to 00:43 | 0.2 of a core at most | nothing |

No part was stopped for memory. The lowest free memory seen was 16,598 MiB. Disk free after the run: 39.5 GB.

## Screenshots

These are in `screenshots/`, 1440 wide. Each image ran on its own network with no route out and no port on the host,
started as production starts it (1 GB shared memory, all capabilities dropped), in test mode, with a throwaway admin made
at random and removed with the container.

| File | What it shows |
|---|---|
| `max-d9a0054-2-dashboard.png` | Relay Max: the Video running chip next to Test mode; both inputs online from the Switcher; Auto go-live off, with the reason |
| `max-d9a0054-3-settings-video.png` | Settings › Video: Running, Restart video, Open the Switcher; and the finding below |
| `max-d9a0054-4-settings-health.png` | Settings › Health and logs: the engine's numbers, both outputs Sending, software rendering (no GPU), and Relay's masked log |
| `max-d9a0054-5-obs.png` | `/obs/` inside Relay: the Switcher, connected, sending at 30 fps |
| `pro-697f2f8-2-dashboard.png` | Relay Pro: no Video chip, no Switcher menu item; waiting for an OBS |
| `pro-697f2f8-3-settings.png` | Relay Pro Settings: 13 tabs with OBS setup, no Video or Health and logs |
| `*-1-sign-in.png` | the sign-in page of each, titled Relay Max and Relay Pro |

Blurred: in Relay Pro Settings, the app's example addresses in two fields; in Health and logs, three log lines (the
first-run setup code and two token IDs, see below).

## Found while taking the screenshots

These do not fail the gate. They are for Lester:
1. **Settings › Video, "Picture, encoder and sound"** says: "Couldn't read the video settings: This version of video has
   no settings to read here." The engine is 9b2d03c, unchanged in this batch, so this may be expected until the engine
   has those settings.
2. **Settings › Health and logs shows the first-run setup code in Relay's log.** The log view says "Addresses, keys and
   tokens are masked", and the line with "Setup code: …" is shown as it is. Two built-in token IDs are shown too. It is
   admin only and the code works once, but the masking does not cover it. The screenshot has those lines blurred.
3. In Health and logs, "Time to draw a frame", "Frames drawn late", "Frames encoded late", "Memory" and "Recording" show
   "–". These are the engine's new health numbers; 9b2d03c does not report them yet.
4. About 70 s after start, Health and logs showed 11 skipped frames and the Switcher "render lag 11", on software
   rendering. The 300 s soaks reported 0 to 1 skipped frames.

## Files

| File | What it is |
|---|---|
| `gate-run.txt` | the whole gate's output |
| `smoke-max.txt`, `no-avx2-max.txt` | Relay Max's smoke and no-AVX2 logs |
| `checks-max.txt`, `checks-max-cam720.txt`, `checks-max-cam1080.txt`, `checks-pro.txt` | each simulation's report |
| `cpu-memory-samples-*.csv` | Relay's CPU and memory every few seconds in each simulation: time, CPU, memory, processes |
| `e2e-max.txt`, `e2e-pro.txt` | the E2E harness output |
| `queue-and-load.txt` | the load samples every 10 s for the whole gate |

## Not covered

- Relay's own `/obs/` page for when the Switcher can't be shown. The engine was running, so `/obs/` showed the Switcher.
- The Video chip's other states (Starting, Problem), and opening Health and logs from the chip as a click.
- Bonded sending, a GPU, real platforms and real audiences.
