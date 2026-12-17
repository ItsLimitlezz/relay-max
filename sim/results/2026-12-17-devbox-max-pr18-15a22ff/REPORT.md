# Dev machine run: pull request 18, build 15a22ff (2026-12-17)

**Result: every gate check passes. The simulation gave 45 passed, 0 failed, 1 skipped. One limit remains: with a 1080p
camera and no GPU, CTD OBS draws about 26 to 27 frames per second, not 30.**

The three problems of build 67e8fa6 are gone: CTD OBS holds 30 fps in the soak, a linked input comes back by itself, and
CTD OBS stops without a crash.

## What was tested

- Source: 15a22ff, relay-pro 30141ff, ctd-obs e2609f4, ctd-live-source d97bed9, ctd-vertical-canvas ac84909, 0 changed files.
- Image: built on the dev machine as `relay-pro:max-local-15a22ff`, not published. CTD OBS reports 0.10.0 (e2609f4).
- Simulation: `sim/` of that commit plus the two checks of this pull request (25 fps floor in `soak`, `obs-clean-stop`).
- Machine: 8 cores (AVX, **no AVX2**), 15 GiB of memory, no swap, no GPU. Sealed network, throwaway admin.

## Gate

| Step | Result |
|---|---|
| shellcheck, entrypoint tests, obs-check parse | OK |
| Build | OK, 15 min 51 s |
| No-AVX2 check | OK |
| Smoke test | OK, stopped in 1 s without a crash |
| Simulation, `SIM_OBS=1`, 600 s soak | PASS: 45 passed, 0 failed, 1 skipped (no bonded sender in the image) |

| Check | Build 67e8fa6 | This build |
|---|---|---|
| `soak`: CTD OBS's own frame rate, no camera in the scene | 9 to 15 fps | 30 to 30 fps, 0 skipped frames |
| `obs-relink` | failed after 120 s | both inputs fed again after 6 s |
| `obs-clean-stop` | 5 of 5 stops crashed | 5 of 5 stops clean |
| `obs-vertical-by-relay` | not there yet | passes: H.264 720x1280 made by Relay from landscape |

Container at the end: `oom=false restarts=0 exit=0`, 0 kernel events for illegal instruction or out of memory.
All checks are in `checks.txt`.

## With a camera

The image's own defaults, fresh data for each round, 120 s each, one 30 fps camera in the scene. Cores are for the whole
container, out of 8.

| Camera | CTD OBS draws, average (lowest reading) | ms per frame | Cores | Vertical made by Relay |
|---|---|---|---|---|
| none | 30.0 fps (30.0) | 5.0 | 2.6 | 30 fps |
| 720p | 29.9 fps (28.1) | 23.0 | 5.9 | 30 fps |
| 1080p | **25.7 fps (17.8)** | 38.5 | 7.1 | 30 fps |
| 1080p, repeat with the frame counters | 26.8 fps (23.2) | 36.2 | 7.1 | 30 fps |
| 1080p, repeat without them | 26.7 fps (22.3) | 35.7 | 7.1 | not counted |

- The frame counters read both inputs during the round. The repeats show that they are not the cause.
- Relay's vertical carries 30 frames in every second, longest gap 34 ms. With a 1080p camera 10 to 14 % of them repeat
  the picture before, because CTD OBS did not draw a new one in time. Relay's status cannot show that.
- Relay's encode of the vertical costs 0.5 core without a camera and 1.1 to 1.2 cores with one.
- Build 67e8fa6 drew 10.2 fps with the same 1080p camera.

## Screenshots

From a separate throwaway instance in test mode, removed afterwards. The red bar is a label, not part of the product.

| Page | Desktop 1440x900 | Phone 390x844 at 2x |
|---|---|---|
| CTD OBS Web: main view | [desktop](screenshots/01-obs-main--desktop-1440x900.png) | [phone](screenshots/01-obs-main--phone-390x844-2x.png) |
| CTD OBS Web: Stats, "Software rendering (no GPU)" | [desktop](screenshots/02-obs-stats--desktop-1440x900.png) | [phone](screenshots/02-obs-stats--phone-390x844-2x.png) |
| Relay dashboard | [desktop](screenshots/03-dashboard--desktop-1440x900.png) | [phone](screenshots/03-dashboard--phone-390x844-2x.png) |
| The "CTD OBS on this server" card, "Vertical made by Relay from landscape (no graphics card)" | [desktop](screenshots/04-dashboard-ctd-obs-card--desktop-1440x900.png) | [phone](screenshots/04-dashboard-ctd-obs-card--phone-390x844-2x.png) |

Cosmetic: on the desktop Stats panel the header row of the Outputs table does not line up with its columns.

## Not covered

- A long soak with a camera, overlays or browser sources in the scene.
- The E2E harness on this machine, a machine with a GPU, bonded sending, and real platforms.
