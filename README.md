# Condo Scout

A personal home-search tool. It finds condos and apartments for sale within a radius of a ZIP code and a price range, removes the ones in areas with high reported crime, near highways or major roads, or near train tracks, and then has an AI model (Claude Opus) analyze each remaining property once.

Defaults: ZIP 44077, 10 miles, $150,000 to $250,000. All three can be changed in the page.

Two things to know before you start:

- It runs in demo mode with no keys at all, on fictional listings. Try that first.
- The listings search, the photo downloads and the reading of a realtor's list have been run against the live services (December 2026), from the machine this was built on. The Claude calls have not been run for real, and nothing but the page itself has been checked from Vercel. Read "What has and has not been verified" before you rely on a first real run.

## What it does

The browser drives the pipeline one stage at a time, so you can watch listings drop out as each check finishes.

1. **Search.** Lists condos and apartments for sale within the radius and price range (the page also offers co-ops and townhouses). Results are reused for 6 hours. The live listing source's search results carry price, address, beds, baths and size but not the year built, the association fee, the time on market or the description; those appear on a property once it has been analyzed, because the analysis loads the listing's full record.
2. **Areas.** Works out which municipality each listing is in, using the US Census geocoder. A postal city like "Painesville, OH" can cover several townships and villages with separate police departments and statistics, so the postal city is not used when the Census lookup works.
3. **Safety.** Scores each municipality from reported crime statistics and removes those below your minimum score (default 50). See "How the filters decide".
4. **Highways and major roads.** Removes listings within 500 ft of the selected road classes.
5. **Rail.** Removes listings within 2,000 ft of in-service train tracks.
6. **AI analysis.** For each property that passed, Claude Opus rates how good a deal it is, reviews the photos for condition, and lists strengths and weaknesses for the location, the property (building and association), and the unit. Each property is analyzed once and the result is stored.

Sliders and checkboxes for the filters re-filter instantly in the browser. Removed listings stay visible in a separate list with the reason for each removal.

**Your realtor's list (optional).** If your realtor shares a list of properties with you on OneHome, the app can read it too. The properties on it that are still for sale are marked "Realtor pick", go through the same checks, and are analyzed first. A property the search found as well is shown once, not twice. Entries that have sold or gone under contract are left out. See "Your realtor's list".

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

1. **Get a RapidAPI key.** On RapidAPI, open the "Realty in US" API by Api Dojo (`rapidapi.com/apidojo/api/realty-in-us`, host `realty-in-us.p.rapidapi.com`), subscribe to its free Basic plan on the Pricing tab, and copy your key (shown as `X-RapidAPI-Key` in the code samples). Mind the name: a search for "realty in us" also lists other APIs with the same or a similar name (`realty-in-us4`, `realty-in-us5`, "Realty US", and several built on Zillow). The app was written for the Api Dojo one, and a key only works for the APIs its account is subscribed to: without the subscription RapidAPI answers "You are not subscribed to this API." Leave `RAPIDAPI_HOST` empty; it exists only for using another listing that offers the same three calls (`properties/v3/list`, `properties/v3/detail`, `properties/v3/get-photos`). Mind the plan's monthly request limit: the free Basic plan allowed 500 requests a month when this was checked (December 2026). A search takes one request per 200 listings plus one for sold comparables, and is then reused for 6 hours; analyzing a property takes one more, for its full record (which includes all its photos). On the default search that was 2 requests for the search and 35 for the properties that matched. Stored analyses are not fetched again.
2. **Get an Anthropic API key** from the Anthropic Console. It needs access to the model you configure (default `claude-opus-5-5`).
3. **Push this project to a Git repository** and import it in Vercel. It is detected as a Next.js project; the default build settings are right.
4. **Add environment variables** (Project Settings > Environment Variables): at minimum `RAPIDAPI_KEY`, `ANTHROPIC_API_KEY` and `APP_PASSWORD`. See the table below.
5. **Add a Redis store.** In the Vercel project, open Storage, add "Upstash for Redis" from the Marketplace (the free plan is enough) and connect it to this project for every environment. It adds `KV_REST_API_URL` and `KV_REST_API_TOKEN`, which the app reads. If you chose a prefix while connecting, or Vercel renamed the pair because a name was taken, the app finds it under that name too (for example `STORAGE_KV_REST_API_URL`), as long as only one store is connected; with several, copy the REST URL and token of the one to use into those two variables yourself. A store created at Upstash directly works with `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`. Then redeploy: a deployment only sees a store that was connected before it was built, so the store shows as available in Vercel while the page still says there is nowhere to save results. That message states when the deployment you are looking at was built; if the store was connected after that time, redeploy (Deployments, the newest one, "Redeploy") and reload the page. When it worked, the header reads `CACHE redis persistent`. The store is required for the paid AI steps on Vercel: without it nothing is remembered between requests, every search would pay for the same research and analyses again and the daily limits could not be counted, so the app switches AI off and says why. (`ALLOW_UNSAVED_RESULTS=1` overrides that; see the table below.)
6. **Deploy** (or redeploy; environment variable changes only apply to new deployments). Open the URL and sign in with `APP_PASSWORD`.
7. **Check the header and the setup warnings** at the top of the page. They name anything missing: no Redis (the AI status reads "Switched off"), no password, no AI key, no map data.

