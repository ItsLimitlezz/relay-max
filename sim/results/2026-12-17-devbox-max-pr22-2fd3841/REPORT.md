# Dev machine run: pull request 22, build 2fd3841 (2026-12-17)

**Result: pass, and merged at this build. It met 2 of the 3 points of the merge bar as written. The CTO merged it over
the third point; see "Verdict".**

Image `relay-pro:max-local-2fd3841`, built on the dev machine, not published. relay-pro is b8658a5 (Relay-Pro pull
request 20: #16, #17 and the vertical's fixed frame rate). CTD OBS is 0.10.0 (298930d).

Machine: AVX, **no AVX2**, 16 GB of memory, no GPU. It had 8 cores for the build and the first gate runs. After a restart
at 20:03 UTC it had 12. **From then on, every run was held to 8 cores (`cpuset` 0-7)** so it compares with the earlier
runs.

Another project also uses this machine. The camera test and the switch rounds ran only after 5 quiet minutes: other
work under 0.8 of a core, and over 8 GB free. They were stopped and repeated if other work went over 0.8 of a core for a
minute. `queue-and-load.txt` has the load for each part.

## Gate

| Step | Result |
|---|---|
| shellcheck, entrypoint tests, obs-check parse | OK |
| Build | OK, 3 min 19 s |
| No-AVX2 check | OK, 68 s |
| Smoke test | OK, stopped in 4 s, 0 core dumps |
| Simulation, `SIM_OBS=1`, 300 s soak, no camera | PASS: 46 passed, 0 failed, 1 skipped |
| The same with `SIM_CAMERA=cam720`, 8-core limit, quiet machine | PASS: 48 passed, 0 failed, 1 skipped |
| E2E harness: unit tests 6 of 6, mode 1, mode 2 light, mode 2 defaults, step 3s early and later | pass |

Two earlier camera runs failed the soak, with lowest frame rates of 10.4 and 16.8 fps. Both ran before the 8-core limit
and the quiet rule, while the other project was using the machine heavily, so they are not counted. The no-camera run logged 11
kernel illegal-instruction events, all from the other project's tools, none from this image. `gate.txt` has the gate.

## Camera test: both images, same 8-core limit

| 300 s soak with a 720p camera | PR 22 (2fd3841) | PR 20 (a38319c) |
|---|---|---|
| Result | PASS, 48 / 0 / 1 | PASS, 48 / 0 / 1 |
| Lowest frame rate, lowest speed | 30.1 fps, 1.00x | 30.1 fps, 1.01x |
| Per destination, on average | 4,424 kbps | 4,338 kbps |
| Reconnects | 0 | 0 |
| CTD OBS skipped frames | 6 | 0 |
| Container CPU, average and highest | 425 %, 644 % | 384 %, 637 % |
| Memory, highest | 886 MiB | 1,020 MiB |
| Other work on the machine | 0.4 to 0.8 of a core for about 40 s | none |

The 6 skipped frames are about 0.07 % of the soak, and that other work may have caused them. PR 20's earlier camera
run averaged 427 %, so the CPU gap is within the spread between runs. The details are in `checks-cam720.txt` and
`checks-cam720-pr20-same-limit.txt`.

## Vertical starts

These checks use the image's own code with a moving picture. A start counts as bad when the encoder's frame rate or the
frames sent are more than 1 off 30, or when the vertical's bitrate is under 3,000 kbps. First data is the median.

| 30 starts each | Landscape rate unknown | Landscape known as 30 fps |
|---|---|---|
| PR 22 (2fd3841), 8-core limit, quiet | 0 bad; 3,996 to 4,123 kbps; first data after 2.6 s | 0 bad; 3,999 to 4,136 kbps; first data after 2.6 s |
| PR 20 (a38319c), earlier, 8-core machine | 0 bad; 4,042 to 4,197 kbps; first data after 3.2 s | 0 bad; 4,024 to 4,201 kbps; first data after 3.3 s |

There were also 30 starts through the real Relay, with CTD OBS restarted each time (`checks-30-starts.txt`). Result:
PASS, vertical 3,971 to 4,108 kbps, landscape 4,529 to 4,619 kbps. In the last 1.5 minutes other work used up to 10
cores. That may have touched the last 3 or 4 starts, and they passed.

## Switch rounds (step 3s), paired

**Run at reduced size: 960x540 and 540x960 at 25 fps.** These are the seconds until Relay's vertical is back after the
vertical canvas is switched off. "Early" is in the first seconds; "later" is 10 s after both inputs were online. The two
images take turns.

| Round | Early: PR 20 | Early: PR 22 | Later: PR 20 | Later: PR 22 |
|---|---|---|---|---|
| 1 | 9.0 | 3.9 | 4.7 | 3.9 |
| 2 | 6.0 | 4.2 | 5.0 | 3.9 |
| 3 | 5.0 | 3.9 | 5.0 | 3.9 |
| 4 | 5.2 | 3.1 | 5.0 | 3.9 |
| 5 | 5.0 | 4.1 | 5.0 | 4.0 |

The landscape stayed up in every round. Other work used 0.7 to 1.0 of a core for about 30 s, during round 1 later
(PR 22) and round 2 early (PR 20). The first try of this part was stopped for load and repeated.

**PR 20's early switch is bimodal: it takes either about 9 to 10 s or about 5 s.** In the first paired run (against
e522be0), 3 of 5 rounds were slow; here, 1 of 5. PR 22 holds steady at 3.1 to 4.2 s in both runs. Across all 10 early
pairs the gains are 6.2, 5.1, 5.1, 5.1, 2.1, 1.8, 1.8, 1.1, 1.0 and 0.9 s, a median of about 2 s. The logs don't show
what puts PR 20 in its slow case.

## Verdict

The merge bar had three points:
- PR 22's camera test passes, and is no worse than PR 20's under the same limit.
- 0 bad starts of 60.
- An early-switch gain of 3 s or more in the paired rounds.

| Point | As written |
|---|---|
| Camera test | Met. The only difference is 6 skipped frames. |
| Starts | Met: 0 bad of 60, and 0 of 90 with the CTD OBS restarts. |
| Early-switch gain of 3 s | Not met: the median is about 2 s. |

**The CTO merged PR 22 anyway, on 17 December 2026 at 2fd3841 (main 04af385).** The reasons given:
- The 3 s bar came from a noisy baseline.
- PR 22 was faster in 10 of 10 pairs.
- It removes PR 20's slow case of 9 to 10 s and holds a steady 3 to 4 s.
- It had 0 bad starts in 90 and passed the camera test.

Not covered: a GPU, full-size canvases in step 3s, bonded sending, real platforms.
