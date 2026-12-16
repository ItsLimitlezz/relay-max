"""OBS script loaded by the benchmark scene collection (bench/run.py writes it).

What it does, once OBS has loaded the profile and scene collection:
  * turns the preview off (headless: nothing should draw a preview);
  * starts the landscape recording: x264 on the main canvas, encoder settings
    read from the profile's recordEncoder.json, local .mkv file;
  * optionally adds the vertical canvas the way the CTD vertical canvas does in
    CTD OBS, with the libobs canvas API (OBS 31+): a 1080x1920 canvas whose scene
    reuses the main canvas' sources (decoded once), its own browser overlay, its
    own x264 encoder and a local .mkv file;
  * writes one stats row per second, and stops the outputs when run.py asks.

Each output is started from a short-lived thread with its own OS thread name
("x264-land" / "x264-vert"). x264 creates its worker and lookahead threads while
the encoder opens, and Linux threads inherit their creator's name, so run.py can
put every x264 thread's CPU time on the right encoder.

Configuration comes from the environment (OBS inherits it from run.py):
  BENCH_RUN_DIR     run directory (stats.jsonl, control files, outputs)
  BENCH_PROFILE_DIR profile directory (recordEncoder.json)
  BENCH_VERTICAL    "1" to add the vertical canvas
  BENCH_FPS         canvas fps (the profile sets the main canvas to the same)
  BENCH_V_BITRATE   vertical bitrate, kbps (preset etc. as landscape)
  BENCH_WEB         "1" to give the vertical canvas its browser overlay
  BENCH_ASSETS      directory with the generated assets
"""

import ctypes
import json
import os
import threading
import time

import obspython as obs

RUN_DIR = os.environ.get("BENCH_RUN_DIR", "/tmp/bench")
PROFILE_DIR = os.environ.get("BENCH_PROFILE_DIR", "")
VERTICAL = os.environ.get("BENCH_VERTICAL", "0") == "1"
FPS = int(os.environ.get("BENCH_FPS", "30"))
V_BITRATE = int(os.environ.get("BENCH_V_BITRATE", "6000"))
WEB = os.environ.get("BENCH_WEB", "1") == "1"
ASSETS = os.environ.get("BENCH_ASSETS", "")
CAM_W = int(os.environ.get("BENCH_CAM_W", "1920"))
VW = 720 if os.environ.get("BENCH_V_RES", "1080") == "720" else 1080
VH = VW * 16 // 9
K = VW / 1080.0  # layout below is written for 1080x1920

def _libobs_video_counters():
    """video_output_get_skipped_frames/total_frames are not in obspython; call libobs directly."""
    for name in ("libobs.so.30", "libobs.so.0", "libobs.so"):
        try:
            lib = ctypes.CDLL(name)
            fns = []
            for fn in ("video_output_get_skipped_frames", "video_output_get_total_frames"):
                f = getattr(lib, fn)
                f.argtypes, f.restype = [ctypes.c_void_p], ctypes.c_uint32
                fns.append(f)
            return fns
        except (OSError, AttributeError):
            continue
    return None


VIDEO_COUNTERS = _libobs_video_counters()


def video_counters(video):
    """(skipped due to encoding lag, total) for a video output, or (None, None)."""
    if not VIDEO_COUNTERS or video is None:
        return None, None
    try:
        ptr = int(video)
    except (TypeError, ValueError):
        return None, None
    return VIDEO_COUNTERS[0](ptr), VIDEO_COUNTERS[1](ptr)


state = {"outputs": {}, "videos": {}, "keep": [], "started": False, "stopped": False, "t0": None, "ticks": 0}


def log(msg):
    obs.script_log(obs.LOG_INFO, "[bench] " + msg)


def write_marker(name, payload=None):
    with open(os.path.join(RUN_DIR, name), "w") as f:
        json.dump(payload or {}, f)


