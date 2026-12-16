#!/usr/bin/env python3
"""One benchmark run of headless OBS on a CPU-only box.

Builds an OBS config (global/user ini, profile, scene collection) from scratch in
a run directory, starts Xvfb (Mesa llvmpipe software GL), a local SRT camera,
and OBS with --startrecording. After a warm-up it measures for --duration
seconds: render fps, lagged/skipped frames, encoder skipped frames, CPU per
component (per-thread, from /proc) and memory. Writes <run-dir>/result.json.

Nothing leaves the machine: the outputs are local files and the SRT camera is
on 127.0.0.1.
"""

import argparse
import glob
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import time
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
CLK = os.sysconf("SC_CLK_TCK")


# ---------------------------------------------------------------- assets

def gen_assets(assets_dir, cam_w=1920, cam_h=1080):
    """Generate the stand-in cameras and overlay image (cached)."""
    os.makedirs(assets_dir, exist_ok=True)
    shutil.copy(os.path.join(HERE, "assets", "overlay.html"), assets_dir)

    def ff(out, args):
        if os.path.exists(out):
            return
        tmp = out + ".tmp" + os.path.splitext(out)[1]
        subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y"] + args + [tmp], check=True)
        os.rename(tmp, out)

    # Cameras: moving test patterns with temporal noise, so x264 sees something
    # closer to camera footage than a flat synthetic pattern. 1080p30 H.264 + AAC.
    enc = ["-c:v", "libx264", "-preset", "veryfast", "-b:v", "8M", "-g", "60", "-pix_fmt", "yuv420p",
           "-c:a", "aac", "-b:a", "128k", "-t", "30", "-shortest"]
    ff(os.path.join(assets_dir, "cam_a.mp4"),
       ["-f", "lavfi", "-i", "testsrc2=size=%dx%d:rate=30," % (cam_w, cam_h) + "noise=alls=8:allf=t+u",
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000"] + enc)
    ff(os.path.join(assets_dir, "cam_b.mp4"),
       ["-f", "lavfi", "-i", "testsrc=size=%dx%d:rate=30," % (cam_w, cam_h) + "hue=h=120,noise=alls=8:allf=t+u",
        "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000"] + enc)
    ff(os.path.join(assets_dir, "cam_c.ts"),
       ["-f", "lavfi", "-i", "smptehdbars=size=%dx%d:rate=30," % (cam_w, cam_h) + "rotate=a=t/3:fillcolor=black,noise=alls=8:allf=t+u",
        "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000"] + enc + ["-f", "mpegts"])
    ff(os.path.join(assets_dir, "lower_third.png"),
       ["-f", "lavfi", "-i",
        "color=c=black@0.0:s=1920x1080,format=rgba,"
        "drawbox=x=80:y=840:w=1150:h=150:color=0x1e90ffd0:t=fill,"
        "drawbox=x=80:y=990:w=760:h=46:color=0x101020e0:t=fill",
        "-frames:v", "1", "-update", "1"])
    return assets_dir


# ---------------------------------------------------------------- OBS config

def ini(path, sections):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        for sec, kv in sections.items():
            f.write("[%s]\n" % sec)
            for k, v in kv.items():
                f.write("%s=%s\n" % (k, v))
            f.write("\n")


def item(name, x, y, bw, bh, iid):
    return {"name": name, "source_uuid": None, "visible": True, "locked": False, "rot": 0.0,
            "pos": {"x": x, "y": y}, "scale": {"x": 1.0, "y": 1.0}, "align": 5,
            "bounds_type": 2, "bounds_align": 0, "bounds": {"x": bw, "y": bh},
            "crop_left": 0, "crop_top": 0, "crop_right": 0, "crop_bottom": 0, "id": iid}


def write_obs_config(cfg_home, run_dir, assets, a):
    obs_dir = os.path.join(cfg_home, "obs-studio")
    out_w, out_h = (1920, 1080) if a.land == "1080" else (1280, 720)
    common = {
        "General": {"FirstRun": "true", "LastVersion": "999999999", "EnableAutoUpdates": "false",
                    "ConfirmOnExit": "false", "WarnBeforeStartingRecord": "false",
                    "WarnBeforeStoppingRecord": "false", "BrowserHWAccel": "false"},
        "Basic": {"Profile": "Bench", "ProfileDir": "Bench",
                  "SceneCollection": "Bench", "SceneCollectionFile": "Bench"},
        "BasicWindow": {"PreviewEnabled": "false", "SysTrayEnabled": "true",
                        "SysTrayWhenStarted": "true", "SysTrayMinimizeToTray": "true"},
        "Python": {"Path64bit": "/usr"},
    }
    ini(os.path.join(obs_dir, "global.ini"), common)
    ini(os.path.join(obs_dir, "user.ini"), common)

    prof = os.path.join(obs_dir, "basic", "profiles", "Bench")
    ini(os.path.join(prof, "basic.ini"), {
        "General": {"Name": "Bench"},
        "Video": {"BaseCX": 1920, "BaseCY": 1080, "OutputCX": out_w, "OutputCY": out_h,
                  "FPSType": 1, "FPSInt": a.fps, "ScaleType": a.scale, "ColorFormat": "NV12",
                  "ColorSpace": "709", "ColorRange": "Partial"},
        "Audio": {"SampleRate": 48000, "ChannelSetup": "Stereo"},
        "Output": {"Mode": "Advanced"},
        "AdvOut": {"Encoder": "obs_x264", "RecType": "Standard", "RecEncoder": "obs_x264",
                   "RecFilePath": os.path.join(run_dir, "out"), "RecFormat2": "mkv",
                   "RecTracks": 1, "RecUseRescale": "false", "RecAudioEncoder": "ffmpeg_aac"},
    })
    # Below 30 fps (cost-model runs) keep x264's per-frame work the same as at 30 fps:
    # same bits per frame and the same GOP length in frames (60).
    enc = {"rate_control": "CBR", "bitrate": a.bitrate * a.fps // 30, "preset": a.preset,
           "keyint_sec": 60 // a.fps, "profile": "high"}
    if a.no_avx2:
        enc["x264opts"] = "asm=AVX"  # x264's own CPU-flag override: AVX and below, no AVX2
    for name in ("recordEncoder.json", "streamEncoder.json"):
        with open(os.path.join(prof, name), "w") as f:
            json.dump(enc, f)

    # Scene collection: 3 cameras (2 looping media files + 1 SRT), image overlay, browser overlay.
    def src(sid, name, settings):
        return {"id": sid, "versioned_id": sid, "name": name, "uuid": str(uuid.uuid4()),
                "settings": settings, "enabled": True, "volume": 1.0, "muted": sid != "ffmpeg_source"
                or name != "Camera A", "mixers": 1, "sync": 0, "flags": 0, "filters": [],
                "hotkeys": {}, "private_settings": {}}

    srt_url = "srt://127.0.0.1:%d?mode=caller&latency=120000" % a.srt_port
    sources = [
        src("ffmpeg_source", "Camera A", {"is_local_file": True, "local_file": os.path.join(assets, "cam_a.mp4"),
                                          "looping": True, "hw_decode": False, "close_when_inactive": False}),
        src("ffmpeg_source", "Camera B", {"is_local_file": True, "local_file": os.path.join(assets, "cam_b.mp4"),
                                          "looping": True, "hw_decode": False, "close_when_inactive": False}),
        src("ffmpeg_source", "Camera C (SRT)", {"is_local_file": False, "input": srt_url, "input_format": "mpegts",
                                                "reconnect_delay_sec": 1, "buffering_mb": 2,
                                                "hw_decode": False, "close_when_inactive": False}),
        src("image_source", "Lower third", {"file": os.path.join(assets, "lower_third.png")}),
        src("browser_source", "Overlay", {"is_local_file": True, "local_file": os.path.join(assets, "overlay.html"),
                                          "width": 1920, "height": 1080, "fps_custom": True, "fps": a.fps,
                                          "reroute_audio": False}),
    ]
    items = [item("Camera A", 0, 0, 1920, 1080, 1),
             item("Camera B", 1300, 640, 560, 315, 2),
             item("Camera C (SRT)", 1300, 300, 560, 315, 3),
             item("Lower third", 0, 0, 1920, 1080, 4),
             item("Overlay", 0, 0, 1920, 1080, 5)]
    keep = {"a": "Camera A", "b": "Camera B", "c": "Camera C (SRT)", "img": "Lower third", "web": "Overlay"}
    wanted = {keep[k] for k in a.scene.split(",") if k}
    items = [i for i in items if i["name"] in wanted]
    sources = [s for s in sources if s["name"] in wanted]
    scene = src("scene", "Main", {"id_counter": 5, "custom_size": False, "items": items})
    scene["muted"] = False
    sources.append(scene)
    coll = {"name": "Bench", "current_scene": "Main", "current_program_scene": "Main",
            "scene_order": [{"name": "Main"}], "sources": sources, "groups": [],
            "transitions": [], "current_transition": "Fade", "transition_duration": 300,
            "preview_locked": False, "scaling_enabled": False,
            "modules": {"scripts-tool": [{"path": os.path.join(HERE, "obs", "bench_canvas.py"),
                                          "settings": {}}],
                        "output-timer": {}, "auto-scene-switcher": {}}}
    scenes_dir = os.path.join(obs_dir, "basic", "scenes")
    os.makedirs(scenes_dir, exist_ok=True)
    with open(os.path.join(scenes_dir, "Bench.json"), "w") as f:
        json.dump(coll, f, indent=1)
    return obs_dir


# ---------------------------------------------------------------- /proc sampling

def proc_tree(root_pid):
    """root_pid and all descendants."""
    children = {}
    for d in glob.glob("/proc/[0-9]*"):
        try:
            with open(d + "/stat") as f:
                s = f.read()
            ppid = int(s[s.rfind(")") + 2:].split()[1])
            children.setdefault(ppid, []).append(int(d[6:]))
        except (OSError, ValueError):
            pass
    out, todo = [], [root_pid]
    while todo:
        p = todo.pop()
        out.append(p)
        todo.extend(children.get(p, []))
    return out


def read_stat(path):
    with open(path) as f:
        s = f.read()
    comm = s[s.find("(") + 1:s.rfind(")")]
    rest = s[s.rfind(")") + 2:].split()
    return comm, int(rest[11]) + int(rest[12])  # utime + stime (ticks)


def proc_comm(pid):
    try:
        with open("/proc/%d/comm" % pid) as f:
            return f.read().strip()
    except OSError:
        return "?"


def snapshot(pids):
    """{(pid, tid): (process_comm, thread_comm, ticks)}"""
    snap = {}
    for pid in pids:
        pc = proc_comm(pid)
        for t in glob.glob("/proc/%d/task/[0-9]*" % pid):
            try:
                comm, ticks = read_stat(t + "/stat")
                snap[(pid, int(t.rsplit("/", 1)[1]))] = (pc, comm, ticks)
            except (OSError, ValueError, IndexError):
                pass
    return snap


def classify(proc, thread):
    """Map a thread to a component."""
    if proc.startswith("obs-browser") or proc.startswith("obs-browser-pa"):
        return "browser (CEF)"
    if proc == "Xvfb":
        return "Xvfb"
    t = thread.lower()
    if t.startswith("llvmpipe") or t.startswith("lp:") or "graphics" in t or t.startswith("gl"):
        return "compositing (graphics thread + llvmpipe)"
    if t.startswith("x264-land"):
        return "x264 landscape"
    if t.startswith("x264-vert"):
        return "x264 vertical"
    if t.startswith("video-io"):
        return "video output threads"
    if t == "obs":
        return "OBS main/UI"
    if t.startswith("av:") or "ffmpeg" in t or "mp_" in t or "media" in t or "decode" in t or "srt" in t:
        return "media decode (ffmpeg sources)"
    if "audio" in t:
        return "audio"
    return "other OBS"


def cpu_delta(a, b, seconds):
    by_comp, by_thread = {}, {}
    for k, (pc, tc, ticks) in b.items():
        prev = a.get(k)
        d = ticks - (prev[2] if prev else 0)
        if d <= 0:
            continue
        cores = d / CLK / seconds
        comp = classify(pc, tc)
        by_comp[comp] = by_comp.get(comp, 0) + cores
        key = "%s/%s" % (pc, re.sub(r"\d+$", "N", tc))
        by_thread[key] = by_thread.get(key, 0) + cores
    return by_comp, by_thread


def mem_mb(pids):
    rss = pss = 0
    for p in pids:
        try:
            with open("/proc/%d/smaps_rollup" % p) as f:
                for line in f:
                    if line.startswith("Rss:"):
                        rss += int(line.split()[1])
                    elif line.startswith("Pss:"):
                        pss += int(line.split()[1])
        except OSError:
            pass
    return rss / 1024, pss / 1024


# ---------------------------------------------------------------- log parsing

def parse_log(obs_dir):
    logs = sorted(glob.glob(os.path.join(obs_dir, "logs", "*.txt")))
    if not logs:
        return {}, ""
    with open(logs[-1], errors="replace") as f:
        text = f.read()
    # Per output, from OBS's own summary when an output stops:
    #   attempted - drawn = frames lost to rendering lag; drawn - output = frames
    #   the encoder did not take in time (encoding lag) plus any still in flight.
    res = {"outputs": {}}
    for m in re.finditer(r"Output '([^']+)': Total frames output: (\d+)", text):
        res["outputs"].setdefault(m.group(1), {})["output"] = int(m.group(2))
    for m in re.finditer(r"Output '([^']+)': Total drawn frames: (\d+) \((\d+) attempted\)", text):
        o = res["outputs"].setdefault(m.group(1), {})
        o["drawn"], o["attempted"] = int(m.group(2)), int(m.group(3))
    for m in re.finditer(r"Output '([^']+)': Number of lagged frames due to rendering lag/stalls: (\d+)", text):
        res["outputs"].setdefault(m.group(1), {})["lagged"] = int(m.group(2))
    for o in res["outputs"].values():
        if "drawn" in o and "output" in o:
            o["encoder_skipped"] = max(0, o["drawn"] - o["output"])
    res["encoding_lag_log"] = [[int(x), int(y)] for x, y in
                               re.findall(r"skipped frames due to encoding lag: (\d+)/(\d+)", text)]
    gl = re.search(r"Loading up OpenGL on adapter (.+)", text)
    res["gl_renderer"] = gl.group(1).strip() if gl else None
    ver = re.search(r"OBS (\d+\.\d+\.\d+)", text)
    res["obs_version"] = ver.group(1) if ver else None
    return res, logs[-1]


# ---------------------------------------------------------------- main

def free_port():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def wait_for(path, timeout, procs=()):
    t = time.time()
    while time.time() - t < timeout:
        if os.path.exists(path):
            return True
        for p in procs:
            if p.poll() is not None:
                raise RuntimeError("process exited early: %s (rc=%s)" % (p.args[0], p.returncode))
        time.sleep(0.5)
    return False


def cpu_info():
    model = "?"
    with open("/proc/cpuinfo") as f:
        for line in f:
            if line.startswith("model name"):
                model = line.split(":", 1)[1].strip()
                break
    return {"model": model, "cpus": os.cpu_count(), "affinity": len(os.sched_getaffinity(0))}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--preset", default="veryfast", choices=["veryfast", "superfast", "ultrafast", "faster", "fast"])
    ap.add_argument("--land", default="1080", choices=["1080", "720"], help="landscape output height")
    ap.add_argument("--vertical", type=int, default=1, choices=[0, 1])
    ap.add_argument("--lp-threads", type=int, default=0, help="LP_NUM_THREADS for llvmpipe (0 = Mesa default)")
    ap.add_argument("--bitrate", type=int, default=6000, help="landscape kbps")
    ap.add_argument("--v-bitrate", type=int, default=6000, help="vertical kbps")
    ap.add_argument("--no-avx2", action="store_true",
                    help="emulate a CPU without AVX2: x264 asm=AVX, llvmpipe capped at SSE4.1 (pessimistic)")
    ap.add_argument("--v-res", default="1080", choices=["1080", "720"],
                    help="vertical canvas 1080x1920 or 720x1280")
    ap.add_argument("--cam-res", default="1080", choices=["1080", "720"],
                    help="resolution of the stand-in camera feeds")
    ap.add_argument("--scale", default="bicubic", choices=["bicubic", "bilinear", "area", "lanczos"],
                    help="downscale filter when the landscape output is smaller than the canvas")
    ap.add_argument("--fps", type=int, default=30,
                    help="canvas fps; run below 30 to measure per-frame cost without saturating the box")
    ap.add_argument("--duration", type=int, default=150, help="measured seconds")
    ap.add_argument("--warmup", type=int, default=20)
    ap.add_argument("--scene", default="a,b,c,img,web",
                    help="scene elements to include (ablation): a,b,c (cameras; c is SRT), img, web")
    ap.add_argument("--cpus", default="", help="pin OBS to these CPUs (taskset list, e.g. 0-3) to emulate a smaller box")
    ap.add_argument("--obs", default=os.environ.get("OBS_BIN", "obs"))
    ap.add_argument("--assets", default=os.path.join(os.environ.get("BENCH_CACHE", "/tmp/ctd-bench"), "assets-v2"))
    ap.add_argument("--run-dir", required=True)
    ap.add_argument("--label", default="")
    a = ap.parse_args()
    if 60 % a.fps:
        ap.error("--fps must divide 60 (keeps the GOP at 60 frames)")
    a.srt_port = free_port()

    run_dir = os.path.abspath(a.run_dir)
    shutil.rmtree(run_dir, ignore_errors=True)
    os.makedirs(os.path.join(run_dir, "out"))
    cam_w, cam_h = (1920, 1080) if a.cam_res == "1080" else (1280, 720)
    assets = gen_assets(os.path.abspath(a.assets) + ("" if a.cam_res == "1080" else "-720"), cam_w, cam_h)
    cfg_home = os.path.join(run_dir, "config")
    obs_dir = write_obs_config(cfg_home, run_dir, assets, a)

    env = dict(os.environ)
    display = ":%d" % (90 + (os.getpid() % 100))
    env.update({
        "DISPLAY": display, "XDG_CONFIG_HOME": cfg_home, "HOME": run_dir,
        "QT_QPA_PLATFORM": "xcb", "LIBGL_ALWAYS_SOFTWARE": "1", "GALLIUM_DRIVER": "llvmpipe",
        "BENCH_CAM_W": str(cam_w),
        "BENCH_RUN_DIR": run_dir, "BENCH_FPS": str(a.fps),
        "BENCH_PROFILE_DIR": os.path.join(obs_dir, "basic", "profiles", "Bench"), "BENCH_VERTICAL": str(a.vertical), "BENCH_PRESET": a.preset,
        "BENCH_V_BITRATE": str(a.v_bitrate * a.fps // 30), "BENCH_ASSETS": assets,
        "BENCH_WEB": "1" if "web" in a.scene.split(",") else "0",
    })
    if a.lp_threads:
        env["LP_NUM_THREADS"] = str(a.lp_threads)
    if a.no_avx2:
        # Mesa can't mask just AVX2; sse4.1 (128-bit, no AVX) is the pessimistic bound for an AVX-only CPU.
        env["GALLIUM_OVERRIDE_CPU_CAPS"] = "sse4.1"
    env["BENCH_V_RES"] = a.v_res

    procs = []
    logf = open(os.path.join(run_dir, "harness.log"), "w")
    try:
        xvfb = subprocess.Popen(["Xvfb", display, "-screen", "0", "1920x1080x24", "-nolisten", "tcp"],
                                stdout=logf, stderr=logf)
        procs.append(xvfb)
        time.sleep(1.5)
        cam = subprocess.Popen(["ffmpeg", "-hide_banner", "-loglevel", "error", "-re", "-stream_loop", "-1",
                                "-i", os.path.join(assets, "cam_c.ts"), "-c", "copy", "-f", "mpegts",
                                "srt://127.0.0.1:%d?mode=listener&latency=120000" % a.srt_port],
                               stdout=logf, stderr=logf)
        procs.append(cam)
        cmd = [a.obs, "--minimize-to-tray", "--disable-shutdown-check",
               "--disable-updater", "--disable-missing-files-check", "--multi"]
        if a.cpus:
            cmd = ["taskset", "-c", a.cpus] + cmd
        obs = subprocess.Popen(cmd, env=env, stdout=logf, stderr=logf, cwd=run_dir,
                               start_new_session=True)
        procs.append(obs)
        if not wait_for(os.path.join(run_dir, "started.json"), 90, [obs]):
            raise RuntimeError("OBS did not start its outputs within 90 s (see %s)" % obs_dir)
        if os.path.exists(os.path.join(run_dir, "error.json")):
            raise RuntimeError("bench script error: %s" % open(os.path.join(run_dir, "error.json")).read())
        time.sleep(a.warmup)

        tree = proc_tree(obs.pid)
        s0, t0 = snapshot(tree + [xvfb.pid]), time.time()
        mem_samples = []
        while time.time() - t0 < a.duration:
            time.sleep(min(5, a.duration - (time.time() - t0)) if a.duration - (time.time() - t0) > 0 else 0)
            mem_samples.append(mem_mb(proc_tree(obs.pid)))
            if obs.poll() is not None:
                raise RuntimeError("OBS exited during measurement (rc=%s)" % obs.returncode)
        tree = proc_tree(obs.pid)
        s1, t1 = snapshot(tree + [xvfb.pid]), time.time()
        by_comp, by_thread = cpu_delta(s0, s1, t1 - t0)

        with open(os.path.join(run_dir, "stop"), "w"):
            pass
        wait_for(os.path.join(run_dir, "stopped.json"), 30)
        time.sleep(4)
        os.killpg(obs.pid, signal.SIGINT)
        try:
            obs.wait(30)
        except subprocess.TimeoutExpired:
            os.killpg(obs.pid, signal.SIGKILL)
            obs.wait()
    finally:
        for p in reversed(procs):
            if p.poll() is None:
                p.terminate()
                try:
                    p.wait(10)
                except subprocess.TimeoutExpired:
                    p.kill()
        logf.close()

    stats = []
    sp = os.path.join(run_dir, "stats.jsonl")
    if os.path.exists(sp):
        with open(sp) as f:
            stats = [json.loads(l) for l in f if l.strip()]
    # Only rows inside the measured window (script t counts from recording start).
    t_lo = a.warmup
    t_hi = a.warmup + a.duration
    win = [r for r in stats if t_lo <= r["t"] <= t_hi]
    first, last = (win[0], win[-1]) if win else ({}, {})
    fps = [r["active_fps"] for r in win]
    logres, logpath = parse_log(obs_dir)
    obs_cores = sum(v for k, v in by_comp.items() if k != "Xvfb")
    span = (last.get("t", 0) - first.get("t", 0)) or 1

    def delta(key):
        if not win or first.get(key) is None:
            return None
        return last[key] - first[key]

    def rate(key):
        if not win or first.get(key) is None:
            return None
        return (last[key] - first[key]) / span

    result = {
        "label": a.label,
        "config": {"preset": a.preset, "land": a.land, "vertical": a.vertical, "lp_threads": a.lp_threads,
                   "bitrate": a.bitrate, "v_bitrate": a.v_bitrate, "duration": a.duration,
                   "warmup": a.warmup, "cpus": a.cpus, "scene": a.scene, "fps": a.fps, "scale": a.scale, "cam_res": a.cam_res,
                   "no_avx2": a.no_avx2, "v_res": a.v_res},
        "host": cpu_info(),
        "fps": {"mean": sum(fps) / len(fps) if fps else None, "min": min(fps) if fps else None},
        "avg_frame_ms": sum(r["avg_frame_ms"] for r in win) / len(win) if win else None,
        # OBS counts a lagged tick in total_frames too: frames really rendered = total - lagged.
        "render_ticks": delta("render_total"),
        "render_lagged": delta("render_lagged"),
        "render_frames": (delta("render_total") - delta("render_lagged"))
        if win and first.get("render_lagged") is not None else None,
        "land_enc_skipped": delta("land_enc_skipped"),
        "vert_enc_skipped": delta("vert_enc_skipped"),
        "land_video_total": delta("land_video_total"),
        "vert_video_total": delta("vert_video_total"),
        "land_out_frames": delta("land_out_frames"),
        "vert_out_frames": delta("vert_out_frames"),
        "land_out_fps": rate("land_out_frames"),
        "vert_out_fps": rate("vert_out_frames"),
        "outputs_log": logres.get("outputs"),
        "encoding_lag_log": logres.get("encoding_lag_log"),
        "gl_renderer": logres.get("gl_renderer"),
        "obs_version": logres.get("obs_version"),
        "cpu_cores": {k: round(v, 3) for k, v in sorted(by_comp.items(), key=lambda kv: -kv[1])},
        "cpu_cores_obs_total": round(obs_cores, 3),
        "cpu_threads": {k: round(v, 3) for k, v in sorted(by_thread.items(), key=lambda kv: -kv[1]) if v >= 0.01},
        "mem_mb": {"rss_max": round(max((m[0] for m in mem_samples), default=0)),
                   "pss_max": round(max((m[1] for m in mem_samples), default=0))},
        "obs_log": logpath,
    }
    with open(os.path.join(run_dir, "result.json"), "w") as f:
        json.dump(result, f, indent=1)
    print(json.dumps({k: result[k] for k in ("label", "config", "fps", "render_lagged", "outputs_log",
                                              "land_out_fps", "vert_out_fps", "cpu_cores", "cpu_cores_obs_total",
                                              "mem_mb")}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
