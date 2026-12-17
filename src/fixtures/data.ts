/**
 * Typed fixture data: one search near Painesville, OH, with fictional demo
 * areas. Typed with the real contracts so they break when a contract changes.
 */
import type { AnalysesResponse, AreasResponse, GeoResponse, SafetyResponse, SearchResponse } from "../lib/api/contracts";
import { SAMPLE_AREAS } from "../lib/sample/areas";
import type {
  AreaRef,
  CompSummary,
  Listing,
  ListingArea,
  ListingGeo,
  ListingMarketContext,
  MarketStats,
  NearbyFeature,
  PropertyType,
  RealtorPick,
  RoadClass,
  SafetyAssessment,
  SearchListing,
} from "../lib/types";

const NOW = "2026-12-15T15:00:00.000Z";
const SIG = "fixture-sig";
export const FIXTURE_CENTER = { lat: 41.7245, lng: -81.2457, label: "Painesville, OH 44077" };

const photo = (name: string) => `/demo/photos/${name}.svg`;
const FT_PER_DEG_LAT = 364_000;

type AreaId = keyof typeof SAMPLE_AREAS;

interface RoadSpec {
  cls: RoadClass;
  ft: number;
  name: string | null;
  ref: string | null;
}

interface ListingSpec {
  n: number;
  area: AreaId;
  line: string;
  unit: string | null;
  city: string;
  zip: string;
  price: number;
  beds: number;
  baths: number;
  sqft: number;
  year: number;
  hoa: number | null;
  type: PropertyType;
  dom: number;
  cut: number | null;
  lat: number;
  lng: number;
  photos: string[];
  features: string[];
  description: string;
  roads: RoadSpec[];
  railFt: number | null;
  /** Listing 10 has no geo result: it could not be checked. */
  geoMissing?: boolean;
  /** On the list the buyer's realtor shared. */
  pick?: RealtorPick;
}

