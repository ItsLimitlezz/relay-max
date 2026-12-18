# CTD Live Server Pro: user guide

CTD Live Server Pro is everything CTD runs a show with, in one server:

- **Relay:** streaming to every platform, chat, test mode, reports.
- **Overlay**, also called the Studio, at `/studio/`: overlays, shows and the Live console.
- **CTD OBS:** the OBS 33 fork with the CTD plugin and the vertical canvas.

It runs on the NAS or on an x86-64 Docker host. It is reached at one address with one sign-in.

**This product is being built.** No image with CTD OBS inside exists yet. Where this guide cannot
know something before that image exists, it says **to be confirmed on the first Max build** ("Max"
is the working name of the build).

Three words used below:

- **Headless:** without a screen or a window. CTD OBS runs inside the server and you control it
  from a web page or an app.
- **Loopback:** inside the server itself (the address 127.0.0.1). Nothing outside the server can
  reach a loopback port.
- **The production install** ("prod" for short): the install that runs the real shows.

## Two ways to run CTD OBS

Both are one product. You can change from one to the other **while nothing is live**.

| | **Hybrid** | **Server mode** |
| --- | --- | --- |
| Where CTD OBS runs | On the production computer (Mac or Windows), as today | Inside the server, headless, beside Overlay |
| Who composites the show | The production computer's CPU and GPU | The server's CPU (software rendering) |
| How cameras get in | Into the production computer (capture cards, local sources), or as Extra feeds | Over the network only: SRT (8890/udp) or SRTLA bonding (5000/udp) into an **Extra feed**, then into CTD OBS |
| How it is controlled | CTD OBS's own window, the Live apps and the Producer dock | CTD OBS Web at **`/obs/`** and the Live apps. No window |
| Ports on the OBS computer | None: CTD OBS connects out to the server (the uplink) | There is no OBS computer |
| Good for | Shows with local cameras and an operator at the desk. The most rendering power | Remote shows: phones and cameras anywhere, the operator on a laptop or phone, nothing left running at home |
| Default | How Relay Pro works. In Relay Max it is what is left when the server is started with `RELAY_PRO_OBS=0` | **On in Relay Max**, from the first start. There is no switch for it (see It is on, below) |

## Hybrid

The production computer runs CTD OBS and **pairs** with the server (CTD OBS: CTD ▸ CTD Settings ▸
CTD Relay). After that:

- CTD OBS streams to the server, and the server restreams to every destination;
- the server's feeds, overlays and shows appear in CTD OBS's docks (CTD Relay, Feeds, Producer,
  Overlays);
- the Live apps on your phone control CTD OBS through the server. The OBS computer never opens a
  port: it connects out over the uplink.

Nothing to change on the server for hybrid. It is on in every install.

## Server mode

The server runs CTD OBS itself, headless, as a child process it supervises. It already runs
Overlay that way.

### It is on

**Relay Max runs CTD OBS always.** Nothing turns it on: the image starts it, and the web UI has no
switch for it. `/healthz` has `"obs":"starting"`, and after a moment `"obs":"running"`. Its state is
the **Video** chip in the header; its settings are in **Settings › Video**, and its numbers and
logs in **Settings › Health and logs**.

A server that must run without it sets `RELAY_PRO_OBS=0` on the app (TrueNAS: Apps → the app →
Edit → environment), only while nothing is live. `/healthz` then has no `obs`, and the web UI says
why video is off and the way back. (With `RELAY_PRO_OBS=0`, video follows the saved switch of
earlier versions, `PUT /api/system/obs`, which is off unless it was turned on.)

### Where the cameras go

**In server mode a profile's Landscape and Vertical inputs are CTD OBS's outputs.** CTD OBS sends
its two finished pictures into them. Never send a camera into them.

A camera goes into an **Extra feed** (a guest feed):

1. On the dashboard, in the **Extra feeds** card, add a feed and press **Copy ingest details**.
2. Give the details to the camera or phone. The SRT address has a stream id of the form
   `publish:guest/<slot>`. Keep SRT encryption on. The details hold a key: share them privately.
3. A profile has up to 4 Extra feeds.

Two things not to do in server mode:

- Do not send a camera to the profile's own Landscape and Vertical inputs (Relay Pro lists their
  addresses under **Settings → OBS setup**; Relay Max has no such tab).
- Do not route an Extra feed straight into the profile's Landscape or Vertical input. That goes
  around CTD OBS.

### What happens then

1. **CTD OBS takes the Extra feeds** over loopback inside the server (CTD Relay Feed sources) and
   composites two canvases: **landscape** and **vertical**. Nobody marks the profile's inputs as
   fed: the Switcher feeds them, and each input's card says so. What the first start puts in the
   scenes: to be confirmed on the first Max build.
2. **Its two outputs go back into Relay** over loopback, into the profile's Landscape and Vertical
   inputs. Relay restreams them the way it restreams a desktop CTD OBS: destinations, test mode,
   alerts, reports and chat work as before. **CTD OBS never streams to a platform itself.**
3. **You control it** in two ways:
   - **CTD OBS Web** at `https://<your server>/obs/` (for example `https://relay.example.com/obs/`).
     It is behind the server's sign-in. There is no second sign-in. What the page offers: to be
     confirmed on the first Max build.
   - **The Live apps.** They reach CTD OBS's obs-websocket through the Live apps' socket on the
     server. They see no difference from a desktop CTD OBS. obs-websocket itself is never open to
     the network. It is not what `/obs/` is: `/obs/` is CTD OBS Web.

