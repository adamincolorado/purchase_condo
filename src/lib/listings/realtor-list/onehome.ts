/**
 * Reads one shared list from the OneHome client portal's data service, the
 * same service the portal page itself asks.
 *
 * Reading a list takes these requests, in the portal's own order:
 *   1. sign in with the token from the realtor's link      (REST)
 *   2. look up the saved search the link opens: its name and members (GraphQL)
 *   3. page through its listings                            (GraphQL)
 *   4. the photo index of the ones still for sale           (GraphQL, one request per 25)
 *
 * Photos are the awkward part. The list carries one small photo per property,
 * and every photo link the portal gives is signed and stops working after
 * about half an hour. So a list read keeps only each photo's key (step 4), and
 * links are fetched again whenever photos are actually shown or analyzed:
 * `readPortalPhotoSets` (several properties, small renditions) and
 * `readPortalPhotos` (one property, full size), each after a sign-in of its own.
 *
 * Rules this reader keeps:
 *   - It only reads. Every request about listings carries `suppressEvent: true`,
 *     so nothing is recorded as "viewed" for the realtor to see, and none of
 *     the portal's write operations are used.
 *   - It asks only for a listing's public facts. Agent-only remarks, showing
 *     instructions, owner and agent contact details are never requested.
 *   - The link's token and the session it buys stay in memory for the length
 *     of one read. They are never logged, stored or put in an error message;
 *     the sign-in answer (which names the client) is never logged at all.
 *   - It identifies itself as this app (HTTP_USER_AGENT) and sends no
 *     browser disguise. If the portal's protection turns the request away,
 *     that is reported as such.
 *   - A read is bounded in time as a whole, not only per request. A portal
 *     that answers slowly fails the read ("did not answer"), and the caller
 *     carries on with the copy it has.
 *
 * Server-only.
 */
import { getConfig } from "../../config";
import { fetchWithTimeout } from "../../util/async";
import { asArray, asNumber, asString, at, describeKeys, isRecord } from "../json";
import type { PortalLink } from "./link";

const SERVICE = "https://services.onehome.com";
const SIGN_IN_URL = `${SERVICE}/api/authentication/checkToken`;
const GRAPHQL_URL = `${SERVICE}/graphql`;

/** No single request may take longer than this. */
const REQUEST_TIMEOUT_MS = 12_000;
/** A request is not started with less time than this left: it could not finish. */
const MIN_REQUEST_MS = 1_000;
/**
 * How long one whole read may take, from the sign-in to the last request. A
 * search waits for the list and a browser waits for a photo, so a portal that
 * answers slowly must cost a bounded wait, not one timeout per request. (A
 * list normally reads in a few seconds.)
 */
const LIST_READ_BUDGET_MS = 30_000;
/** Shorter than the time an analysis waits for a listing's details. */
const PHOTO_READ_BUDGET_MS = 16_000;
/** The portal's own page size. */
const PAGE_SIZE = 25;
/** A shared list is a few dozen properties; this only bounds a runaway. */
const MAX_PAGES = 16;
/** Properties per photo-index request, and how many such requests one read may make. */
const PHOTO_SET_SIZE = 25;
const MAX_PHOTO_SET_REQUESTS = 8;

export type RealtorListFailure =
  /** The portal turned the request away (its bot protection, or a refusal without a reason). */
  | "refused"
  /** The portal does not accept the link (expired, withdrawn or mistyped). */
  | "link"
  /** No answer, or a server error. Worth trying again later. */
  | "unreachable"
  /** An answer this reader does not understand: the portal has probably changed. */
  | "unexpected";

/** `message` is written for the app's owner and never contains the link or its token. */
export class RealtorListError extends Error {
  constructor(
    readonly failure: RealtorListFailure,
    message: string,
  ) {
    super(message);
    this.name = "RealtorListError";
  }
}

const MESSAGES: Record<RealtorListFailure, string> = {
  refused:
    "The realtor's portal (OneHome) turned this app's request away, so the list could not be read. The portal may not allow automated readers.",
  link:
    "The realtor's portal (OneHome) did not accept the link in REALTOR_LIST_URLS. It may have expired: ask your realtor to share the list again and put the new link in REALTOR_LIST_URLS.",
  unreachable: "The realtor's portal (OneHome) did not answer, so the list could not be read just now.",
  unexpected:
    "The realtor's portal (OneHome) answered in a form this app does not understand, so the list could not be read. The portal may have changed.",
};

