# CTD Live Server Pro

**CTD OBS + Relay Pro (Relay + Overlay) as one product.** It runs remote and just works. Working name during the build: *Relay Pro Max*.

This repo pulls in everything it needs and holds the glue: the one image, the supervisor wiring, the end-to-end tests and the deploy files.

| Path | What | Source |
| --- | --- | --- |
| `relay-pro/` | Relay + Overlay (streaming, platforms, chat, overlays, shows, the Live console) | submodule → ItsLimitlezz/relay-pro (`main`; `max` while the server-mode pieces land) |
| `ctd-obs/` | CTD OBS (OBS 33 fork), which itself pulls in the CTD plugin and the vertical canvas | submodule → ItsLimitlezz/ctd-obs (`ctd/main`) |
| `Dockerfile` | The one image: Relay Pro + headless CTD OBS (supervised mode) | here |
| `deploy/` | TrueNAS app file (a **test** install next to prod first) | here |
| `e2e/` | SRT camera → MediaMTX → headless CTD OBS → back into Relay → test-mode restream | here |
| `docs/PLAN.md` | The plan and the build contract | here |
| `docs/GUIDE.md` | User guide: server mode vs hybrid | here |
| `docs/TEST-INSTALL.md` | Runbook: the test install on TrueNAS next to prod (`deploy/truenas/ctd-live-server-pro-test.yaml`) | here |
| `docs/MOVING-OVER.md` | From Relay Pro to CTD Live Server Pro (same data dir, server mode opt-in, rollback tag) | here |
| `LICENSES/`, `docs/LICENSES.md` | Each component's licence, where its source is, and the source offer | here |

```sh
git clone --recurse-submodules https://github.com/ItsLimitlezz/ctd-live-server-pro
git submodule update --remote   # move both to their branch heads
```

## Two ways to run it
- **Server:** CTD OBS runs headless inside the image, as a child Relay Pro supervises (like Overlay). Cameras and phones send in over SRT/SRTLA. The Live apps and the web UI (`/obs/`) control it.
- **Hybrid:** CTD OBS runs on the production machine and dials out to the server (the OBS uplink). No port is opened on the OBS computer.

## Rules
- **Ports:** 443/80, 8890/udp SRT (encrypted), 5000/udp SRTLA. Never 1935.
- **Never commit:** server addresses, keys, tokens, pairing codes. Use `relay.example.com`.
- **Prod:** deploys only with Juan, while nothing is live; TrueNAS changes on the Apps page only. Tests use test mode, never real audiences.
- **Licences:** OBS is GPL-2.0+ and Relay is AGPL-3.0. They are separate programs in one image, each with its source published: [docs/LICENSES.md](docs/LICENSES.md).

Owner: Lester (VP Server Software). CTD OBS parts: Lucia (VP Production Software). Team rules: the hub's `TEAM.md` (CTD-Software-Suite).