const SPECS: ListingSpec[] = [
  { n: 1, area: "harborview", line: "210 Lake Breeze Dr", unit: "4B", city: "Painesville", zip: "44077", price: 172_000, beds: 2, baths: 1.5, sqft: 1180, year: 1998, hoa: 285, type: "condo", dom: 41, cut: 8_000, lat: 41.7491, lng: -81.2713, photos: ["exterior-a", "living-a", "kitchen-a", "bedroom-a", "bath-a", "balcony-a"], features: ["balcony", "central_air", "in_unit_laundry"], description: "Top-floor corner unit with a south-facing balcony, an updated kitchen and in-unit laundry. The association covers water, trash and exterior upkeep.", roads: [{ cls: "primary", ft: 1_650, name: "Mentor Avenue", ref: "US 20" }], railFt: 2_850 },
  { n: 2, area: "harborview", line: "88 Shoreline Ct", unit: "12", city: "Painesville", zip: "44077", price: 158_500, beds: 2, baths: 1, sqft: 1020, year: 1991, hoa: 240, type: "condo", dom: 66, cut: null, lat: 41.7433, lng: -81.2518, photos: ["exterior-b", "living-b", "kitchen-b", "bath-b"], features: ["garage"], description: "Ground-floor condo with an attached garage, close to shopping and the lake.", roads: [{ cls: "motorway", ft: 412, name: null, ref: "I 90" }, { cls: "primary", ft: 980, name: "Mentor Avenue", ref: "US 20" }], railFt: null },
  { n: 3, area: "mapleRidge", line: "1450 Maple Ridge Blvd", unit: "208", city: "Mentor", zip: "44060", price: 199_900, beds: 2, baths: 2, sqft: 1_240, year: 2004, hoa: 310, type: "condo", dom: 23, cut: null, lat: 41.6794, lng: -81.2975, photos: ["exterior-c", "living-a", "kitchen-a", "bedroom-b", "bath-a"], features: ["elevator", "pool", "fitness_center", "central_air"], description: "Second-floor unit in an elevator building with a clubhouse, pool and fitness room. Open living area, granite counters and two full baths.", roads: [{ cls: "secondary", ft: 760, name: "Heisley Road", ref: "SR 84" }], railFt: 3_100, pick: { list: "Lakeshore condos", mlsNumber: "5123456" } },
  { n: 4, area: "mapleRidge", line: "1450 Maple Ridge Blvd", unit: "114", city: "Mentor", zip: "44060", price: 184_000, beds: 2, baths: 2, sqft: 1_190, year: 2004, hoa: 310, type: "condo", dom: 9, cut: null, lat: 41.6795, lng: -81.2977, photos: ["exterior-c", "living-b", "kitchen-b", "bedroom-a"], features: ["pool", "fitness_center"], description: "First-floor unit in the same building, patio access, fresh paint and new flooring in the living room.", roads: [{ cls: "secondary", ft: 770, name: "Heisley Road", ref: "SR 84" }], railFt: 3_100 },
  { n: 5, area: "mapleRidge", line: "62 Depot Row", unit: "3A", city: "Mentor", zip: "44060", price: 165_000, beds: 1, baths: 1, sqft: 840, year: 1986, hoa: 195, type: "condo", dom: 88, cut: 5_000, lat: 41.6851, lng: -81.2891, photos: ["exterior-a", "living-a", "kitchen-a"], features: ["storage"], description: "One-bedroom condo steps from the old depot. Original kitchen, good bones.", roads: [], railFt: 1_380 },
  { n: 6, area: "oldDepot", line: "14 Foundry St", unit: "2", city: "Painesville", zip: "44077", price: 152_000, beds: 2, baths: 1, sqft: 980, year: 1962, hoa: null, type: "apartment", dom: 120, cut: 10_000, lat: 41.7312, lng: -81.2399, photos: ["exterior-b", "living-b", "bath-b"], features: ["hardwood_floors"], description: "Converted warehouse apartment with exposed brick and tall windows.", roads: [], railFt: 2_600, pick: { list: "Lakeshore condos", mlsNumber: "5123478" } },
  { n: 7, area: "oldDepot", line: "301 Rail Yard Ln", unit: "5C", city: "Painesville", zip: "44077", price: 149_900, beds: 2, baths: 1, sqft: 900, year: 1975, hoa: 150, type: "coop", dom: 54, cut: null, lat: 41.7336, lng: -81.2352, photos: ["exterior-c", "kitchen-b", "bedroom-b"], features: ["laundry_in_building"], description: "Co-op unit near downtown with building laundry and storage.", roads: [{ cls: "trunk", ft: 430, name: "Chardon Road", ref: "SR 44" }], railFt: 1_150 },
  { n: 8, area: "lakeshore", line: "7720 Gulf Stream Way", unit: "B6", city: "Mentor-on-the-Lake", zip: "44060", price: 214_000, beds: 3, baths: 2, sqft: 1_560, year: 2008, hoa: 355, type: "condo", dom: 17, cut: null, lat: 41.7102, lng: -81.3361, photos: ["exterior-a", "living-b", "kitchen-a", "bedroom-b", "bath-b", "balcony-a"], features: ["balcony", "garage", "lake_view"], description: "Three-bedroom end unit with a lake view from the balcony, attached garage and a newer roof.", roads: [{ cls: "primary", ft: 1_420, name: "Lakeshore Boulevard", ref: "US 20" }], railFt: 2_700 },
  { n: 9, area: "lakeshore", line: "7720 Gulf Stream Way", unit: "A2", city: "Mentor-on-the-Lake", zip: "44060", price: 198_500, beds: 2, baths: 2, sqft: 1_310, year: 2008, hoa: 355, type: "condo", dom: 35, cut: 4_000, lat: 41.7103, lng: -81.3363, photos: ["exterior-a", "living-a", "bath-a"], features: ["garage"], description: "Ground-floor two-bedroom with a private entrance and garage. Photos are limited.", roads: [{ cls: "primary", ft: 1_430, name: "Lakeshore Boulevard", ref: "US 20" }], railFt: 2_700 },
  { n: 10, area: "quarryHill", line: "45 Granite Rd", unit: "7", city: "Concord", zip: "44077", price: 187_500, beds: 2, baths: 1.5, sqft: 1_090, year: 1995, hoa: 220, type: "condo", dom: 12, cut: null, lat: 41.6912, lng: -81.1766, photos: ["exterior-b", "living-a", "kitchen-b", "bath-b"], features: ["fireplace", "central_air"], description: "Townhouse-style condo with a fireplace and a wooded rear view.", roads: [], railFt: null, geoMissing: true, pick: { list: null, mlsNumber: "5123490" } },
  { n: 11, area: "quarryHill", line: "49 Granite Rd", unit: "3", city: "Concord", zip: "44077", price: 241_000, beds: 2, baths: 2, sqft: 1_020, year: 2001, hoa: 275, type: "condo", dom: 74, cut: null, lat: 41.6916, lng: -81.1761, photos: ["exterior-b", "kitchen-a", "bath-a"], features: ["fireplace"], description: "Quiet two-bedroom, priced above recent sales in the complex.", roads: [{ cls: "secondary", ft: 1_220, name: "Ravenna Road", ref: "SR 44" }], railFt: 3_000 },
  { n: 12, area: "orchardPark", line: "9 Orchard Green", unit: "21", city: "Willoughby", zip: "44094", price: 176_000, beds: 2, baths: 1, sqft: 1_050, year: 1989, hoa: 265, type: "condo", dom: 48, cut: 6_000, lat: 41.6498, lng: -81.4086, photos: ["exterior-c", "living-b", "kitchen-b", "bedroom-a"], features: ["storage", "central_air"], description: "Well-kept unit near the park. Original bathroom, newer furnace.", roads: [{ cls: "secondary", ft: 480, name: "Euclid Avenue", ref: "SR 91" }], railFt: 2_450 },
  { n: 13, area: "millbrook", line: "300 Mill Pond Cir", unit: "9D", city: "Madison", zip: "44057", price: 169_000, beds: 2, baths: 2, sqft: 1_150, year: 2010, hoa: 205, type: "condo", dom: 29, cut: null, lat: 41.7731, lng: -81.0537, photos: ["exterior-a", "living-a", "kitchen-a", "bedroom-b", "balcony-a"], features: ["balcony", "in_unit_laundry", "central_air"], description: "Newer construction with in-unit laundry and a pond view from the balcony.", roads: [{ cls: "motorway", ft: 2_700, name: null, ref: "I 90" }], railFt: 3_250 },
  { n: 14, area: "millbrook", line: "12 Spillway Ct", unit: "1", city: "Madison", zip: "44057", price: 155_000, beds: 1, baths: 1, sqft: 780, year: 2010, hoa: 190, type: "condo", dom: 101, cut: 7_500, lat: 41.7738, lng: -81.0529, photos: ["exterior-a", "living-b", "bath-a"], features: ["patio"], description: "Compact one-bedroom with a patio. The rail line behind the complex carries freight.", roads: [], railFt: 1_900 },
];

