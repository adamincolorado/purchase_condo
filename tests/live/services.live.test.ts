/**
 * Checks against the real services the app depends on. Run them with
 * `npm run test:live` from a machine that can reach the internet.
 *
 *   Census geocoder   always                 free, no key
 *   Overpass          always                 free, no key
 *   Listings API      with RAPIDAPI_KEY      uses 3 requests of the plan's monthly quota (500 on the
 *                                            free plan): the search, the sold comps and one
 *                                            listing's details. The search is run once and shared.
 *   Claude API        with ANTHROPIC_API_KEY and LIVE_AI naming what to run:
 *                       LIVE_AI=extract      one short structured-output call (about a cent)
 *                       LIVE_AI=research     the web research for one town (roughly $0.30 to $0.80)
 *                       LIVE_AI=analysis     one property analysis with photos (roughly $0.25 to $0.50;
 *                                            needs RAPIDAPI_KEY as well)
 *                     Combine with commas: LIVE_AI=extract,research
 *
 * Each check prints what the service returned, so a failure shows whether the
 * service was unreachable or answered in a shape the app does not expect.
 * The checks call the app's own modules directly; nothing is cached and the
 * daily limits are not involved.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeWithClaude } from "@/lib/analysis/claude";
import { resolveAreas } from "@/lib/areas";
import { getConfig } from "@/lib/config";
import { DEFAULT_SEARCH } from "@/lib/defaults";
import { checkProximity } from "@/lib/geo";
import { loadListingDetails, searchListings } from "@/lib/listings";
import { researchAreaSafety, SAFETY_PROMPT_VERSION, type ResearchMemo } from "@/lib/safety/research";
import { setStoreForTests, Store } from "@/lib/store";
import { MemoryBackend } from "@/lib/store/memory";
import type { AreaRef, NearbyFeature } from "@/lib/types";

/** Downtown Painesville, OH (ZIP 44077), the default search center. */
const PAINESVILLE = { lat: 41.7245, lng: -81.2456 };
/** A second point a few miles south, so the checks do not rest on one spot. */
const CONCORD = { lat: 41.6665, lng: -81.2412 };

const PAINESVILLE_CITY: AreaRef = {
  key: "oh|lake|painesville-city",
  name: "Painesville (city)",
  kind: "city",
  county: "Lake County",
  state: "OH",
  source: "census",
};

const config = getConfig();
const liveAi = new Set((process.env.LIVE_AI ?? "").split(",").map((part) => part.trim().toLowerCase()).filter(Boolean));
const hasListingsKey = Boolean(config.rapidApiKey);
const hasAiKey = Boolean(config.anthropicApiKey);

function show(label: string, value: unknown): void {
  console.log(`\n[live] ${label}\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`);
}

/**
 * The default search, run once for every check that needs listings: each run
 * costs two requests of a small monthly quota.
 */
let sharedSearch: ReturnType<typeof searchListings> | undefined;
function defaultSearch(): ReturnType<typeof searchListings> {
  sharedSearch ??= searchListings(DEFAULT_SEARCH, { refresh: true });
  return sharedSearch;
}

function feature(f: NearbyFeature | null | undefined): string {
  if (!f) return "none within range";
  return `${Math.round(f.distanceFt)} ft, ${f.ref ?? f.name ?? "unnamed"}${f.detail ? ` (${f.detail})` : ""}`;
}

beforeEach(() => {
  // A fresh, empty store for every check: nothing is answered from a cache.
  setStoreForTests(new Store(new MemoryBackend()));
  vi.unstubAllEnvs();
});

describe("Census geocoder", () => {
  it("places the search center in its real municipality", async () => {
    const { results, warnings } = await resolveAreas([
      { id: "center", ...PAINESVILLE, city: "Painesville", state: "OH", zip: "44077", county: "Lake" },
      { id: "south", ...CONCORD, city: "Painesville", state: "OH", zip: "44077", county: "Lake" },
    ]);
    show("Census: areas", { center: results.center, south: results.south, warnings });
    expect(warnings, "the geocoder did not answer; see the warning text").toEqual([]);
    expect(results.center.area.source).toBe("census");
    expect(results.center.area.state).toBe("OH");
    expect(results.center.area.name).toMatch(/Painesville/);
    expect(results.center.area.county).toMatch(/Lake/);
    expect(results.south.area.source).toBe("census");
    // Same postal city, different local government: the reason this lookup exists.
    expect(results.south.area.key).not.toBe(results.center.area.key);
  });
});

