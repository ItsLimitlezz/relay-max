#!/usr/bin/env python3
"""Run the benchmark matrix with bench/run.py, then write the report.

Two kinds of run per configuration:
  * realtime  - canvases at 30 fps: does this box keep up? (achieved fps,
                lagged/skipped frames)
  * cost      - canvases at --cost-fps (default 5): the box is not saturated, so
                CPU per frame per component is clean. report.py projects that to
                30 fps to give the cores each configuration needs.

Runs that already have a result.json are skipped, so an interrupted sweep resumes.
"""

import argparse
import itertools
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))

PRESETS = ["veryfast", "superfast", "ultrafast"]
LANDS = ["1080", "720"]
VERTICALS = [1, 0]


def plan(a):
    runs = []
    presets = a.presets.split(",")
    for kind in a.kinds.split(","):
        fps = 30 if kind == "realtime" else a.cost_fps
        dur = a.duration if kind == "realtime" else a.cost_duration
        for preset, land, vert in itertools.product(presets, LANDS, VERTICALS):
            runs.append(dict(kind=kind, preset=preset, land=land, vertical=vert, lp=0, fps=fps, dur=dur))
        # llvmpipe thread sweep on the full configuration (1080p + vertical, first preset).
        for lp in [int(x) for x in a.lp_threads.split(",") if x.strip().isdigit()]:
            runs.append(dict(kind=kind, preset=presets[0], land="1080", vertical=1, lp=lp, fps=fps, dur=dur))
        # 720p with a cheaper downscale filter than OBS's default bicubic.
        runs.append(dict(kind=kind, preset=presets[0], land="720", vertical=1, lp=0, fps=fps, dur=dur,
                         scale="bilinear"))
        if a.extras:
            # 720p camera feeds instead of 1080p.
            for vert in VERTICALS:
                runs.append(dict(kind=kind, preset=presets[0], land="1080", vertical=vert, lp=0, fps=fps,
                                 dur=dur, cam="720"))
            # Scene ablation (landscape only): what each element costs.
            if kind == "cost":
                # Fallbacks for a smaller box, and an AVX-only (no AVX2) CPU emulated (cost runs only;
                # the emulated box can't hold 5 fps, so 3).
                for extra in (dict(preset="superfast", v_res="720"),
                              dict(preset="superfast", v_res="720", cam="720"),
                              dict(preset="superfast", cam="720"),
                              dict(preset=presets[0], no_avx2=True, fps=3),
                              dict(preset="superfast", v_res="720", no_avx2=True, fps=3),
                              dict(preset="superfast", v_res="720", cam="720", no_avx2=True, fps=3)):
                    run = dict(kind=kind, land="1080", vertical=1, lp=0, fps=fps, dur=dur)
                    run.update(extra)
                    runs.append(run)
                for scene in ("img", "img,web", "a", "a,b,c"):
                    runs.append(dict(kind=kind, preset=presets[0], land="1080", vertical=0, lp=0, fps=fps,
                                     dur=dur, scene=scene))
    return runs


def name(r):
    n = "%s_%s_%sp_v%d_lp%d" % (r["kind"], r["preset"], r["land"], r["vertical"], r["lp"])
    n += "_" + r["scale"] if r.get("scale", "bicubic") != "bicubic" else ""
    n += "_v720" if r.get("v_res") == "720" else ""
    n += "_cam" + r["cam"] if r.get("cam") else ""
    n += "_scene-" + r["scene"].replace(",", "+") if r.get("scene") else ""
    n += "_noavx2" if r.get("no_avx2") else ""
    return n


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", required=True, help="results directory (one sub-directory per run)")
    ap.add_argument("--kinds", default="cost,realtime")
    ap.add_argument("--presets", default=",".join(PRESETS))
    ap.add_argument("--lp-threads", default="1,2,8", help="extra llvmpipe thread counts to sweep ('none' = skip)")
    ap.add_argument("--duration", type=int, default=120, help="measured seconds, realtime runs")
    ap.add_argument("--cost-fps", type=int, default=5)
    ap.add_argument("--cost-duration", type=int, default=90, help="measured seconds, cost runs")
    ap.add_argument("--warmup", type=int, default=15)
    ap.add_argument("--host-label", default="", help="e.g. 'GitHub-hosted runner' (goes into the report)")
    ap.add_argument("--extras", type=int, default=1, choices=[0, 1],
                    help="also run 720p camera feeds and the scene ablation")
    ap.add_argument("--only", default="", help="run only configurations whose name contains this")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    runs = [r for r in plan(a) if a.only in name(r)]
    print("%d runs" % len(runs))
    failed = []
    for i, r in enumerate(runs, 1):
        d = os.path.join(a.out, name(r))
        if os.path.exists(os.path.join(d, "result.json")):
            print("[%d/%d] %s: done already" % (i, len(runs), name(r)))
            continue
        cmd = [sys.executable, os.path.join(HERE, "run.py"), "--run-dir", d, "--label", name(r),
               "--preset", r["preset"], "--land", r["land"], "--vertical", str(r["vertical"]),
               "--lp-threads", str(r["lp"]), "--fps", str(r["fps"]), "--duration", str(r["dur"]),
               "--warmup", str(a.warmup), "--scale", r.get("scale", "bicubic"),
               "--cam-res", r.get("cam", "1080"), "--scene", r.get("scene", "a,b,c,img,web"),
               "--v-res", r.get("v_res", "1080"), "--v-bitrate", "4500" if r.get("v_res") == "720" else "6000"]
        if r.get("no_avx2"):
            cmd.append("--no-avx2")
        print("[%d/%d] %s" % (i, len(runs), " ".join(cmd[2:])), flush=True)
        if a.dry_run:
            continue
        p = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        if p.returncode:
            failed.append(name(r))
            print("   FAILED: %s" % p.stderr.strip().splitlines()[-1:] if p.stderr else "   FAILED", flush=True)
        else:
            # Keep only small files: drop the recordings.
            subprocess.run(["rm", "-rf", os.path.join(d, "out")])
    if not a.dry_run:
        cmd = [sys.executable, os.path.join(HERE, "report.py"), a.out, "--out", os.path.join(a.out, "REPORT.md")]
        if a.host_label:
            cmd += ["--host-label", a.host_label]
        subprocess.run(cmd, check=False)
    if failed:
        print("failed runs: %s" % ", ".join(failed))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
