# Train Tracker

Live Sydney Trains, Sydney Metro and Sydney Light Rail departures, with saved trips so your next train is one tap away. Built from the *Train Tracker PRD*.

## Run it

Requires Node 18 or later. It has no dependencies.

```sh
npm start                          # demo data (no key needed)
TFNSW_API_KEY=your-key npm start   # live Transport for NSW data
```

Open http://localhost:3000 on your phone or in a mobile-sized browser window.

To get a free API key, register at the [TfNSW Open Data Hub](https://opendata.transport.nsw.gov.au/) and create an application that has the **Trip Planner APIs**. The key stays on the server and is never sent to the browser.

| Env var | Default | Purpose |
|---|---|---|
| `TFNSW_API_KEY` | none | Open Data Hub key. Without it the app runs in demo mode. |
| `DEMO` | unset | Set it to `1` to force demo mode even when a key is set. |
| `PORT` | `3000` | HTTP port. |

## Deploy to Vercel

This repo is ready for Vercel's free Hobby plan. It's a personal, non-commercial project, so it qualifies.

1. On [vercel.com](https://vercel.com), go to **Add New… → Project** and import this GitHub repository. Leave the settings as they are; `vercel.json` already sets them.
2. Under **Environment Variables**, add `TFNSW_API_KEY` with your Open Data Hub key. Without it the site runs in demo mode.
3. Click **Deploy**. Your link is `https://<project>.vercel.app`.
4. On your iPhone, open the link in Safari, then tap **Share → Add to Home Screen**.

Every push to `main` deploys again automatically. If you add or change the key later, redeploy (Deployments → ⋯ → Redeploy) so it takes effect.

How it runs there:
- `public/` is served as static files.
- `api/*.js` are Vercel Functions, set to run in Sydney (`syd1`). They share `lib/api.js` with the local server.
- Departure results are cached on Vercel's network for 30 seconds (`Vercel-CDN-Cache-Control`), so most loads don't reach the function or TfNSW. Station searches are cached for a day.

## What's in it (mapped to the PRD)

**Must have**
- **Station search**: autocomplete over train, metro and light rail stops (TfNSW Stop Finder). Partial names work: "Parra" finds Parramatta.
- **Trip results**: the next 5 departures. Each shows mode, scheduled and realtime time, delay, line, platform, number of changes and journey time. Tap a departure to see each leg.
- **Saved trips**: save (★), name, reorder, rename and delete them (Edit on the home screen). Each card already shows the next departure.
- **Reverse trip**: one tap on the results screen.
- **Service alerts**: shown inline on results and on saved-trip cards.
- **Auto-refresh**: every 30 s while the screen is visible, with an "Updated" time.
- **Line colours**: every badge, leg stripe and card uses its line colour from `config/lines.json`, plus its mode icon (T / M / L). Badge text switches between white and dark to meet 4.5:1 contrast. To add a line, edit the JSON. No code change is needed.

**Should have**
- **Nearest station**: the 📍 button finds it, and it becomes the default origin automatically once location permission is granted.
- **Leave later**: pick a departure date and time.
- **Stopping pattern**: open a departure, then tap "N stops in between".
- **Install as an app (PWA)**: manifest, icons and service worker.

**Mobile, offline and accessibility**
- Mobile-first layout for 360–430 px screens. Tap targets are at least 44 px.
- Light and dark modes. Delay status always uses text as well as colour. ARIA combobox for search.
- Saved trips and the last results stay available offline, with a banner saying they are not live.
- Saved trips are kept in the browser. *Back up or move saved trips* creates a link that restores them on any device.
- Saving a new trip takes 5 taps: From, pick, pick To (search starts automatically), ★, Save.

## How it works

```
browser (public/)  ──/api/*──▶  server.js  ──▶  api.transport.nsw.gov.au/v1/tp/
                                  │ 30 s cache, request de-dup, ≤5 req/s
                                  └─ lib/normalize.js → small JSON for the app
```

- `lib/api.js` holds the `/api` routes and caching, used by both `server.js` and the Vercel functions in `api/`.
- `lib/tfnsw.js` is the Trip Planner client (`stop_finder`, `coord`, `trip`). It excludes bus, coach, ferry and school-bus trips.
- `lib/demo.js` is a small made-up network that answers with the same rapidJSON shapes, so demo mode uses the same code paths as live mode.
- `lib/normalize.js` turns rapidJSON into the app's shape: platforms, delays, cancellations, walks, alerts and colours.

## Tests

```sh
npm test
```

## Demo build

`node tools/build-artifact.js` writes `dist/demo.html`, a single-file, demo-only copy that runs with no server (used for the shareable Claude artifact).

## Notes and limits

- The live integration follows TfNSW's published Trip Planner API. It hasn't yet been run against a real key from this build, so check it with your key first. If a field looks wrong, the parsing is all in `lib/normalize.js`.
- The GTFS-realtime fallback for delays from the PRD is not built yet. Trip Planner results already include realtime estimates.
- Data © Transport for NSW, CC BY 4.0. A personal, non-commercial project.
