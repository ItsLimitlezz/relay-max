# Test install on TrueNAS, next to prod (Mac Runner runbook)

A **test** install of CTD Live Server Pro (CTD OBS + Relay Pro in one image) that runs **next to
prod**, on the same NAS, and never replaces it. File:
[`deploy/truenas/ctd-live-server-pro-test.yaml`](../deploy/truenas/ctd-live-server-pro-test.yaml).

The Mac Runner does every step from a Mac on the same LAN: the TrueNAS web UI in a browser, and the
paste blocks below in Terminal. TrueNAS changes are made **on the web UI only (the Apps page, plus
the Datasets page for the new dataset), never in a TrueNAS shell**.

## Prod is not touched

| | Prod | This test |
| --- | --- | --- |
| App name | `relay-pro` | `ctd-live-server-pro-test` |
| Image | `ghcr.io/itslimitlezz/relay-pro:sha-b58e131` | `ghcr.io/itslimitlezz/relay-pro:max-sha-<short>` |
| Dataset | `<pool>/apps/relay-pro` | `<pool>/apps/ctd-live-server-pro-test` (new, empty) |
| Host ports | 30443, 30080, 8890/udp, 5000/udp, 4848 (and its LAN-only RTMP port) | 31443/tcp, 31890/udp only |
| Router | 443/80 (and 8890/udp, 5000/udp) forwarded to prod | **nothing**: LAN only |
| Server mode (headless CTD OBS) | off | on (`RELAY_PRO_OBS=1`) |

Nothing in this runbook stops, edits, upgrades or restarts the `relay-pro` app, changes its image
(`sha-b58e131`), reads or writes its dataset, or changes a router forward. The test has CPU and
memory limits (4 CPUs, 6 GB), so it can't starve prod. If any step would touch prod, stop and ask
Lester.

## Rules for the run

- **Only while nothing is live** on prod. Check the prod dashboard first (no profile live). If a show
  starts during the run, stop the test app (Apps → `ctd-live-server-pro-test` → Stop) and carry on later.
- **Test mode only.** No real audience from this install, ever.
- **Never connect prod's platform accounts** to the test. Some platforms rotate OAuth refresh tokens,
  so signing the same account in here can sign prod out. Use CTD's test channel only.
- **Never paste addresses, keys, tokens, pairing codes or SRT passphrases** into a ticket, a commit
  or a chat. The placeholders below (`<NAS-LAN-address>`, `<pool>`, `<short>`) stay placeholders in
  anything written down.

## 0. On the Mac: tools and variables

```sh
# Paste block 0: once per Terminal window. Fill in the two values (never commit them).
command -v ffmpeg >/dev/null || brew install ffmpeg      # Homebrew's ffmpeg has SRT (libsrt)
ffmpeg -hide_banner -protocols 2>/dev/null | grep -qw srt && echo "ffmpeg: SRT ok" || echo "ffmpeg: NO SRT"
export NAS='<NAS-LAN-address>'                 # the NAS's LAN address or LAN DNS name
export TEST="https://${NAS}:31443"            # the test install's web UI
export PROD="https://${NAS}:30443"            # prod's web UI: only ever read below
```

Expected: `ffmpeg: SRT ok`.

## 1. Before: prod's baseline

```sh
# Paste block 1: prod answers before the test is installed (read only).
curl -sk "$PROD/healthz"; echo
curl -sk -o /dev/null -w 'test port 31443 free: %{http_code} (000 = nothing there)\n' "$TEST/healthz"
```

Expected: prod's `{"ok":true,…}`, and `000` for the test port (nothing listens there yet). In the
TrueNAS web UI, **Apps**: note that `relay-pro` is **Running** and that no app lists port 31443 or
31890. If one does, stop here: pick other ports in the YAML first.

## 2. Create the dataset (Datasets page)

1. **Datasets** → select `<pool>/apps` → **Add Dataset**.
2. Name `ctd-live-server-pro-test`, Dataset Preset **Apps** (or Generic) → **Save**.
3. Select the new dataset → **Permissions → Edit** → owner user `apps`, owner group `apps`
   (uid/gid 568), apply → **Save**.

