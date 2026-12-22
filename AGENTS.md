# AGENTS.md — CTD Live Server Pro

Start with the hub's AGENTS.md (github.com/ItsLimitlezz/CTD-Software-Suite), then `docs/PLAN.md` (the build contract).
- This repo is **glue**. Relay or Overlay code changes land in ItsLimitlezz/relay-pro, and CTD OBS, plugin or vertical canvas changes land in ItsLimitlezz/ctd-obs. Here we only bump the submodules.
- **Owner:** Lester; merges to `main`. Lucia sends PRs for the CTD OBS stage and supervised mode.
- **CI must pass before merge:** image build + e2e.
- **Never commit** addresses, keys, tokens or pairing codes. No prod deploys without Juan. Test mode only.
