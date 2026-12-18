# Dev machine run: one codebase, Relay Max 5812ba6 and Relay Pro f4280a9 (2026-12-18)

**Result: PASS for both images.**

| Image | Result |
|---|---|
| Relay Max `relay-max:local-5812ba6` | PASS: build, no-AVX2, smoke, the smoke's negative check, 3 simulations, E2E |
| Relay Pro `relay-pro:local-f4280a9` | PASS: build, smoke, simulation, E2E mode 1, and nothing of the engine found |

Both images were built on the dev machine and not published.
- **Relay Max** is relay-max pull request 26 at 5812ba6. It pins relay-pro f4280a9 (Relay-Pro pull request 24) and sets
  `ENV RELAY_EDITION=max`. CTD OBS is 0.10.0 (9b2d03c).
- **Relay Pro** is built from relay-pro's own Dockerfile at f4280a9 with `CTD_OBS=none`.

**`sim/` is from main 6e3dfc3.** The files are byte-for-byte the same, with two exceptions, both local only and not
committed:
- `compose.yml` has one extra line on each of its two services, `cpuset: "0-7"`.
- `.gitignore` was not copied, and nothing reads it at run time.

Machine: 12 cores, about 20 GB of memory, AVX but **no AVX2**, no GPU. The simulations and the E2E harness were held to
8 cores: the simulations by that `cpuset`, the harness with `taskset -c 0-7`.

Another project also uses this machine. Each measured part started only after 5 quiet minutes: other work under 0.8 of a
core, over 8 GB free, and no other containers. A part would be stopped and repeated if other work went over 0.8 of a core
for a minute. No part was stopped this time. `queue-and-load.txt` has the load samples.

## The machine stopped during the run

The dev machine stopped uncleanly at about 02:38 UTC. It was in the first minute of the 720p camera simulation, which had
gone live after 6.1 s and shown the camera.
- The system log ends at 02:38:26. The next start needed a file-system recovery.
- The last load sample showed 17.7 GB free and no other work. The log shows no cause.

Nothing that had finished before the stop was run again:
- both builds
- the image checks
- the smoke test without `RELAY_EDITION`
- the no-camera simulation

The cut-off run's container, network and throwaway data were removed. The remaining parts started again at 17:18 UTC, in
the same order. `gate-first-run.txt` and `gate-resumed.txt` have the two halves.

## Gate: Relay Max 5812ba6

| Step | Result |
|---|---|
| shellcheck, entrypoint tests, obs-check parse | OK |
| Build | OK, 15 min 12 s from an empty cache; 1,112,610,622 bytes, title Relay Max |
| No-AVX2 check | OK, 76 s |
| Smoke test | OK in 21 s; stopped in 3 s with exit code 0; CTD OBS stopped cleanly; 0 core dumps |
| Smoke test on the same image with `RELAY_EDITION` emptied | Fails, as it must: "the image doesn't set RELAY_EDITION=max: Relay would run as Relay Pro, with no CTD OBS" |
| Simulation, `SIM_OBS=1`, 300 s soak, no camera | PASS: 46 passed, 0 failed, 1 skipped |
| The same with `SIM_CAMERA=cam720` | PASS: 48 passed, 0 failed, 1 skipped |
| The same with `SIM_CAMERA=cam1080` | PASS: 48 passed, 0 failed, 1 skipped, on the first try |
| E2E harness: unit tests, mode 1, mode 2 light, mode 2 defaults, step 3s early and later | All pass: unit tests 6 of 6, every mode exit 0, 0 routes out of the sealed network |

All three simulations ended with no out-of-memory kill, 0 restarts, exit code 0 and 0 kernel events. Settings survived a
restart each time. The one skip is bonded sending, which the image cannot simulate.

## Gate: Relay Pro f4280a9

| Step | Result |
|---|---|
| Build | OK, 2 min 32 s; 721,074,088 bytes, title Relay Pro |
| Smoke test | OK (`pro-smoke.txt`) |
| Simulation, no `SIM_OBS`, 300 s soak | PASS: 36 passed, 0 failed, 3 skipped (main 32 / 0 / 3, after the restart 4 / 0 / 0) |
| E2E harness: unit tests, mode 1 | Pass: unit tests 6 of 6, mode 1 exit 0, 0 routes out |
| Data folder after the simulation | 18 entries; 0 about the engine; 0 files whose content mentions it |

The simulation ended with no out-of-memory kill, 0 restarts, exit code 0 and 0 kernel events. Its soak: lowest 30.1 fps,
lowest speed 1.01x, 2,925 kbps per destination on average, 0 reconnects. With no CTD OBS in the server, the destinations
get the simulated OBS feeds as they are sent, so this rate is lower than Relay Max's. Earlier runs without CTD OBS
averaged 2,642 to 2,926 kbps. Relay used 10 % of a core on average and 66 % at most. Its memory was 432 MiB at most.

The 3 skips:
- the CTD OBS restart check, which needs CTD OBS in the server
- bonded sending
- "CTD OBS inside the server (Relay Max only)". Its reason: "not a Max image: the health check has no "obs" field".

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
| `/data` after the full simulation | 18 entries, 0 about the engine, 0 files that mention `ctd-obs`, `obs-websocket` or `RELAY_PRO_OBS` |