A **new, empty** dataset. Never reuse or point at `<pool>/apps/relay-pro`.

## 3. Add the app (Apps page)

1. Copy [`deploy/truenas/ctd-live-server-pro-test.yaml`](../deploy/truenas/ctd-live-server-pro-test.yaml)
   (paste block 3 prints it with the two placeholders filled in, from a checkout of this repo).
2. **Apps → Discover Apps → ⋮ → Install via YAML**. Name: **`ctd-live-server-pro-test`**. Paste.
   **Save**.

```sh
# Paste block 3: print the YAML ready to paste (replace the two values first; nothing is committed).
POOL='<pool>'          # your pool name
SHORT='<short>'        # 7-char commit of the max image to test (the L1 build: relay-pro:max-sha-<short>)
sed -e "s#<pool>#${POOL}#g" -e "s#<short>#${SHORT}#g" deploy/truenas/ctd-live-server-pro-test.yaml | pbcopy
echo "copied to the clipboard: paste it into Install via YAML"
```

3. Wait until **Apps** shows `ctd-live-server-pro-test` **Running** (the first pull takes a few
   minutes). `relay-pro` must still show **Running**, unchanged.

## 4. Verify `/healthz`, then `/obs/` loads

```sh
# Paste block 4a: the test install is healthy, and prod still is.
for i in $(seq 1 30); do
  body=$(curl -sk --max-time 5 "$TEST/healthz") && echo "$body" | grep -q '"ok":true' && break
  sleep 10
done
echo "test: $body"
echo "prod: $(curl -sk --max-time 5 "$PROD/healthz")"
```

Expected: `test: {"ok":true,…}` within 5 minutes, and prod's `{"ok":true,…}` as in step 1. On the
Apps page the test app's container shows **healthy**.

First sign-in: open `$TEST` (`https://<NAS-LAN-address>:31443`) in the browser, accept the
self-signed certificate, and create the test install's own admin user (a fresh install asks for one;
it is not prod's user). Then:

1. The dashboard shows **CTD OBS** (server mode) **running**: Relay supervises it like Overlay. If it
   says **starting**, give it a minute; **crashed** repeatedly is a failure (collect the app's logs:
   Apps → the app → Logs).
2. Open **`$TEST/obs/`** signed in: CTD OBS Web loads, with no second login (it trusts Relay's
   sign-in), and shows the default scene collection with a **landscape** and a **vertical** canvas.

```sh
# Paste block 4b: /obs/ is behind Relay's sign-in (signed out, it must NOT load).
curl -sk -o /dev/null -w '/obs/ signed out: HTTP %{http_code} (expect 302 or 401, never 200)\n' "$TEST/obs/"
curl -sk -o /dev/null -w '/obs/ with a forged identity header: HTTP %{http_code} (expect 302 or 401)\n' \
  -H 'x-relaypro-identity: v1.forged.forged' "$TEST/obs/"
```

## 5. Send a test camera with FFmpeg (SRT, LAN only)

1. In the test web UI: **Settings → OBS setup** → copy the **SRT address** of the profile's
   landscape feed. It carries the stream id and the SRT passphrase: keep it in the Terminal only.
   If it names another host, replace the host with `<NAS-LAN-address>` (or set **Settings → General →
   Ingest host**); the port is **31890**.
2. Paste block 5 sends a 10-minute test pattern with a tone, H.264 + AAC, at 1080p30:

```sh
# Paste block 5: stand-in camera -> the test install over SRT. Ctrl-C stops it.
read -r -s -p 'SRT address (not echoed): ' SRT_URL; echo
case "$SRT_URL" in
  srt://*:31890*)
    ffmpeg -hide_banner -loglevel warning -stats -re \
      -f lavfi -i "testsrc2=size=1920x1080:rate=30" \
      -f lavfi -i "sine=frequency=1000:sample_rate=48000" \
      -t 600 -map 0:v -map 1:a \
      -c:v libx264 -preset veryfast -tune zerolatency -pix_fmt yuv420p -b:v 4500k -maxrate 4500k -bufsize 9000k -g 60 \
      -c:a aac -b:a 128k -ar 48000 \
      -f mpegts "$SRT_URL" ;;
  *) echo "Not the test install's SRT port (31890): nothing sent." ;;
esac
```

