# Test install: runbook

A **test** install of Relay Max: CTD OBS and Relay Pro (Relay + Overlay) in one image,
with CTD OBS running inside the server (server mode). This page is for the person running the test.

There are two places to run it. From step 3 on the steps are the same.

| | Where | File |
| --- | --- | --- |
| **A** | A plain Docker host. The first test machine is one: an Ubuntu 24.04 virtual machine, x86-64, 8 cores without AVX2, 15 GiB memory, no swap, no GPU, Docker with Compose v2 (it pulls images, it does not build them). | [`deploy/docker/compose.yaml`](../deploy/docker/compose.yaml) |
| **B** | TrueNAS, next to the production install. | [`deploy/truenas/ctd-live-server-pro-test.yaml`](../deploy/truenas/ctd-live-server-pro-test.yaml) |

"The production install" ("prod" for short) is the Relay Pro app that runs the real shows. This
runbook never opens it, never reads it and never changes it.

## Where things stand

- **Max images are built.** The product image is
  `ghcr.io/itslimitlezz/relay-max:sha-<short>`: built from this repository on every push to
  `main`, x86-64 (amd64) only, with the real CTD OBS inside. `<short>` is the 7-character commit
  it was built from. It can be pulled without signing in to the registry.
- The first run of this runbook was on `sha-51515a5`, on a plain Docker host (A), on 22 December
  2026. The sealed simulation passed on it with `SIM_OBS=1`. What that run found is written in
  the steps below and [at the end](#what-the-first-max-build-showed).
- **The pages have changed since that run.** Relay Max opens with the **Studio** now: OBS, your
  overlays, the chat, the destinations and the cameras on one screen. It has no dashboard any more.
  On 24 December 2026 a program went through steps 2A to 6 as they are written here, on a fresh
  install (A) of `sha-ea007b3`: it ran the paste blocks of this page and pressed the buttons it
  names, and every step went as described. **No person has done it yet.** The end-to-end test
  presses the main buttons for every change, on GitHub's machine. Where a page and a step differ,
  write down both.
- **The image for the first test by a person is `sha-96ce5be`.** The sealed simulation passed on it on
  30 December 2026: 51 checks passed, none failed, one was skipped (`srtla-send`, not in the image). New
  in it since `sha-6171622`: security updates (Node.js, npm packages, MediaMTX, cloudflared), and the
  fixes of a review. A platform that stops receiving without a word reconnects, a full disk locks nobody
  out, and uploads are not cut off or lost.
- **Known in it:** when CTD OBS was killed (a power cut, for example) and the container is made new after
  that, as an update does, every overlay in the picture can stay blank. Then stop the container, delete
  `obs/ctd-obs/plugin_config/obs-browser/SingletonLock` in the data folder, and start it again.
- Relay Pro's own test builds are `:max-stub-sha-<short>`. They carry a **stand-in** for CTD OBS,
  not CTD OBS. This runbook is not for them: a stand-in build can never be called ready with it.
- Not `:latest` here: a test is of one build, so it is pinned to its commit.
- A few things are still open after that first run. They are listed
  [at the end](#still-open). When you meet one, write down what you saw.

## The gate: the sealed simulation

**No image is called ready before the sealed simulation has passed on it.** It comes first, before
any install. It is in [`sim/`](../sim/README.md).

What it is: two containers made from the image under test, on a Docker network with no route
outside. One is the server. The other plays the cameras, the operator and the platforms, with tools
already inside the image. It reaches no real platform, no account and no viewer. It publishes no
port on the host.

What it needs: an x86-64 machine with Docker and Compose v2, and `sudo` without a password. The
first test machine (A) is right for it. It is never run on the NAS.

How to run it: step 1 below. It passes only when it prints `RESULT: PASS`.

GitHub runs it for every change too, right after the end-to-end test and on the same image, with a
smaller picture (`SIM_LIGHT=1`). That finds what is broken before a person starts. It does not
replace step 1, which has the picture size of a show.

What it does not prove: the pages. It works the server through its API, so nobody presses a button,
and there is no overlay in its scene. The end-to-end test does that in a browser, with the real CTD
OBS ([`e2e/README.md`](../e2e/README.md), steps 3g to 4p and 7c), and keeps a picture of every page.
Steps 3 to 5 of this runbook check them on the test install.
See [`sim/README.md`](../sim/README.md), "Not covered".

## Rules for the run

- **No platform accounts and no destination on a real platform.** Not YouTube, not a test channel,
  nothing. The test install never goes live. "Does a restream arrive" is answered by the sealed
  simulation (step 6), not by a real channel.
- **Never connect prod's accounts, keys or data** to the test.
- **B only: only while nothing is live on prod.** Ask Juan. Do not open prod to find out. If a show
  starts during the run, stop the test app (Apps → `ctd-live-server-pro-test` → Stop) and carry on
  later.
- **TrueNAS changes on the web UI only:** the Apps page, and the Datasets page for the new dataset.
  Never in a TrueNAS shell.
- **Never paste an address, a key, a token, a pairing code, the setup code or an SRT address** into
  a ticket, a commit or a chat. In anything written down the placeholders stay placeholders
  (`<short>`, `<pool>`, `<NAS-LAN-address>`, `<docker-host>`, `<prod-app>`).

## What the test never touches (B)

| | Prod | This test |
| --- | --- | --- |
| App name | `<prod-app>`: write down what the Apps page shows | `ctd-live-server-pro-test` |
| Image | `ghcr.io/itslimitlezz/relay-pro:<prod-tag>`: write down what the Apps page shows | `ghcr.io/itslimitlezz/relay-max:sha-<short>` |
| Dataset | `<prod-dataset>`: write down what the Apps page shows | `<pool>/apps/ctd-live-server-pro-test` (new, empty) |
| Host ports | Its own. The Apps page lists them | 31443/tcp and 31890/udp only |
| Router | Its own forwards | **Nothing.** LAN only |
| CTD OBS inside the server | off | on (Relay Max runs it always; the file also says `RELAY_PRO_OBS=1`) |

Keep that note for yourself. It does not go into a ticket or a commit.

Nothing in this runbook stops, edits, upgrades or restarts prod's app, changes its image, reads or
writes its dataset, opens its web UI or changes a router forward. The test has CPU and memory
limits so that it cannot starve prod. They are starting values, to be confirmed by the benchmark.
If a step would touch prod, stop and ask Lester.

## 0. Tools and values

On a Docker host you need a checkout of this repository first. No submodules are needed for the
test.

```sh
# Paste block 0a: on the Docker host, once.
git clone https://github.com/ItsLimitlezz/relay-max && cd relay-max
```

Paste block 0 goes into every terminal you use for the test: on the Docker host (A), and on your
own computer (B).

```sh
# Paste block 0: once per terminal window. Replace <short> first. Nothing here is committed.
SHORT='<short>'                         # the 7-character commit of the Max image to test: 96ce5be for the first test
IMAGE="ghcr.io/itslimitlezz/relay-max:sha-${SHORT}"
TEST='https://127.0.0.1:31443'          # A: on the Docker host, or through the SSH tunnel (step 2A)
# TEST='https://<NAS-LAN-address>:31443'  # B: use this line instead, with the NAS's LAN address
filled() { case "$1" in '' | *'<'*) echo "Replace the placeholder in angle brackets first. Nothing was done."; return 1 ;; esac; }
filled "$SHORT" && echo "image to test: $IMAGE"
command -v ffmpeg >/dev/null && ffmpeg -hide_banner -protocols 2>/dev/null | grep -qw srt \
  && echo "ffmpeg: SRT ok" || echo "ffmpeg: missing, or built without SRT (needed for step 5)"
```

Expected: `image to test: …` with your tag, and `ffmpeg: SRT ok` on the machine that will send the
test camera (step 5). On Ubuntu, `sudo apt-get install -y ffmpeg` gives an FFmpeg with SRT. On a
Mac, `brew install ffmpeg` does.

## 1. The gate: run the sealed simulation

On a Docker machine (A), in the checkout of this repository.

```sh
# Paste block 1: the sealed simulation on the image to test, with CTD OBS on, 120 s of soak.
filled "$SHORT" && (cd sim && SIM_OBS=1 ./run-sim.sh "$IMAGE" 120)
```

Expected, at the end:

- `RESULT: PASS`, and the command ends with 0;
- `relay container: oom=false restarts=0 exit=0 | kernel bad events: 0`. The last number counts the
  whole machine: above 0, look in `dmesg` for an event from the time of the run. Only that fails.

The report is in `sim/runs/<time>/out/report.txt`. Keys, codes and addresses are masked in it.

If it says `RESULT: FAIL`, stop here. The image is not ready. Send the report to Lester. Do not
install it anywhere.

On the first test machine, never run the simulation and the test install at the same time. Each
may use up to 10 GiB of memory, and the machine has 15 GiB and no swap.

## 2A. Install on a plain Docker host

Only a tag that passed step 1.

```sh
# Paste block 2A-1: on the Docker host, in the checkout. Makes the test folder and its data folder.
filled "$SHORT" && {
  mkdir -p ~/ctd-live-server-pro-test/data
  sudo chown 568:568 ~/ctd-live-server-pro-test/data     # the container runs as user 568
  sudo chmod 700 ~/ctd-live-server-pro-test/data         # it will hold the test's keys
  sed -e "s#<short>#${SHORT}#g" deploy/docker/compose.yaml > ~/ctd-live-server-pro-test/compose.yaml
}
```

```sh
# Paste block 2A-2: start it. Every later docker command is run in this folder.
cd ~/ctd-live-server-pro-test
docker compose -p ctd-live-server-pro-test pull
docker compose -p ctd-live-server-pro-test up -d
docker compose -p ctd-live-server-pro-test ps
```

Expected: `ps` shows one container, `running`, and within a few minutes `healthy`. Its ports are
`127.0.0.1:31443->8443/tcp` and `127.0.0.1:31890->31890/udp`, and no others.

The data folder must exist and belong to `568:568` **before** the start. If it is missing, the
start stops with an error (on purpose: Docker would make it as root, and the app could not write).

Look at the log once: `docker compose -p ctd-live-server-pro-test logs | grep -i 'illegal instruction'`
must print nothing. **`Illegal instruction`** in the log means that a program in the image was built
for a newer processor: it needs AVX2, and the first test machine has none. Such a build is wrong for
this machine. Stop, take the install away (step 7) and report the tag. Do not work around it.

**Reaching it.** Both ports are bound to loopback (127.0.0.1: only the Docker host itself can
reach them). To open the web UI from your own computer, use an SSH tunnel, and leave it open:

```sh
# On your own computer. Then open https://127.0.0.1:31443 in the browser.
ssh -N -L 31443:127.0.0.1:31443 <user>@<docker-host>
```

To reach a port from another machine without a tunnel, bind it to the Docker host's LAN address in
your copy of `compose.yaml`. The comment in the file says how. Know this first: **Docker's
published ports bypass ufw.** A ufw rule does not block them. Bind only an address on a network you
trust, never one that faces the internet.

## 2B. Install on TrueNAS, next to prod

Only a tag that passed step 1 (on a Docker machine, never on the NAS).

1. **Before.** On the **Apps** page, write down what it shows for prod: its name, its image tag,
   its dataset, and that it is **Running**. Check that no app lists port 31443 or 31890. If one
   does, stop: pick other ports in your copy of the YAML first (the host port, `PUBLIC_PORT` and
   `SRT_PORT`).
2. **The dataset.** **Datasets** → select `<pool>/apps` → **Add Dataset**. Name
   `ctd-live-server-pro-test`, Dataset Preset **Apps** (or Generic) → **Save**. Select the new
   dataset → **Permissions → Edit** → owner user `apps`, owner group `apps` (uid and gid 568),
   apply → **Save**. A **new, empty** dataset. Never reuse or point at prod's.
3. **The app.** Paste block 2B puts the YAML on the clipboard with the two placeholders filled in.
   Then **Apps → Discover Apps → ⋮ → Install via YAML**. Name: **`ctd-live-server-pro-test`**.
   Paste. **Save**.

```sh
# Paste block 2B: on your own computer (a Mac), in the checkout. Nothing is committed.
POOL='<pool>'          # replace: your pool name
filled "$SHORT" && filled "$POOL" \
  && sed -e "s#<pool>#${POOL}#g" -e "s#<short>#${SHORT}#g" deploy/truenas/ctd-live-server-pro-test.yaml | pbcopy \
  && echo "copied to the clipboard: paste it into Install via YAML"
```

4. Wait until **Apps** shows `ctd-live-server-pro-test` **Running** (the first pull takes a few
   minutes). Prod's app must still show **Running**, unchanged. Looking at the Apps page is the
   only way this runbook checks on prod.

## 3. First sign-in: the one-time setup code

A fresh install has no user. It prints a one-time **setup code** in its log, in a line with
`Setup code:`. The first sign-in needs it.

- **A:** `docker compose -p ctd-live-server-pro-test logs | grep -oiE '"setupCode":"[^"]+"|Setup code: +[A-Z0-9-]+' | tail -1`
- **B:** Apps → `ctd-live-server-pro-test` → **Logs**, and look for `Setup code:`.

A new code is made at every restart until setup is done, so take the newest one.

Then open the test's web UI (`$TEST`) in the browser. Accept the self-signed certificate. Enter
the setup code and create the test install's own admin user: a new user name and a new password,
used nowhere else. It is not prod's user.

**Never paste the setup code anywhere** but that page. Not in a ticket, not in a chat, not in your
notes.

After the first sign-in the set-up guide opens, **Set up your show**. Leave it for a moment: first
make sure that nothing can go out. Press the stream's status (**Offline**) in the header. That
opens the **Status** page. There:

1. **Auto go-live** must be **off**. CTD OBS sends its pictures into the profile as soon as it
   runs, and a show must not start by itself. It is off by default (seen on `sha-51515a5`). If it
   is on, turn it off, end the session if one started, and write it down as a failure of the
   default.
2. Turn **Test mode** on (it can only change while offline) and check the **TEST MODE** badge in
   the header. Leave it on for as long as the test install exists.
3. Add no account and no destination. Never press **Go live**.

Then press **Studio** in the menu. The guide is there again. Go through it:

| The guide asks | What to do |
| --- | --- |
| **Choose a look** | Choose a template, or **None**. Then **Next** |
| **Add a camera** | Name it `test camera` and press **Add camera**. It says "Waiting for the camera…" and shows the camera's details. Leave them: step 5 copies them. Then **Next** |
| **Where does the show go?** | **Skip this step**. A test install never has a destination |
| **That's everything** | **Open the Studio** |

If the last step fails, press **Try again** once. If it fails again, press **Open the Studio without
it** and write down what it said. The guide opens by itself on a new install only. To see it again:
**Settings › General**, **Open the set-up guide**.

## 4. Check `/healthz`, CTD OBS and `/obs/`

```sh
# Paste block 4a: the test install answers, and CTD OBS is running inside it.
for i in $(seq 1 30); do
  body=$(curl -sk --max-time 5 "$TEST/healthz") && echo "$body" | grep -q '"ok":true' && break
  sleep 10
done
echo "test: $body"
case "$body" in
  *'"obs":"running"'*) echo "PASS: CTD OBS is running" ;;
  *) echo "NOT YET: read the obs word in the line above" ;;
esac
```

Expected within 5 minutes: `test: {"ok":true,…,"obs":"running"}` and `PASS`. The `obs` word is one
of:

| `obs` | Meaning |
| --- | --- |
| `starting` | CTD OBS is starting. Wait a minute and run the block again |
| `running` | Good |
| `restarting` | It stopped and Relay is starting it again. If it stays like this, it is a failure: collect the log |
| `stopped` | It cannot run (a missing program, a bad setting). A failure: collect the log |
| no `obs` at all | CTD OBS is switched off. The file was changed: `RELAY_PRO_OBS` must be `"1"` (only `"0"` switches it off) |

`"ok":true` says only that Relay answers. It stays true whatever CTD OBS does.

Then, signed in, open **`$TEST/obs/`** in the browser. OBS's own page loads under Relay Max's menu,
with no second sign-in. It shows Preview and Program, scenes, sources, the audio mixer and
transitions. The first start makes one scene, **Camera 1**. With no camera added its picture says
"Waiting for a camera". With one that does not send yet it is a card with the camera's name that says
the feed is offline.

Now press **Studio** in the menu. It is the same OBS, with two things of Relay's around it:

- **A bar above it:** the stream's status, **Test mode**, **Go live** (never press it here),
  **Record**, and **Full OBS** or **Simple view**. Full OBS is what opens first.
- **A dock at the right:** **Overlays**, **Chat** and **Going to**, with **Cameras** under them. On a
  window narrower than 1600 pixels it starts closed, as a strip at the right edge. Press the strip
  to open it.

There must be one menu and one header on the page, not OBS's own a second time.

The state of CTD OBS is the **Video** chip in the header. Its fps, CPU and logs are in **Settings ›
Health and logs**, and its settings in **Settings › Video**. On the **Status** page the Landscape
feed card says "From OBS.". Without a graphics card the Vertical one says "Made by Relay from the
landscape picture (no graphics card).".

```sh
# Paste block 4b: signed out, /obs/ must not load.
curl -sk -o /dev/null -w 'signed out, not a page load: %{http_code} (expect 401)\n' "$TEST/obs/"
curl -sk -o /dev/null -w 'signed out, a page load: %{http_code} (expect 302)\n' -H 'Accept: text/html' "$TEST/obs/"
curl -sk -D - -o /dev/null -H 'Accept: text/html' "$TEST/obs/" | grep -i '^location:'
curl -sk -o /dev/null -w 'forged identity header: %{http_code} (expect 401)\n' \
  -H 'x-relaypro-identity: v1.forged.forged' "$TEST/obs/"
```

Expected: `401`, `302`, a `location:` that starts with `/login?next=`, and `401`. Never `200`.

## 5. Send a test camera into an Extra feed

**The camera never goes into the profile's Landscape or Vertical input.** In server mode those two
inputs are CTD OBS's **outputs**: CTD OBS sends its two finished pictures into them. A camera goes
into an **Extra feed** (a guest feed). CTD OBS takes it from there. The Studio calls it a
**camera**, the Status page an **Extra feed**: it is the same thing.

1. In the Studio, in the dock, under **Cameras**: `test camera` is there if you added it in the
   set-up guide. If not, press **+ Camera**, name it `test camera` and press **Add camera**.
2. Press **Copy ingest details** on it. The clipboard now holds several lines, with the feed's key
   and the SRT passphrase in them. Paste them into paste block 5 when it asks, and nowhere else.
   The block picks the SRT address out by itself. Its stream id has the form
   `publish:guest/<slot>`.
3. The host in that address is the one you opened the web UI with (or **Settings → General →
   Ingest host**, when set). It must be reachable from the machine that sends the camera. The port
   is **31890**. With A and the loopback ports, send the camera from the Docker host itself.
4. **Do not route the Extra feed into the profile** (on the Status page, the Extra feed's routing
   can send it straight into Landscape or Vertical). That would go around CTD OBS.

```sh
# Paste block 5: a stand-in camera (960x540, 30 fps, a tone) into the Extra feed. Ctrl-C stops it.
send_camera() {
  local line url=''
  echo 'Paste the ingest details now, then press Enter twice. Nothing is shown.'
  while IFS= read -r -s line && [ -n "$line" ]; do
    case "$line" in *srt://*:*streamid=publish:guest/*) url="srt://${line##*srt://}" ;; esac
  done
  case "$url" in
    srt://*:31890\?*)
      ffmpeg -hide_banner -loglevel warning -stats -re \
        -f lavfi -i "testsrc2=size=960x540:rate=30" \
        -f lavfi -i "sine=frequency=1000:sample_rate=48000" \
        -t 900 -map 0:v -map 1:a \
        -c:v libx264 -preset veryfast -tune zerolatency -pix_fmt yuv420p -b:v 1500k -maxrate 1500k -bufsize 3000k -g 60 \
        -c:a aac -b:a 128k -ar 48000 \
        -f mpegts "$url" ;;
    '') echo 'No SRT address of an Extra feed in what was pasted. Nothing sent.' ;;
    *) echo 'That Extra feed is not on the test port (31890). Nothing sent.' ;;
  esac
}
send_camera
```

Expected: FFmpeg's `frame=… fps=30 … bitrate=…` line keeps counting, for up to 15 minutes.

The block sends only to an Extra feed (`publish:guest/…`) on port 31890. An address of the
profile's own input (`publish:live/…`) is not picked up at all. So the camera cannot go into the
profile's input, and it cannot go to prod. If FFmpeg prints an error, do not copy the error line
into a ticket: it can hold the address.

The camera is **960×540** on purpose. No canvas of CTD OBS has that size, so a camera picture that
went around CTD OBS is easy to tell.

5. The camera must be in the scene **Camera 1**. The first Extra feed goes into it by itself, a
   second or two after it was added (not while the profile is live or recording). With a graphics
   card the vertical canvas has its own Camera 1 with the same camera. If the camera is online and
   the picture still says "Waiting for a camera", press **Add to scene** on it in the dock, and
   write down that you had to. (Nobody marks the profile's inputs: OBS feeds them.)

Then check, with the camera running:

| # | Check | Pass | Fail |
| --- | --- | --- | --- |
| 5.1 | The Studio's dock, **Cameras**, `test camera` | Online, `960×540` | Offline: the camera did not arrive |
| 5.2 | On the **Status** page (the stream's status in the header), the **Landscape** and **Vertical** feed cards | Both **Online** | One is Offline: CTD OBS is not sending it |
| 5.3 | **Resolution** on those two cards | The size of CTD OBS's canvases. `1280×720` for Landscape and `720×1280` for Vertical, at 30 fps (seen on `sha-51515a5`; without a GPU the vertical canvas is off and Relay makes Vertical from Landscape) | `960×540` on either card. **That is the bare test camera, and CTD OBS did nothing** |
| 5.4 | The badge **Source: extra feed …** on those two cards | Not there | There: the Extra feed is routed straight into the input, around CTD OBS |
| 5.5 | Stop the camera (Ctrl-C) for 30 seconds | `test camera` goes Offline. Landscape and Vertical **stay Online**: CTD OBS keeps sending its canvases | Landscape or Vertical goes Offline with the camera: their picture was the camera's own |
| 5.6 | Start the camera again: type `send_camera` and paste the ingest details once more. Look at Program for a minute. Then **Watch** on Landscape and on Vertical | The test pattern is back in Program a few seconds after the camera started, and it stays. **Watch** shows CTD OBS's scene with the test pattern in it. Vertical is upright, taller than wide | A card with the camera's name that takes the picture's place again and again; a picture with no camera in it; a Vertical that is a wide picture |
| 5.7 | CTD OBS's own numbers (fps, CPU, skipped frames), in **Settings › Health and logs** (the Video card) | fps steady, skipped frames not climbing. A: about 30. B with the 4 cores of its file: about 10 with a camera and an overlay, so motion is not smooth there. The file says what more cores give | fps falling or skipped frames climbing: write the numbers down |
| 5.8 | **Record** in the Studio's bar. Wait 20 seconds, then **Stop recording**, and press it again when it says **Tap again to stop recording**. Then open **Recordings** beside it (also in the menu: **Library**, **Recordings**) | The session stays **Offline**. The recording is in the list with its length and size, and **plays or downloads** | No recording in the list; one of 0 bytes or with no length; one that still says it is recording a minute after Stop; a session that started |
| 5.9 | **An overlay.** The Studio's dock, **Overlays**, **+ Overlay from a template**: choose one, press **Make it and show it**. (One you chose in the set-up guide is in the list already.) Then **Hide**, then **Show** | The list says **On air** and the overlay is drawn over the camera, in Program and in **Watch** on Landscape. **Hide** takes it away and **Show** brings it back | **Can't draw** or **Not drawing** in the list; a black or grey box over the camera; one that stays after Hide. Write down which |

5.3, 5.4 and 5.5 are the checks that fail when the picture is only the bare test pattern. All
three must pass.

## 6. Does a restream arrive? The sealed simulation says

**The test install never goes live.** It has no destination and no account, so there is nothing to
go live to. Do not add one "just to see".

1. In the header, the stream's status must be **Offline**, and it must have stayed Offline through
   step 5 (Test mode on, Auto go-live off: step 3).
2. Take the answer from step 1: the sealed simulation's `RESULT: PASS` for this same tag. In it,
   two destinations reach "live" and its fake platform receives the right picture and sound.

Which switch the simulation uses, so that nobody copies it by mistake: the simulation goes live
with Test mode **off**. Relay sends nothing to a Custom RTMP destination while Test mode is on, and
the simulation's fake platform is a Custom RTMP destination. That is safe only because its network
is sealed. On the test install Test mode stays **on**, and **Go live** is never pressed.

## What to write down

- The image tag tested (`relay-max:sha-<short>`), and A or B.
- Step 1: `RESULT: PASS` or `FAIL`, and the last lines the script printed.
- Pass or fail for each check in steps 4 and 5.
- CTD OBS's fps, CPU and skipped frames, and the container's CPU and memory (A:
  `docker stats --no-stream`).
- Everything listed under "Still open" that you saw.

No address, key, code or SRT address in the notes.

## Later: a newer image on the same test install

Nothing has to be set up again. The new image starts on the data the one before left: users, cameras
and their addresses, API keys, settings, overlays, and everything in CTD OBS (scenes, sources, places,
volumes, filters). The set-up guide stays closed.

Before: step 1 with the **new** tag in `SHORT` (`RESULT: PASS`, or stop here). The stream is
**Offline**, and nothing is being recorded.

**A, the Docker host.** Paste block 0 first, with the new tag.

```sh
# Paste block U: gets the new image, stops the test, keeps a copy of its data, starts the new image on it.
filled "$SHORT" && cd ~/ctd-live-server-pro-test \
  && { [ ! -e "data-before-${SHORT}" ] || ! echo "Updated to this image before. Nothing was done."; } \
  && docker pull -q "$IMAGE" && {
  docker compose -p ctd-live-server-pro-test stop          # up to 60 s: CTD OBS saves and quits
  sudo cp -a data "data-before-${SHORT}"                   # the way back
  cp compose.yaml "compose-before-${SHORT}.yaml"
  sed -i -E "s#(image: .*relay-max:sha-)[0-9a-f]{7}#\1${SHORT}#" compose.yaml
  docker compose -p ctd-live-server-pro-test up -d
}
```

**B, TrueNAS.** **Apps → `ctd-live-server-pro-test` → Stop**. **Datasets** → the `-test` dataset →
**Take Snapshot**. Then **Apps** → the test app → **Edit**: change the tag in the `image:` line and
nothing else. **Save**.

Then check:

1. The usual user signs in, and the Studio opens, not the guide.
2. Scenes, sources, and what was moved, hidden or turned down are as they were. The camera comes back
   by itself: its address is the same.
3. The stream is **Offline** and stays so.

**An overlay that was put into OBS by hand**, as a browser source with a copied address, goes on as it
was. In the Studio's **Overlays** tab it is called **Added by hand**. **Show** puts Relay's own in its
place and hides that one, which can then be deleted in OBS.

**Going back** is the image from before with the copy from before. What was changed since is lost.

```sh
# Paste block U-back (A): with the same SHORT as in block U.
filled "$SHORT" && cd ~/ctd-live-server-pro-test && [ -d "data-before-${SHORT}" ] && {
  docker compose -p ctd-live-server-pro-test down
  sudo mv data "data-after-${SHORT}" && sudo mv "data-before-${SHORT}" data
  mv "compose-before-${SHORT}.yaml" compose.yaml
  docker compose -p ctd-live-server-pro-test up -d
}
```

On TrueNAS: **Stop**, roll the `-test` dataset back to the snapshot, put the old tag back.

**What was tried** (December 2026, on a machine without a graphics card, not on the NAS): the image
`sha-c5c1ca8` with a camera, a second scene, a destination, an API key and an overlay added by hand, then
a newer image on its data, then `sha-c5c1ca8` again. All of it was there both times, and no show started.
CTD OBS ran again about 3 seconds after the start. Going back was tried on the data the newer one had
used, not on the copy. Two things are missing then: the CTD OBS of `sha-c5c1ca8` doesn't draw an overlay
added in the newer one, because it doesn't know that kind of source yet, and **Reports** is off, because
the newer one has changed the reports' tables. The copy from before has neither problem.

## 7. Take it away

Any time, for any reason: a failure, a show about to start, or the test is done.

**A, the Docker host:**

```sh
# Paste block 7A: stop and remove the container, then the test's data (its keys too).
cd ~/ctd-live-server-pro-test && docker compose -p ctd-live-server-pro-test down
cd ~
sudo rm -rf ~/ctd-live-server-pro-test/data      # read the path twice before you press Enter
sudo rm -rf ~/ctd-live-server-pro-test/data-before-* ~/ctd-live-server-pro-test/data-after-*   # if it was updated
rm ~/ctd-live-server-pro-test/compose*.yaml && rmdir ~/ctd-live-server-pro-test
```

`docker compose down` waits up to 60 seconds for CTD OBS to quit. `docker image rm "$IMAGE"` frees
the disk space, if you want. Close the SSH tunnel.

**B, TrueNAS:**

1. **Apps → `ctd-live-server-pro-test` → Stop**, then **⋮ → Delete** (confirm). This removes the
   test app's container only.
2. Optional, when the test data is no longer needed: **Datasets →
   `<pool>/apps/ctd-live-server-pro-test` → Delete**. Read the name twice: **only** the `-test`
   dataset, never prod's.
3. On the Apps page, prod's app shows **Running**, with the image tag you wrote down in step 2B.
   Nothing else to undo: the router was never changed, and prod's app, image and dataset were
   never touched.

```sh
# Paste block 7B: after the delete, nothing answers on the test port.
curl -sk -o /dev/null --max-time 5 -w 'test port: %{http_code} (expect 000)\n' "$TEST/healthz"
```

## If something fails

| What you see | What to do |
| --- | --- |
| Step 1 prints `RESULT: FAIL` | The image is not ready. Send `report.txt` to Lester. Install nothing |
| A: the pull is refused, or the tag is not found | The tag is not published yet, or you have no access to the package. Ask Lester. Never use another tag in its place, and never `:latest` |
| A: the start stops with an error about the bind source path | The data folder is missing. Run paste block 2A-1 |
| A or B: `/healthz` never says `ok`, or the log says it cannot write | The data folder or dataset does not belong to user 568 (step 2A or 2B) |
| The log says **`Illegal instruction`** (or CTD OBS's last exit names the signal `SIGILL`) | A program in the image was built for a newer processor: it needs AVX2, and this machine has none. The build is wrong for this machine. Stop, and report the tag and which program it was. Do not work around it |
| B: Install via YAML says "port is already allocated" | Another app has 31443 or 31890. Change the **host** side of the port in your copy of the YAML (and `SRT_PORT` and `PUBLIC_PORT` to match). Never touch prod's ports |
| B: the test app stays **Deploying**, with an image pull error | The tag does not exist yet. Ask Lester for the published tag |
| `obs` is `restarting` or `stopped` again and again | Collect the log (the lines with `"mod":"obs"`). Look for `Illegal instruction` in it. On A, `sudo dmesg \| grep -iE 'out of memory\|oom-kill'` says whether it ran out of memory. Report what you find. On B, raise a limit only if prod has headroom |
| `/obs/` shows "Video is switched off" (with `curl`: `503`, the code `obs_disabled`) | CTD OBS is switched off: `RELAY_PRO_OBS` is `"0"` in the file you installed. It must be `"1"` |
| `/obs/` shows "Video is starting", "Video is not answering" or "Video is not running" (with `curl`: `502`, the code `obs_unavailable`) | CTD OBS is on but not answering (starting or restarting; running but silent; stopped). The page says why in words and opens OBS by itself once video runs. The Studio says the same in OBS's place. Look at `obs` in `/healthz` |
| FFmpeg: `Connection setup failure` | The host in the address cannot be reached from this machine, or the port is not published to it. See step 5, point 3 |
| Paste block 5 says "Nothing sent" | What was pasted holds no SRT address of an Extra feed on port 31890. Press **Copy ingest details** on the Extra feed again (not on the profile's own feeds), and check that `SRT_PORT` is 31890 in the file you installed |
| The Studio's picture says "Waiting for a camera" while `test camera` is Online | The camera is not in the scene. Press **Add to scene** on it in the dock (step 5, point 5), and write it down |
| Check 5.3 shows `960×540` on Landscape or Vertical | The camera is going around CTD OBS. Remove any routing on the Extra feed (5.4). If there is none, it is a failure of the build: report it |
| B: prod looks different in any way on the Apps page | Stop the test app (step 7) and tell Lester. The test must never change prod |

## What the first Max build showed

Seen on `sha-51515a5` on 22 December 2026, on a plain Docker host with no GPU. The page names are
that build's: its "Switcher" is called OBS now, and its dashboard is the Status page.

- There is no switch for CTD OBS. Relay Max runs it always; its settings are in
  **Settings › Video**. Only `RELAY_PRO_OBS=0` runs a server without it.
- The dashboard has no card for it. The Video chip in the header says its state, the feed cards
  say "From the Switcher.", and the numbers are in **Settings › Health and logs**.
- Nobody marks anything. The Switcher feeds the profile's inputs; the web UI has no link or unlink.
- `/obs/` is the Switcher: Preview and Program, scenes, sources, the audio mixer and transitions.
- The first start makes one scene, **Camera 1**, and puts the profile's Extra feed into it by
  itself: CTD OBS's log has it at its first start. (This page said until 23 December that someone
  has to choose the feed. That was wrong.)
- Auto go-live is off by default.
- The canvas is 1280×720 at 30 fps. Without a GPU the vertical canvas is off, and Relay makes the
  720×1280 Vertical picture from Landscape.
- The sealed simulation passes with `SIM_OBS=1`, and the picture its fake platform receives is
  CTD OBS's own. Since then the simulation also checks Record (`record`).
- Nothing in the image needed AVX2 on that machine: no `Illegal instruction` in the log.
- The image can be pulled without signing in to the registry.

## Still open

- **No person has used the new pages on a test install.** Programs have: the end-to-end test on
  GitHub's machine (plain http), and the walk through this page on 24 December 2026 (https). Both
  had one made-up camera and no graphics card. Steps 3 to 6 are the first real use.
- **Overlays in the picture.** The overlay address on an overlay's own page did not draw inside the
  server on the first run. The Studio puts an overlay into the scene another way since then: as CTD
  OBS's own **Overlay** source. The end-to-end test and the walk of 24 December saw it draw. On a
  test install: check 5.9.
- **A recording that stayed at 0 bytes and never stopped** was seen once on the first run. The cause
  is found and fixed in CTD OBS: on a server without a graphics card and with too much to do, drawing
  took all the time and the sound never came, so nothing was written and Stop waited for ever. Stop
  now always ends, at the latest 30 seconds after it was pressed. The disk had nothing to do with it.
  Check 5.8 and the simulation's `record` test look for it.
- **`kernel bad events` at the end of the simulation counts the whole machine**, not only the run.
  A number above 0 is a failure only if `dmesg` shows an event from the time of the run.
- The memory limits and the canvas sizes are starting values, to be confirmed by the benchmark. The
  CPU limit of the TrueNAS file is measured now: 4 cores are enough to see that everything works,
  not for a smooth picture with a camera and an overlay. The file says how many are.
- B (TrueNAS, next to prod) has not been run yet.
