# bench/: can a CPU-only server run headless OBS?

L4 of the Relay Pro Max build. A reproducible benchmark that answers one question for Juan: can a server with
**no GPU** (the production TrueNAS) composite and x264-encode **landscape 1920x1080@30 and vertical 1080x1920@30**
in real time with headless OBS, and how many cores does it take?

Results and the recommendation: **[RESULTS.md](RESULTS.md)**.

## What a run does

`run.py` builds everything from files in a fresh run directory, so nothing depends on a desktop OBS install's state:

- **Profile** (`basic.ini` + `recordEncoder.json`): canvas 1920x1080 at the run's fps, output 1080p or 720p
  (OBS's own GPU-side downscale, bicubic by default), NV12/709, x264 CBR 6000 kbps, keyframe every 2 s, high profile.
- **Scene collection** (`Bench.json`), a realistic show:
  - Camera A: looping 1080p30 H.264 file (full frame)
  - Camera B: looping 1080p30 H.264 file (picture-in-picture)
  - Camera C: 1080p30 H.264 over **SRT** from a local ffmpeg on 127.0.0.1 (picture-in-picture)
  - Lower third: PNG image overlay
  - Overlay: browser source (CEF) with an animated page (clock updating every frame, ticker, chat, moving glow),
    standing in for a CTD Overlay page
- **`obs/bench_canvas.py`**, an OBS script loaded by the collection:
  - turns the preview off;
  - starts the landscape recording (x264 settings from the profile) to a local `.mkv`;
  - optionally adds the **vertical canvas** with the libobs canvas API (OBS 31+), the way the CTD vertical
    canvas works: a 1080x1920 canvas reusing the same sources (decoded once), plus its own vertical overlay page,
    its own x264 encoder and its own local `.mkv`;
  - writes a stats row every second (render fps, frame time, lagged frames, frames out per output).
- **Headless display:** Xvfb, with Mesa **llvmpipe** doing OpenGL on the CPU (`LIBGL_ALWAYS_SOFTWARE=1`).
  OBS logs `Loading up OpenGL on adapter Mesa llvmpipe`.
- **Measurement:** after a warm-up, CPU time per thread is read from `/proc` at the start and end of the window
  (2-3 minutes in a real-time run) and grouped into components:

  | Component | Threads |
  | --- | --- |
  | compositing | `libobs: graphics` + `llvmpipe-N` (the scene render, scaling, NV12 conversion, readback) |
  | x264 landscape / x264 vertical | each output is started from a thread named `x264-land` / `x264-vert`; x264's workers inherit the name |
  | media decode | `av:h264:df*`, `mp_media_thread` (the ffmpeg sources) |
  | browser | the `obs-browser-page` processes and CEF threads |
  | video output threads, audio, OBS main/UI, other | the rest |

  Memory is the max PSS / RSS of OBS and its browser processes. Frames rendered = OBS's frame ticks minus lagged
  ticks (OBS repeats the last frame for a lagged tick). Encoder-skipped frames come from libobs'
  `video_output_get_skipped_frames` for each canvas (frames x264 dropped because it fell behind).

Nothing leaves the machine: outputs are local files, the SRT camera is on loopback, no stream keys exist.

## Two kinds of run

- **realtime**: canvases at 30 fps. Does this box keep up? Read render fps, lagged and skipped frames.
- **cost**: canvases at 5 fps, so the box is *not* saturated and CPU per frame per component is clean
  (x264 keeps the same bits per frame and the same 60-frame GOP as at 30 fps). `report.py` projects to 30 fps:
  per-frame work x 30 + per-second work (decode, audio). That's how a 4-core box (or a 2-core CI runner) can still
  say how many cores the real thing needs.

## Run it

Needs OBS 31+ with Python scripting and the browser source (the upstream PPA build has both), Xvfb, Mesa, FFmpeg
with SRT, Python 3.

```sh
# one run (~3 min): 1080p + vertical, veryfast, at 30 fps
python3 bench/run.py --run-dir /tmp/b/one --preset veryfast --land 1080 --vertical 1

# the full sweep (46 runs, ~2 h on 4 vCPU) + report
python3 bench/sweep.py --out /tmp/b/sweep --host-label "my NAS (8 cores)"
python3 bench/report.py /tmp/b/sweep
```

Useful flags (`run.py --help`): `--preset`, `--land 1080|720`, `--vertical 0|1`, `--lp-threads N`
(`LP_NUM_THREADS`), `--fps`, `--duration`, `--scale bicubic|bilinear|area|lanczos`, `--cam-res 1080|720`,
`--v-res 1080|720` (vertical 1080x1920 or 720x1280), `--no-avx2` (x264 `asm=AVX` + llvmpipe capped at SSE4.1, a
pessimistic stand-in for an AVX-only CPU),
`--scene a,b,c,img,web` (ablation), `--cpus 0-3` (pin to fewer CPUs to emulate a smaller box), `--obs /path/to/obs`.

**Your own footage:** the stand-in cameras are noisy test patterns, generated once into
`$BENCH_CACHE/assets-v2` (default `/tmp/ctd-bench/assets-v2`; `-720` for `--cam-res 720`). x264's cost depends on the picture. Drop real clips in
as `cam_a.mp4`, `cam_b.mp4` (1080p30 H.264 + AAC) and `cam_c.ts` (MPEG-TS) and they are used instead.

**On the NAS itself** (the number that matters): run the sweep in a throwaway container on the TrueNAS box while
nothing is live, e.g. an `ubuntu:24.04` container with this repo mounted, after installing OBS the same way
`.github/workflows/bench.yml` does.

## CI

`.github/workflows/bench.yml`: manual (pick kinds, presets, durations, runner label) and weekly (full sweep).
A pull request touching `bench/` runs a short smoke on one configuration. The report goes to the job summary;
results and OBS logs are uploaded as an artifact. Those are **GitHub-hosted runner numbers**: this repo is
private, so the standard runner is a small shared VM. They are a regression signal, not the sizing.

## OBS version, and switching to CTD OBS

Upstream OBS for Linux comes from the obsproject PPA (signed, key pinned in the workflow). The PPA currently
ships **OBS 32.2**, not 33; the canvas API and the render/encode paths measured here are the same.

Switch to CTD OBS once L1's image is published (`ghcr.io/itslimitlezz/relay-pro:max-sha-*`, OBS at
`/opt/ctd-obs/bin/obs`): `run.py --obs /opt/ctd-obs/bin/obs` inside the image. **Blocker today:** L1 builds CTD
OBS with `-DENABLE_SCRIPTING=OFF`, and this harness drives OBS through a Python script. Either a bench build with
scripting on, or a second driver (obs-websocket + the CTD vertical canvas' own config), is needed first.