Expected: FFmpeg's `frame=… fps=30 … bitrate=…` line keeps counting. In the test web UI the feed
shows a bitrate (about 4.6 Mbps). In `$TEST/obs/` the feed's CTD Relay Feed source shows the colour
test pattern on both canvases. The case check refuses any address that isn't the test's port, so the
camera can't go to prod by mistake.

## 6. A test-mode restream

With the test camera still running (step 5):

1. **Accounts / Destinations** (test install only): CTD's **test** channel (a YouTube destination on
   the test channel is the usual one: YouTube streams privately in test mode). Never prod's accounts.
2. On the dashboard turn **Test mode** on (it can only change while offline) and check the **TEST**
   badge.
3. **Go live.** Headless CTD OBS composites the camera; its landscape and vertical outputs come back
   into Relay over loopback, and Relay restreams them. OBS never streams to a platform itself.
4. Check, for 2 minutes:
   - the dashboard says **live, TEST**; the destination on the test channel is **live**, and any
     platform without a test mode says **Skipped — … has no test mode** (expected, not a failure);
   - the test channel's studio page shows the **private** test stream with the test pattern and tone;
   - the profile's landscape and vertical feeds show a bitrate (OBS's outputs coming back);
   - `$TEST/obs/` shows both outputs active, fps steady, no climbing skipped frames;
   - prod's dashboard (`$PROD`) is unchanged: offline, same destinations.
5. **End live.** Turn test mode off only if you want to; it changes nothing on prod either way.
6. Stop the camera (Ctrl-C in Terminal).

Write down: pass/fail per check, CTD OBS's fps and CPU from `/obs/` or the dashboard, and the image
tag tested (`max-sha-<short>`). No addresses, keys or SRT addresses in the notes.

## 7. Roll back: delete the test app

Any time, for any reason (a failure, a show about to start, or the test is done):

1. **Apps → `ctd-live-server-pro-test` → Stop**, then **⋮ → Delete** (confirm). This removes the
   test app's container only.
2. Optional, when the test data is no longer needed: **Datasets →
   `<pool>/apps/ctd-live-server-pro-test` → Delete**. Check the name twice: **only** the `-test`
   dataset, never `<pool>/apps/relay-pro`.

```sh
# Paste block 7: after the delete, the test port is gone and prod still answers.
curl -sk -o /dev/null --max-time 5 -w 'test port: %{http_code} (expect 000)\n' "$TEST/healthz"
echo "prod: $(curl -sk --max-time 5 "$PROD/healthz")"
```

Expected: `000` for the test port, prod's `{"ok":true,…}`. On the Apps page `relay-pro` is
**Running** on `sha-b58e131`, as it was in step 1. Nothing else to undo: the router was never
changed and prod's app, image and dataset were never touched.

## If something fails

| What you see | What to do |
| --- | --- |
| Install via YAML: "port is already allocated" | Another app has 31443 or 31890. Change the **host** side of the port in the YAML (and `SRT_PORT`/`PUBLIC_PORT` to match), never prod's ports |
| Test app stuck **Deploying**, image pull error | The `max-sha-<short>` tag doesn't exist yet: ask L1 for the published tag |
| `/healthz` never `ok` | Apps → the test app → Logs; dataset permissions (step 2) are the usual cause |
| CTD OBS **crashed** again and again | Logs (lines from the CTD OBS supervisor), then the CPU and memory limits: raise them only if prod has headroom |
| FFmpeg: `Connection setup failure` | Wrong host or port, or SRT encryption: copy the SRT address again (it carries the passphrase) |
| Prod looks different in any way | Stop the test app (step 7) and tell Lester. The test must never change prod |