def encoder_settings(bitrate=None):
    with open(os.path.join(PROFILE_DIR, "recordEncoder.json")) as f:
        cfg = json.load(f)
    if bitrate:
        cfg["bitrate"] = bitrate
    data = obs.obs_data_create_from_json(json.dumps(cfg))
    return data, cfg


def start_named(thread_name, output):
    """Start an output on a thread named thread_name; x264's threads inherit it."""
    result = {}

    def run():
        try:
            libc = ctypes.CDLL("libc.so.6")
            libc.prctl(15, thread_name.encode()[:15], 0, 0, 0)  # PR_SET_NAME
        except OSError:
            pass
        result["ok"] = obs.obs_output_start(output)

    t = threading.Thread(target=run, name=thread_name)
    t.start()
    t.join(30)
    if not result.get("ok"):
        raise RuntimeError("%s failed to start: %s" % (thread_name, obs.obs_output_get_last_error(output)))


def make_output(name, video, path, bitrate=None):
    es, cfg = encoder_settings(bitrate)
    venc = obs.obs_video_encoder_create("obs_x264", name + " x264", es, None)
    obs.obs_data_release(es)
    obs.obs_encoder_set_video(venc, video)

    asettings = obs.obs_data_create()
    obs.obs_data_set_int(asettings, "bitrate", 160)
    aenc = obs.obs_audio_encoder_create("ffmpeg_aac", name + " AAC", asettings, 0, None)
    obs.obs_data_release(asettings)
    obs.obs_encoder_set_audio(aenc, obs.obs_get_audio())

    os_ = obs.obs_data_create()
    obs.obs_data_set_string(os_, "path", path)
    out = obs.obs_output_create("ffmpeg_muxer", name + " recording", os_, None)
    obs.obs_data_release(os_)
    obs.obs_output_set_video_encoder(out, venc)
    obs.obs_output_set_audio_encoder(out, aenc, 0)
    state["keep"] += [venc, aenc]
    log("%s: x264 %s" % (name, json.dumps(cfg)))
    return out


def add_item(scene, source, x, y, bw, bh, crop=None):
    item = obs.obs_scene_add(scene, source)
    pos = obs.vec2()
    pos.x, pos.y = x, y
    obs.obs_sceneitem_set_pos(item, pos)
    obs.obs_sceneitem_set_bounds_type(item, obs.OBS_BOUNDS_SCALE_INNER)
    b = obs.vec2()
    b.x, b.y = bw, bh
    obs.obs_sceneitem_set_bounds(item, b)
    if crop:
        c = obs.obs_sceneitem_crop()
        c.left, c.top, c.right, c.bottom = crop
        obs.obs_sceneitem_set_crop(item, c)
    return item


def setup_vertical_canvas():
    ovi = obs.obs_video_info()
    ovi.fps_num, ovi.fps_den = FPS, 1
    ovi.base_width, ovi.base_height = VW, VH
    ovi.output_width, ovi.output_height = VW, VH
    # video-io enums are not wrapped in obspython; values from libobs/media-io/video-io.h.
    ovi.output_format = getattr(obs, "VIDEO_FORMAT_NV12", 2)
    ovi.colorspace = getattr(obs, "VIDEO_CS_709", 2)
    ovi.range = getattr(obs, "VIDEO_RANGE_PARTIAL", 1)
    ovi.scale_type = getattr(obs, "OBS_SCALE_BICUBIC", 2)
    ovi.gpu_conversion = True
    canvas = obs.obs_canvas_create("Vertical", ovi, obs.ACTIVATE | obs.MIX_AUDIO)
    if canvas is None:
        raise RuntimeError("obs_canvas_create failed")
    scene = obs.obs_canvas_scene_create(canvas, "Vertical Main")
    obs.obs_canvas_set_channel(canvas, 0, obs.obs_scene_get_source(scene))

    # Sources shared with the landscape canvas.
    # Camera A: centre 9:16 crop, full frame. Camera C: picture-in-picture.
    side = (CAM_W - round(CAM_W * 9 / 16 * 9 / 16)) // 2  # 9:16 centre crop of a 16:9 feed
    for name, args in (("Camera A", (0, 0, 1080, 1920, (side, 0, side, 0))),
                       ("Camera C (SRT)", (60, 1180, 960, 540, None)),
                       ("Lower third", (-420, 600, 1920, 1080, None))):
        src = obs.obs_get_source_by_name(name)
        if src:
            x, y, bw, bh, crop = args
            add_item(scene, src, x * K, y * K, bw * K, bh * K, crop)
            obs.obs_source_release(src)

    # The vertical overlay is its own page (CTD overlays have a vertical URL).
    if WEB:
        bs = obs.obs_data_create()
        obs.obs_data_set_bool(bs, "is_local_file", False)
        obs.obs_data_set_string(bs, "url", "file://" + os.path.join(ASSETS, "overlay.html") + "?v=1")
        obs.obs_data_set_int(bs, "width", VW)
        obs.obs_data_set_int(bs, "height", VH)
        obs.obs_data_set_bool(bs, "fps_custom", True)
        obs.obs_data_set_int(bs, "fps", FPS)
        vbrowser = obs.obs_source_create("browser_source", "Vertical overlay", bs, None)
        obs.obs_data_release(bs)
        add_item(scene, vbrowser, 0, 0, VW, VH)
        state["keep"].append(vbrowser)
    state["keep"] += [canvas, scene]
    return canvas


