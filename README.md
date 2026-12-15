# Condo Scout

A personal home-search tool. It finds condos and apartments for sale within a radius of a ZIP code and a price range, removes the ones in areas with high reported crime, near highways or major roads, or near train tracks, and then has an AI model (Claude Opus) analyze each remaining property once.

Defaults: ZIP 44077, 10 miles, $150,000 to $250,000. All three can be changed in the page.

Two things to know before you start:

- It runs in demo mode with no keys at all, on fictional listings. Try that first.
- Nothing here has been run against the live external services yet. Read "What has not been verified yet" before you rely on a first real run.

## What it does

The browser drives the pipeline one stage at a time, so you can watch listings drop out as each check finishes.

1. **Search.** Lists condos and apartments for sale within the radius and price range (the page also offers co-ops and townhouses). Results are reused for 6 hours.
2. **Areas.** Works out which municipality each listing is in, using the US Census geocoder. A postal city like "Painesville, OH" can cover several townships and villages with separate police departments and statistics, so the postal city is not used when the Census lookup works.
3. **Safety.** Scores each municipality from reported crime statistics and removes those below your minimum score (default 50). See "How the filters decide".
4. **Highways and major roads.** Removes listings within 500 ft of the selected road classes.
5. **Rail.** Removes listings within 2,000 ft of in-service train tracks.
6. **AI analysis.** For each property that passed, Claude Opus rates how good a deal it is, reviews the photos for condition, and lists strengths and weaknesses for the location, the property (building and association), and the unit. Each property is analyzed once and the result is stored.

Sliders and checkboxes for the filters re-filter instantly in the browser. Removed listings stay visible in a separate list with the reason for each removal.

## Try it in two minutes (demo mode)

You need Node.js (version 22 was used in development).

```bash
npm install
npm run dev
```

Open http://localhost:3000 and press Search with the default ZIP 44077.

In demo mode:

- The listings are fictional sample listings placed at real coordinates near Painesville, OH, so searching anywhere far from there finds nothing.
- The area names and safety scores are invented.
- The AI analysis is a rule-based stand-in, not a model, and is labeled as a sample.
- Road and rail distances are real map data.
- Nothing costs money and no network access to paid services is needed.

Demo mode is on whenever `RAPIDAPI_KEY` is not set. You can also force it with `LISTINGS_PROVIDER=sample`.

## Deploy to Vercel

You need accounts at Vercel, RapidAPI, Anthropic, and (through Vercel) Upstash.

1. **Get a RapidAPI key.** On RapidAPI, subscribe to the "Realty in US" API and copy your key. Check the plan's monthly request limit on its pricing tab: a search takes roughly one request per 200 listings, plus one for sold comparables, and analyzing a property can take one or two more (details and photos). The free tier is small. These numbers come from reading the code, not from a live run.
2. **Get an Anthropic API key** from the Anthropic Console. It needs access to the model you configure (default `claude-opus-5-5`).
3. **Push this project to a Git repository** and import it in Vercel. It is detected as a Next.js project; the default build settings are right.
4. **Add environment variables** (Project Settings > Environment Variables): at minimum `RAPIDAPI_KEY`, `ANTHROPIC_API_KEY` and `APP_PASSWORD`. See the table below.
5. **Add a Redis store.** In the Vercel project, open Storage, add Upstash Redis from the Marketplace, and connect it to the project. It should add `KV_REST_API_URL` and `KV_REST_API_TOKEN`, which the app reads. This could not be checked here: if you chose a custom prefix, or the variable names differ, copy the REST URL and token into those two variables yourself (the `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` names also work). Without Redis the cache lives in each function instance's memory and is lost often, so you may pay to analyze the same property again.
6. **Deploy** (or redeploy; environment variable changes only apply to new deployments). Open the URL and sign in with `APP_PASSWORD`.
7. **Check the setup warnings** the page shows at the top. They name anything missing: no Redis, no password, no AI key, no map data.

