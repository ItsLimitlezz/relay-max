#!/usr/bin/env python3
"""Turn a sweep directory (one result.json per run) into Markdown tables.

Cost model (from the "cost" runs, canvases below 30 fps so the box is not
saturated):
  per-frame work  = compositing (graphics thread + llvmpipe), x264 per output,
                    video output threads, browser (renders at canvas fps)
  per-second work = media decode (sources play at their own 30 fps), audio, rest
  cores @30 fps   = per-frame CPU-seconds x 30 + per-second cores
  minimum cores   = cores @30 fps / 0.75, rounded up (25 % headroom: real-time
                    video must never queue, and llvmpipe does not scale perfectly)
"""

import argparse
import glob
import json
import math
import os
import sys

PER_FRAME = ["compositing (graphics thread + llvmpipe)", "x264 landscape", "x264 vertical",
             "video output threads", "browser (CEF)"]
HEADROOM = 0.75


def load(d):
    """A sweep directory (*/result.json), or an archived results.json ({run name: result})."""
    if os.path.isfile(d):
        with open(d) as f:
            rows = []
            for n, r in sorted(json.load(f).items()):
                r["_name"], r["_kind"] = n, n.split("_", 1)[0]
                rows.append(r)
            return rows
    rows = []
    for p in sorted(glob.glob(os.path.join(d, "*", "result.json"))):
        with open(p) as f:
            r = json.load(f)
        r["_name"] = os.path.basename(os.path.dirname(p))
        r["_kind"] = r["_name"].split("_", 1)[0]
        rows.append(r)
    return rows


def cfg_label(r):
    c = r["config"]
    s = "%sp%s · %s" % (c["land"], " + vertical" if c["vertical"] else "", c["preset"])
    if c.get("lp_threads"):
        s += " · LP_NUM_THREADS=%d" % c["lp_threads"]
    if c.get("scale", "bicubic") != "bicubic":
        s += " · %s scale" % c["scale"]
    if c.get("v_res", "1080") != "1080" and c["vertical"]:
        s = s.replace("+ vertical", "+ vertical 720x1280")
    if c.get("no_avx2"):
        s += " · no-AVX2 emulation"
    if c.get("cam_res", "1080") != "1080":
        s += " · %sp cameras" % c["cam_res"]
    if c.get("scene", "a,b,c,img,web") != "a,b,c,img,web":
        s += " · scene: %s" % c["scene"]
    return s


def std(r):
    c = r["config"]
    return (c.get("scene", "a,b,c,img,web") == "a,b,c,img,web" and c.get("cam_res", "1080") == "1080"
            and not c.get("no_avx2") and c.get("v_res", "1080") == "1080")


def window(r):
    return r["config"]["duration"]


def rendered(r):
    """Frames really rendered in the window (OBS counts lagged ticks in its total)."""
    if "render_ticks" in r:
        return r["render_frames"]
    return (r.get("render_frames") or 0) - (r.get("render_lagged") or 0)


def render_fps(r):
    return rendered(r) / window(r)


def project(r):
    """-> dict of per-frame ms (CPU), per-second cores, cores at 30 fps."""
    fps = render_fps(r)
    cores = r["cpu_cores"]
    pf = {k: cores.get(k, 0) / fps for k in PER_FRAME} if fps else {}
    ps = sum(v for k, v in cores.items() if k not in PER_FRAME and k != "Xvfb")
    total30 = sum(pf.values()) * 30 + ps
    return {"pf": pf, "ps": ps, "cores30": total30, "min": math.ceil(total30 / HEADROOM), "fps": fps}


def enc_skipped_pct(r, key):
    sk, tot = r.get(key + "_enc_skipped"), r.get(key + "_video_total")
    if sk is None or not tot:
        return None
    return sk / tot * 100


def fmt(v, nd=1, dash="–"):
    if v is None:
        return dash
    return ("%%.%df" % nd) % v


def sort_key(r):
    c = r["config"]
    return (c.get("scene", "a,b,c,img,web") != "a,b,c,img,web", c.get("cam_res", "1080") != "1080",
            c.get("lp_threads", 0) != 0, c.get("scale", "bicubic") != "bicubic",
            ["veryfast", "superfast", "ultrafast"].index(c["preset"]) if c["preset"] in
            ("veryfast", "superfast", "ultrafast") else 9, c["land"] != "1080", -c["vertical"], c.get("lp_threads", 0),
            -len(c.get("scene", "")), c.get("scene", ""))


def host_line(rows, label):
    h = rows[0]["host"]
    v = rows[0].get("obs_version") or "?"
    gl = rows[0].get("gl_renderer") or "?"
    s = "%s: %s, %d CPUs visible. OBS %s, renderer %s." % (label or "Host", h["model"], h["cpus"], v, gl)
    return s


def realtime_table(rows):
    out = ["| Configuration | Real time? | Frames rendered /s (of 30) | Lagged % | Encoder-skipped % (L / V) "
           "| Compositing ms/frame | OBS CPU cores used | Memory PSS / RSS MB |",
           "|---|---|---|---|---|---|---|---|"]
    for r in sorted(rows, key=sort_key):
        fps = render_fps(r)
        ticks = r.get("render_ticks") or 0
        lagpct = (r["render_lagged"] / ticks * 100) if ticks else None
        es_l, es_v = enc_skipped_pct(r, "land"), enc_skipped_pct(r, "vert")
        ok = fps >= 29.5 and (lagpct or 0) < 1 and (es_l or 0) < 1 and (es_v or 0) < 1
        comp = r["cpu_cores"].get(PER_FRAME[0], 0)
        out.append("| %s | %s | %s | %s | %s / %s | %s | %s | %d / %d |" % (
            cfg_label(r), "yes" if ok else "**no**", fmt(fps), fmt(lagpct, 0), fmt(es_l), fmt(es_v),
            fmt(comp / fps * 1000 if fps else None, 0), fmt(r["cpu_cores_obs_total"], 2),
            r["mem_mb"]["pss_max"], r["mem_mb"]["rss_max"]))
    return "\n".join(out)


