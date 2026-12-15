/**
 * Test fixtures shaped like "Realty in US" responses, assembled from the
 * field paths documented in third-party code (not captured from the live
 * API). Includes the awkward variants the parser must survive.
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