Why `APP_PASSWORD` matters: on the Hobby plan the production deployment is a public URL (Vercel's own password protection was a paid add-on when this was written; check its current terms). Without a password, anyone who finds the URL can run searches and analyses on your API keys. With one set, every page and API route requires a sign-in cookie that lasts 30 days, and repeated wrong passwords from one address are throttled (10 failures per 15 minutes; with no Redis this throttle is only best-effort). Changing the password signs everyone out.

Function duration: the safety research and analysis routes allow up to 300 seconds, which needs Fluid Compute. That is on by default for projects created since April 2025; if you see time-outs on a project that predates that, enable Fluid Compute in the project's settings. (This comes from Vercel's documentation as summarized by a search tool; the pages could not be opened directly.) The search, areas and geo routes allow 120 seconds.

## Environment variables

Set these in Vercel, or in `.env.local` for local use. `.env.example` lists them all. Invalid values fall back to the default; numbers outside the allowed range are clamped to it.

| Name | Required | Default | What it does |
| --- | --- | --- | --- |
| `RAPIDAPI_KEY` | For real listings | none | Key for the "Realty in US" API on RapidAPI. Without it the app uses demo data. |
| `ANTHROPIC_API_KEY` | For real use | none | Used for safety research and property analysis. Without it, areas are not scored (they are flagged, not removed) and properties cannot be analyzed. |
| `APP_PASSWORD` | Strongly recommended on Vercel | none (no gate) | Password for the whole app. |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Strongly recommended on Vercel | none | Upstash Redis REST credentials, normally added by the Vercel Marketplace integration. `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` work too. |
| `APP_SECRET` | No | derived from your other secrets | Key for signing data passed between browser and server. Set it to a long random string if you want searches to survive rotating an API key. |
| `LISTINGS_PROVIDER` | No | `realtor` if `RAPIDAPI_KEY` is set, else `sample` | `realtor` or `sample`. `realtor` without a key shows a setup warning and searches fail. |
| `LISTINGS_SOLD_COMPS` | No | on | Set to `0` to skip the extra request for recently sold comparables. |
| `ANALYSIS_MODEL` | No | `claude-opus-5-5` | Model for property analysis. |
| `ANALYSIS_EFFORT` | No | `high` | `low`, `medium`, `high`, `xhigh` or `max`. |
| `SAFETY_MODEL` | No | same as `ANALYSIS_MODEL` | Model for the safety research. |
| `SAFETY_EFFORT` | No | `medium` | Same values as `ANALYSIS_EFFORT`. |
| `MAX_ANALYSES_PER_RUN` | No | 40 (1 to 500) | After a search, the browser analyzes at most this many properties automatically. Further ones wait for you to press "Analyze N more". |
| `MAX_ANALYSES_PER_DAY` | No | 150 (1 to 5000) | Server-side ceiling on paid analyses per UTC day. |
| `MAX_SAFETY_RESEARCH_PER_DAY` | No | 40 (1 to 1000) | Server-side ceiling on safety research runs per UTC day. |
| `ANALYZE_CONCURRENCY` | No | 2 (1 to 6) | Analyses running at once. |
| `MAX_PHOTOS_PER_LISTING` | No | 24 (0 to 40) | Photos sent to the AI per property. 0 analyzes without photos. |
| `PHOTO_MAX_EDGE_PX` | No | 1280 (512 to 2048) | Photos are resized so the longest edge is at most this. |
| `SEARCH_CACHE_HOURS` | No | 6 (0 to 168) | How long an identical search is reused. 0 turns it off. |
| `SAFETY_CACHE_DAYS` | No | 180 (1 to 730) | How long a researched safety score is kept. Areas that could not be scored are retried after 30 days. |
| `GEO_SOURCE` | No | `auto` | `auto`: bundled map data, with live Overpass lookups for listings outside it. `bundled`: never go online (listings outside the area are not checked). `overpass`: always live. |
| `OVERPASS_URLS` | No | three public Overpass servers | Comma-separated `https` Overpass endpoints. |
| `HTTP_USER_AGENT` | No | `condo-scout/1.0 (personal home-search tool)` | Identifier sent to the Census and Overpass services. |
| `STORE_DIR` | No | `.data/cache` | Local cache folder when no Redis is configured. Ignored on Vercel. |
| `STORE` | No | unset | Set to `memory` to disable the local file cache. |

The daily ceilings are a backstop for a stuck browser or an unprotected deployment. When one is reached the page says so; it resets at midnight UTC.

## How the filters decide

A listing is removed if it fails any check. When several apply, all reasons are shown, and the funnel count credits the first one in the order safety, highway, rail.