def cost_table(rows):
    out = ["| Configuration | Compositing ms/frame | x264 L ms/frame | x264 V ms/frame | Browser ms/frame "
           "| Decode + other (cores) | **Cores needed @30 fps** | **Minimum cores** |",
           "|---|---|---|---|---|---|---|---|"]
    for r in sorted(rows, key=sort_key):
        p = project(r)
        pf = p["pf"]
        ms = lambda k: fmt(pf.get(k, 0) * 1000, 0) if pf.get(k) else "–"
        out.append("| %s | %s | %s | %s | %s | %s | **%s** | **%d** |" % (
            cfg_label(r), ms(PER_FRAME[0]), ms("x264 landscape"), ms("x264 vertical"), ms("browser (CEF)"),
            fmt(p["ps"], 2), fmt(p["cores30"], 1), p["min"]))
    return "\n".join(out)


def lp_table(rows):
    lp = [r for r in rows if r["config"]["land"] == "1080" and r["config"]["vertical"] == 1
          and r["config"].get("scale", "bicubic") == "bicubic" and std(r)]
    base_preset = None
    for r in lp:
        if r["config"].get("lp_threads"):
            base_preset = r["config"]["preset"]
    lp = [r for r in lp if r["config"]["preset"] == base_preset]
    if len(lp) < 2:
        return ""
    out = ["| llvmpipe threads | Kind | Render fps | Avg render time ms | Compositing cores | Compositing ms/frame |",
           "|---|---|---|---|---|---|"]
    for r in sorted(lp, key=lambda r: (r["_kind"], r["config"].get("lp_threads") or 0)):
        c = r["cpu_cores"].get(PER_FRAME[0], 0)
        fps = render_fps(r)
        out.append("| %s | %s @%d fps | %s | %s | %s | %s |" % (
            r["config"].get("lp_threads") or "default (= CPUs)", r["_kind"], r["config"].get("fps", 30),
            fmt(fps), fmt(r.get("avg_frame_ms")), fmt(c, 2), fmt(c / fps * 1000 if fps else None, 0)))
    return "\n".join(out)


def breakdown(rows):
    """Full per-component cores for the headline cost run."""
    pick = [r for r in rows if r["config"]["land"] == "1080" and r["config"]["vertical"] == 1 and std(r)
            and not r["config"].get("lp_threads") and r["config"]["preset"] == "veryfast"
            and r["config"].get("scale", "bicubic") == "bicubic"]
    if not pick:
        return ""
    r = pick[0]
    p = project(r)
    out = ["Run `%s` (%s), rendering %.1f fps:" % (r["_name"], cfg_label(r), p["fps"]), "",
           "| Component | Cores measured | Scales with | Projected cores @30 fps |", "|---|---|---|---|"]
    for k, v in sorted(r["cpu_cores"].items(), key=lambda kv: -kv[1]):
        if k == "Xvfb":
            continue
        if k in PER_FRAME:
            out.append("| %s | %.2f | frames | %.2f |" % (k, v, v / p["fps"] * 30))
        else:
            out.append("| %s | %.2f | time | %.2f |" % (k, v, v))
    out.append("| **Total** | %.2f | | **%.1f** |" % (r["cpu_cores_obs_total"], p["cores30"]))
    return "\n".join(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dir", help="sweep directory, or an archived results.json")
    ap.add_argument("--out", default="")
    ap.add_argument("--host-label", default="")
    a = ap.parse_args()
    rows = load(a.dir)
    if not rows:
        print("no results in %s" % a.dir)
        return 1
    rt = [r for r in rows if r["_kind"] == "realtime"]
    cost = [r for r in rows if r["_kind"] == "cost"]
    md = ["# Bench report", "", host_line(rows, a.host_label), ""]
    if cost:
        md += ["## Cores needed (cost model, from runs at %d fps)" % cost[0]["config"]["fps"], "",
               cost_table(cost), "",
               "ms/frame = CPU milliseconds spent per rendered frame. Cores needed = per-frame work x 30 + "
               "decode/other. Minimum cores = cores needed / %.2f, rounded up." % HEADROOM, "",
               "### Where the CPU goes", "", breakdown(cost), ""]
    if rt:
        md += ["## Real time on this host (canvases at 30 fps)", "", realtime_table(rt), "",
               "Frames rendered = OBS's frame ticks minus lagged ticks (OBS repeats the last frame for a lagged "
               "tick, so the files still get ~30 fps of mostly repeated frames). Encoder-skipped = frames the "
               "x264 output dropped because it fell behind (libobs video_output_get_skipped_frames). "
               "Compositing ms/frame = graphics thread + llvmpipe CPU per rendered frame.", ""]
    lpt = lp_table(rows)
    if lpt:
        md += ["## llvmpipe thread count", "", lpt, ""]
    text = "\n".join(md)
    if a.out:
        with open(a.out, "w") as f:
            f.write(text + "\n")
    print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
