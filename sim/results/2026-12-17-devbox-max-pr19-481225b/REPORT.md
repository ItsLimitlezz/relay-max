# Dev machine run: pull request 19, build 481225b (2026-12-17)

**Result: pass. The new smoke check finds a CTD OBS that crashes while it stops; the old one did not.**

Machine: 8 cores (AVX, **no AVX2**), 15 GiB of memory, no GPU. Image `relay-pro:max-local-481225b`, built there, not published.

## The smoke check itself

| Case | Expected | Got |
|---|---|---|
| This build | pass | pass |
| Older build 7301372, whose CTD OBS crashes on stop ("Aborted (core dumped)") | fail | fail |
| The same older build with the smoke test from before this change | passes by mistake | passes by mistake |
| This build, with a crash forced by SIGABRT | fail | fail |
| Unit tests of the check | 9 of 9 | 9 of 9 |

## Gate

| Step | Result |
|---|---|
| Build | OK, 8 min 48 s |
| No-AVX2 check | OK, 112 s |
| Smoke test | OK |
| Simulation, `SIM_OBS=1`, 300 s soak | PASS: 45 passed, 0 failed, 1 skipped (no bonded sender in the image) |

- `soak`: CTD OBS 30 to 30 fps, 0 skipped frames, 4263 kbps per destination on average.
- Whole container: 249 % CPU on average, 466 % at most (800 % is the machine), 979 MiB of memory at most.
- At the end: `oom=false restarts=0 exit=0`, 0 kernel events for illegal instruction or out of memory.

All checks are in `checks.txt`. Not covered: a camera in the scene, a GPU, real platforms.
