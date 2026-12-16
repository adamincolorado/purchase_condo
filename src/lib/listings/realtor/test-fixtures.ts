/**
 * Test fixtures shaped like "Realty in US" responses. `realtorRow` and
 * `soldRow` were assembled from the field paths documented in third-party
 * code and include the awkward variants the parser must survive.
 * `liveSearchRow` and `liveDetailHome` follow the shape of the responses the
 * live API gave in December 2026; every value in them is invented.
 */
import { vi } from "vitest";

/** ZIP 44077 centroid, the default search center. */
export const CENTER = { lat: 41.7079, lng: -81.199 };

/** A point `milesNorth` / `milesEast` of the center (flat-earth approximation, fine at this scale). */
export function offset(milesNorth: number, milesEast = 0): { lat: number; lon: number } {
  return {
    lat: CENTER.lat + milesNorth / 69.05,
    lon: CENTER.lng + milesEast / (69.17 * Math.cos((CENTER.lat * Math.PI) / 180)),
  };
}

export interface RowOptions {
  id: string | number;
  price?: unknown;
  type?: unknown;
  coordinate?: unknown;
  status?: string;
  flags?: Record<string, unknown>;
  sqft?: unknown;
  beds?: unknown;
  baths?: unknown;
  text?: unknown;
  photos?: unknown;
  photoCount?: unknown;
  hoa?: unknown;
  listDate?: unknown;
  extra?: Record<string, unknown>;
  description?: Record<string, unknown>;
}

/** One `data.home_search.results[]` row in the documented shape. */
export function realtorRow(o: RowOptions): Record<string, unknown> {
  return {
    property_id: o.id,
    listing_id: `L${o.id}`,
    status: o.status ?? "for_sale",
    list_price: o.price === undefined ? 199_900 : o.price,
    permalink: `123-Test-St_Painesville_OH_44077_M${o.id}`,
    href: null,
    list_date: o.listDate ?? "2026-11-15T13:20:00.000000Z",
    flags: o.flags ?? { is_pending: null, is_contingent: null, is_new_listing: false },
    hoa: o.hoa === undefined ? { fee: 250 } : o.hoa,
    description: {
      type: o.type === undefined ? "condos" : o.type,
      beds: o.beds === undefined ? 2 : o.beds,
      baths: o.baths === undefined ? 2 : o.baths,
      sqft: o.sqft === undefined ? 1100 : o.sqft,
      year_built: 1995,
      text: o.text === undefined ? "A complete description of the unit." : o.text,
      ...o.description,
    },
    location: {
      address: {
        line: `${o.id} Test St`,
        unit: "Unit 2",
        city: "Painesville",
        state_code: "OH",
        postal_code: "44077",
        coordinate: o.coordinate === undefined ? offset(1) : o.coordinate,
      },
      county: { name: "Lake" },
    },
    primary_photo: { href: `http://ap.rdcpix.com/abc${o.id}l-m100${o.id}s.jpg` },
    photos:
      o.photos === undefined
        ? [
            { href: `http://ap.rdcpix.com/abc${o.id}l-m100${o.id}s.jpg`, title: null, tags: [{ label: "kitchen" }] },
            { href: `http://ap.rdcpix.com/abc${o.id}l-m200${o.id}s.jpg`, title: null, tags: [] },
          ]
        : o.photos,
    photo_count: o.photoCount ?? 2,
    branding: [{ name: "Test Realty", type: "Office" }],
    tags: ["central_air", "garage_1_or_more"],
    ...o.extra,
  };
}

export interface LiveRowOptions {
  id?: string;
  price?: number;
  /** Street line as the live API sends it: the unit is part of the line. */
  line?: string;
  full?: number | null;
  half?: number | null;
  estimate?: number | null;
  lastSold?: { date: string; price: number } | null;
  priceCut?: number | null;
  photoCount?: number;
  flags?: Record<string, unknown>;
  description?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}

/**
 * A for-sale search row as the live API sends it. What it does not carry is
 * the point: no list date, year built, HOA fee, description text, feature
 * tags or photo list, and no county name. `description.baths` counts a half
 * bath as a whole one; the split is in `baths_full` / `baths_half`.
 */