describe("Overpass (live map data)", () => {
  it("answers for a point, and agrees with the bundled map data", async () => {
    const points = [
      { id: "center", ...PAINESVILLE },
      { id: "south", ...CONCORD },
    ];

    vi.stubEnv("GEO_SOURCE", "bundled");
    const bundled = await checkProximity(points);
    setStoreForTests(new Store(new MemoryBackend()));
    vi.stubEnv("GEO_SOURCE", "overpass");
    const live = await checkProximity(points);

    for (const { id } of points) {
      const a = bundled.results[id];
      const b = live.results[id];
      show(`Overpass: ${id}`, {
        bundled: a ? { rail: feature(a.rail), ...Object.fromEntries(Object.entries(a.roads).map(([k, v]) => [k, feature(v)])) } : "no answer",
        overpass: b ? { rail: feature(b.rail), ...Object.fromEntries(Object.entries(b.roads).map(([k, v]) => [k, feature(v)])) } : "no answer",
      });
    }
    show("Overpass: warnings", live.warnings);

    for (const { id } of points) {
      const a = bundled.results[id];
      const b = live.results[id];
      expect(a, `the bundled map data should cover ${id}`).toBeDefined();
      expect(b, `Overpass did not answer for ${id}; see the warnings above`).toBeDefined();
      expect(b.source).toBe("overpass");
      // The two sources are different snapshots of the same map: distances should be close.
      const pairs: [NearbyFeature | null | undefined, NearbyFeature | null | undefined, string][] = [
        [a.rail, b.rail, "rail"],
        [a.roads.motorway, b.roads.motorway, "motorway"],
        [a.roads.trunk, b.roads.trunk, "trunk"],
        [a.roads.primary, b.roads.primary, "primary"],
        [a.roads.secondary, b.roads.secondary, "secondary"],
      ];
      for (const [fromPack, fromLive, kind] of pairs) {
        if (!fromPack || !fromLive) continue;
        const tolerance = Math.max(150, 0.1 * fromPack.distanceFt);
        expect(Math.abs(fromPack.distanceFt - fromLive.distanceFt), `${kind} distance at ${id}`).toBeLessThan(tolerance);
      }
    }
  });
});

describe.skipIf(!hasListingsKey)("Listings API (needs RAPIDAPI_KEY)", () => {
  it("returns condos for sale in the default search, in a shape the app understands", async () => {
    const result = await defaultSearch();
    const known = (pick: (listing: (typeof result.listings)[number]["listing"]) => unknown) =>
      `${result.listings.filter(({ listing }) => pick(listing) !== null && pick(listing) !== undefined).length} of ${result.listings.length}`;
    show("Listings: summary", {
      provider: result.provider,
      found: result.listings.length,
      comparablePool: result.poolSize,
      skipped: result.skipped,
      warnings: result.warnings,
      // What the search rows carry before any detail request. The rest comes with the details.
      rowsWith: {
        baths: known((l) => l.baths),
        sqft: known((l) => l.sqft),
        yearBuilt: known((l) => l.yearBuilt),
        hoaFee: known((l) => l.hoaFeeMonthly),
        listDate: known((l) => l.listDate),
        lastSale: known((l) => l.lastSoldPrice),
        valueEstimate: known((l) => l.valueEstimate),
      },
      first: result.listings.slice(0, 3).map(({ listing }) => ({
        address: `${listing.address.line}, ${listing.address.city} ${listing.address.zip}`,
        price: listing.price,
        type: `${listing.propertyType} (${listing.rawPropertyType})`,
        beds: listing.beds,
        baths: listing.baths,
        sqft: listing.sqft,
        hoa: listing.hoaFeeMonthly,
        photos: `${listing.photos.length} of ${listing.photoCount}`,
        miles: listing.distanceMiles,
        detailsComplete: listing.detailsComplete,
        url: listing.url,
      })),
    });
    expect(result.provider.isDemo).toBe(false);
    expect(result.listings.length, "no listings: check the plan's quota and the warnings above").toBeGreaterThan(0);
    for (const { listing } of result.listings) {
      expect(listing.price).toBeGreaterThanOrEqual(DEFAULT_SEARCH.minPrice);
      expect(listing.price).toBeLessThanOrEqual(DEFAULT_SEARCH.maxPrice);
      expect(DEFAULT_SEARCH.propertyTypes).toContain(listing.propertyType);
      expect(Number.isFinite(listing.location.lat) && Number.isFinite(listing.location.lng)).toBe(true);
      expect(listing.distanceMiles).toBeLessThanOrEqual(DEFAULT_SEARCH.radiusMiles + 0.5);
    }
  });

  it("loads the full description, photos and facts of one listing", async () => {
    const { listings } = await defaultSearch();
    expect(listings.length).toBeGreaterThan(0);
    const before = listings[0].listing;
    const after = await loadListingDetails(before);
    show("Listings: details of the first listing", {
      id: after.id,
      description: `${after.description?.length ?? 0} characters (was ${before.description?.length ?? 0})`,
      photos: `${after.photos.length} of ${after.photoCount} (was ${before.photos.length})`,
      photoLabels: `${(after.photoLabels ?? []).filter(Boolean).length} of ${after.photos.length} photos labelled`,
      detailsComplete: after.detailsComplete,
      firstPhoto: after.photos[0] ?? null,
      baths: `${after.baths} (was ${before.baths})`,
      yearBuilt: after.yearBuilt,
      hoaFeeMonthly: after.hoaFeeMonthly,
      taxAnnual: after.taxAnnual,
      listDate: after.listDate,
      daysOnMarket: after.daysOnMarket,
      lastSale: after.lastSoldPrice ? `${after.lastSoldPrice} on ${after.lastSoldDate}` : null,
      valueEstimate: after.valueEstimate ?? null,
      notices: after.notices ?? [],
      history: (after.history ?? []).slice(0, 6),
      dataSheetLines: (after.dataSheet ?? []).length,
    });
    expect(after.detailsComplete, "the detail request failed or came back in an unexpected shape; look for [listings:realtor] lines").toBe(true);
    expect(after.photos.length).toBeGreaterThan(0);
    expect(after.description?.length ?? 0, "the detail record had no description text").toBeGreaterThan(0);
  });
});

