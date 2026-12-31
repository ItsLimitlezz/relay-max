> **DRAFT. Not part of the test. Do not run until a Max build has passed the test and Juan says go.**
>
> The change of image was tried once on a test machine ([what was tried](#what-was-tried)). The
> steps below, on TrueNAS and with prod's data, have not been. Nobody stops, edits or changes the
> production install from this page as it stands.

# Moving over: from Relay Pro to Relay Max (draft)

"The production install" ("prod" for short) is the Relay Pro app that runs the real shows. This
page is about changing that app, so it is the one page where prod is opened. The
[test install](TEST-INSTALL.md) never opens it.

This page does not know prod's names. Before anything else, write down what the **Apps** page
shows for prod:

| Placeholder on this page | What it stands for |
| --- | --- |
| `<prod-app>` | The name of prod's app on the Apps page |
| `<prod-dataset>` | The dataset its data is on |
| `<prod-tag>` | The image tag it runs today. This is the tag to go back to |

Keep that note for yourself. It does not go into a ticket or a commit.

## What moving over is

Relay Max is Relay Pro (Relay + Overlay) with CTD OBS added in the same image. Moving
over is an **image change on the same app and the same dataset**, not an import:

- **The same data directory works.** Relay Max reads Relay Pro's `DATA_DIR` (`/data`) as
  it is: users, profiles, destinations, platform accounts and their keys, `master.key`, `tls/` (so
  CTD OBS's certificate pin still holds), Overlay's `overlay/` and `overlay-config/`, overlay URLs
  and their keys. Nothing to copy, no `relay-pro import`.
- **Server mode is on from the first start, unless you say otherwise.** Relay Max runs CTD OBS
  inside the server always, and in server mode the default profile's inputs belong to it. **To
  move over and keep running like Relay Pro first** (hybrid only, CTD OBS on the production
  computer connecting through the uplink, as today), add `RELAY_PRO_OBS: "0"` to the app's
  environment **before** the image is changed. CTD OBS inside the server then stays off until
  that line is taken away. When it runs, the server makes two new folders in the data directory,
  both readable by the app's user only (0700):
  - `obs/`: CTD OBS's own config, scene collections and profiles;
  - `obs-config/`: Relay's secret files for CTD OBS (the obs-websocket password, the identity key
    and, later, the built-in token).
- **No new forwarded port.** CTD OBS Web is served under `/obs/` on Relay's own port.
  obs-websocket (4455) and CTD OBS Web (4860) are loopback only and are never published.
- **1935 (RTMP) is never published and never forwarded in this product.** Prod's app file may
  still publish it on the LAN today. Whether that line comes out at the move is not decided: it
  must be, before this page stops being a draft.

Try it on the [test install](TEST-INSTALL.md) first. It runs the same image with its own data and
ports, and never touches prod.

### What was tried

December 2026, on a machine without a graphics card: an earlier build run as Relay Pro (no CTD OBS)
with a camera, a destination that is switched on, an overlay, an API key and auto go-live **on**. Then
Relay Max on its data, with server mode on, and then the earlier build as Relay Pro again.

- Nothing was lost in either direction: sign-in, camera addresses, the destination, the API key, settings,
  and overlays with their addresses were the same.
- **No show started by itself.** CTD OBS's pictures arrived in the profile's inputs, the destination was
  on, and the stream stayed offline. Auto go-live has a switch of its own for the time CTD OBS feeds the
  profile, and it is off until somebody turns it on. Back on Relay Pro, auto go-live was on as before.
- CTD OBS started with one scene, **Camera 1**, with the profile's camera in it.
- Back on Relay Pro with the data Relay Max had used, **Reports** is off: the newer build has changed the
  reports' tables, and the earlier one can't read them. The data from before the move has them as they were.

Not tried: the image and the data prod really has, and TrueNAS.

## The image to go back to

`ghcr.io/itslimitlezz/relay-pro:<prod-tag>`: the image prod runs today, as written down above.
Going back is that tag together with the snapshot from step 2.

| | Image |
| --- | --- |
| Before (prod today) | `ghcr.io/itslimitlezz/relay-pro:<prod-tag>` |
| After | `ghcr.io/itslimitlezz/relay-max:sha-<short>`: the build that passed the sealed simulation and the test install |

Make the move itself with a commit, not `:latest`, so it is known what ran. After it, the install can
[follow `:latest`](#following-latest). Never a `:max-stub-sha-<short>` build (those carry a stand-in for CTD OBS).

## Who and when

- **Prod moves only with Juan**, and **only while nothing is live**: no profile live, no show in
  the next hour. Lester runs it.
- **TrueNAS changes on the web UI only:** the Apps page, and the Datasets page for the snapshot.
  Never in a shell.
- Only a `relay-max:sha-<short>` that passed the sealed simulation and every step of the
  [test install](TEST-INSTALL.md) runbook.

## The move (TrueNAS)

1. **Check nothing is live.** Prod's dashboard shows every profile offline. On the Apps page,
   `<prod-app>` shows the image tag you wrote down (`<prod-tag>`).
2. **Snapshot the dataset.** Datasets → `<prod-dataset>` → **Take Snapshot**, name
   `pre-live-server-pro-<yyyy-mm-dd>`. This is what going back restores.
3. **Change two lines.** Apps → `<prod-app>` → **Edit** (the YAML):
   - the `image:` line, from `ghcr.io/itslimitlezz/relay-pro:<prod-tag>` to
     `ghcr.io/itslimitlezz/relay-max:sha-<short>`;
   - `stop_grace_period:` to `60s`. CTD OBS needs up to 30 seconds to quit, and with it on Relay
     forces its own exit after 58 seconds. With less than 60 seconds Docker ends CTD OBS before it
     has quit.

   Change nothing else: same app name, same dataset, same ports, same environment. **Save**.
   TrueNAS pulls the image and restarts the app.
   - Before server mode is used: `shm_size` must be at least `1gb`, and the app should get memory
     limits like the ones in
     [`deploy/truenas/ctd-live-server-pro-test.yaml`](../deploy/truenas/ctd-live-server-pro-test.yaml),
     with the numbers from the benchmark, so that CTD OBS cannot starve the NAS.
4. **Check, still in hybrid** (server mode off):
   - Apps shows `<prod-app>` **Running** and **healthy**, and its `/healthz` says `{"ok":true,…}`;
   - sign in with the usual user: profiles, destinations and accounts are all there;
   - `/studio/` opens with the same sign-in, the overlays and shows are there, and the OBS browser
     sources still load (same overlay URLs);
   - the desktop CTD OBS reconnects through the uplink by itself (same address, same certificate);
   - a **test-mode** go-live works, then end it.
5. **Server mode, when wanted.** A separate decision. It can be days later. Read the
   [user guide](GUIDE.md) first: in server mode the profile's inputs belong to CTD OBS, and CTD OBS
   is the feed. Take `RELAY_PRO_OBS: "0"` out of the app's environment on the Apps page, only
   while nothing is live. `/healthz` shows `"obs":"running"`, and `/obs/` loads signed in. Try it in
   test mode first. Putting `RELAY_PRO_OBS: "0"` back stops CTD OBS and leaves `obs/` and `obs-config/` in
   place for next time.
6. Keep the snapshot until Relay Max has run real shows.

## Following `latest`

`ghcr.io/itslimitlezz/relay-max:latest` is the newest build that passed the end-to-end test. With it,
an update no longer needs the YAML edited.

**Set it once:** Apps → `<prod-app>` → **Edit**, change two lines, and **Save**:

```yaml
    image: ghcr.io/itslimitlezz/relay-max:latest
    pull_policy: always
```

**To update,** while nothing is live:

1. Write down the version now running (it is at the foot of every page), and take a snapshot of `<prod-dataset>`.
2. If the Apps page shows **Update** for the app, press it. If not, **Stop** the app and **Start** it:
   `pull_policy: always` makes it look for a newer image each time it starts.
3. Check it as in step 4 of the move.

It doesn't update by itself while it runs. But **any** start may bring a newer version, a restart of
the NAS too. To stay on one version for a big show, put `image:` back to that build's `sha-<short>`.

**To go back:** set `image:` to the `sha-<short>` from before. If the newer version changed the
database, restore the snapshot too ([Going back](#going-back)).

## Going back

When anything in step 4 or 5 fails, or later for any reason, while nothing is live.

**Read this before step 2.** On TrueNAS, rolling a dataset back to a snapshot that is **not its
newest** destroys every snapshot taken after it. TrueNAS asks you to confirm that. A periodic
snapshot task makes newer snapshots without anyone noticing, so there probably are some. Look at
the dataset's snapshot list first, and choose with Juan:

- **Nothing newer than `pre-live-server-pro-<yyyy-mm-dd>`:** roll back to it.
- **Newer snapshots exist, and they may go:** roll back, knowing that they are destroyed.
- **Newer snapshots exist, and they must stay:** do not roll back. **Clone** the snapshot into a
  new dataset instead (Snapshots → the snapshot → Clone to New Dataset), and point the app's data
  at the clone (the `source:` of its data volume, in the app's YAML). Nothing is destroyed. The
  clone depends on the snapshot, so the snapshot stays too.

1. **Stop** the app: Apps → `<prod-app>` → Stop.
2. **Restore the data**, in the way chosen above. Why the data and not only the image: Relay Max may
   have moved Relay's database to a newer form at its first start, and an older image is not sure to
   open it. (In the try above it did, but without its Reports. Between two other builds it may not.)
   `obs/` and `obs-config/`, if server mode made them, go away with the rollback. Relay Pro would ignore
   them anyway.
3. **Back to the old image:** Apps → `<prod-app>` → Edit → `image:` back to
   `ghcr.io/itslimitlezz/relay-pro:<prod-tag>`. Remove `RELAY_PRO_OBS` and the memory limits if
   they were added. `stop_grace_period: 60s` may stay. → Save. The app starts as it was before the
   move.
4. Check: `/healthz` ok, sign-in, overlays load, the desktop CTD OBS reconnects.
5. What changed since the move (new overlays, settings, reports) is lost with the old data. Note
   it before step 2 if it matters. Platforms that renew their sign-in tokens may need signing in
   again (Settings → Accounts): the newer image renewed them after the snapshot.

## Docker Compose elsewhere

The same: stop, copy the data directory, change `image:` to `ghcr.io/itslimitlezz/relay-max:sha-<short>` and
`stop_grace_period:` to `60s`, start. Go back by restoring the copy and the tag you wrote down
(`<prod-tag>`).

## Coming from regular CTD Relay and CTD Overlay (two apps)?

Move to Relay Pro first with `relay-pro import`
([relay-pro/docs/relay-pro/MOVING-OVER.md](../relay-pro/docs/relay-pro/MOVING-OVER.md)), then follow
this page.
