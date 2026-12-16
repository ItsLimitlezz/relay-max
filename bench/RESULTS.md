# Bench results: headless OBS on a CPU-only server

**Question (PLAN.md, question 1 for Juan):** can a server with no GPU composite and x264-encode landscape
1920x1080@30 and vertical 1080x1920@30 in real time with headless OBS (Mesa llvmpipe under Xvfb)?

**Measured on:** a Claude Code cloud container with **4 vCPU** (Intel Xeon @ 2.10 GHz, 15 GB). **This is not a CI
runner.** GitHub-hosted runner numbers come from `.github/workflows/bench.yml` (weekly + manual) and appear in that
workflow's job summary, labelled as runner numbers. Software: upstream OBS **32.2.0** (obsproject PPA; 33 isn't in
the PPA yet), Mesa 25.2 llvmpipe (LLVM 20, 256-bit), x264 via OBS, Ubuntu 24.04. Date: 2026-12-16.
Scene: 3 cameras (two 1080p30 files and one 1080p30 over local SRT), a PNG lower third, and an animated browser
overlay, plus the vertical canvas with its own browser overlay. Method and how to reproduce: [README.md](README.md). Raw numbers: [results/2026-12-16-cloud-4vcpu/](results/2026-12-16-cloud-4vcpu/).

## What to tell Juan

**No. The production TrueNAS as a CPU-only box can't run server mode.** (The 8-core E5 target is covered in its own section below: 1080p30 + vertical doesn't fit there either.) Real time with both canvases needs
**about 16 cores of this class at 100%, and 18–21 with the headroom a live show needs**. A typical NAS CPU has
4–8 cores, often slower ones. On the 4-vCPU test box, OBS rendered **3.5 frames a second out of 30** with both
canvases, and 7–9 with landscape only.

- **The bottleneck is not x264. It's OBS drawing the scene in software.** Compositing on llvmpipe costs
  ~0.38 CPU-seconds per frame with both canvases, which is ~11.5 cores at 30 fps. x264 veryfast adds ~1.3 cores per
  output, decode ~0.8, the browser overlay ~0.5. Faster x264 presets save only ~2–3 cores. Dropping landscape
  to 720p saves nothing, because OBS's bicubic downscale on llvmpipe costs more than the smaller encode saves.
- **What fits on a CPU, and what doesn't:**

  | Configuration (3 cameras + overlays) | Cores needed @30 fps | Minimum cores (25 % headroom) | Fits a 4–8 core NAS? |
  | --- | --- | --- | --- |
  | Landscape 1080p + vertical, veryfast | 15.7 | 21 | no |
  | Landscape 1080p + vertical, superfast / ultrafast | 12.8–13.7 | 18–19 | no |
  | Landscape 1080p + vertical, 720p camera feeds | 12.8 | 18 | no |
  | Landscape 1080p only, any preset | 9.3–9.6 | 13 | no |
  | Landscape 1080p only, 720p camera feeds | 8.4 | 12 | no |
  | Landscape 1080p, one camera, no overlays | 4.7 | 7 | barely, on 8 |

  "Cores" means cores like these 2.1 GHz server vCPUs. A current desktop core at ~5 GHz does roughly 1.5–2x the
  work. Low-power NAS cores (Atom, N-series, embedded Ryzen) do the same or less. Even a 16-core desktop CPU is only
  "maybe" for the full show. llvmpipe also has to split each frame across that many threads and finish it inside
  33 ms. On this box it rendered a frame in ~184 ms with 4 threads, so real-time scaling at 12+ threads is
  **unproven**. Before buying anything, run `bench/sweep.py` on the actual machine (README: "On the NAS itself").
