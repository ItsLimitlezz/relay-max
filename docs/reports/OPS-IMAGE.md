# OPS-IMAGE: Relay Pro Max image (PR #3), 2026-12-16

Status: PR #3 merged. Image built and tested on main, but **publishing the image tag is blocked** by a GHCR permission.

## What was merged
- PR #3 "L1: Relay Pro Max image, Relay Pro plus headless CTD OBS" merged with a merge commit, `4c0b6f0`, at 17:44:48 UTC.
- Head merged: `2926ae3`. All six checks green: check, Launcher checks, E2E harness (unit), E2E mode 1, E2E mode 2 (built image), Build/no-AVX2/smoke (amd64). The PR-side "Publish" job is skipped by design.

## Timeline (UTC)
| Time | Event |
| --- | --- |
| 15:12 | Watching starts on head `b32d61d`. |
| 15:27 | E2E mode 2 fails at step 3 (45 s timeout waiting for both profile feeds). CTD OBS outputs were never started. L1 and Lester notified. |
| 15:53 | Head `e3e17d3`: same failure. Holding. |
| 16:28 | Head `31ee282`: still step 3 (120 s). `/healthz` showed both outputs `stopped`. |
| 17:02 | Head `e1974b0`: step 3 passes (ctd-obs `00a3d5f`), step 4 fails from CPU starvation on the 2-core runner. |
| 17:24 | Head `2926ae3`: amd64 build failed once with a transient `mediamtx` download stall. L1 re-ran it (run 49855839520, attempt 2). |
| 17:44 | All checks green on `2926ae3`. PR merged (`4c0b6f0`). |
| 17:44 | Push to main starts the Image workflow (run 49863000012), so no manual dispatch was needed. |
| 18:28 | Image run: build, no-AVX2 check, smoke test and Launcher checks pass; **Publish `:max-sha-4c0b6f0` fails**. |

## Run URLs
- Image on main: https://github.com/ItsLimitlezz/ctd-live-server-pro/actions/runs/49863000012
- PR E2E mode 2 (first failure, step 3): https://github.com/ItsLimitlezz/ctd-live-server-pro/actions/runs/49827832494

## Blocker
Publish job, step "Build from the tested cache and push":

`failed to push ghcr.io/itslimitlezz/relay-pro:max-sha-4c0b6f0: denied: permission_denied: write_package`

The workflow already declares `packages: write` on the publish job, so the cause is the package's own settings. Needs a package owner to give this repository Write access to `ghcr.io/itslimitlezz/relay-pro` (Package settings, Manage Actions access), or to fix package ownership. Not a code change.

## Tag
`ghcr.io/itslimitlezz/relay-pro:max-sha-4c0b6f0` was **not** pushed. The "contains real CTD OBS" label was therefore not checked on a published image. The smoke and build jobs in the same run passed.

## Not done
- Mac Runner was **not** told to start (`run-sim.sh <tag> 600`, `SIM_OBS=1`, real-instance screenshots, CPU/memory). No tag exists yet.
- The CTO message bounced (elevated_session_untrusted_device); this branch is the record. Lester was notified.

## Next
After access is fixed: re-run the Publish job on run 49863000012 (or dispatch Image on main), confirm the tag and its title label, then message the Mac Runner and Lester with the full tag.

## Update 19:25 UTC
- Retried Publish for `4c0b6f0` at 18:34 UTC after access was reported granted: same `permission_denied: write_package`.
- Lester merged #10: main is `67e8fa6` (relay-pro `b92b6c4`, ctd-obs `8a69100`). **The product image to test is `ghcr.io/itslimitlezz/relay-pro:max-sha-67e8fa6`, not `max-sha-4c0b6f0`.**
- Image run for `67e8fa6` (https://github.com/ItsLimitlezz/ctd-live-server-pro/actions/runs/49881560977): build, no-AVX2, smoke and Launcher pass; Publish fails with the same `write_package` denial (19:24 UTC).
- Still needed: the package owner adds `ctd-live-server-pro` with Write under the `relay-pro` package's Manage Actions access. Then re-run the failed Publish job of run 49881560977, confirm the tag and its CTD OBS label, and message the Mac Runner and Lester.
- L1 will follow with a ctd-obs pin PR (Lucia's #85 plus a light CI profile), which will produce a later max-sha.

## Update 2026-12-16 19:31 UTC: published
- After the package access change, Publish for `67e8fa6` succeeded on attempt 2 of run 49881560977 (https://github.com/ItsLimitlezz/ctd-live-server-pro/actions/runs/49881560977), finished 19:31:22 UTC. "Published = tested" passed (image id `sha256:c30d003f9fcc...`).
- Tag: `ghcr.io/itslimitlezz/relay-pro:max-sha-67e8fa6` (main `67e8fa6`, relay-pro `b92b6c4`, ctd-obs `8a69100`).
- Label: `org.opencontainers.image.title` = "Relay Pro Max"; description names headless CTD OBS; the Dockerfile takes CTD OBS from ctd-obs's own stage (real build, not the stand-in).
- Not checked: an anonymous registry request returns 401 (package is private), so the tag was confirmed from the job log, not by pulling.
- Mac Runner and Lester were sent the tag and the `run-sim.sh <tag> 600` / `SIM_OBS=1` request.
- A later `max-sha` is expected after L1's ctd-obs pin PR (Lucia's #85 and a light CI profile).