Why `APP_PASSWORD` matters: on the Hobby plan the production deployment is a public URL (Vercel's own password protection was a paid add-on when this was written; check its current terms). Without a password, anyone who finds the URL can run searches and analyses on your API keys. With one set, every page and API route requires a sign-in cookie that lasts 30 days, and repeated wrong passwords from one address are throttled (10 failures per 15 minutes; with no Redis this throttle is only best-effort). Changing the password signs everyone out.

Function duration: the safety research and analysis routes may run for up to 300 seconds, and the search, areas and geo routes for up to 120. As far as could be checked from here (Vercel's documentation pages could not be opened directly), 300 seconds is available on the Hobby plan when Fluid Compute is on, which is the default for projects created since April 2025. If a deployment reports that the duration is not allowed, or requests are cut off early, turn on Fluid Compute in the project's settings. Each route also keeps its own deadline a little inside that limit, so a slow model call ends with a message instead of a dropped connection.

## Your realtor's list (optional)

Many realtors share a list of properties with a buyer through OneHome. The link in their email starts with `https://portal.onehome.com/` and carries a long `token`. The app can read that list and fold it into every search.

To set it up, put the whole link from the email into the `REALTOR_LIST_URLS` environment variable in Vercel (Project Settings > Environment Variables) and redeploy. For several lists, separate the links with a space or a comma. The link is personal: it opens the portal as you, with no password. Treat it like one and keep it out of everything but that variable.

What happens then:

- **Only what is still for sale is used.** Realtors' lists keep properties that have since sold or gone under contract. Those are left out, and a note under the funnel counts them, for example "Left out: 45 sold, 10 under contract or off the market".
- **Nothing is shown twice.** When the search found the same property (same house number, street, unit and ZIP code, however it is spelled: "12 Harbor Avenue Unit 4" and "12 Harbor Ave Apt 4" are one property, and other units in that building are not), you see it once, with the search's own data and photos, marked "Realtor pick".
- **Nothing is merged on thin evidence.** Two records count as one property only when the address agrees down to the unit. Where neither source gives a unit number, the price or the size has to agree as well; "Bldg 3 Unit 12" is not "Unit 312". When in doubt the app shows both rather than hide one.
- **Properties only the list has are added.** A pick is shown even when it is outside your radius, budget or property types, as long as it is within 50 miles of the search's center: your realtor chose it on purpose. If the listings source says a pick is under contract, it is left out.
- **One property can be analyzed twice.** A property added from the list alone is kept under the list's id. If a later search finds it itself (a much wider radius, or the listings source picking it up), it is shown from the search's data under that source's id, and the analysis made before is not carried over.
- **Picks are treated like every other listing.** They go through the safety, road and rail checks and can be removed by them (they keep their mark in the removed list). They are analyzed first, so they are done before the automatic run reaches its limit. The AI is not told that a property is a realtor pick. "Realtor picks only" above the results hides everything else.
- **The list is read again every two days.** A search reads it from the portal when the stored copy is older than `REALTOR_LIST_REFRESH_HOURS` (default 48; lower it to pick up changes sooner). In between, searches use the stored copy, so this needs the Redis store on Vercel. A read gets 30 seconds in all; a portal that answers more slowly counts as not answering, the search goes on with the last copy, and the app asks again an hour later.
- **A copy that cannot be renewed is trusted less and less.** If the portal cannot be read, the last copy is used and the page says why. After twice the refresh interval (four days by default) that copy no longer decides on its own what is for sale: it still marks the properties the search itself finds, but properties that only the list has are held back until the list can be read again, because they may have sold. After 14 days the copy is not used at all.
- **Photos.** The portal signs its photo links and they stop working after 30 minutes, so they cannot be stored with a listing. For a property that only the list has, the app asks the portal for fresh links when its photos are looked at or analyzed, and remembers them for at most 25 minutes.

What to know before you turn it on:

- Each read signs in to the portal with your link, the same way opening the link in a browser does: once for the list every two days, and again when photos of a list-only property are needed. The app only reads. It does not like or dismiss properties, sends no messages, and does not report properties as viewed (the portal's own pages do that with separate requests, which the app never makes). What the portal records about the reads themselves cannot be seen from here.
- OneHome's terms of use may not allow automated access. This is a personal tool reading your own list a few times a week; it names itself honestly (`HTTP_USER_AGENT`) and does not try to get around the portal's bot protection. Whether that is acceptable is for you to judge. If the portal turns the app away, the page says so and the search carries on without the list.
- A link can stop working, for example when your realtor shares the list again. The page then says the portal did not accept the link; put the new one in `REALTOR_LIST_URLS` and redeploy.
- What is kept from the list: the public facts of the for-sale properties (address, price, size, fees, description, and which photos exist). The link, your e-mail address and the session the portal issues are never stored or logged.
- This was built against one list from one MLS (northern Ohio). Other MLSs fill the same fields differently, so a list from elsewhere may need small fixes; a list the app cannot make sense of is not used, and the page says so.
- In demo mode a real list is not read; the demo shows a fictional one.

## Environment variables

Set these in Vercel, or in `.env.local` for local use. `.env.example` lists them all. Invalid values fall back to the default; numbers outside the allowed range are clamped to it.

| Name | Required | Default | What it does |
| --- | --- | --- | --- |
| `RAPIDAPI_KEY` | For real listings | none | Key for the "Realty in US" API on RapidAPI. Without it the app uses demo data. |
| `RAPIDAPI_HOST` | Only for another listing | `realty-in-us.p.rapidapi.com` (Api Dojo) | Leave empty for the Api Dojo listing. To use a different RapidAPI listing with the same endpoints, set its host here (the listing's code samples show it as `x-rapidapi-host`). Only hosts of the form `name.p.rapidapi.com` are accepted, so a typo cannot send your key to another site; anything else is ignored with a warning in the page. |
| `ANTHROPIC_API_KEY` | For real use | none | Used for safety research and property analysis. Without it, areas are not scored (they are flagged, not removed) and properties cannot be analyzed. |
| `APP_PASSWORD` | Strongly recommended on Vercel | none (no gate) | Password for the whole app. |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Strongly recommended on Vercel | none | Upstash Redis REST credentials, normally added by the Vercel Marketplace integration. `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` work too, and so does either pair with a prefix in front when it is the only one. |
| `ALLOW_UNSAVED_RESULTS` | No | off | Only matters on Vercel without Redis. Set to `1` to allow paid AI calls even though results cannot be saved: the same work can then be paid for again after a redeploy or from another device, and the daily limits are not reliable. |
| `APP_SECRET` | No | derived from your other secrets | Key for signing data passed between browser and server. Set it to a long random string if you want searches to survive rotating an API key. |
| `LISTINGS_PROVIDER` | No | `realtor` if `RAPIDAPI_KEY` is set, else `sample` | `realtor` or `sample`. `realtor` without a key shows a setup warning and searches fail. |
| `LISTINGS_SOLD_COMPS` | No | on | Set to `0` to skip the extra request for recently sold comparables. |
| `REALTOR_LIST_URLS` | No | none | The link to the list your realtor shares with you on OneHome; several separated by a space or a comma. Personal: treat it like a password. See "Your realtor's list". |
| `REALTOR_LIST_REFRESH_HOURS` | No | 48 (1 to 336) | How old the stored copy of the realtor's list may get before a search reads it from the portal again. |
| `ANALYSIS_MODEL` | No | `claude-opus-5-5` | Model for property analysis. |
| `ANALYSIS_EFFORT` | No | `high` | `low`, `medium`, `high`, `xhigh` or `max`. Higher is slower and costs more; if analyses run out of time, try `medium`. |
| `SAFETY_MODEL` | No | same as `ANALYSIS_MODEL` | Model for the safety research. |
| `SAFETY_EFFORT` | No | `medium` | Same values as `ANALYSIS_EFFORT`. |
| `MAX_ANALYSES_PER_RUN` | No | 40 (1 to 500) | After a search, the browser analyzes at most this many properties automatically. Further ones wait for you to press "Analyze N more". |
| `MAX_ANALYSES_PER_DAY` | No | 150 (1 to 5000) | Server-side ceiling on paid analyses per UTC day. |
| `MAX_SAFETY_RESEARCH_PER_DAY` | No | 40 (1 to 1000) | Server-side ceiling on safety research runs per UTC day. |
| `ANALYZE_CONCURRENCY` | No | 2 (1 to 6) | Analyses running at once. |
| `MAX_PHOTOS_PER_LISTING` | No | 24 (0 to 40) | Photos sent to the AI per property. A listing with more gets a selection (see "The AI analysis and what it costs"). 0 analyzes without photos. |
| `PHOTO_MAX_EDGE_PX` | No | 1280 (512 to 2048) | Photos are resized so the longest edge is at most this. |
| `SEARCH_CACHE_HOURS` | No | 6 (0 to 168) | How long an identical search is reused. 0 turns it off. |
| `SAFETY_CACHE_DAYS` | No | 180 (1 to 730) | How long a researched safety score is kept. An area the research could not score is kept for at most 30 days, and research that failed outright for 6 hours, before it is tried again. |
| `GEO_SOURCE` | No | `auto` | `auto`: bundled map data, with live Overpass lookups for listings outside it. `bundled`: never go online (listings outside the area are not checked). `overpass`: always live. |
| `OVERPASS_URLS` | No | three public Overpass servers | Comma-separated `https` Overpass endpoints. |
| `HTTP_USER_AGENT` | No | `condo-scout/1.0 (personal home-search tool)` | Identifier sent to the Census and Overpass services, the photo servers and the realtor's portal. |
| `STORE_DIR` | No | `.data/cache` | Local cache folder when no Redis is configured. Ignored on Vercel. |
| `STORE` | No | unset | Set to `memory` to disable the local file cache. |

The daily ceilings are a backstop for a stuck browser or an unprotected deployment. When one is reached the page says so; it resets at midnight UTC. If the store that counts them cannot be reached, paid calls pause instead of running uncounted. A second safeguard needs no setting: three AI failures in a row pause that kind of call for 10 minutes (see "The AI analysis and what it costs").

## How the filters decide

A listing is removed if it fails any check. When several apply, all reasons are shown, and the funnel count credits the first one in the order safety, highway, rail.

### Safety

The score is a screening aid computed from public crime figures, never from who lives in an area (US fair-housing law forbids steering by that, and the prompts restrict the AI to reported offenses).

- Each municipality is researched once: Claude searches the web for the violent and property crime rates per 100,000 residents reported by the FBI, the state, or the local police or sheriff, and writes down the sources. The result is cached for 180 days.
- The score itself is computed by the app, not the AI: each rate is divided by the US rate for the same year, combined as `0.7 x violent + 0.3 x property`, and `score = 100 / (1 + combined ^ 1.3)`. A score of 50 means about the national average, 71 means half the national rate, 29 means double. Grades: A at 80 and up, B 65, C 50, D 35, F below.
- A listing is removed when its area scores below your minimum (default 50). Per area you can override the result with Allow or Block; an override wins over the score.
- A score needs a violent crime rate; a property crime rate alone is not enough. Figures that look like the wrong unit (for example a rate per 1,000 residents) are not used unless the offense count and population are there to check them.
- If an area cannot be scored (no key, no figures found, or figures that look wrong), the listing is kept and flagged, not removed.
- Research that failed (the model ran out of time, or declined) is not repeated on every search: the area shows as "Not researched" for 6 hours. Open the area's row and press "Research again" to run it sooner; that button is also there for any researched area whose figures you doubt. Each run counts toward the daily limit.
- If "Research again" fails on an area that already has a score, the earlier assessment stays in place (an area rated unsafe stays blocked) and the failure is shown next to it with a Retry button. That failed attempt may have been charged, so Resume and the Retry in the summary strip leave it alone; only the area's own Retry runs it again.
- The web research is the expensive step, so its findings are saved as soon as they exist. If the short step that turns them into a record then fails (for example the AI provider is briefly overloaded or slow), the message says "The research itself is saved", and the next attempt picks the findings up for up to 6 hours instead of paying for the research again.
- "Research again" always means new research: it never reuses findings that are as old as the assessment it replaces.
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

For each property that passes the filters, the app first loads the listing's full record from the listing source (one request). Then one request goes to Claude with a fact sheet and up to 24 photos. The fact sheet holds the listing details, its price and sale history, the last recorded sale, the listing site's automated value estimate, the listing's data sheet (what the association fee covers, heating, parking, roof, flood rating and so on), market comparables from the same search, the area's safety result, and the road and rail distances. The reply is checked against a fixed structure. It contains:

- A deal score (0 to 100) with a fair value range, reasoning and negotiation notes.
- A photo review: condition score, finish level, room-by-room notes, red flags, and what the photos do not show.
- Strengths and weaknesses grouped as location, property (building and association) and unit.
- Scores for location, property and unit, questions to ask the agent, and a confidence level.

The overall score is a fixed blend computed by the app: deal 35%, unit 25%, property 20%, location 20%.

An analysis is only started with the whole listing in hand, because it is paid for and then kept for a year. If the listing's full record cannot be loaded, or the listing has photos and not one of them can be downloaded, the property is shown as failed with the reason and nothing is charged. A listing that has no photos at all is analyzed from its text and the photo review says so. "About this analysis" on each property shows how many photos the model saw, how many could not be loaded and how large the largest one was.

Most listings have more photos than the limit (23 of the 35 matches on the default search had more than 24). The app then chooses which ones the model sees instead of taking the first 24: the lead photo, the kitchen and bathroom photos (each kind may take up to a third of the places), and an even selection of the rest, so that every kind of room is seen and the rooms photographed from many angles are the ones that give up photos. It goes by the room label the listing site attaches to each photo; without labels it spreads the picks evenly across the set. The model is told that it has a selection, so a room it was not sent is reported as not seen, not as hidden. The photo numbers in the analysis are the numbers in the property's gallery.

Analyses are stored for a year and are not repeated unless you press "Re-analyze" on a property, which replaces the stored result. The button appears when the listing's price, photos or size changed since the analysis. A listing's full record is kept for a week and loaded again sooner when its price or status changes, so a re-analysis sees the current price history. Facts that only the full record has (year built, fees, price history) are shown as they were on the day of the analysis; days on market are counted up to the current search. With Redis they are shared across devices and deployments. Two browser tabs or devices asking for the same property at once share one model call.

Any listing can be analyzed on request, including one a filter removed; the model is given the actual distances and crime figures and is told not to assume the listing passed.

If the model declines a request, the API may answer with a fallback model (the app turns this on). The model that actually answered is recorded with each analysis.

Failures are not paid for over and over. An analysis that fails is shown as failed and is not retried on its own, and after three AI failures in a row the app pauses that kind of call (property analysis, or area research) for 10 minutes and says why in a banner. A success in between resets the count. Failures from before a request reached the model (a listing whose details would not load, for example) do not count.

While analyses are blocked (a pause, the daily limit, a missing key) the banner "AI analysis is unavailable right now" stays up. For a pause or the daily limit the page asks the server again when the block is due to end and clears the banner by itself; "Check again" asks right away. Properties that could not be analyzed in the meantime do not start by themselves afterwards, because that could be hours later with nobody watching: press "Analyze N more".

### Cost (estimates, not measurements)

| Item | Estimate |
| --- | --- |
| One property analysis | about 40,000 to 60,000 input tokens (mostly photos) and several thousand output tokens. On Claude Opus 5.5 at $4 / $20 per million tokens, roughly $0.25 to $0.50. |
| Safety research for one municipality | a web research call (up to 6 searches and 4 page reads) plus a short call that extracts the figures: roughly $0.30 to $0.80. Cached for 180 days. |
| Demo mode | free |

The app shows an estimated cost for each analysis, computed from the token counts and list prices it knows.

The automatic run is the big lever. After a search the browser analyzes up to `MAX_ANALYSES_PER_RUN` properties (default 40) on its own. At the estimates above, 40 properties can cost $10 to $20 in one go. Lower the setting if that is more than you want. The daily ceiling (default 150 analyses, which could be $40 to $75) is a backstop.

## What has and has not been verified

Checked against the live services while building (December 2026):

- The US Census geocoder: the center of ZIP 44077 and a second point resolved to the expected municipalities and census tracts.
- The Overpass API (the live map fallback used outside the bundled area): one point was answered live and matched the bundled map data, with the nearest rail line and main roads within a foot of each other. On later attempts none of the public Overpass servers answered, which is common for them; the app then leaves those listings pending and says so.
- The listings from the RapidAPI "Realty in US" API by Api Dojo, through the app's own code: the default search (ZIP 44077, 10 miles, $150,000 to $250,000) returned 103 condos for sale, of which 35 matched the price range and radius; the sold-comparables request returned the 200 most recent sales (about five months' worth); and the full record of one listing came back with its description, all 31 photos, year built, association fee, tax history, price history, value estimates and data sheet. The parser was then corrected against those responses: bathrooms count a half bath as a half, and the date a listing went on the market is read from its history because the API leaves that field empty. Only the first, simplest form of the search was needed; the fallback queries have run only in tests.
- RapidAPI's answer for a key whose account is not subscribed to the API, which the app reports as a setup problem.
- A deployment on Vercel served the page and reported its own setup state.
- Downloading listing photos from the listing site's image server, through the app's own loader: for one real listing it chose 24 of the 31 photos and fetched all 24 in under three seconds, each 1024 by 682 pixels. The address the API hands out for a photo is a 120 by 80 thumbnail; the larger renditions the app asks for instead (`...od.jpg` for the analysis and the gallery, `...od-w480_h360.jpg` for the cards) were all served.
- A realtor's list on OneHome, through the app's own code: a real shared list of 65 properties was read in about three seconds and reduced to the 10 still for sale, leaving out 45 sold and 10 under contract. Merged with the live default search, all 10 were recognized as properties the search had found too and marked, with nothing shown twice (35 results with and without the list), including one unit in a building where the search also returned three other units. With the radius cut to 1 mile, the 6 that the listings source still returned were shown from its data and the other 4 were added from the list alone.
- Photos of properties only the list has, in a browser against a local production build: the cards and the gallery showed them through the app's photo route (296 by 196 on the cards, 1087 by 723 full size), and the app's photo loader downloaded 5 of 5 full-size photos of one such property the way an analysis would.

Not exercised for real:

- The Claude API calls: web search research, structured output, photo analysis, and the fallback to another model when a request is declined.
- Downloading listing photos from a Vercel function. The downloads were checked from the machine this was built on, not from Vercel's network, and an image server can treat the two differently. If it turns a deployment away, analyses fail with "None of this listing's photos could be downloaded" and nothing is charged. "About this analysis" on a property shows the size of the largest photo the model saw.
- On Vercel: the Upstash Redis integration and the 300-second function limit.
- Reading the realtor's list and its photos from a Vercel function. The portal sits behind a bot-protection service, which accepted the app's requests from the machine this was built on and may treat Vercel's addresses differently. If it turns a deployment away, the page says "The realtor's portal (OneHome) turned this app's request away" and searches carry on without the list.
- An analysis of a property that only the realtor's list has (it needs the Claude API), and how long a realtor's link stays valid.
- A slow, failing or expired portal. The live portal answered within seconds every time, so the 30-second limit on a read, the fall-back to the last copy and the "held back" rule for an old copy have only run in tests against a stand-in portal.
- Listing types other than condos (every row the live search returned was a condo), listings with a 55+ restriction, foreclosures and new construction: the flags are read as the API documents them but none appeared in the live responses.

The code is defensive and unit-tested against fixtures shaped like the live responses, and demo mode runs the whole pipeline end to end in a browser. Even so, the first real analyses may need small fixes.

To check the live services yourself in one step, from your own machine with the keys in `.env.local`:

```bash
npm run test:live
```

It always checks the Census geocoder and Overpass (free). With `RAPIDAPI_KEY` set it also runs the default search and loads one listing's details (3 requests of your plan's monthly quota). The Claude checks cost money, so they only run when you name them: `LIVE_AI=extract` (one short call, about a cent), `LIVE_AI=research` (the web research for one town, roughly $0.30 to $0.80) or `LIVE_AI=analysis` (one property with photos, roughly $0.25 to $0.50; needs both keys). For example:

```bash
LIVE_AI=extract npm run test:live
```

Each check prints what the service returned, so a failure shows whether the service was unreachable or answered in a shape the app does not expect.

When something does not work:

1. Read the warnings and error messages in the page. They say which stage failed and usually what to do.
2. Check the function logs on Vercel (Project > Logs). Log lines are prefixed by the part that wrote them: `[listings:realtor]` (listings API, including a note when a response has an unexpected shape), `[listings:onehome]` (the realtor's list and its photos), `[safety]`, `[photos]`, `[ai]`, `[geo]`, `[store]`, and `[api:<route>]` (for example `[api:analyze]`).
3. Common causes:
   - "AI analysis is unavailable ... this deployment has nowhere to save results", although the Redis store shows as available in Vercel: the running deployment was built before the store was connected, or the store is not connected to this project. Open the store in Vercel, check that this project is listed under its projects (connect it if not), then redeploy from the Deployments tab. Afterwards the page header reads `CACHE redis persistent`.
   - No listings in a real search: the RapidAPI plan is not subscribed or out of requests, or the response format differs from what the parser expects (look for `[listings:realtor]` lines).
   - "RapidAPI says this account is not subscribed to the API at ...": RapidAPI found no subscription to that API for the account behind the key. Open the API the message names on RapidAPI and subscribe on its Pricing tab (the free Basic plan is enough). A key copied from a different RapidAPI account gets the same answer.
   - "The listings source refused the API key": the key is wrong or was revoked. Copy it again from the API's page on RapidAPI.
   - "The API at ... has no /properties/v3/list endpoint": `RAPIDAPI_HOST` names a different kind of API (a Zillow-based one, for example). Use a "Realty in US" listing.
   - "The realtor's portal (OneHome) did not accept the link in REALTOR_LIST_URLS": the link has stopped working, usually because the list was shared again. Ask your realtor for a new link, put it in `REALTOR_LIST_URLS` and redeploy. Until then the copy read earlier is used: in full for four days (twice the refresh interval), after that only to mark properties the search itself finds, and not at all after 14 days. Photo addresses made under the old link keep working once the new one is in place.
   - "The realtor's portal (OneHome) did not answer": the portal was down or slower than the 30 seconds a read is given. The last copy is used and the app asks again after an hour.
   - "The realtor's portal (OneHome) turned this app's request away": the portal's bot protection refused the request. There is nothing to configure; searches work without the list, and the app asks again after an hour.
   - "The realtor's portal (OneHome) answered in a form this app does not understand" or "...without saying which properties are still for sale": the portal has changed, or the list comes from an MLS that fills its fields differently. The `[listings:onehome]` log lines say which step failed and which fields came back.
   - "REALTOR_LIST_URLS has 1 entry that is not a OneHome list link": paste the whole link from the email, including the part after `token=`.
   - A realtor pick shows a grey placeholder instead of photos: its photo links come from the portal on demand, and the portal did not answer. The app waits three minutes before asking again; reload the page after that. An analysis started meanwhile fails with "None of this listing's photos could be downloaded" and is not charged.
   - Areas fall back to the postal city name: the Census lookup failed or was too slow, so the area may be wider than the real municipality. Safety research then runs for the postal city, and again for the real municipality once a later search resolves it, so a Census outage can cost a few extra research runs. If you see this warning and want to avoid that, press Stop and search again in a few minutes.
   - Highway or rail checks stay pending outside the bundled map area: the Overpass servers did not answer. Try again in a few minutes.
   - "Not configured" or key errors: `ANTHROPIC_API_KEY` is missing or may not use the configured model.
   - The AI status in the header reads "Switched off": the deployment has no Redis store. Hover over it, or read the banner, for the reason.
   - "The AI provider's account cannot pay for requests": the account is out of credit. The queue stops; nothing was charged for the rejected request. Add credit, then press "Check again".
   - "The AI provider rejected the request": the provider turned one request down before running it, and that request was not charged. The message quotes the provider's reason. It can be one listing's problem (a photo it cannot read) or a model or effort setting it does not accept; in the second case every request fails and the pause below kicks in.
   - "...is paused for about N more minutes because 3 attempts in a row failed": the safeguard against paying for the same failure repeatedly. The message quotes the last failure. Fix the cause if there is one (model settings, `ANALYSIS_EFFORT`, `MAX_PHOTOS_PER_LISTING`); the pause ends by itself, and the page notices when it has ("Check again" in the banner asks sooner).
   - "The AI provider's answer broke off part-way through": the connection failed after the model had started writing. What it had written may be charged, so the request is not repeated automatically and it counts toward the pause above. Press Retry.
   - "The AI provider had a temporary problem" or "The connection to the AI provider was lost": the request failed before an answer began. The page tries once more by itself; after that, press Retry.
   - "The full description and photos of this listing could not be loaded": the listing source did not answer when the listing's full record was requested for the analysis, so the analysis was not started. Nothing was charged. Try again in a minute. If every property fails this way, the RapidAPI plan's monthly request limit is probably used up (the RapidAPI dashboard shows the count).
   - "None of this listing's photos could be downloaded": the listing has photos, but the image server refused or failed every one, so the analysis was not started and nothing was charged. Try again. If every property fails this way, the image server is turning the deployment away; the function log's `[photos]` lines say how. `MAX_PHOTOS_PER_LISTING=0` analyzes from the listing text alone.
   - Analysis time-outs: the model call was too slow for the 300-second limit. Nothing is saved for a timed-out analysis, and it is not retried automatically because the tokens may already have been billed. Press Retry, or lower `ANALYSIS_EFFORT` to `medium`.
   - "These search results are out of date. Search again.": the listings the browser holds were issued more than 48 hours ago, or the server's keys changed. Run the search again; stored analyses and safety research are reused.
   - "...is already being analyzed (or researched) by another request": a second tab or device is working on the same property or area. The page waits and picks up the shared result instead of paying twice.

## Development

```bash
npm run dev         # development server (http://localhost:3000)
npm run build       # production build
npm start           # run the production build
npm run lint
npm run typecheck   # generates the route types first, so it also works on a fresh clone
npm test            # unit tests (Vitest), no network needed
npm run test:e2e    # browser tests (Playwright)
npm run test:live   # opt-in checks against the real services (see above)
```

The browser tests start their own development server on port 3100 in demo mode (whatever `.env.local` holds, they use no keys and make no paid calls), or use the server named in `E2E_BASE_URL` if you set it. Most of them mock every `/api` call from fixtures; `real-backend.spec.ts` drives the real routes in demo mode and skips itself on a server that is not in demo mode. Set `E2E_SHOTS_DIR` to a folder to also write review screenshots.

In development, `/preview` shows the page rendered from fixtures in several states, with no network. It does not exist in a production build.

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
- `src/lib/listings/realtor-list/`: the realtor's list (reading the portal, deciding what is still for sale, recognizing the same property under two spellings, merging into a search, fresh photo links); `src/app/api/realtor-photo/`: the address a list-only property's photos are shown from.
- `src/app/api/`: the routes the browser calls; `src/lib/auth.ts` and `src/proxy.ts`: the password gate.

## Data sources and limits

- **Listings:** the "Realty in US" API on RapidAPI, an unofficial wrapper around Realtor.com data. Check RapidAPI's and the listing source's terms for your use. Listing data can be wrong or stale; confirm details with the agent. The value estimate shown for a property is the listing site's automated figure (the middle one when it quotes several providers, with the widest range), not an appraisal. Flood and noise ratings are passed along as the listing site gives them.
- **Realtor's list:** read from the OneHome portal with the link your realtor sent you; the records are the MLS's own. Check the portal's terms for your use (see "Your realtor's list"). A list says what was for sale when it was last read, up to two days ago: a pick can have gone under contract since.
- **Municipalities:** US Census Bureau geocoder.
- **Crime figures:** gathered by Claude from the web (FBI, state programs, local police and sheriffs; modeled estimate sites only as a last resort and marked as such). They are not audited and can be wrong or out of date.
- **Roads and rail:** OpenStreetMap contributors (ODbL), delivered via Overture Maps; the live fallback queries OpenStreetMap through Overpass. Attribution is shown in the app. Maps can lack a road or mislabel a rail line.
- **ZIP code centers:** an offline table bundled with the app.
- **AI analysis:** a judgment from the listing text and photos, not an inspection, appraisal or legal advice. Photos can be staged or out of date. Treat it as a way to decide what to look at in person.
- Safety and filtering look only at location and reported crime, never at residents.