def start_all():
    obs.obs_frontend_set_preview_enabled(False)
    land = make_output("Landscape", obs.obs_get_video(), os.path.join(RUN_DIR, "out", "landscape.mkv"))
    outs = [("x264-land", "land", land)]
    state["videos"]["land"] = obs.obs_get_video()
    if VERTICAL:
        canvas = setup_vertical_canvas()
        vert = make_output("Vertical", obs.obs_canvas_get_video(canvas),
                           os.path.join(RUN_DIR, "out", "vertical.mkv"), V_BITRATE)
        outs.append(("x264-vert", "vert", vert))
        state["videos"]["vert"] = obs.obs_canvas_get_video(canvas)
    for thread_name, key, out in outs:
        start_named(thread_name, out)
        state["outputs"][key] = out
    log("outputs started: %s" % ", ".join(state["outputs"]))


def stop_all():
    for out in state["outputs"].values():
        obs.obs_output_stop(out)
    log("outputs stopped")


def tick():
    try:
        if not state["started"]:
            state["ticks"] += 1
            if state["ticks"] < 3:  # let the sources open first
                return
            state["started"] = True
            start_all()
            state["t0"] = time.time()
            write_marker("started.json", {"vertical": VERTICAL})
            return
        row = {
            "t": round(time.time() - state["t0"], 2),
            "active_fps": obs.obs_get_active_fps(),
            "avg_frame_ms": obs.obs_get_average_frame_time_ns() / 1e6,
            "render_total": obs.obs_get_total_frames(),
            "render_lagged": obs.obs_get_lagged_frames(),
            "rss_obs": obs.os_get_proc_resident_size(),
        }
        for key, out in state["outputs"].items():
            row[key + "_out_frames"] = obs.obs_output_get_total_frames(out)
            skipped, total = video_counters(state["videos"].get(key))
            row[key + "_enc_skipped"], row[key + "_video_total"] = skipped, total
        with open(os.path.join(RUN_DIR, "stats.jsonl"), "a") as f:
            f.write(json.dumps(row) + "\n")
        if not state["stopped"] and os.path.exists(os.path.join(RUN_DIR, "stop")):
            state["stopped"] = True
            stop_all()
            write_marker("stopped.json")
    except Exception as e:  # never let the timer die silently
        log("tick error: %r" % (e,))
        write_marker("error.json", {"error": repr(e)})
        state["started"] = True


def script_description():
    return "CTD bench: landscape + vertical outputs, stats"


def script_load(settings):
    log("loaded (vertical=%s, fps=%d)" % (VERTICAL, FPS))
    obs.timer_add(tick, 1000)


def script_unload():
    obs.timer_remove(tick)
