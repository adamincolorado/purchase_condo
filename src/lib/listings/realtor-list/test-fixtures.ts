/**
 * Fixtures for the realtor-list tests. Everything here is INVENTED: fictional
 * streets in real Ohio cities, made-up MLS numbers, portal ids, tokens and a
 * made-up client e-mail. No real person's link or data is used anywhere.
 */
import { vi } from "vitest";
import { json } from "../realtor/test-fixtures";

export const TEST_TOKEN = `TESTTOKEN${"a".repeat(48)}`;
export const TEST_SEARCH_ID = "11111111-2222-3333-4444-555555555555";
export const TEST_SESSION = `SESSION${"b".repeat(48)}`;
export const TEST_EMAIL = "client@example.test";
export const TEST_GROUP_ID = "GROUP-TEST-1";
export const TEST_LINK = `https://portal.onehome.com/en-US/properties/list?token=${TEST_TOKEN}&SMS=0&searchId=${TEST_SEARCH_ID}`;
export const TEST_LIST_NAME = "Test shared list";

/** The instant "now" is for parse / index tests. */
export const NOW = new Date("2026-12-15T12:00:00.000Z");

export interface StubCall {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body: Record<string, any> | null; // eslint-disable-line @typescript-eslint/no-explicit-any
  redirect: RequestRedirect | undefined;
}

export type Responder = (call: StubCall) => Response | Promise<Response>;

/** Replace global fetch with a recorder that also notes `redirect` (which the shared helper does not). */
export function stubFetch(responder: Responder): { calls: StubCall[] } {
  const calls: StubCall[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const raw = typeof init?.body === "string" ? init.body : null;
    const call: StubCall = {
      url,
      method: init?.method ?? "GET",
      headers,
      body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null,
      redirect: init?.redirect,
    };
    calls.push(call);
    return responder(call);
  });
  vi.stubGlobal("fetch", fn);
  return { calls };
}

export function html(body = "<html><body>Access denied</body></html>", status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "text/html" } });
}

export function isSignIn(call: StubCall): boolean {
  return call.url.host === "services.onehome.com" && call.url.pathname === "/api/authentication/checkToken";
}
export function isSavedSearch(call: StubCall): boolean {
  return call.url.host === "services.onehome.com" && call.body?.operationName === "GetSavedSearchBySearchId";
}
export function isListings(call: StubCall): boolean {
  return call.url.host === "services.onehome.com" && call.body?.operationName === "GetSavedListings";
}
/** The photo index of several properties (`ShortListingsByIds`). */
export function isPhotoSets(call: StubCall): boolean {
  return call.url.host === "services.onehome.com" && call.body?.operationName === "ShortListingsByIds";
}
/** The photos of one property (`MediaListingById`). */
export function isPhotos(call: StubCall): boolean {
  return call.url.host === "services.onehome.com" && call.body?.operationName === "MediaListingById";
}

/** A portal record: `{ id, property, media }`. `property` overrides are merged over a complete for-sale condo. */
export function propertyOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ListingId: "T5000001",
    StandardStatus: "Active",
    MlsStatus: "Active",
    StreetNumber: "412",
    StreetName: "Larkspur Commons",
    StreetSuffix: "Dr",
    UnitNumber: "2B",
    City: "Painesville",
    PostalCity: "Painesville",
    StateOrProvince: "OH",
    PostalCode: "44077",
    CountyOrParish: "Lake",
    Latitude: 41.7105,
    Longitude: -81.2012,
    ListPrice: 189_900,
    PropertyType: "Residential",
    PropertySubType: "Condominium",
    BedroomsTotal: 2,
    BathroomsFull: 1,
    BathroomsHalf: 1,
    LivingArea: 1_100,
    YearBuilt: 1998,
    AssociationFee: 250,
    AssociationFeeFrequency: "Monthly",
    PublicRemarks: "Bright two-bedroom condo with a balcony.",
    ListOfficeName: "Test Realty Group",
    ...overrides,
  };
}

export function portalRow(id: string, property: Record<string, unknown> = {}, media: unknown[] = []): Record<string, unknown> {
  return { id, property: propertyOf(property), media };
}

/**
 * One media record with a Large link (`url`) and a Medium link (`url` with "large" replaced by "medium").
 * `extra` is merged over it, so it can carry `MediaKey`, `ImageOf`, `MediaType` or a different `Image`.
 */
export function photo(order: number | null, url: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...(order === null ? {} : { Order: order }),
    MediaType: "Image",
    ImageOf: null,
    Image: { Large: { mediaUrl: url, width: 1024, height: 768 }, Medium: { mediaUrl: url.replace("large", "medium"), width: 400, height: 300 } },
    ...extra,
  };
}

export interface MediaSpec {
  key?: string | null;
  imageOf?: string | null;
  medium?: string | null;
  large?: string | null;
  type?: string;
}

/** One media record built from exactly the parts given: a rendition left out (or null) is absent. */
export function media(order: number | null, spec: MediaSpec = {}): Record<string, unknown> {
  const image: Record<string, unknown> = {};
  if (spec.medium) image.Medium = { mediaUrl: spec.medium };
  if (spec.large) image.Large = { mediaUrl: spec.large };
  return {
    ...(order === null ? {} : { Order: order }),
    ...(spec.key === undefined || spec.key === null ? {} : { MediaKey: spec.key }),
    MediaType: spec.type ?? "Image",
    ImageOf: spec.imageOf ?? null,
    Image: image,
  };
}