describe.skipIf(!hasAiKey || !liveAi.has("extract"))("Claude API: structured output (LIVE_AI=extract)", () => {
  it("turns research notes into a scored record", async () => {
    // Invented figures, clearly marked: this checks the request and the reply format, not any real place.
    const memo: ResearchMemo = {
      areaKey: PAINESVILLE_CITY.key,
      promptVersion: SAFETY_PROMPT_VERSION,
      memo: [
        "1. Jurisdiction: Painesville, an incorporated city in Lake County, Ohio, policed by its own police department.",
        "2. Figures (police-reported, 2023): violent crime 310 per 100,000 residents (62 offenses, population 20,000). Property crime 1,950 per 100,000 residents (390 offenses, population 20,000). Source 1.",
        "3. Context: none.",
        "4. Caveats: these figures are a test fixture for a connection check, not real statistics. Confidence: low.",
        "5. Sources: https://example.com/test-fixture",
      ].join("\n"),
      sources: [{ url: "https://example.com/test-fixture", title: "Test fixture (not a real source)" }],
      sourcesUnverified: false,
      model: config.safetyModel,
      usage: { inputTokens: 0, outputTokens: 0, webSearches: 0 },
      researchedAt: new Date().toISOString(),
    };
    const assessment = await researchAreaSafety(PAINESVILLE_CITY, { savedMemo: memo });
    show("Claude: record built from the fixture notes (not real figures)", assessment);
    expect(assessment.method).toBe("ai_web_research");
    expect(assessment.violentCrimePer100k).toBeCloseTo(310, -1);
    expect(assessment.propertyCrimePer100k).toBeCloseTo(1950, -1);
    expect(assessment.score).not.toBeNull();
  });
});

describe.skipIf(!hasAiKey || !liveAi.has("research"))("Claude API: web research (LIVE_AI=research)", () => {
  it("researches reported crime for one town and names its sources", async () => {
    const assessment = await researchAreaSafety(PAINESVILLE_CITY);
    show("Claude: safety research for Painesville (city)", assessment);
    expect(assessment.method).toBe("ai_web_research");
    expect(assessment.summary.length).toBeGreaterThan(20);
    expect(assessment.sources.length, "no sources came back from the web tools").toBeGreaterThan(0);
  });
});

describe.skipIf(!hasAiKey || !hasListingsKey || !liveAi.has("analysis"))(
  "Claude API: property analysis with photos (LIVE_AI=analysis, needs RAPIDAPI_KEY)",
  () => {
    it("analyzes the first listing of the default search", async () => {
      const { listings } = await defaultSearch();
      expect(listings.length).toBeGreaterThan(0);
      const item = listings[0];
      const listing = await loadListingDetails(item.listing);
      const analysis = await analyzeWithClaude({ item: { ...item, listing }, geo: null, area: null, safety: null });
      show("Claude: analysis", {
        listing: `${listing.address.line}, ${listing.address.city}`,
        model: analysis.model,
        photosSent: analysis.photoUrls.length,
        usage: analysis.usage,
        result: analysis.result,
      });
      expect(analysis.method).toBe("claude");
      expect(analysis.result.scores.overall).toBeGreaterThanOrEqual(0);
      expect(analysis.result.scores.overall).toBeLessThanOrEqual(100);
    });
  },
);
