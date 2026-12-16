# Moving over: from Relay Pro to CTD Live Server Pro

CTD Live Server Pro is Relay Pro (Relay + Overlay) with CTD OBS added in the same image. Moving
over is an **image change on the same app and the same dataset**, not an import:

- **The same data directory works.** CTD Live Server Pro reads Relay Pro's `DATA_DIR` (`/data`)
  as it is: users, profiles, destinations, platform accounts and their keys, `master.key`, `tls/`
  (so CTD OBS's certificate pin still holds), Overlay's `overlay/` and `overlay-config/`, overlay
  URLs and their keys. Nothing to copy, no `relay-pro import`.
- **Server mode is opt-in.** After the move it runs exactly like Relay Pro: hybrid only, CTD OBS
  on the production machine connecting through the uplink, as today. Headless CTD OBS starts only
  when someone turns it on (`RELAY_PRO_OBS=1`, or **Settings**). Only then does it make
  `DATA_DIR/obs/` (its config, scene collections and profiles, 0700).
- **The same ports.** No new forwarded port: 443/80 (to 30443/30080), 8890/udp SRT, 5000/udp SRTLA.
  CTD OBS Web is served under `/obs/` on Relay's own port. Never 1935 on the router.

Try it on the [test install](TEST-INSTALL.md) first: it runs the same image next to prod, with its
own dataset and ports, and never touches prod.

## The rollback tag

**`ghcr.io/itslimitlezz/relay-pro:sha-b58e131`**: the image prod runs today (Relay Pro, before
CTD Live Server Pro). Write it down before the move. Rolling back is going back to that tag
together with the snapshot taken in step 2 (below).

| | Image |
| --- | --- |
| Before (prod today, the rollback tag) | `ghcr.io/itslimitlezz/relay-pro:sha-b58e131` |
| After (a tested max build) | `ghcr.io/itslimitlezz/relay-pro:max-sha-<short>` (the build that passed the test install) |

## Who and when

- **Prod moves only with Juan**, and **only while nothing is live** (no profile live, no show in
  the next hour). Lester runs it.
- **TrueNAS changes on the web UI only** (the Apps page, and the Datasets page for the snapshot),
  never in a shell.
- Only a `max-sha-<short>` that passed the [test install](TEST-INSTALL.md) runbook, all steps.

## The move (TrueNAS)

1. **Check nothing is live**: prod's dashboard shows every profile offline. Note the app's current
   image: Apps → `relay-pro` → it must say `sha-b58e131` (the rollback tag).
2. **Snapshot the dataset**: Datasets → `<pool>/apps/relay-pro` → **Take Snapshot**, name
   `pre-live-server-pro-<yyyy-mm-dd>`. This is what a rollback restores.
3. **Change the image only**: Apps → `relay-pro` → **Edit** (the YAML) → change the `image:` line
   from `ghcr.io/itslimitlezz/relay-pro:sha-b58e131` to
   `ghcr.io/itslimitlezz/relay-pro:max-sha-<short>`. Change nothing else: same app name, same
   dataset, same ports, same environment. **Save**. TrueNAS pulls the image and restarts the app
   (lives end cleanly in its 30 s stop grace; there are none, step 1).
   - Optional, recommended once server mode is used: add the `deploy.resources.limits` block from
     [`deploy/truenas/ctd-live-server-pro-test.yaml`](../deploy/truenas/ctd-live-server-pro-test.yaml),
     sized from the L4 benchmark, so headless CTD OBS can't starve the NAS.
4. **Check, still in hybrid** (server mode off):
   - Apps shows `relay-pro` **Running** and **healthy**; `https://<NAS-LAN-address>:30443/healthz`
     says `{"ok":true,…}`;
   - sign in with the usual user; profiles, destinations and accounts are all there;
   - `/studio/` opens with the same sign-in, the overlays and shows are there, and the OBS browser
     sources still load (same overlay URLs);
   - the desktop CTD OBS reconnects through the uplink by itself (same address, same certificate);
   - a **test-mode** go-live to the test channel works, then end it.
5. **Server mode, when wanted** (a separate decision, can be days later): turn it on in
   **Settings** (or add `RELAY_PRO_OBS: "1"` to the app's environment on the Apps page). CTD OBS
   starts as a supervised child; the dashboard shows it **running**; `/obs/` loads signed in. Try it
   in test mode first. Turning it off again stops headless CTD OBS and leaves `DATA_DIR/obs/` in
   place for next time. See the [user guide](GUIDE.md).
6. Keep the snapshot until CTD Live Server Pro has run real shows.

## Rollback

When anything in step 4 or 5 fails, or later for any reason, while nothing is live:

1. **Stop** the app: Apps → `relay-pro` → Stop.
2. **Restore the data**: Datasets → `<pool>/apps/relay-pro` → Snapshots →
   `pre-live-server-pro-<yyyy-mm-dd>` → **Rollback**. CTD Live Server Pro may have migrated
   Relay's database forward at its first start, and an older image is not guaranteed to open a newer
   schema: the snapshot is the safe way back. (`DATA_DIR/obs/`, if server mode made one, goes away
   with it; Relay Pro would ignore it anyway.)
3. **Back to the rollback tag**: Apps → `relay-pro` → Edit → `image:` back to
   **`ghcr.io/itslimitlezz/relay-pro:sha-b58e131`** (and remove `RELAY_PRO_OBS` and the resource
   limits if they were added) → Save. The app starts as it was before the move.
4. Check: `/healthz` ok, sign-in, overlays load, the desktop CTD OBS reconnects.
5. What changed since the move (new overlays, settings, reports) is lost with the snapshot
   rollback; note it before step 2 if it matters. Platforms that rotate OAuth refresh tokens may
   need signing in again (Settings → Accounts): the newer image refreshed them after the snapshot.

## Docker Compose elsewhere

The same: stop, snapshot (or copy) the data directory, change `image:` to `max-sha-<short>`, start.
Roll back by restoring the copy and going back to `sha-b58e131`.

## Coming from regular CTD Relay and CTD Overlay (two apps)?

Move to Relay Pro first with `relay-pro import`
([relay-pro/docs/relay-pro/MOVING-OVER.md](../relay-pro/docs/relay-pro/MOVING-OVER.md)), then follow
this page.