/** A made-up signed link whose token (the `sig` parameter) says when it expires: `expiresAtMs` as epoch ms, or null for a token without a claim. */
export function signedLink(path: string, expiresAtMs: number | null): string {
  const payload = Buffer.from(JSON.stringify(expiresAtMs === null ? { sub: "test" } : { exp: Math.floor(expiresAtMs / 1000) })).toString("base64url");
  return `https://photos.example.test/${path}?sig=h.${payload}.s`;
}

/** Distinct, valid, nearby for-sale rows: `NOWTEST~<n>`. */
export function forSaleRows(count: number, firstNumber = 1): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, i) => {
    const n = firstNumber + i;
    return portalRow(`NOWTEST~${1000 + n}`, {
      ListingId: `T${5_000_000 + n}`,
      StreetNumber: String(100 + n),
      StreetName: "Wexmoor",
      StreetSuffix: "Ct",
      UnitNumber: null,
      ListPrice: 150_000 + n * 1_000,
    });
  });
}

export interface PortalOptions {
  name?: string | null;
  setType?: string | null;
  polygon?: { latitude: number; longitude: number }[] | null;
  listingIds?: string[];
  /** Rows per page, in order; pages beyond the end are empty. */
  pages?: unknown[][];
  /** `pageInfo.totalElements`; defaults to the rows across all pages. */
  total?: number;
  /** `pageInfo.totalPages`; defaults to the number of pages given. Pass null to omit it. */
  totalPages?: number | null;
  signIn?: Record<string, unknown>;
  /**
   * The media `ShortListingsByIds` answers with, by portal property id. Defaults to the `media` of the
   * rows in `pages`. Only ids the request asks for are answered, as the portal does.
   */
  photoSets?: Record<string, unknown[]>;
  /** The media `MediaListingById` answers with, by portal property id. Defaults to the `media` of the rows in `pages`. */
  photosById?: Record<string, unknown[]>;
  /** Make the photo index step fail: true answers HTTP 500, or give the response. */
  failPhotoSets?: boolean | Response;
  /** Make the single-property photo step fail: true answers HTTP 500, or give the response. */
  failPhotos?: boolean | Response;
  /** Answer for a call instead of the default; return undefined to fall through. */
  override?: (call: StubCall) => Response | undefined;
}

function failure(spec: boolean | Response | undefined): Response | undefined {
  if (spec === undefined || spec === false) return undefined;
  return spec === true ? json({ message: "down" }, 500) : spec;
}

/** A well-behaved fake of services.onehome.com. */
export function portalResponder(options: PortalOptions = {}): Responder {
  const pages = options.pages ?? [[portalRow("NOWTEST~1001")]];
  const mediaOfRows = (): Record<string, unknown[]> => {
    const out: Record<string, unknown[]> = {};
    for (const row of pages.flat() as { id?: string; media?: unknown[] }[]) if (row.id) out[row.id] = row.media ?? [];
    return out;
  };
  return (call) => {
    const custom = options.override?.(call);
    if (custom) return custom;
    if (isSignIn(call)) {
      return json({ sessionToken: TEST_SESSION, groupID: TEST_GROUP_ID, savedSearchID: TEST_SEARCH_ID, email: TEST_EMAIL, ...options.signIn });
    }
    if (isSavedSearch(call)) {
      return json({
        data: {
          savedSearch: {
            id: call.body?.variables?.searchId,
            name: options.name === undefined ? TEST_LIST_NAME : options.name,
            setType: options.setType === undefined ? "AGENT_SAVED_LISTINGS" : options.setType,
            listingIds: options.listingIds ?? ["NOWTEST~1001"],
            polygon: options.polygon ?? null,
          },
        },
      });
    }
    if (isListings(call)) {
      const pageNum = Number(call.body?.variables?.pageInput?.pageNum ?? 0);
      const rows = pages[pageNum] ?? [];
      return json({
        data: {
          listingsBySavedSearchId: {
            pageInfo: {
              totalElements: options.total ?? pages.reduce((sum, page) => sum + page.length, 0),
              ...(options.totalPages === null ? {} : { totalPages: options.totalPages ?? pages.length }),
              pageNumber: pageNum,
              pageSize: 25,
            },
            listings: rows,
          },
        },
      });
    }
    if (isPhotoSets(call)) {
      const failed = failure(options.failPhotoSets);
      if (failed) return failed;
      const sets = options.photoSets ?? mediaOfRows();
      const asked: string[] = call.body?.variables?.listingIds ?? [];
      return json({
        data: { listingDetails: asked.filter((id) => id in sets).map((id) => ({ id, media: sets[id] })) },
      });
    }
    if (isPhotos(call)) {
      const failed = failure(options.failPhotos);
      if (failed) return failed;
      const sets = options.photosById ?? mediaOfRows();
      const id: string = call.body?.variables?.listingId;
      return json({ data: { listingDetail: id in sets ? { id, media: sets[id] } : null } });
    }
    return new Response("not found", { status: 404 });
  };
}

/** Collects everything written to the console while a test runs. */
export function spyOnConsole() {
  const spies = (["warn", "error", "log", "info", "debug"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
  return {
    /** Every logged argument rendered as text. */
    text: () => spies.flatMap((spy) => spy.mock.calls.flat()).map((arg) => (arg instanceof Error ? `${arg.name}: ${arg.message}\n${arg.stack ?? ""}` : typeof arg === "string" ? arg : JSON.stringify(arg))).join("\n"),
    count: () => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0),
  };
}
