# Relay Max: user guide

Relay Max is everything CTD runs a show with, in one server:

- **Relay:** streaming to every platform, chat, test mode, reports.
- **Overlay:** overlays, shows and the Live console.
- **CTD OBS:** the OBS 33 fork with the CTD plugin and the vertical canvas.

In the browser it is one app. It opens with the **Studio**: all of OBS, with your overlays, the
chat, the destinations and the cameras beside it.

It runs on the NAS or on an x86-64 Docker host. It is reached at one address with one sign-in.

**It is being built.** No version has been released. The end-to-end test uses the pages this guide
names on every change, with the real CTD OBS. Nobody has run a show with them yet. To try it on a server of
your own: [Install the beta](INSTALL.md). The project's own
[runbook for the test install](TEST-INSTALL.md) says what has been tried and what is open. Earlier
names of the product: CTD Live Server Pro (the test install's files still use it) and Relay Pro Max.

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
| How it is controlled | CTD OBS's own window, the Live apps and the Producer dock | The **Studio** in the browser (OBS alone is at **`/obs/`**) and the Live apps. No window |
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

1. In the Studio, in the dock at the right, under **Cameras**: press **+ Camera**, give it a name,
   then press **Copy ingest details** on it. (The Status page calls it an Extra feed.)
2. Give the details to the camera or phone. The SRT address has a stream id of the form
   `publish:guest/<slot>`. Keep SRT encryption on. The details hold a key: share them privately.
3. A profile has up to 4 Extra feeds.

What the camera has to send: **SRT** (or SRTLA), best with **H.264** video and **AAC** audio. A device
that only sends RTMP can't be used: that port is never published. In a phone's app:

| App | Where the details go | What else to set |
|---|---|---|
| Moblin | The address in one line, as the stream's URL | SRT(LA) → **Implementation: Official** (Moblin's own one has no encryption, so the server refuses it), and the video codec to **H.264/AVC** (a new SRT stream there starts with H.265) |
| Larix Broadcaster | Server, stream ID and passphrase, each in its field | Video codec H.264 |

The settings of Moblin are from its public source, December 2026; no phone has been tried yet. The
latency is a setting of the app, in milliseconds: 150 on the same network, 500 over the internet. Keep
the keyframe interval at 2 seconds, or set it to that: the picture comes with the next keyframe after the
camera connects.

What phones send has been tried with made-up streams over SRT, 24 December 2026: held upright and turned
while sending, 1080p at 60 pictures a second, H.265, uneven frame rates, no sound. All were shown whole and
the right way up. The sound was at most 0.05 seconds away from the picture. With 500 ms of latency the
picture kept moving on a mobile network that lost 5 % of the packets. A phone that lost its network was
back about 4 seconds after it connected again.

**Turn HDR off in the camera or its app if you can.** CTD OBS shows an HDR camera, but its colours are duller,
and a server without a graphics card has more to do: half a processor core to a whole one more than without HDR.

**H.265 works too, but less well.** CTD OBS shows such a camera, and it is back as fast as one with
H.264 when it was away: a few seconds after it sends again. The browser can't play it, so it has no small
picture and no **Watch**.

Two things not to do in server mode:

- Do not send a camera to the profile's own Landscape and Vertical inputs (Relay Pro lists their
  addresses under **Settings → OBS setup**; Relay Max has no such tab).
- Do not route an Extra feed straight into the profile's Landscape or Vertical input. That goes
  around CTD OBS.

### Overlays in the picture

In OBS an overlay is a source of its own kind, called **Overlay**. It knows which overlay it shows, so
there is no address to copy. There are two ways to put one in the picture:

- **In the Studio, in the dock at the right, under Overlays:** **+ Overlay from a template** makes one
  and shows it. **Show** puts one on air and **Hide** takes it off.
- **In OBS, under Sources:** press **+**, then **Overlay**, then its name. It goes on top of the scene.
  You can move it, change its size or hide it there, like any other source.

A new one fits the picture. What you change on the overlay's own page shows in every scene it is in,
at once. If the overlay is deleted, its source says **Deleted**.

### What happens then

1. **CTD OBS takes the Extra feeds** over loopback inside the server (CTD Relay Feed sources) and
   composites two canvases: **landscape** and **vertical**. Nobody marks the profile's inputs as
   fed: OBS feeds them, and each input's card on the Status page says so.
   - The first start makes a scene for each Extra feed there is: **Camera 1**, **Camera 2** and so
     on. With more than one there is also **Wide**, which shows all of them.
   - With no Extra feed yet it makes **Camera 1** alone. That one waits, and takes the first Extra
     feed you add by itself (not while you are live or recording).
   - A camera you add later goes into the scene on Preview with **Add to scene**.
2. **Its two outputs go back into Relay** over loopback, into the profile's Landscape and Vertical
   inputs. Relay restreams them the way it restreams a desktop CTD OBS: destinations, test mode,
   alerts, reports and chat work as before. **CTD OBS never streams to a platform itself.**