const ROAD_DETAIL: Record<RoadClass, string | null> = { motorway: null, trunk: "divided", primary: null, secondary: null };

function offsetPoint(lat: number, lng: number, ft: number, bearingDeg: number): { lat: number; lng: number } {
  const rad = (bearingDeg * Math.PI) / 180;
  const dLat = (ft * Math.cos(rad)) / FT_PER_DEG_LAT;
  const dLng = (ft * Math.sin(rad)) / (FT_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180));
  return { lat: lat + dLat, lng: lng + dLng };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function quantile(values: number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

function distanceMiles(lat: number, lng: number): number {
  const dLat = (lat - FIXTURE_CENTER.lat) * 69;
  const dLng = (lng - FIXTURE_CENTER.lng) * 69 * Math.cos((lat * Math.PI) / 180);
  return Math.round(Math.hypot(dLat, dLng) * 10) / 10;
}

function buildListing(spec: ListingSpec): Listing {
  const areaName = SAMPLE_AREAS[spec.area].name;
  void areaName;
  return {
    id: `sample:fx-${spec.n}`,
    source: "sample",
    sourceId: `fx-${spec.n}`,
    url: spec.n % 4 === 0 ? null : `https://example.com/listings/fx-${spec.n}`,
    status: "for_sale",
    address: { line: spec.line, unit: spec.unit, city: spec.city, state: "OH", zip: spec.zip, county: "Lake", neighborhood: null },
    location: { lat: spec.lat, lng: spec.lng },
    distanceMiles: distanceMiles(spec.lat, spec.lng),
    price: spec.price,
    propertyType: spec.type,
    rawPropertyType: spec.type === "coop" ? "co-op" : spec.type,
    beds: spec.beds,
    baths: spec.baths,
    sqft: spec.sqft,
    lotSqft: null,
    yearBuilt: spec.year,
    stories: 1,
    garageSpaces: spec.features.includes("garage") ? 1 : 0,
    hoaFeeMonthly: spec.hoa,
    taxAnnual: Math.round(spec.price * 0.019),
    listDate: "2026-10-20",
    daysOnMarket: spec.dom,
    priceReduction: spec.cut,
    description: spec.description,
    features: spec.features,
    photos: spec.photos.map(photo),
    photoCount: spec.photos.length,
    detailsComplete: true,
    brokerage: "Demo Realty Group",
    fetchedAt: NOW,
    ...(spec.pick ? { realtorPick: spec.pick } : {}),
  };
}

const listings = SPECS.map(buildListing);

function stats(items: Listing[]): MarketStats {
  const ppsf = items.map((l) => l.price / (l.sqft ?? 1));
  return {
    sampleSize: items.length,
    medianPrice: median(items.map((l) => l.price)),
    medianPricePerSqft: median(ppsf),
    p25PricePerSqft: quantile(ppsf, 0.25),
    p75PricePerSqft: quantile(ppsf, 0.75),
    medianSqft: median(items.map((l) => l.sqft ?? 0)),
    medianHoaFeeMonthly: median(items.map((l) => l.hoaFeeMonthly ?? 0).filter((v) => v > 0)),
    medianYearBuilt: median(items.map((l) => l.yearBuilt ?? 0)),
    medianDaysOnMarket: median(items.map((l) => l.daysOnMarket ?? 0)),
  };
}

function compFor(subject: Listing, other: Listing, i: number): CompSummary {
  const dLat = (subject.location.lat - other.location.lat) * 69;
  const dLng = (subject.location.lng - other.location.lng) * 53;
  const sold = i === 2;
  return {
    id: other.id,
    address: `${other.address.line}${other.address.unit ? ` #${other.address.unit}` : ""}`,
    city: other.address.city,
    status: sold ? "sold" : "active",
    price: sold ? Math.round(other.price * 0.97) : other.price,
    sqft: other.sqft,
    pricePerSqft: other.sqft ? Math.round(((sold ? other.price * 0.97 : other.price) / other.sqft) * 10) / 10 : null,
    beds: other.beds,
    baths: other.baths,
    yearBuilt: other.yearBuilt,
    hoaFeeMonthly: other.hoaFeeMonthly,
    propertyType: other.propertyType,
    distanceMiles: Math.round(Math.hypot(dLat, dLng) * 10) / 10,
    soldDate: sold ? "2026-09-12" : null,
  };
}

const pool = stats(listings);
const ppsfSorted = listings.map((l) => l.price / (l.sqft ?? 1)).sort((a, b) => a - b);

function marketFor(subject: Listing): ListingMarketContext {
  const ppsf = subject.price / (subject.sqft ?? 1);
  const rank = ppsfSorted.filter((v) => v < ppsf).length;
  const sameCityItems = listings.filter((l) => l.address.city === subject.address.city);
  const comps = listings
    .filter((l) => l.id !== subject.id)
    .map((l) => ({ l, d: Math.abs(l.price - subject.price) + Math.abs((l.sqft ?? 0) - (subject.sqft ?? 0)) * 40 }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 4)
    .map(({ l }, i) => compFor(subject, l, i));
  return {
    pricePerSqft: Math.round(ppsf * 10) / 10,
    pool,
    sameCity: sameCityItems.length >= 3 ? stats(sameCityItems) : null,
    pricePerSqftPercentile: Math.round((rank / (listings.length - 1)) * 100),
    comps,
  };
}

export const FIXTURE_SEARCH_LISTINGS: SearchListing[] = listings.map((listing) => ({
  listing,
  market: marketFor(listing),
  fingerprint: `fp-${listing.sourceId}`,
  sig: SIG,
}));

export const FIXTURE_SEARCH: SearchResponse = {
  params: { zip: "44077", radiusMiles: 10, minPrice: 150_000, maxPrice: 250_000, propertyTypes: ["condo", "apartment", "coop"] },
  center: FIXTURE_CENTER,
  provider: { id: "sample", label: "Sample data", isDemo: true },
  listings: FIXTURE_SEARCH_LISTINGS,
  poolSize: 52,
  skipped: { noCoordinates: 1, outsideRadius: 6, wrongType: 21, outsideBudget: 17, underContract: 3 },
  warnings: [],
  cached: false,
  fetchedAt: NOW,
  // The realtor's list: three still for sale (all found by the search too), four sold, one under contract.
  realtorList: { fetchedAt: "2026-12-15T09:30:00.000Z", total: 8, forSale: 3, sold: 4, offMarket: 1, matched: 3, added: 0, dropped: 0, outOfArea: 0, problem: null },
};

// ---- areas ------------------------------------------------------------------

const specById = new Map(SPECS.map((s) => [`sample:fx-${s.n}`, s]));

export const FIXTURE_AREAS: Record<string, ListingArea> = Object.fromEntries(
  listings.map((l) => {
    const area: AreaRef = SAMPLE_AREAS[(specById.get(l.id) as ListingSpec).area];
    const value: ListingArea = { listingId: l.id, location: l.location, area, tractGeoid: null, sig: SIG };
    return [l.id, value];
  }),
);

export const FIXTURE_AREAS_RESPONSE: AreasResponse = { results: FIXTURE_AREAS, warnings: [] };

// ---- safety -----------------------------------------------------------------

function assessment(
  id: AreaId,
  score: number | null,
  grade: SafetyAssessment["grade"],
  rates: { violent: number | null; property: number | null },
  text: { summary: string; concerns: string[]; positives: string[]; hotspots?: string[]; confidence?: SafetyAssessment["confidence"]; year?: number | null },
): SafetyAssessment {
  const area = SAMPLE_AREAS[id];
  return {
    areaKey: area.key,
    area,
    score,
    grade,
    violentCrimePer100k: rates.violent,
    propertyCrimePer100k: rates.property,
    violentVsNational: rates.violent === null ? null : Math.round((rates.violent / 380) * 100) / 100,
    propertyVsNational: rates.property === null ? null : Math.round((rates.property / 1_950) * 100) / 100,
    dataYear: text.year === undefined ? 2024 : text.year,
    summary: text.summary,
    concerns: text.concerns,
    positives: text.positives,
    hotspots: text.hotspots ?? [],
    sources: score === null ? [] : [
      { title: `${area.name} police department annual report`, url: "https://example.com/reports/annual" },
      { title: "State crime reporting portal", url: "https://example.com/reports/state" },
    ],
    confidence: text.confidence ?? "medium",
    method: score === null ? "unavailable" : "sample",
    model: null,
    assessedAt: NOW,
    sig: SIG,
  };
}

export const FIXTURE_SAFETY: Record<string, SafetyAssessment> = Object.fromEntries(
  [
    assessment("harborview", 68, "B", { violent: 240, property: 1_540 }, {
      summary: "Violent crime sits below the national rate and property crime is modestly lower. Most incidents are thefts from vehicles near the marina lot.",
      concerns: ["Vehicle break-ins cluster near the public marina in summer"],
      positives: ["Violent crime about a third under the national rate", "Steady downward trend over three years"],
    }),
    assessment("mapleRidge", 82, "A", { violent: 150, property: 1_120 }, {
      summary: "Among the lowest crime rates in the search area, with a well-staffed local police department and low reported violent crime.",
      concerns: ["Occasional package theft reported at apartment complexes"],
      positives: ["Violent crime well under half the national rate", "Fast police response times reported"],
      confidence: "high",
    }),
    assessment("oldDepot", 34, "F", { violent: 910, property: 3_280 }, {
      summary: "Violent and property crime are both well above the national average, concentrated around the rail yard and the former foundry blocks.",
      concerns: ["Violent crime more than double the national rate", "Repeated burglary reports in the district", "Limited street lighting along Foundry St"],
      positives: ["Active neighborhood watch group formed in 2024"],
      hotspots: ["Rail yard and Foundry St corridor"],
      confidence: "medium",
    }),
    assessment("lakeshore", 74, "B", { violent: 200, property: 1_380 }, {
      summary: "Below-average violent crime with a quiet residential feel. Seasonal visitors raise petty theft slightly in summer.",
      concerns: ["Seasonal petty theft near the beach access"],
      positives: ["Low violent crime", "Low turnover and owner-occupancy among condo buildings"],
    }),
    assessment("quarryHill", 88, "A", { violent: 95, property: 870 }, {
      summary: "Very low reported crime for the region. A rural township with a small sheriff's patrol footprint, so response times can be longer.",
      concerns: ["Longer emergency response distances"],
      positives: ["Property crime less than half the national rate", "Very low violent crime"],
      confidence: "high",
    }),
    assessment("orchardPark", 57, "C", { violent: 360, property: 1_870 }, {
      summary: "Close to the national average on both measures, with isolated pockets of higher property crime near the commercial strip.",
      concerns: ["Retail-corridor shoplifting and vehicle thefts raise property crime"],
      positives: ["Violent crime slightly under the national rate"],
      hotspots: ["Commercial strip along the state route"],
    }),
    assessment("millbrook", null, null, { violent: null, property: null }, {
      summary: "Not enough published crime statistics were found for this village to score it. It has not been filtered out; check local reports before relying on it.",
      concerns: [],
      positives: [],
      confidence: "low",
      year: null,
    }),
  ].map((a) => [a.areaKey, a]),
);

export const fixtureSafetyResponse = (key: string): SafetyResponse => ({ assessment: FIXTURE_SAFETY[key], cached: false });

// ---- geo --------------------------------------------------------------------

function feature(spec: ListingSpec, kind: RoadClass | "rail", ft: number, name: string | null, ref: string | null, bearing: number): NearbyFeature {
  return {
    kind,
    name,
    ref,
    distanceFt: ft,
    nearestPoint: offsetPoint(spec.lat, spec.lng, ft, bearing),
    osmId: `way/${100_000 + spec.n * 17 + Math.round(ft)}`,
    detail: kind === "rail" ? "main line" : ROAD_DETAIL[kind],
  };
}

export const FIXTURE_GEO_MISSING_ID = "sample:fx-10";

export const FIXTURE_GEO: Record<string, ListingGeo> = Object.fromEntries(
  SPECS.filter((s) => !s.geoMissing).map((spec) => {
    const roads: ListingGeo["roads"] = {};
    spec.roads.forEach((r, i) => {
      roads[r.cls] = feature(spec, r.cls, r.ft, r.name, r.ref, 40 + i * 70);
    });
    const geo: ListingGeo = {
      listingId: `sample:fx-${spec.n}`,
      location: { lat: spec.lat, lng: spec.lng },
      roads,
      rail: spec.railFt === null ? null : feature(spec, "rail", spec.railFt, "Lakeshore rail line", null, 200),
      searchRadiusFt: 3_300,
      source: "sample",
      dataDate: "2026-06-30",
      checkedAt: NOW,
      sig: SIG,
    };
    return [geo.listingId, geo];
  }),
);

export const FIXTURE_GEO_RESPONSE: GeoResponse = { results: FIXTURE_GEO, warnings: [] };

export const FIXTURE_ANALYSES_RESPONSE_EMPTY: AnalysesResponse = { analyses: {} };