The Live console is not part of this. It is the Studio's, at `/studio/`.

### Going live

With CTD OBS on, **auto go-live** is to be **off** by default for a profile that CTD OBS feeds. CTD
OBS sends its pictures as soon as it runs, so with auto go-live on a show would start by itself.
This default is being built: to be confirmed on the first Max build. Until then, check **Auto
go-live** on the dashboard before you turn server mode on.

### If CTD OBS stops during a show

**In server mode CTD OBS is the feed.** If it stops, the picture stops.

- The server starts it again by itself: after 1 second, then 2, 4, 8 and 16, and 30 at most.
- Relay waits for the picture for the **disconnect grace**: 15 seconds by default (Settings →
  General → Disconnect grace).
- If the picture is not back in that time, **Relay ends the stream on every platform.**

A holding picture, or a longer grace for server mode, is being decided. Neither exists today, and
this guide promises neither.

What a stop of CTD OBS does not do: it does not stop Relay, Overlay or the server's container, and
`/healthz` stays `ok`. That is about the server staying up. It says nothing about the picture.

### What `/obs/` answers

| When | Answer |
| --- | --- |
| Signed out, a page load | A redirect to `/login?next=/obs/…` |
| Signed out, anything else | `401` |
| CTD OBS is switched off | `503` with the code `obs_disabled`. In a browser: Relay's own page, "Video is switched off" |
| CTD OBS is on but not answering (starting, restarting, stopped) | `502` with the code `obs_unavailable`. In a browser: Relay's own page, "Video is starting", "Video is not answering" (it runs but its health check gets no answer) or "Video is not running", with **Restart video** for an admin; it opens the Switcher by itself once video runs. A script (`curl`) gets the code as JSON |

### Stopping the server

CTD OBS needs up to 30 seconds to quit cleanly. With it on, Relay forces its own exit after 58
seconds. So every deploy file for this product has `stop_grace_period: 60s`. With less, Docker ends
CTD OBS before it has quit.

### Where its data lives

In the server's data directory (`DATA_DIR`, `/data` in the container):

| Folder | What | Who can read it |
| --- | --- | --- |
| `obs/` | CTD OBS's own: config, scene collections, profiles | The app's user only (0700) |
| `obs-config/` | Relay's secret files for CTD OBS: the obs-websocket password (`ws-password`), the identity key (`relay-identity.key`) and, later, the built-in token (`relay-internal.token`) | The app's user only (0700) |

Both are backed up with the rest of the dataset. Treat `obs-config/` like `master.key`: never copy
it into a ticket or a chat. Turning server mode off stops CTD OBS and keeps both folders for next
time.

### What it needs

- An **x86-64** machine. The image is built for amd64 only.
- Real CPU. Compositing two canvases in software is heavy. There is no CPU figure yet: the
  benchmark will give one.
- The starting picture size is **1280×720 landscape and 720×1280 vertical at 30 fps**. It is a
  starting point, to be confirmed by the benchmark.
- Before a real show, run it in test mode and watch CTD OBS's fps and skipped frames. If frames are
  skipped, use a smaller picture or a lower frame rate, or use hybrid for that show.

### Not in server mode

Capture cards or screens on the server, the virtual camera, NDI and OBS's updater. Cameras come in
over the network.

## Both at once

The plan allows server mode and a desktop CTD OBS on the same show, with the desktop as the backup.
How you choose which one is on air is not built yet: to be confirmed on the first Max build.
Automatic failover between them is a later phase.

## Which one to use

- **An operator at a desk with local cameras:** hybrid.
- **Everything remote (phones, BELABOX, cameras at a venue), operator anywhere:** server mode.
- **Not sure:** start in hybrid (nothing changes from today). Try server mode on a test install
  first.

## Ports (both modes)

| Port | What | Published by the app | Router |
| --- | --- | --- | --- |
| 443/tcp and 80/tcp (on TrueNAS, Relay Pro's app file gives them the host ports 30443 and 30080) | Web UI, API, `/studio/`, `/obs/`, Let's Encrypt | Yes | Forward (or use the Cloudflare tunnel instead) |
| 8890/udp | SRT in (encrypted) | Yes | Forward only for senders outside your network |
| 5000/udp | SRTLA (bonded cellular SRT) | Yes | Forward only for bonded senders |
| 4848/tcp | Overlay's own port: OBS on the LAN opens overlays there | Yes, for the LAN (not in the test install) | **Never forwarded** |
| 1935/tcp | RTMP | **Never published** in this product. Relay keeps it inside the container. (Relay Pro's older deploy files publish it on the LAN. This product's files do not.) | **Never forwarded** |
| 4455/tcp | obs-websocket of the CTD OBS inside the server | **Never published.** Loopback only. The Live apps reach it through the Live apps' socket on the server | **Never forwarded** |
| 4860/tcp | CTD OBS Web | **Never published.** Loopback only. Reached at `/obs/` | **Never forwarded** |

Server mode opens no new port.

## Related

- [Test install: runbook](TEST-INSTALL.md).
- [Licences and source](LICENSES.md).
- Remote access, SRT and sign-in in detail: `relay-pro/docs/relay-pro/` (REMOTE-ACCESS.md,
  SIGN-IN.md, STUDIO.md, OBS.md).
