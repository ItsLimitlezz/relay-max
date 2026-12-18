# Dev machine run: pull request 22, first build e522be0 (2026-12-17)

**Result: held. The simulation and the camera test passed, but a new bitrate check found that Relay often made the
vertical at about 3 % of its bitrate. Build 2fd3841 fixes this; see its report.**

Machine: 8 cores (AVX, **no AVX2**), 15 GiB of memory, no GPU. Image `relay-pro:max-local-e522be0`, built there, not
published. relay-pro is ce2accf. Another project was also using the machine, and its load was not measured for these
runs.

## What passed

| Step | Result |
|---|---|
| Simulation, `SIM_OBS=1`, 300 s soak, no camera | PASS: main checks 39 passed, 0 failed, 1 skipped |
| The same with `SIM_CAMERA=cam720` | PASS: main checks 41 passed, 0 failed, 1 skipped |
| Paired switch rounds, step 3s, reduced size | pass, all 20 runs (below) |

## The bug: the vertical at about 130 kbps

relay-pro 9f4712d gives FFmpeg `-analyzeduration 1000000 -probesize 1000000` so that the vertical starts sooner. With
that, FFmpeg often reads the 30 fps landscape as 1,000 fps. The encoder then spreads the bitrate over 1,000 frames a
second, so the vertical goes out at about 110 to 130 kbps instead of 4,000, and looks blocky.

Each start ran the image's own code with a moving picture. A start counts as bad when the encoder's frame rate or the
frames sent are more than 1 off 30, or when the vertical's bitrate is under 3,000 kbps.

| 30 starts each | Landscape rate unknown | Landscape known as 30 fps |
|---|---|---|
| PR 20 (a38319c) | 0 bad; 4,042 to 4,197 kbps; first data after 3.2 s | 0 bad; 4,024 to 4,201 kbps; first data after 3.3 s |
| This build (e522be0) | **19 bad**; 112 to 4,135 kbps; first data after 8.3 s | **17 bad**; 111 to 4,085 kbps; first data after 8.3 s |

The details are in `vertical-starts.txt` and `vertical-starts-pr20.txt`. First data is the median.

The simulation's new `feed-starts` check (6 starts, with a 30 s soak to save time) caught it too. It fails a start
whose input stays under 75 % of its target for more than 10 s:

- This build: FAIL. The vertical was at 129 kbps in 3 of 6 starts (`checks-bitrate.txt`).
- PR 20: PASS, 4,036 to 4,101 kbps (`checks-bitrate-pr20.txt`).

## Switch rounds (step 3s)

**Run at reduced size: 960x540 and 540x960 at 25 fps.** These are the seconds until Relay's vertical is back after the
vertical canvas is switched off. "Early" is in the first seconds; "later" is 10 s after both inputs were online.

| Round | Early: PR 20 | Early: this build | Later: PR 20 | Later: this build |
|---|---|---|---|---|
| 1 | 10.1 | 3.9 | 5.0 | 3.9 |
| 2 | 9.1 | 4.0 | 4.7 | 4.0 |
| 3 | 9.0 | 3.9 | 5.0 | 3.2 |
| 4 | 5.0 | 4.0 | 5.0 | 4.0 |
| 5 | 5.0 | 3.2 | 5.0 | 3.9 |

The landscape stayed up in every round. The report for build 2fd3841 explains why PR 20's early times split between
about 9 s and about 5 s.

Not covered: a GPU, full-size canvases in step 3s, bonded sending, real platforms.