### Safety

The score is a screening aid computed from public crime figures, never from who lives in an area (US fair-housing law forbids steering by that, and the prompts restrict the AI to reported offenses).

- Each municipality is researched once: Claude searches the web for the violent and property crime rates per 100,000 residents reported by the FBI, the state, or the local police or sheriff, and writes down the sources. The result is cached for 180 days.
- The score itself is computed by the app, not the AI: each rate is divided by the US rate for the same year, combined as `0.7 x violent + 0.3 x property`, and `score = 100 / (1 + combined ^ 1.3)`. A score of 50 means about the national average, 71 means half the national rate, 29 means double. Grades: A at 80 and up, B 65, C 50, D 35, F below.
- A listing is removed when its area scores below your minimum (default 50). Per area you can override the result with Allow or Block; an override wins over the score.
- If an area cannot be scored (no key, no figures found, or figures that look wrong), the listing is kept and flagged, not removed.
- Small towns can swing on a handful of incidents, and figures may belong to a neighboring or same-named place. Each area lists its sources. Check them before ruling a place out.

### Highways and major roads

A listing is removed when the nearest road of a selected class is within the buffer (default 500 ft, slider up to 3,000 ft). The classes you can select in the page:

| Class | Example | On by default |
| --- | --- | --- |
| Interstates and freeways (motorway) | I 90 | yes |
| Expressways (trunk) | divided, limited-access roads | yes |
| Major arterials (primary) | US 20 | yes |
| State routes and busy roads (secondary) | SR 84 | no |

Ramps count as part of their road class. Roads marked under construction are kept in the data.

### Rail

A listing is removed when in-service rail is within the buffer (default 2,000 ft, slider up to 3,000 ft). Abandoned and disused lines, and subways, are not counted. Freight spurs, sidings and yards are included and labeled as such in the reason, so a listing can be removed for a lightly used industrial spur; the reason text says which kind of line it was.

Distances are straight-line from the listing's coordinates to the nearest line within about 3,300 ft. If a buffer is set wider than what was checked, the listing gets a warning.

## The AI analysis and what it costs