- **What will work:**
  1. **A GPU, even a small one.** Scene drawing is cheap on any GPU, and the encodes can move to hardware too (Quick
     Sync / VAAPI, or NVENC on NVIDIA). First check whether the NAS CPU has an **Intel iGPU**: many Core, Pentium and
     N-series CPUs do (most Xeons and non-G Ryzens don't). If it does, it can be handed to the TrueNAS app
     (`/dev/dri`). An NVIDIA card can be passed to TrueNAS apps too. Caveats: Xvfb can only do llvmpipe, so CTD OBS
     headless would need a GPU-backed headless display (e.g. EGL on the render node). The image also needs the GPU
     driver bits (Mesa iris / NVIDIA). That is Lucia's and L1's call, and **not measured here**.
  2. **Hybrid mode (already works):** CTD OBS on the production PC with its GPU, Relay Pro on the NAS. That's the
     way to run shows until server mode has a GPU.
  3. **A separate small box with a GPU** (e.g. a mini PC with a recent Intel iGPU) as the server-mode OBS host,
     next to the NAS.
- **Memory is not the problem:** 0.9–1.2 GB (PSS) for landscape only, 1.2–1.8 GB with the vertical canvas (fits the 15 GiB target).

## The first target box: 8-core Xeon E5-2690 class, no AVX2, no GPU

The CTO's first real target: 8 cores (Xeon E5-2690 class, ~2.9 GHz, AVX but **no AVX2**), 15 GiB RAM, no swap,
no GPU. **Nothing here ran on that box, and nothing ran in CI.** Every number in this section is a **projection**
from runs on the 4-vCPU cloud container:

- **Measured (4-vCPU container):** CPU per frame for each configuration below, and the cost of having no AVX2,
  emulated:
  - x264 with `asm=AVX` (exact): x264 ~1.14x;
  - llvmpipe capped at SSE4.1 (`GALLIUM_OVERRIDE_CPU_CAPS=sse4.1`, 128-bit), the **pessimistic** bound, because Mesa
    can't mask only AVX2: compositing 1.6–1.8x.

  Rows marked "no-AVX2 emulation" in the cost table.
- **Assumed:** one E5-2690 core (~3.3 GHz all-core turbo, about 35–40 % less work per clock than this host's
  newer Xeon) ≈ one core here. Hyper-Threading adds 0–50 %. So the box ≈ **10 cores of this class (range 8–12)**.
- **Projected:** cores needed = per-frame CPU x fps + per-second CPU. The range runs from native AVX2 (optimistic)
  to the SSE4.1 bound (pessimistic). CPU % is of the whole box at 10 effective cores.

| Configuration (3 camera feeds + image + browser overlays) | fps | Cores needed (this class) | Est. CPU % of the box | Verdict |
| --- | --- | --- | --- | --- |
| Landscape 1080p + vertical 1080x1920, veryfast (what was asked) | 30 | 15.7–25.0 | 157–250 % | **no** |
| Landscape 1080p + vertical 720x1280, superfast | 30 | 12.7–18.5 | 127–185 % | **no** |
| Landscape 1080p + vertical 720x1280, superfast, 720p feeds | 30 | 10.6–15.8 | 106–158 % | **no** |
| Landscape 1080p + vertical 720x1280, superfast, 720p feeds | 20 | 7.3–10.8 | 73–108 % | too tight |
| **Landscape 1080p + vertical 720x1280, superfast, 720p feeds** | **15** | **5.7–8.3** | **57–83 %** | **recommended (if anything)** |
| Landscape 1080p + vertical 720x1280, superfast, 1080p feeds | 15 | 6.9–9.8 | 69–98 % | too tight |
| Landscape 1080p only, superfast, 720p feeds (estimated from the veryfast run) | 30 | ~7.5–11.6 | ~75–116 % | only if llvmpipe on AVX1 lands near the optimistic end |

**For that box:**

- **Landscape 1080p30 plus vertical does not fit.** Even with every fallback it needs 106–158 % of the box.
- **Recommended settings, if CPU-only server mode is tried there anyway:**
  - landscape 1080p and vertical **720x1280**;
  - x264 **superfast** (veryfast costs ~1–1.5 cores more for no visible gain at these bitrates);
  - **both canvases at 15 fps**;
  - cameras sent in at **720p**.

  Estimated CPU is **57–83 %**, and 47–104 % if the box is worth 8–12 cores instead of 10. 15 fps is watchable for
  talk shows, not for fast motion. Fewer cameras or no browser overlay buys more: each 1080p camera costs ~40–55 ms
  of compositing per frame, and the overlay ~34 ms.
- **Fallbacks, in order:**
  1. Landscape only, 1080p30 superfast with 720p feeds (~75–116 %, verify on the box).
  2. Hybrid mode: OBS on the production PC. This works today.
  3. Give the server a GPU.
- **Before relying on any of this,** run the recommended configuration on the box itself. It runs at 15 fps for
  150 s and the summary line says whether it kept up:

  ```sh
  python3 bench/run.py --run-dir /tmp/b/e5 --fps 15 --preset superfast --v-res 720 --v-bitrate 4500 \
      --cam-res 720 --duration 150
  ```

  The SSE4.1 bound may be too pessimistic, and the scaling to 16 threads is unmeasured. Both can move the answer by
  tens of percent either way.

## Cores needed: cost model (canvases at 5 fps, projected to 30 fps)

At 5 fps the box isn't saturated, so CPU per frame per component is clean. x264 keeps the same bits per frame and
the same 60-frame GOP as at 30 fps. Projection: per-frame work x 30 + per-second work (decode, audio).
**Check:** the 30 fps runs (next section) measured compositing at 363 ms per rendered frame for 1080p + vertical and
247 ms for 1080p only, against 382 / 241 ms here. The model holds. Run-to-run noise is about ±10 % (e.g. superfast
vs ultrafast compositing, which should be equal).

| Configuration | Compositing ms/frame | x264 L ms/frame | x264 V ms/frame | Browser ms/frame | Decode + other (cores) | **Cores needed @30 fps** | **Minimum cores** |
|---|---|---|---|---|---|---|---|
| 1080p + vertical · veryfast | 382 | 42 | 44 | 18 | 1.02 | **15.7** | **21** |
| 1080p + vertical · veryfast · no-AVX2 emulation | 673 | 48 | 51 | 21 | 1.07 | **25.0** | **34** |
| 1080p · veryfast | 241 | 38 | – | 9 | 0.90 | **9.6** | **13** |
| 720p + vertical · veryfast | 387 | 21 | 38 | 16 | 0.90 | **14.9** | **20** |
| 720p · veryfast | 283 | 22 | – | 9 | 0.90 | **10.4** | **14** |
| 1080p + vertical · superfast | 341 | 18 | 20 | 16 | 0.89 | **12.8** | **18** |
| 1080p + vertical 720x1280 · superfast | 332 | 22 | 12 | 18 | 1.07 | **12.7** | **17** |
| 1080p + vertical 720x1280 · superfast · no-AVX2 emulation | 528 | 23 | 12 | 18 | 1.01 | **18.5** | **25** |
| 1080p · superfast | 249 | 19 | – | 9 | 0.93 | **9.3** | **13** |
| 720p + vertical · superfast | 429 | 13 | 23 | 18 | 1.02 | **15.6** | **21** |
| 720p · superfast | 297 | 12 | – | 9 | 0.95 | **10.5** | **15** |
| 1080p + vertical · ultrafast | 386 | 8 | 8 | 18 | 1.04 | **13.7** | **19** |
| 1080p · ultrafast | 261 | 8 | – | 9 | 0.98 | **9.4** | **13** |
| 720p + vertical · ultrafast | 436 | 4 | 8 | 17 | 1.04 | **15.1** | **21** |
| 720p · ultrafast | 307 | 4 | – | 9 | 0.99 | **10.6** | **15** |
| 720p + vertical · veryfast · bilinear scale | 357 | 23 | 40 | 16 | 0.94 | **14.1** | **19** |
| 1080p + vertical · veryfast · LP_NUM_THREADS=1 | 347 | 71 | 80 | 27 | 0.99 | **17.0** | **23** |
| 1080p + vertical · veryfast · LP_NUM_THREADS=2 | 375 | 48 | 51 | 20 | 0.99 | **16.0** | **22** |
| 1080p + vertical · veryfast · LP_NUM_THREADS=8 | 367 | 38 | 40 | 16 | 0.96 | **15.0** | **20** |
| 1080p + vertical · veryfast · 720p cameras | 293 | 42 | 45 | 17 | 0.77 | **12.8** | **18** |
| 1080p · veryfast · 720p cameras | 196 | 47 | – | 9 | 0.76 | **8.4** | **12** |
| 1080p + vertical · superfast · 720p cameras | 332 | 24 | 28 | 21 | 0.89 | **13.2** | **18** |
| 1080p + vertical 720x1280 · superfast · 720p cameras | 263 | 24 | 14 | 19 | 0.87 | **10.6** | **15** |
| 1080p + vertical 720x1280 · superfast · no-AVX2 emulation · 720p cameras | 441 | 24 | 13 | 18 | 0.83 | **15.8** | **22** |
| 1080p · veryfast · scene: img,web | 88 | 21 | – | 9 | 0.07 | **3.7** | **5** |
| 1080p · veryfast · scene: a,b,c | 190 | 35 | – | – | 0.91 | **7.7** | **11** |
| 1080p · veryfast · scene: img | 54 | 12 | – | – | 0.03 | **2.1** | **3** |
| 1080p · veryfast · scene: a | 109 | 34 | – | – | 0.31 | **4.7** | **7** |

ms/frame is CPU milliseconds per rendered frame. "scene:" rows are the ablation, landscape only: `img` is the
canvas plus lower third, `web` the browser overlay, `a` / `a,b,c` the cameras. So: base canvas + NV12 conversion +
readback ≈ 54 ms, the browser overlay +34 ms (a 1080p texture upload every frame), the first camera +55 ms, and each
further 1080p camera ~+40 ms (YUV → RGB conversion and the draw, all on the CPU). The LP_NUM_THREADS=1 and =2 rows
couldn't hold even 5 fps, so x264 encoded repeated frames there and their x264 columns are inflated. Read their
compositing column only.

### Where the CPU goes (1080p + vertical, veryfast)

Run `cost_veryfast_1080p_v1_lp0` (1080p + vertical · veryfast), rendering 4.9 fps:

| Component | Cores measured | Scales with | Projected cores @30 fps |
|---|---|---|---|
| compositing (graphics thread + llvmpipe) | 1.86 | frames | 11.46 |
| media decode (ffmpeg sources) | 0.84 | time | 0.84 |
| x264 vertical | 0.21 | frames | 1.33 |
| x264 landscape | 0.20 | frames | 1.25 |
| other OBS | 0.11 | time | 0.11 |
| browser (CEF) | 0.09 | frames | 0.53 |
| audio | 0.05 | time | 0.05 |
| video output threads | 0.02 | frames | 0.13 |
| OBS main/UI | 0.02 | time | 0.02 |
| **Total** | 3.40 | | **15.7** |

Cross-check, x264 alone: ffmpeg/libx264 on one 1080p30 stand-in camera, 6 Mbps CBR, measured on the same box costs
~30 ms/frame at veryfast, ~19 at superfast, ~8 at ultrafast. In OBS it's 38–44 / 18–20 / 8. That's the same
ballpark (the OBS composite has more detail).

## Real time on this host (canvases at 30 fps, 120 s measured after 15 s warm-up)

| Configuration | Real time? | Frames rendered /s (of 30) | Lagged % | Encoder-skipped % (L / V) | Compositing ms/frame | OBS CPU cores used | Memory PSS / RSS MB |
|---|---|---|---|---|---|---|---|
| 1080p + vertical · veryfast | **no** | 3.5 | 88 | 0.0 / 0.0 | 363 | 3.78 | 1764 / 2304 |
| 1080p · veryfast | **no** | 7.0 | 77 | 0.0 / – | 247 | 3.65 | 1173 / 1587 |
| 720p + vertical · veryfast | **no** | 3.9 | 87 | 0.0 / 0.0 | 397 | 3.69 | 1568 / 2108 |
| 720p · veryfast | **no** | 7.1 | 76 | 0.0 / – | 291 | 3.55 | 1011 / 1426 |
| 1080p + vertical · superfast | **no** | 4.1 | 86 | 0.0 / 0.0 | 369 | 3.69 | 1664 / 2203 |
| 1080p · superfast | **no** | 7.3 | 75 | 0.0 / – | 259 | 3.60 | 1116 / 1529 |
| 720p + vertical · superfast | **no** | 4.5 | 85 | 0.0 / 0.0 | 395 | 3.64 | 1439 / 1980 |
| 720p · superfast | **no** | 7.7 | 74 | 0.0 / – | 286 | 3.54 | 981 / 1396 |
| 1080p + vertical · ultrafast | **no** | 5.0 | 83 | 0.0 / 0.0 | 371 | 3.56 | 1296 / 1836 |
| 1080p · ultrafast | **no** | 8.5 | 71 | 0.0 / – | 252 | 3.50 | 987 / 1401 |
| 720p + vertical · ultrafast | **no** | 4.9 | 84 | 0.0 / 0.0 | 411 | 3.56 | 1247 / 1787 |
| 720p · ultrafast | **no** | 9.0 | 70 | 0.0 / – | 260 | 3.44 | 929 / 1343 |
| 720p + vertical · veryfast · bilinear scale | **no** | 3.8 | 87 | 0.0 / 0.0 | 376 | 3.73 | 1558 / 2097 |
| 1080p + vertical · veryfast · LP_NUM_THREADS=1 | **no** | 2.6 | 91 | 0.0 / 0.0 | 312 | 2.95 | 1781 / 2319 |
| 1080p + vertical · veryfast · LP_NUM_THREADS=2 | **no** | 3.4 | 89 | 0.0 / 0.0 | 341 | 3.51 | 1763 / 2302 |
| 1080p + vertical · veryfast · LP_NUM_THREADS=8 | **no** | 3.7 | 88 | 0.0 / 0.0 | 356 | 3.78 | 1744 / 2286 |
| 1080p + vertical · veryfast · 720p cameras | **no** | 3.7 | 88 | 0.0 / 0.0 | 311 | 3.83 | 1563 / 2103 |
| 1080p · veryfast · 720p cameras | **no** | 7.8 | 74 | 0.0 / – | 196 | 3.65 | 1008 / 1422 |

OBS counts a lagged tick in its frame total and repeats the last frame for it. So the output files still get ~30
fps, but mostly repeated frames. "Frames rendered" is the real number. Encoder-skipped stays 0 because x264 is never
the bottleneck here. It's mostly re-encoding repeated frames.

## llvmpipe thread count (1080p + vertical, veryfast)

| llvmpipe threads | Kind | Render fps | Avg render time ms | Compositing cores | Compositing ms/frame |
|---|---|---|---|---|---|
| default (= CPUs) | cost @5 fps | 4.9 | 184.1 | 1.86 | 382 |
| 1 | cost @5 fps | 2.5 | 395.8 | 0.87 | 347 |
| 2 | cost @5 fps | 4.1 | 242.2 | 1.54 | 375 |
| 8 | cost @5 fps | 4.9 | 168.6 | 1.81 | 367 |
| default (= CPUs) | realtime @30 fps | 3.5 | 288.2 | 1.27 | 363 |
| 1 | realtime @30 fps | 2.6 | 386.8 | 0.81 | 312 |
| 2 | realtime @30 fps | 3.4 | 297.5 | 1.15 | 341 |
| 8 | realtime @30 fps | 3.7 | 273.0 | 1.33 | 356 |

CPU per frame stays about the same with 1, 2, 4 or 8 llvmpipe threads (~310–380 ms). More threads shorten the
frame (396 → 242 → 184 ms from 1 → 2 → 4 threads) without adding work. On this box they compete with decode and
x264 for 4 vCPUs, so the scaling above 4 threads couldn't be measured here. Mesa's default (one thread per CPU) is
the right setting. Don't cap it.

## Caveats

- **Upstream OBS 32.2, not CTD OBS 33.** The paths measured (canvas render, NV12 conversion, x264, browser source)
  are the same. Rerun on L1's image once the harness can drive it: L1 currently builds CTD OBS without scripting
  (see README).
- **The stand-in cameras are noisy test patterns**, which is harder for x264 than most real footage. That doesn't
  change the answer, because compositing dominates. The README says how to rerun with real clips.
- **Not tested here:** the GPU path, a many-core box, Juan's actual NAS CPU, the 8-core E5 target (projected
  above from emulation).