3. **You control it** in two ways:
   - **The Studio**, the first page at `https://<your server>/`. It has all of OBS: Preview and
     Program, scenes, sources, the audio mixer, transitions and the vertical canvas. Above it are
     **Test mode**, **Go live** and **Record**. In the dock beside it are your overlays, the chat,
     the destinations and the cameras. **Simple view** leaves only what it takes to run a show, and
     is what a phone starts with. OBS alone is at `/obs/`. Both are behind the server's sign-in;
     there is no second one.
   - **The Live apps.** They reach CTD OBS's obs-websocket through the Live apps' socket on the
     server. They see no difference from a desktop CTD OBS. obs-websocket itself is never open to
     the network. It is not what `/obs/` is: `/obs/` is CTD OBS Web.

The Live console is not part of this. It is a show's Live page, under **Shows** in the menu.

### Going live

**Go live** is in the Studio's bar. **Auto go-live** is **off** by default for the profile CTD OBS
feeds: CTD OBS sends its pictures as soon as it runs, so with auto go-live on a show would start by
itself. The switch is on the **Status** page (press the stream's status in the header). Relay asks
before it turns it on.

### If CTD OBS stops during a show

**In server mode CTD OBS is the feed.** If it stops, the picture stops.

- The server starts it again by itself: after 1 second, then 2, 4, 8 and 16, and 30 at most.
- **After one crash the show goes on by itself.** Until then viewers get no new picture: for 7 to 8
  seconds on landscape and 10 to 11 on vertical. (Measured in the end-to-end test, without a graphics
  card. Relay makes the vertical picture from the landscape one there, so it comes later.)
- It comes back as you left it: the scene on Program, what is hidden or moved, volumes, filters.
  CTD OBS writes a change down 3 seconds after the last one, and every 10 seconds while you keep
  changing things, so only the last seconds before a crash can be missing.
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
| CTD OBS is on but not answering (starting, restarting, stopped) | `502` with the code `obs_unavailable`. In a browser: Relay's own page, "Video is starting", "Video is not answering" (it runs but its health check gets no answer) or "Video is not running", with **Restart video** for an admin; it opens OBS by itself once video runs. A script (`curl`) gets the code as JSON |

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
it into a ticket or a chat. The same goes for the folder `plugin_config/obs-browser` inside `obs/`:
CTD OBS draws your overlays with a browser, and that browser remembers the addresses it opened, with
the overlays' keys in them. Leave it out of anything you send to somebody. A new key for an overlay
makes the old address useless. Turning server mode off stops CTD OBS and keeps both folders for next
time.

### What it needs

- An **x86-64** machine. The image is built for amd64 only.
- **Real CPU: 8 cores, when there is no graphics card.** OBS then draws every picture on the processor.
  Measured on the cores of a 2012 server (Xeon E5-2690) at the starting picture size: about 3 cores with
  an empty picture, 4 to 6 with one camera, and about 1 more with an overlay. One 720p camera is the
  supported setup without a graphics card. Leave the rest of the machine free. While it is busy with
  other work, OBS draws fewer pictures a second and motion is less smooth. The streams go first: they
  keep their frame rate.
- **Or an NVIDIA card.** CTD OBS then draws on the card, and draws the vertical picture itself too. The
  card doesn't need a video encoder: without one the processor still encodes. Measured on 30 December 2026
  with an old mining card (P104-100) at 1920×1080 and 1080×1920, 30 fps: 6 cores for the whole container,
  against 14 without the card, where OBS drew the landscape only. To use it, install NVIDIA's driver with its
  OpenGL part (Ubuntu: `libnvidia-gl-…`) and the NVIDIA Container Toolkit on the host, and give the
  container `devices: ["nvidia.com/gpu=all"]`. **Settings › Health and logs** says when OBS draws in
  software. AMD and Intel cards have not been tried. If the server ran without the card before, OBS's own
  vertical picture is still off: switch on **Settings › Video › Vertical canvas**. Then look at
  **Vertical** in the Studio: overlays that were added before are not in it yet.
- **Memory: 16 GB** in the machine is a good size when other programs run on it too. OBS alone takes 1 to
  3 GB.
- The starting picture size is **1280×720 landscape and 720×1280 vertical at 30 fps**. Without a graphics
  card OBS draws the landscape picture only, and Relay cuts the vertical one out of the middle of it.
- Before a real show, run it in test mode and watch CTD OBS's fps and skipped frames. If frames are
  skipped, use a smaller picture or a lower frame rate, or use hybrid for that show.
- The server measures its encoders once, as it starts. If it was busy just then (a NAS that starts all
  its apps at once), it can refuse a destination's own quality as too slow. Press **Settings ›
  Transcoding › Check again** when it is calm.

### Not in server mode

Capture cards or screens on the server, the virtual camera, NDI and OBS's updater. Cameras come in
over the network.

## Both at once

The plan allows server mode and a desktop CTD OBS on the same show, with the desktop as the backup.
How you choose which one is on air is not built yet. Automatic failover between them is a later
phase.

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

- [Install the beta](INSTALL.md), on a Docker server of your own.
- [Test install: runbook](TEST-INSTALL.md).
- [Licences and source](LICENSES.md).
- Remote access, SRT and sign-in in detail: `relay-pro/docs/relay-pro/` (REMOTE-ACCESS.md,
  SIGN-IN.md, STUDIO.md, OBS.md).