function fail(failure: RealtorListFailure): RealtorListError {
  return new RealtorListError(failure, MESSAGES[failure]);
}

/** What the portal returned for one list, untouched apart from paging. */
export interface PortalList {
  /** The realtor's name for the list. */
  name: string | null;
  /** One raw record per property, in the portal's order, without repeats. */
  listings: unknown[];
  /** How many properties the portal says the list holds. */
  total: number;
  /** The portal ids of the records whose whole photo index was read (see ReadListOptions.wantPhotos). */
  photoIndexed: string[];
}

// The portal's own operation names; each selection is limited to what this app shows or matches on.
const SAVED_SEARCH_QUERY = `query GetSavedSearchBySearchId($searchId: String!) {
  savedSearch(id: $searchId) {
    id
    name
    setType
    listingIds
    polygon { latitude longitude }
  }
}`;

const LISTINGS_QUERY = `query GetSavedListings($groupId: String!, $polygon: [PolygonInput], $listingIds: [String!]!, $sort: SortCriteria, $pageInput: PageInput, $savedSearchId: String!, $includeDislikes: Boolean!, $suppressEvent: Boolean!) {
  listingsBySavedSearchId(groupId: $groupId, polygon: $polygon, osks: $listingIds, sort: $sort, pageInput: $pageInput, savedSearchId: $savedSearchId, includeDislikes: $includeDislikes, suppressEvent: $suppressEvent) {
    pageInfo { totalElements totalPages pageNumber pageSize }
    listings {
      id
      property {
        ListingId StandardStatus MlsStatus
        StreetNumber StreetDirPrefix StreetName StreetSuffix StreetDirSuffix UnitNumber
        City PostalCity StateOrProvince PostalCode CountyOrParish SubdivisionName BuildingName
        Latitude Longitude
        ListPrice PreviousListPrice OriginalListPrice ClosePrice CloseDate
        PropertyType PropertySubType StructureType CommonInterest
        BedroomsTotal BathroomsTotalInteger BathroomsFull BathroomsHalf
        LivingArea AboveGradeFinishedArea BuildingAreaTotal LotSizeSquareFeet LotSizeAcres
        YearBuilt Stories StoriesTotal Levels EntryLevel GarageSpaces
        AssociationFee AssociationFeeFrequency AssociationFee2 AssociationFee2Frequency
        AssociationFeeIncludes AssociationAmenities
        TaxAnnualAmount TaxYear
        ListingContractDate DaysOnMarket
        PublicRemarks
        Heating Cooling ParkingFeatures Basement InteriorFeatures Appliances LaundryFeatures Flooring
        PatioAndPorchFeatures CommunityFeatures PoolFeatures ExteriorFeatures ConstructionMaterials Roof
        Sewer WaterSource PetsAllowed FireplacesTotal PropertyCondition
        SeniorCommunityYN NewConstructionYN SpecialListingConditions FloodZoneYN FloodZoneDesignation
        ListOfficeName
      }
      media { ImageOf MediaKey MediaType Order Image { Medium { mediaUrl } } }
    }
  }
}`;

/** Every photo of several properties: key, order and subject, with the small rendition only (all this request returns). */
const PHOTO_SETS_QUERY = `query ShortListingsByIds($listingIds: [String!]!, $groupId: String!, $suppressEvent: Boolean = true, $savedSearchId: String) {
  listingDetails(listingIds: $listingIds, groupId: $groupId, suppressEvent: $suppressEvent, savedSearchId: $savedSearchId) {
    id
    media { ImageOf MediaKey MediaType Order Image { Medium { mediaUrl } } }
  }
}`;

/** One property's photos the way the portal's own gallery asks for them: this is the request that returns full-size links. */
const PHOTOS_QUERY = `query MediaListingById($listingId: String!, $groupId: String!) {
  listingDetail(listingId: $listingId, groupId: $groupId, suppressEvent: true) {
    id
    media { ImageOf MediaKey MediaType Order Image { Medium { mediaUrl } Large { mediaUrl } } }
  }
}`;

/** Agent-picked lists show the properties the client has turned down too; searches do not. */
const SET_TYPE_PICKED = "AGENT_SAVED_LISTINGS";

interface Reply {
  status: number;
  text: string;
}

type Step = "sign-in" | "search" | "listings" | "photos";

