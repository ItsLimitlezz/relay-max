# Relay Max: install the beta

Relay Max is a streaming server you run yourself: OBS, overlays, chat and streaming to every platform, all
in the browser. Cameras and phones send to the server, so the show needs no OBS computer.

**This is a closed beta.** It is for a few people who want to try it and say what breaks. Use it for shows
you can afford to lose, and keep your usual way of streaming ready.

## What has been tried, and what has not

| Tried | Not tried yet |
| --- | --- |
| Every change goes through an automatic test: a camera, OBS, an overlay, streams to test servers, a crash of OBS in the middle | A long real show, run by a person |
| With one NVIDIA card (an old P104-100), and without a card | AMD and Intel cards, and other NVIDIA cards |
| Made-up phone streams: turned while sending, 60 fps, H.265, a bad network | A real phone |
| Ubuntu 24.04 with Docker | TrueNAS, Windows, macOS and ARM computers. The image is for x86-64 only |

**OBS's memory over many hours is still being measured.** Look at it during long shows: **Settings ›
Health and logs**. The install file has a limit, so OBS can't take the whole server down.

## What you need

- **A Linux server, x86-64**, with [Docker Engine](https://docs.docker.com/engine/install/) and its Compose
  plugin. `docker compose version` must answer. Tried with Docker 29 and Compose 2.40; much older ones may
  not understand the install file.
- **Either an NVIDIA card or 8 real processor cores.** Without a card OBS draws on the processor: count on
  one 720p camera, and a vertical picture that is cut out of the landscape one.
- **16 GB of memory.**
- **20 GB of free disk space**, and more for recordings.
- **Enough upload.** Every platform gets its own copy of the stream. Three platforms at 6 Mbit/s are 18 Mbit/s.
- **A camera that sends SRT:** a phone with Moblin or Larix Broadcaster, or an encoder. RTMP can't be used.
- **Ports 80, 443, 8890/udp and 5000/udp free** on the server. If another program has 80 or 443, see
  [Problems](#problems).

## 1. Install

```sh
mkdir relay-max && cd relay-max
curl -fsSL -o compose.yaml https://raw.githubusercontent.com/ItsLimitlezz/relay-max/main/deploy/docker/beta.compose.yaml
mkdir data && sudo chown 568:568 data
```

Open `compose.yaml` and set your time zone in the line `TZ:`. With an NVIDIA card, do the
[next part](#with-an-nvidia-card) first. Then:

```sh
docker compose up -d
docker compose ps
```

The first start downloads about 1.2 GB. After a minute or two `docker compose ps` says **healthy**.

### With an NVIDIA card

1. Install NVIDIA's driver on the server, with its OpenGL part (Ubuntu: the package `libnvidia-gl-…` of the
   same version). `nvidia-smi` must show the card.
2. Install the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html).
   `nvidia-ctk cdi list` must show `nvidia.com/gpu=all`.
3. In `compose.yaml`, take the `#` away from the two lines `devices:` and `- nvidia.com/gpu=all`.

After the first sign-in, **Settings › Health and logs** says if OBS still draws in software.

## 2. Sign in for the first time

The server prints a **setup code** for its first user:

```sh
docker compose logs | grep -oE 'Setup code: +[A-Z0-9-]+' | tail -1
```

Open `https://<your-server>/` in a browser, with the server's address in your network. The browser warns
about the certificate, because it is the server's own: go on to the page. Enter the code and choose a user
name and a password. The code is new after every restart until that is done.

## 3. Set up the show

The set-up guide opens by itself: a look, a camera, and where the show goes.

1. **A look:** choose a template for the first overlay, or **None**.
2. **A camera:** give it a name and press **Add camera**. The guide shows its details for the phone or the
   encoder. They hold a key, so share them only with the person at that camera. What to set in Moblin and Larix
   is in the [user guide](GUIDE.md#where-the-cameras-go).
3. **Where the show goes:** skip it now, and add it when the picture is right.

Then the **Studio** opens: scenes, preview and program, sound, overlays, chat, cameras, Record and Go live.
Everything in it is explained in the [user guide](GUIDE.md).

## 4. Before the first real show

1. **Start with Test mode.** Press **Test mode** in the Studio while you are offline. Streams are then private
   where the platform can do that, and platforms that can't are skipped.
2. **Connect a platform:** **Settings › Accounts**, then **Settings › Destinations**. Twitch, YouTube, Kick and
   Facebook pages need a free developer app of your own; the page says how.
3. **Press Go live**, and let it run for as long as a real show. Watch the picture, listen to the sound, and
   turn a camera off and on.
4. **Look at Settings › Health and logs** during it. OBS's frames per second must stay where they are, and
   skipped frames must not climb. If they do: a smaller picture or fewer frames in **Settings › Video**.
5. **Press End**, turn **Test mode** off, and do the show.

## From outside your network

Forward on the router only what you use:

| Port | For |
| --- | --- |
| 443/tcp and 80/tcp | The web pages from anywhere, with a free certificate for your public address. Or use the Cloudflare tunnel in **Settings › Remote access** and forward neither |
| 8890/udp | Cameras and phones outside your network. They are encrypted |
| 5000/udp | Cameras that bond several networks (SRTLA) |

**Never forward 1935, 4455, 4848 or 4860.** Before you forward 443, choose a strong password, and turn on
two-factor sign-in under **My account**.

## Update

While nothing is live and nothing is being recorded, in the folder `relay-max`:

```sh
docker compose stop
sudo cp -a data "data-$(date +%Y-%m-%d-%H%M%S)"    # a copy, for the way back
docker compose pull && docker compose up -d
```

Everything stays: users, cameras and their addresses, overlays, scenes. Nothing updates by itself. The copy
needs as much space as `data`, recordings included. Delete old copies when the new version has done a show.

**Going back.** Note the build at the bottom of any page before you update, for example `build 1a2b3c4`. To go
back to it, with the newest copy (its name has the date and the time):

1. `docker compose down`
2. `sudo mv data data-not-used`, then `sudo mv data-<date-and-time> data`
3. In `compose.yaml`, write that build in the `image:` line, as `relay-max:sha-<short>`
4. `docker compose up -d`

What was changed since the copy is lost.

## Remove

```sh
docker compose down
```

The folder `data` still has everything, with your accounts' keys. Delete it when you are sure:
`sudo rm -r data`, in the folder `relay-max`.

## Problems

| What you see | What to do |
| --- | --- |
| `port is already allocated` | Another program has that port. For the web pages change the left number, for example `"8443:8443"`, and add `PUBLIC_PORT: "8443"` under `environment:`. The address is then `https://<your-server>:8443/` |
| An error about the bind source path | The folder `data` is missing: step 1 |
| It never gets healthy, and the log says it can't write | `data` has the wrong owner: `sudo chown -R 568:568 data` |
| An error with `nvidia.com/gpu` | Docker doesn't find the card: `nvidia-ctk cdi list` must show it |
| "Waiting for a camera" in the picture | The camera isn't connected, or not in this scene: in the Studio, under **Cameras**, press **Add to scene** |
| The phone can't connect | Is it in the same network, or is 8890/udp forwarded? In Moblin: **Implementation: Official**, and H.264 |
| The vertical picture is only the middle of the landscape one | There is no graphics card. If you added one later, switch on **Settings › Video › Vertical canvas** |
| The picture stops for some seconds | OBS stopped and the server started it again. Please report it |
| You forgot your password | `docker compose exec relay-max relay-pro cli list-users`, then `docker compose exec relay-max relay-pro cli reset-password <username>` |

## Report a problem

[Open an issue](https://github.com/ItsLimitlezz/relay-max/issues/new/choose). Say what you did, what you saw and
at what time, and add:

- the build, from the bottom line of any page;
- the card, or "no card";
- the lines around that time from **Settings › Health and logs**, from both logs. Keys and addresses are
  masked there. The output of `docker compose logs` is not masked in the same way, so don't post that one.

**Issues are public.** Never post a password, a stream key, the setup code or a camera's details. A security
problem doesn't belong there either: tell the person who invited you, in private.

## Licence and source

Relay Max is free software. This repository, Relay and Overlay are under the
[AGPL-3.0](../LICENSE), CTD OBS is under the GPL. The complete source is
in [this repository](https://github.com/ItsLimitlezz/relay-max) and the two it names, `relay-pro` and `ctd-obs`, at the
commit in the build's name. Every part and its licence: [Licences and source](LICENSES.md). It comes with no warranty.