export function liveSearchRow(o: LiveRowOptions = {}): Record<string, unknown> {
  const id = o.id ?? "7700112233";
  const full = o.full === undefined ? 1 : o.full;
  const half = o.half === undefined ? 1 : o.half;
  return {
    __typename: "SearchHome",
    property_id: id,
    listing_id: `29${id}`,
    plan_id: null,
    status: "for_sale",
    photo_count: o.photoCount ?? 31,
    branding: [{ __typename: "Branding", photo: null, name: "Example Realty Group", phone: null, link: null }],
    location: {
      __typename: "SearchHomeLocation",
      address: {
        __typename: "SearchHomeAddress",
        city: "Painesville",
        line: o.line ?? "12 Sample Ct Apt E15",
        street_name: "Sample",
        street_number: "12",
        street_suffix: "Ct",
        country: "USA",
        postal_code: "44077",
        state_code: "OH",
        state: "Ohio",
        coordinate: { __typename: "Coordinate", ...offset(1), accuracy: null },
      },
      county: { __typename: "HomeCounty", fips_code: "39085" },
    },
    open_houses: null,
    description: {
      __typename: "SearchHomeDescription",
      sub_type: "condo",
      type: "condos",
      beds: 2,
      baths: (full ?? 0) + (half ?? 0),
      lot_sqft: null,
      sqft: 1356,
      beds_max: null,
      beds_min: null,
      sqft_max: null,
      sqft_min: null,
      baths_full: full,
      baths_half: half,
      baths_min: null,
      baths_max: null,
      baths_full_calc: full,
      baths_partial_calc: half,
      ...o.description,
    },
    virtual_tours: null,
    matterport: false,
    flags: {
      __typename: "SearchHomeFlags",
      is_price_reduced: o.priceCut ? true : null,
      is_new_construction: null,
      is_foreclosure: null,
      is_plan: null,
      is_new_listing: null,
      is_coming_soon: null,
      is_contingent: null,
      is_pending: null,
      ...o.flags,
    },
    pet_policy: { __typename: "HomePetPolicy", cats: true, dogs: true },
    community: null,
    primary_photo: { __typename: "HomePhoto", href: `https://ap.rdcpix.com/feed${id}l-m1s.jpg` },
    href: `https://www.realtor.com/realestateandhomes-detail/12-Sample-Ct-Apt-E15_Painesville_OH_44077_M${id}`,
    list_price: o.price ?? 159_900,
    list_price_min: null,
    list_price_max: null,
    price_reduced_amount: o.priceCut === undefined ? 9_950 : o.priceCut,
    estimate: o.estimate === null ? null : { __typename: "LatestEstimate", estimate: o.estimate ?? 173_300 },
    last_sold_date: o.lastSold === null ? null : (o.lastSold?.date ?? "2017-02-22"),
    list_date: null,
    last_sold_price: o.lastSold === null ? null : (o.lastSold?.price ?? 112_000),
    ...o.extra,
  };
}

/** One photo as the detail response lists it: a small rendition plus what an image classifier thinks it shows. */
export function livePhoto(n: number, ...tags: [label: string, probability: number][]): Record<string, unknown> {
  return {
    __typename: "HomePhoto",
    href: `https://ap.rdcpix.com/feed00${n}l-m${n}s.jpg`,
    type: "realtordotcom_mls_listing_image",
    tags: tags.map(([label, probability]) => ({ __typename: "Tag", label, probability })),
  };
}

/**
 * The `data.home` record of a detail response as the live API sends it for a
 * condo that has been on the market for months: `list_date` is null (the date
 * is only in the history), the bathrooms are quoted as "1.5", three providers
 * estimate the value, and the data sheet arrives as categories of entries.
 */
