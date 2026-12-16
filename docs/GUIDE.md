# CTD Live Server Pro: user guide

CTD Live Server Pro is everything CTD runs a show with, in one server: **Relay** (streaming to
every platform, chat, test mode, reports, the Live console), **Overlay** (overlays and shows, at
`/studio/`) and **CTD OBS** (the OBS 33 fork with the CTD plugin and the vertical canvas). It runs
on the NAS (or any Docker host) and is reached at one address with one sign-in.

There are two ways to run CTD OBS with it. Both are one product; you can switch any time.

| | **Hybrid** | **Server mode** |
| --- | --- | --- |
| Where CTD OBS runs | On the production computer (Mac or Windows), as today | Inside the server, headless (no screen), next to Overlay |
| Who composites the show | The production computer's CPU/GPU | The server's CPU (software rendering) |
| How cameras get in | Into the production computer (capture cards, local sources), or as Relay feeds | Over the network only: SRT (8890/udp) or SRTLA bonding (5000/udp) into Relay, then into CTD OBS |
| How it's controlled | CTD OBS's own window, plus the Live apps and the Producer dock | The web UI at **`/obs/`** and the Live apps; no window |
| Ports on the OBS computer | None: CTD OBS connects out to the server (the uplink) | No OBS computer at all |
| Good for | Shows with local cameras and an operator at the desk; the most rendering power | Remote shows: phones and cameras anywhere, the operator on a laptop or phone, nothing to leave running at home |
| Default | **On** (it is how Relay Pro already works) | **Off** until turned on |

## Hybrid

The production computer runs CTD OBS and **pairs** with the server (CTD OBS: CTD ▸ CTD Settings ▸
CTD Relay). After that:

- CTD OBS streams to the server, and the server restreams to every destination;
- the server's feeds, overlays and shows appear in CTD OBS's docks (CTD Relay, Feeds, Producer,
  Overlays);
- the Live apps on your phone control CTD OBS through the server: the OBS computer never opens a
  port (it dials out over the uplink).

Nothing to change on the server for hybrid: it is on in every install.

## Server mode

The server runs CTD OBS itself, headless, as a child it supervises (the way it already runs
Overlay).

**Turn it on** (an admin): **Settings** → CTD OBS → on, or set `RELAY_PRO_OBS=1` on the app
(TrueNAS: Apps → the app → Edit → environment). The dashboard then shows CTD OBS **starting**, then
**running**, with its fps and CPU.

**What happens then:**

1. **Cameras and phones send in** over SRT or SRTLA to the server's feeds, as they already do for
   Relay (Settings → OBS setup shows each feed's SRT address; keep SRT encryption on).
2. **CTD OBS takes the feeds** over loopback inside the server (CTD Relay Feed sources), and
   composites both canvases: **landscape** and **vertical**. The first start makes a default scene
   collection with both canvases and a source for each of the profile's feeds.
3. **Its two outputs go back into Relay** over loopback, into the profile's own inputs. Relay
   restreams them exactly as it restreams a desktop CTD OBS: destinations, test mode, alerts,
   reports and chat all work unchanged. **CTD OBS never streams to a platform directly.**
4. **You control it** at **`https://<your server>/obs/`** (for example
   `https://relay.example.com/obs/`): scenes, sources, transitions, start and stop. It uses the
   server's sign-in; there is no second login. The Live apps control it the same way they control a
   desktop CTD OBS: they see no difference.

**If CTD OBS crashes**, the server restarts it (waiting a little longer after each crash) and says
so on the dashboard. A crash never stops Relay or the restreams already running: destinations wait
for the feed to come back.

**Where its data lives:** `DATA_DIR/obs/` in the server's data directory (config, scene collections,
profiles). It is backed up with the rest of the dataset. Turning server mode off stops CTD OBS and
keeps that folder for next time.

**What it needs:** compositing two canvases in software takes real CPU. Check the dashboard's CTD OBS
card (fps, CPU, skipped frames) during a test-mode run before a real show; the published benchmark
says what a NAS-class CPU manages. If frames are skipped, lower the canvases' resolution or frame rate,
or use hybrid for that show.

**Not in server mode:** capture cards or screens on the server, the virtual camera, NDI and OBS's
updater. Cameras come in over the network.

## Both at once

Server mode and a desktop CTD OBS can be on the same show, with the desktop as the backup: both
feed the same profile, and you choose which one is on air. Automatic failover between them is a
later phase; for now the switch is manual.

## Which one to use

- **An operator at a desk with local cameras:** hybrid.
- **Everything remote (phones, BELABOX, cameras at a venue), operator anywhere:** server mode.
- **Not sure:** start in hybrid (nothing changes from today), try server mode in test mode, then use
  it for the shows that suit it.

## Ports (both modes)

| Port | What | Router |
| --- | --- | --- |
| 443/tcp, 80/tcp (to the app's 30443/30080 on TrueNAS) | Web UI, API, `/studio/`, `/obs/`, Let's Encrypt | Forward (or use the Cloudflare tunnel instead) |
| 8890/udp | SRT in (encrypted) | Forward only for senders outside your network |
| 5000/udp | SRTLA (bonded cellular SRT) | Forward only for bonded senders |
| 1935 | RTMP | **Never forwarded** |

Server mode opens no new port: CTD OBS's own ports (web 4860, obs-websocket 4455) listen on
loopback inside the container only and are reached through `/obs/`.

## Related

- [Moving over from Relay Pro](MOVING-OVER.md) (same data, server mode opt-in, rollback tag).
- [Test install next to prod](TEST-INSTALL.md).
- [Licences and source](LICENSES.md).
- Remote access, SRT and sign-in in detail: `relay-pro/docs/relay-pro/` (REMOTE-ACCESS.md,
  SIGN-IN.md, STUDIO.md).
