# Bench report

Claude Code cloud container (4 vCPU), not a CI runner: Intel(R) Xeon(R) Processor @ 2.10GHz, 4 CPUs visible. OBS 32.2.0, renderer Mesa llvmpipe (LLVM 20.1.2, 256 bits).

## Cores needed (cost model, from runs at 5 fps)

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

ms/frame = CPU milliseconds spent per rendered frame. Cores needed = per-frame work x 30 + decode/other. Minimum cores = cores needed / 0.75, rounded up.

### Where the CPU goes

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

## Real time on this host (canvases at 30 fps)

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

Frames rendered = OBS's frame ticks minus lagged ticks (OBS repeats the last frame for a lagged tick, so the files still get ~30 fps of mostly repeated frames). Encoder-skipped = frames the x264 output dropped because it fell behind (libobs video_output_get_skipped_frames). Compositing ms/frame = graphics thread + llvmpipe CPU per rendered frame.

## llvmpipe thread count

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