The simulation's obs-in-server skip says "/obs/ answers HTTP 200". That 200 is the fallback page in the table above.

**The first Relay Pro smoke test reported 2 failures. Both were bugs in the checks, not in the image.**
- The search of `/data` for "obs" matched `blobs`.
- `/obs/` answering 200 was taken as an engine page. It is the fallback page that every unknown path gets.

The checks were fixed and the smoke test run again: `pro-smoke.txt`. `gate-first-run.txt` still shows the 2 old failures.

### Screenshots against the production image

These are in `screenshots/`. `relay-pro-vs-prod.png` puts them side by side. The production image `sha-b58e131` was run
on the dev machine in the same sealed way. It is from before the Overlay merge.

Both images report version 0.2.120. Every difference is something Relay Pro already had since the Overlay merge:
- the name and tagline
- 5 more menu items: Live, Shows, Overlays, Templates and Media
- the "Overlays and shows" box in Settings
- API 1.22 → 1.23

The 13 Settings tabs are the same, and nothing of the engine shows. The "CTD OBS" and "CTD Relay Feed" hint text is
correct, because Relay Pro serves a desktop CTD OBS. The Settings shots have the app's example addresses in two fields;
those are blurred.

## Relay Max against 310b2de

310b2de is the rename build, which passed this gate before and was merged. No separate report was written for it. It ran
on the same machine with the same `sim/`, the same 8-core limit and the same quiet rule. Its E2E harness used relay-pro
3c16cdc.

| | 5812ba6 | 310b2de |
|---|---|---|
| Build | 15 min 12 s, empty cache | 6 min 58 s |
| Image size | 1,112,610,622 bytes | 1,112,603,620 bytes |
| No-AVX2 check | 76 s | 68 s |
| Smoke test | 21 s, stopped in 3 s | 20 s, stopped in 3 s |
| **No camera** | PASS, 46 / 0 / 1 | PASS, 46 / 0 / 1 |
| Lowest frame rate, lowest speed | 30.1 fps, 1.01x | 30.1 fps, 1.01x |
| Per destination, on average | 4,264 kbps | 4,266 kbps |
| CTD OBS skipped frames | 0 | 0 |
| Relay CPU, average and highest | 221 %, 343 % | 223 %, 387 % |
| Memory, highest | 845 MiB | 864 MiB |
| **720p camera** | PASS, 48 / 0 / 1 | PASS, 48 / 0 / 1 |
| Lowest frame rate, lowest speed | 30.1 fps, 1.00x | 30.1 fps, 1.00x |
| Per destination, on average | 4,439 kbps | 4,399 kbps |
| CTD OBS skipped frames | 0 | 0 |
| Relay CPU, average and highest | 417 %, 639 % | 417 %, 621 % |
| Memory, highest | 1,265 MiB | 880 MiB |
| **1080p camera** | PASS, 48 / 0 / 1, first try | PASS, 48 / 0 / 1, second try (the first was stopped for load) |
| Lowest frame rate, lowest speed | 30.1 fps, 1.01x | 30.1 fps, 1.01x |
| Per destination, on average | 4,362 kbps | 4,443 kbps |
| CTD OBS frame rate, skipped frames | 30 to 30 fps, 4 | 29.03 to 30 fps, 4 |
| Relay CPU, average and highest | 406 %, 649 % | 435 %, 671 % |
| Memory, highest | 972 MiB | 884 MiB |
| **Bitrate over 6 starts, all three runs** | landscape 4,534 to 4,621; vertical 4,030 to 4,097 kbps | landscape 4,538 to 4,618; vertical 3,971 to 4,106 kbps |
| **Step 3s, early** | 3.2 s | 4.2 s |
| **Step 3s, later** | 3.9 s | 3.9 s |

**Step 3s ran at reduced size in both builds: 960x540 and 540x960 at 25 fps.** Each is a single run, not paired rounds.
In pull request 22's paired rounds, step 3s ranged from 3.1 to 4.2 s, so the 1 s gap here is within that spread.

The 720p run's highest memory, 1,265 MiB, came near the end, during the restart checks. Its last sample was 650 MiB.
Pull request 20's camera run peaked at 1,020 MiB. The limit is 10 GiB.

## Numbers the load may have touched

| Part | Other work |
|---|---|
| No-camera simulation, Relay Pro simulation, Relay Pro E2E | none: 0.1 of a core at most |
| 720p camera | one 10 s sample at 1.3 cores, at 17:28:52, during the run. The run had 0 skipped frames. |
| 1080p camera | three samples: 1.3 cores at 17:41:23, at the start; 1.8 and 1.2 cores at 17:45:04 and 17:45:14, during the run. The 4 skipped frames may come from that, but 310b2de's 1080p run also skipped 4 with no load. |
| Relay Max E2E | one sample at 1.2 cores, at 18:01:56, during the last mode (step 3s later). That took 3.9 s, the same as 310b2de. |

No part was stopped. Other work never stayed over 0.8 of a core for a minute.

Not covered: a GPU, full-size canvases in step 3s, bonded sending, real platforms, and Relay Pro's E2E modes 2, which
need CTD OBS in the server.
