# Dev machine run: pull request 20, build a38319c (2026-12-17)

**Result: pass. The image's CTD OBS is 298930d, and every step of the gate passes with and without a camera.**

Machine: 8 cores (AVX, **no AVX2**), 15 GiB of memory, no GPU. Image `relay-pro:max-local-a38319c`, built there, not
published. relay-pro is 30141ff.

## Gate

| Step | Result |
|---|---|
| shellcheck, entrypoint tests, obs-check parse | OK |
| Build | OK, 7 min 47 s |
| No-AVX2 check | OK, 59 s |
| Smoke test, and pull request 19's version of it | OK, 0 core dumps |
| Simulation, `SIM_OBS=1`, 300 s soak, no camera | PASS: 45 passed, 0 failed, 1 skipped |
| The same with `SIM_CAMERA=cam720` | PASS: 47 passed, 0 failed, 1 skipped |
| E2E harness: unit tests, mode 1, mode 2 light, mode 2 defaults | pass |
| E2E step 3s, reduced size (see below) | pass, twice |

| Soak | No camera | 720p camera |
|---|---|---|
| CTD OBS draws | 30 to 30 fps | 30 to 30 fps |
| Skipped frames | 0 | 1 |
| Per destination, on average | 4262 kbps | 4400 kbps |
| Container CPU, average and highest | 245 %, 451 % | 427 %, 655 % |
| Memory, highest | 989 MiB | 1021 MiB |

At the end of both runs: `oom=false restarts=0 exit=0`, 0 kernel events.

## Step 3s: the vertical canvas switched off live

**Run at reduced size: 960x540 and 540x960 at 25 fps.** The machine has no GPU, so the vertical canvas was forced on.

| Switched off | Relay's vertical is back after |
|---|---|
| In the first seconds | 10.1 s |
| 10 s after both inputs were online | 5.0 s |

The landscape stayed up in both. Five more rounds of each are in the report for pull request 22.

Not covered: a GPU, full-size canvases in step 3s, bonded sending, real platforms.