export function liveDetailHome(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const quote = (name: string, estimate: number, low: number, high: number) => ({
    __typename: "LatestEstimate",
    source: { __typename: "EstimateSource", type: name.toLowerCase(), name },
    estimate,
    estimate_high: high,
    estimate_low: low,
    date: "2026-12-07",
  });
  const event = (date: string, event_name: string, price: number | null, source_name = "ExampleMLS") => ({
    __typename: "PropertyHistory",
    date,
    event_name,
    price,
    source_name,
  });
  return {
    __typename: "Home",
    property_id: "7700112233",
    listing_id: "297700112233",
    status: "for_sale",
    list_price: 159_900,
    list_date: null,
    days_on_market: null,
    create_date: "2026-06-26T14:19:33Z",
    last_sold_price: 112_000,
    last_sold_date: "2017-02-22",
    last_price_change_amount: -9_950,
    photo_count: 6,
    href: "https://www.realtor.com/realestateandhomes-detail/12-Sample-Ct-Apt-E15_Painesville_OH_44077_M7700112233",
    description: {
      __typename: "HomeDescription",
      baths_consolidated: "1.5",
      baths: 2,
      beds: 2,
      garage: 2,
      lot_sqft: null,
      sqft: 1356,
      stories: 2,
      type: "condos",
      sub_type: "condo",
      year_built: 1996,
      text: "Move right into this two-bedroom condo. Eat-in kitchen, first-floor laundry and a loft upstairs.",
    },
    hoa: { __typename: "HomeHOA", fee: 384, historic_fee: true },
    tax_history: [
      { __typename: "TaxHistory", tax: 2367, year: 2025, assessment: { building: 43_810, land: 14_110, total: 57_920 } },
      { __typename: "TaxHistory", tax: 2386, year: 2024, assessment: { building: 43_810, land: 14_110, total: 57_920 } },
    ],
    flags: {
      __typename: "HomeFlags",
      is_contingent: null,
      is_garage_present: true,
      is_new_construction: null,
      is_pending: null,
      is_short_sale: null,
      is_foreclosure: null,
      is_senior_community: null,
      is_price_reduced: true,
    },
    location: {
      __typename: "HomeLocation",
      address: { line: "12 Sample Ct Apt E15", city: "Painesville", state_code: "OH", postal_code: "44077" },
      county: { __typename: "HomeCounty", fips_code: "39085" },
      neighborhoods: [{ __typename: "Neighborhood", name: "Sample Creek Condominiums", city: "Painesville", level: "residential_neighborhood" }],
    },
    photos: [
      livePhoto(1, ["yard", 0.9998], ["house_view", 0.9993], ["garage", 0.998]),
      livePhoto(2, ["living_room", 1]),
      livePhoto(3, ["unknown", 0.982]),
      livePhoto(4, ["kitchen", 0.9999]),
      livePhoto(5, ["bathroom", 0.771]),
      livePhoto(6, ["porch", 0.55], ["unknown", 0.66]),
    ],
    property_history: [
      event("2026-12-13", "Price Changed", 159_900),
      event("2026-10-18", "Price Changed", 169_900),
      event("2026-06-26", "Listed", 204_900),
      event("2017-02-22", "Sold", 112_000),
      event("2017-01-05", "Relisted", 112_900),
      event("2017-01-04", "Listing removed", 112_900),
      event("2016-09-16", "Listed", 119_900),
    ],
    estimates: {
      __typename: "HomeEstimates",
      current_values: [quote("Alpha", 173_238, 161_111, 185_364), quote("Beta", 173_300, 160_400, 186_300), quote("Gamma", 173_000, 157_400, 188_600)],
      historical_values: [],
    },
    details: [
      { __typename: "HomeDetails", category: "Bathrooms", text: ["Total Bathrooms: 2", "Full Bathrooms: 1", "1/2 Bathrooms: 1"] },
      { __typename: "HomeDetails", category: "Heating and Cooling", text: ["Cooling Features: CentralAir", "Heating Features: ForcedAir, Gas"] },
      {
        __typename: "HomeDetails",
        category: "Homeowners Association",
        text: ["Association Fee: 384", "Association Fee Frequency: Monthly", "Association Fee Includes: Insurance, Sewer, SnowRemoval, Trash, Water"],
      },
    ],
    local: {
      __typename: "Local",
      noise: {
        __typename: "Noise",
        score: null,
        noise_categories: [
          { __typename: "NoiseCategory", type: "airport", text: null },
          { __typename: "NoiseCategory", type: "traffic", text: null },
          { __typename: "NoiseCategory", type: "local", text: null },
          { __typename: "NoiseCategory", type: "score", text: null },
        ],
      },
      flood: { __typename: "Flood", flood_factor_score: 1, fema_zone: ["X (unshaded)"] },
    },
    ...overrides,
  };
}

export function searchBody(rows: unknown[], total: number = rows.length): unknown {
  return { data: { home_search: { count: rows.length, total, results: rows } } };
}

/** Recently sold row: sold price / date live under `description` in one source, top level in another. */
export function soldRow(id: string, price: number, soldDate: string, coordinate: unknown = offset(2)): unknown {
  return {
    property_id: id,
    status: "sold",
    list_price: null,
    last_sold_price: price,
    last_sold_date: soldDate,
    description: { type: "condos", beds: 2, baths: 1, sqft: 1000, year_built: 1990 },
    location: {
      address: { line: `${id} Sold Ave`, unit: null, city: "Mentor", state_code: "OH", postal_code: "44060", coordinate },
    },
  };
}

export interface RecordedCall {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

type Responder = (call: RecordedCall) => Response | Promise<Response>;

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

/**
 * Replace global fetch with a recorder. Each call goes to `responder`, which
 * sees the parsed URL and JSON body.
 */
export function mockFetch(responder: Responder): { calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const raw = typeof init?.body === "string" ? init.body : null;
    const call: RecordedCall = {
      url,
      method: init?.method ?? "GET",
      headers,
      body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null,
    };
    calls.push(call);
    return responder(call);
  });
  vi.stubGlobal("fetch", fn);
  return { calls };
}

/** True for the sold-comps request. */
export function isSoldCall(call: RecordedCall): boolean {
  const status = call.body?.status;
  return Array.isArray(status) && status.includes("sold");
}