For each property that passes the filters, one request goes to Claude with a fact sheet (listing details, market comparables from the same search, the area's safety result, the road and rail distances) and up to 24 photos. The reply is checked against a fixed structure. It contains:

- A deal score (0 to 100) with a fair value range, reasoning and negotiation notes.
- A photo review: condition score, finish level, room-by-room notes, red flags, and what the photos do not show.
- Strengths and weaknesses grouped as location, property (building and association) and unit.
- Scores for location, property and unit, questions to ask the agent, and a confidence level.

The overall score is a fixed blend computed by the app: deal 35%, unit 25%, property 20%, location 20%. A property with no usable photos is analyzed from the text alone and the photo review says so.

Analyses are stored for a year and are not repeated unless you ask. With Redis they are shared across devices and deployments.

If the model declines a request, the API may answer with a fallback model (the app turns this on). The model that actually answered is recorded with each analysis.

### Cost (estimates, not measurements)

| Item | Estimate |
| --- | --- |
| One property analysis | about 40,000 to 60,000 input tokens (mostly photos) and several thousand output tokens. On Claude Opus 5.5 at $4 / $20 per million tokens, roughly $0.25 to $0.50. |
| Safety research for one municipality | a web-search research call, roughly $0.20 to $0.50. Cached for 180 days. |
| Demo mode | free |

The app shows an estimated cost for each analysis, computed from the token counts and list prices it knows.

The automatic run is the big lever. After a search the browser analyzes up to `MAX_ANALYSES_PER_RUN` properties (default 40) on its own. At the estimates above, 40 properties can cost $10 to $20 in one go. Lower the setting if that is more than you want. The daily ceiling (default 150 analyses, which could be $40 to $75) is a backstop.

## What has not been verified yet

The build environment could not reach the live services, so these have not been exercised for real:

- The RapidAPI "Realty in US" API: request parameters and response field names follow research, not a live response. The search tries simpler queries when one is rejected.
- The US Census geocoder.
- The Overpass API (the live map fallback used outside the bundled area).
- The Claude API calls: web search research, structured output, and photo analysis.

The code is defensive and unit-tested against fixtures, and demo mode runs the whole pipeline end to end. Even so, the first real run may need small fixes.

When something does not work:

1. Read the warnings and error messages in the page. They say which stage failed and usually what to do.
2. Check the function logs on Vercel (Project > Logs). Log lines are prefixed by the part that wrote them: `[listings:realtor]` (listings API, including a note when a response has an unexpected shape), `[safety]`, `[photos]`, `[ai]`, `[geo]`, `[store]`, and `[api:<route>]` (for example `[api:analyze]`).
3. Common causes:
   - No listings in a real search: the RapidAPI plan is not subscribed or out of requests, or the response format differs from what the parser expects (look for `[listings:realtor]` lines).
   - Areas fall back to the postal city name: the Census lookup failed, so the area may be wider than the real municipality.
   - Highway or rail checks stay pending outside the bundled map area: the Overpass servers did not answer. Try again in a few minutes.
   - "Not configured" or key errors: `ANTHROPIC_API_KEY` is missing or may not use the configured model.
   - Analysis time-outs: Fluid Compute is off or the model call is slow. Try again; failed analyses are not stored.
   - The same property is analyzed twice: no Redis store is connected.

## Development

```bash
npm run dev         # development server (http://localhost:3000)
npm run build       # production build
npm start           # run the production build
npm run lint
npm run typecheck
npm test            # unit tests (Vitest), no network needed
npm run test:e2e    # browser tests (Playwright); needs a server running, default http://localhost:3100
```

For the end-to-end tests, start a server on that port (`npx next dev -p 3100`) or set `E2E_BASE_URL`. They mock every `/api` call.

### Map data for another region

Road and rail data ships in `data/geo/pack.json.gz`. It covers a 30-mile circle around ZIP 44077 (Painesville, OH), built from Overture Maps release 2026-11-18.0 and an OpenStreetMap snapshot from 2026-11-07. Since each listing needs its full 3,300 ft search circle covered, listings within about 29.3 miles of the center are answered from this file, offline and fast. Anything farther out uses the live Overpass service (`GEO_SOURCE=auto`), which is slower and depends on public servers; results are cached for 90 days.

To bundle another region:

```bash
pip install pyarrow
python3 scripts/geo/build_pack.py --center 41.7079,-81.199 --radius-miles 30
```

Arguments: `--center lat,lng` (default: ZIP 44077), `--radius-miles` (default 30), `--release` (an Overture release such as 2026-11-18.0; default newest), `--out` (default `data/geo/pack.json.gz`), `--cache-dir` (default `~/.cache/condo-scout-geo`; downloads are reused), `--skip-osm-tags` (skip the OSM step; rail labels then rely on Overture's flags), `--workers` (default 12). It reads from public AWS buckets and needs no credentials. A bigger radius makes a bigger file; the current one is about 320 KB compressed. Rebuild and redeploy to use it.

### Where things are

- `src/lib/config.ts`: every setting and its limits.
- `src/lib/pipeline/filters.ts`, `src/lib/defaults.ts`: filter rules and defaults.
- `src/lib/safety/`, `src/lib/areas/`, `src/lib/geo/`, `src/lib/analysis/`, `src/lib/listings/`: one folder per stage.
- `src/app/api/`: the routes the browser calls; `src/lib/auth.ts` and `src/proxy.ts`: the password gate.

## Data sources and limits

- **Listings:** the "Realty in US" API on RapidAPI, an unofficial wrapper around Realtor.com data. Check RapidAPI's and the listing source's terms for your use. Listing data can be wrong or stale; confirm details with the agent.
- **Municipalities:** US Census Bureau geocoder.
- **Crime figures:** gathered by Claude from the web (FBI, state programs, local police and sheriffs; modeled estimate sites only as a last resort and marked as such). They are not audited and can be wrong or out of date.
- **Roads and rail:** OpenStreetMap contributors (ODbL), delivered via Overture Maps; the live fallback queries OpenStreetMap through Overpass. Attribution is shown in the app. Maps can lack a road or mislabel a rail line.
- **ZIP code centers:** an offline table bundled with the app.
- **AI analysis:** a judgment from the listing text and photos, not an inspection, appraisal or legal advice. Photos can be staged or out of date. Treat it as a way to decide what to look at in person.
- Safety and filtering look only at location and reported crime, never at residents.