/** `deadlineAt` (epoch ms) is when the read this request belongs to must be over. */
async function post(step: Step, url: string, body: unknown, bearer: string | null, deadlineAt: number): Promise<Reply> {
  const timeoutMs = Math.min(REQUEST_TIMEOUT_MS, deadlineAt - Date.now());
  if (timeoutMs < MIN_REQUEST_MS) {
    console.warn(`[listings:onehome] ${step}: the portal answered too slowly; the read was given up`);
    throw fail("unreachable");
  }
  const headers: Record<string, string> = {
    accept: "application/json",
    "content-type": "application/json",
    "user-agent": getConfig().userAgent,
  };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  try {
    const response = await fetchWithTimeout(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      timeoutMs,
      // A redirect could carry the request (and its credentials) to another host.
      redirect: "error",
    });
    // The answer's text arrives under the same time limit. Running out of time here is the portal
    // not answering, exactly like a request that got no answer at all.
    return { status: response.status, text: await response.text() };
  } catch (error) {
    // The error text of a failed fetch can quote the request; only its kind is logged.
    const kind = error instanceof Error ? error.name : "error";
    console.warn(`[listings:onehome] ${step}: request failed (${kind})`);
    throw fail("unreachable");
  }
}

function looksLikeHtml(text: string): boolean {
  return /^\s*</.test(text);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Throws for every reply that is not a JSON answer to the question asked. */
function readReply(step: Step, reply: Reply): unknown {
  const { status, text } = reply;
  const html = looksLikeHtml(text);
  if (status === 401 || status === 403) {
    console.warn(`[listings:onehome] ${step}: HTTP ${status}${html ? " (a web page, not data)" : ""}`);
    // A plain refusal of the sign-in is about the link; a web page in reply is the portal's protection.
    throw fail(html ? "refused" : step === "sign-in" ? "link" : "refused");
  }
  if (status === 429) {
    console.warn(`[listings:onehome] ${step}: HTTP 429`);
    throw fail("refused");
  }
  if (status >= 500) {
    console.warn(`[listings:onehome] ${step}: HTTP ${status}`);
    throw fail("unreachable");
  }
  if (html) {
    console.warn(`[listings:onehome] ${step}: HTTP ${status} with a web page instead of data`);
    throw fail("refused");
  }
  const body = parseJson(text);
  if (status < 200 || status >= 300 || body === undefined) {
    console.warn(`[listings:onehome] ${step}: HTTP ${status}, ${body === undefined ? "not JSON" : `keys [${describeKeys(body)}]`}`);
    throw fail(step === "sign-in" && status === 400 ? "link" : "unexpected");
  }
  return body;
}

/** Remove anything secret from text that came back from the portal before it is logged. */
function scrub(text: string, secrets: readonly string[]): string {
  // Everything is hidden before the text is cut to length: a secret cut in half would no longer be recognised.
  let out = text.replace(/\s+/g, " ").slice(0, 20_000);
  for (const secret of secrets) {
    if (secret.length >= 8) out = out.split(secret).join("[hidden]");
  }
  // The portal knows the client by e-mail address and can quote it back.
  out = out.replace(/[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+/g, "[hidden]");
  // Long unbroken runs are tokens or keys of some kind, whoever issued them.
  return out.replace(/[A-Za-z0-9+/=_-]{40,}/g, "[hidden]").slice(0, 300);
}

interface Session {
  /** What the portal gave in exchange for the link's token. Lives for one read. */
  bearer: string;
  groupId: string;
  /** The list the portal itself ties to the link, when it names one. */
  savedSearchId: string | null;
  /** Everything that must never reach a log line. */
  secrets: string[];
  /** When the read this session was opened for must be over (epoch ms). */
  deadlineAt: number;
}

async function graphql(
  step: Exclude<Step, "sign-in">,
  operationName: string,
  query: string,
  variables: Record<string, unknown>,
  session: Session,
): Promise<unknown> {
  const { secrets } = session;
  const reply = await post(step, `${GRAPHQL_URL}?${operationName}`, { operationName, variables, query }, session.bearer, session.deadlineAt);
  const body = readReply(step, reply);
  const errors = asArray(at(body, "errors"));
  const data = at(body, "data");
  if (errors.length > 0 && !isRecord(data)) {
    const first = asString(at(errors[0], "message")) ?? "no message";
    console.warn(`[listings:onehome] ${step}: the portal reported an error: ${scrub(first, secrets)}`);
    throw fail(/unauthori[sz]ed|forbidden|not authenticated|access denied/i.test(first) ? "link" : "unexpected");
  }
  if (!isRecord(data)) {
    console.warn(`[listings:onehome] ${step}: no data; keys [${describeKeys(body)}]`);
    throw fail("unexpected");
  }
  if (errors.length > 0) {
    const first = asString(at(errors[0], "message")) ?? "no message";
    console.warn(`[listings:onehome] ${step}: partial answer, the portal also reported: ${scrub(first, secrets)}`);
  }
  return data;
}

/**
 * Sign in with the link's token, for a read that may take `budgetMs` in all.
 * The answer names the client, so nothing of it is ever logged.
 */
async function signIn(link: PortalLink, budgetMs: number): Promise<Session> {
  const deadlineAt = Date.now() + budgetMs;
  const answer = readReply("sign-in", await post("sign-in", SIGN_IN_URL, { emailToken: link.token }, null, deadlineAt));
  const bearer = asString(at(answer, "sessionToken"));
  const groupId = asString(at(answer, "groupID"));
  if (!bearer || !groupId) {
    console.warn("[listings:onehome] sign-in: the answer carries no session");
    throw fail("link");
  }
  return { bearer, groupId, savedSearchId: asString(at(answer, "savedSearchID")), secrets: [link.token, bearer], deadlineAt };
}

function chunked<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * The photo records of each property asked for, by the portal's property id.
 * Properties the portal leaves out are absent. With `keepPartial`, a request
 * that fails after others succeeded ends the reading and what was read is
 * returned; otherwise any failure is thrown.
 */
async function photoSets(
  session: Session,
  savedSearchId: string | null,
  propertyIds: readonly string[],
  keepPartial: boolean,
): Promise<Map<string, unknown[]>> {
  const sets = new Map<string, unknown[]>();
  const unique = [...new Set(propertyIds)];
  for (const listingIds of chunked(unique, PHOTO_SET_SIZE).slice(0, MAX_PHOTO_SET_REQUESTS)) {
    const variables: Record<string, unknown> = { listingIds, groupId: session.groupId, suppressEvent: true };
    if (savedSearchId) variables.savedSearchId = savedSearchId;
    let data: unknown;
    try {
      data = await graphql("photos", "ShortListingsByIds", PHOTO_SETS_QUERY, variables, session);
    } catch (error) {
      if (!keepPartial || sets.size === 0 || !(error instanceof RealtorListError)) throw error;
      console.warn(`[listings:onehome] photos: the photo index was read for ${sets.size} of ${unique.length} properties only`);
      break;
    }
    for (const detail of asArray(at(data, "listingDetails"))) {
      const id = asString(at(detail, "id"));
      const media = at(detail, "media");
      // Only what was asked for: an answer about some other property is not filed under its id.
      if (id !== null && listingIds.includes(id) && Array.isArray(media)) sets.set(id, media);
    }
  }
  return sets;
}

export interface ReadListOptions {
  /**
   * Which records get their whole photo index. The list itself carries one
   * photo per property; the rest costs one more request per 25 properties,
   * made only for the records this picks (the ones still for sale).
   */
  wantPhotos?: (row: unknown) => boolean;
}

/**
 * Read the list a portal link opens. Throws RealtorListError, whose message
 * can be shown to the app's owner.
 */
export async function readPortalList(link: PortalLink, options: ReadListOptions = {}): Promise<PortalList> {
  // 1. Sign in. Everything that follows shares one time limit; running out of it fails the read as
  //    a whole (half a list would count sold properties wrongly), and the caller keeps its last copy.
  const session = await signIn(link, LIST_READ_BUDGET_MS);
  const { groupId } = session;
  const searchId = link.searchId ?? session.savedSearchId;
  if (!searchId) {
    console.warn("[listings:onehome] sign-in: neither the link nor the portal names a list");
    throw fail("link");
  }

  // 2. The list itself: its name and, for a hand-picked list, its members.
  const searchData = await graphql("search", "GetSavedSearchBySearchId", SAVED_SEARCH_QUERY, { searchId }, session);
  const saved = at(searchData, "savedSearch");
  if (!isRecord(saved)) {
    console.warn("[listings:onehome] search: the portal knows no list under the id the link names");
    throw fail("link");
  }
  const savedId = asString(saved.id) ?? searchId;
  const listingIds = asArray(saved.listingIds)
    .map(asString)
    .filter((id): id is string => id !== null);
  const polygon = asArray(saved.polygon)
    .map((point) => ({ latitude: asNumber(at(point, "latitude")), longitude: asNumber(at(point, "longitude")) }))
    .filter((point): point is { latitude: number; longitude: number } => point.latitude !== null && point.longitude !== null);

  // 3. Its listings, a page at a time.
  const listings: unknown[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (let pageNum = 0; pageNum < MAX_PAGES; pageNum += 1) {
    const variables: Record<string, unknown> = {
      groupId,
      savedSearchId: savedId,
      // Reading must not count as the client looking at the list.
      suppressEvent: true,
      listingIds,
      sort: { name: "property.MajorChangeTimestamp", order: "DESC" },
      pageInput: { pageNum, size: PAGE_SIZE },
      includeDislikes: asString(saved.setType) === SET_TYPE_PICKED,
    };
    if (polygon.length > 0) variables.polygon = polygon;
    const data = await graphql("listings", "GetSavedListings", LISTINGS_QUERY, variables, session);
    const page = at(data, "listingsBySavedSearchId");
    if (!isRecord(page) || !Array.isArray(page.listings)) {
      console.warn(`[listings:onehome] listings: unexpected shape; keys [${describeKeys(page)}]`);
      throw fail("unexpected");
    }
    for (const row of page.listings) {
      const id = asString(at(row, "id"));
      // A list that changes between two pages can repeat a row.
      if (id !== null && seen.has(id)) continue;
      if (id !== null) seen.add(id);
      listings.push(row);
    }
    total = Math.max(total, asNumber(at(page, "pageInfo", "totalElements")) ?? 0);
    const totalPages = asNumber(at(page, "pageInfo", "totalPages"));
    const lastPage = totalPages !== null ? pageNum + 1 >= totalPages : page.listings.length < PAGE_SIZE;
    if (lastPage || page.listings.length === 0) break;
  }

  // 4. The photo index of the records the caller will keep. A failure here costs
  //    photos, not the list: those records keep the one photo the list gave them.
  const { wantPhotos } = options;
  const photoIndexed: string[] = [];
  if (wantPhotos) {
    const wanted = listings
      .filter((row) => isRecord(row) && wantPhotos(row))
      .map((row) => asString(at(row, "id")))
      .filter((id): id is string => id !== null);
    if (wanted.length > 0) {
      try {
        const sets = await photoSets(session, savedId, wanted, true);
        photoIndexed.push(...sets.keys());
        listings.forEach((row, index) => {
          const media = sets.get(asString(at(row, "id")) ?? "");
          if (isRecord(row) && media && media.length > 0) listings[index] = { ...row, media };
        });
      } catch (error) {
        if (!(error instanceof RealtorListError)) throw error;
        console.warn("[listings:onehome] photos: the photo index could not be read; each property keeps its first photo only");
      }
    }
  }

  return {
    name: asString(saved.name)?.replace(/\s+/g, " ").slice(0, 80) ?? null,
    listings,
    total: Math.max(total, listings.length),
    photoIndexed,
  };
}

/**
 * Fresh photo records for several properties of a list, in one request per
 * 25: each photo's key, order and subject, and a link to its small rendition.
 * The links work for about half an hour. Throws RealtorListError.
 */
export async function readPortalPhotoSets(link: PortalLink, propertyIds: readonly string[]): Promise<Map<string, unknown[]>> {
  if (propertyIds.length === 0) return new Map();
  const session = await signIn(link, PHOTO_READ_BUDGET_MS);
  // All or nothing: a set with holes would be remembered as if it were whole.
  return photoSets(session, link.searchId ?? session.savedSearchId, propertyIds, false);
}

/**
 * Fresh photo records for one property, full-size links included. The links
 * work for about half an hour. Throws RealtorListError.
 */
export async function readPortalPhotos(link: PortalLink, propertyId: string): Promise<unknown[]> {
  const session = await signIn(link, PHOTO_READ_BUDGET_MS);
  const variables = { listingId: propertyId, groupId: session.groupId };
  const data = await graphql("photos", "MediaListingById", PHOTOS_QUERY, variables, session);
  const detail = at(data, "listingDetail");
  // An answer about some other property is not this property's photos.
  if (!isRecord(detail) || asString(detail.id) !== propertyId) return [];
  return asArray(detail.media);
}
