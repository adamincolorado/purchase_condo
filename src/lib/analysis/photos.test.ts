import sharp from "sharp";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAppEnv } from "../testing/factories";
import { isFetchablePhotoUrl, isPublicAddress, pickPhotoIndexes, pickSpread, preparePhotos, type HostResolver } from "./photos";

const PUBLIC_IP = "93.184.216.34";

async function image(width: number, height: number, format: "jpeg" | "png" | "webp" = "jpeg", color = { r: 190, g: 60, b: 40 }): Promise<Buffer> {
  const base = sharp({ create: { width, height, channels: 3, background: color } });
  return format === "jpeg" ? base.jpeg().toBuffer() : format === "png" ? base.png().toBuffer() : base.webp().toBuffer();
}

const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="red"/></svg>');

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

function stubFetch(handler: Handler) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  });
  vi.stubGlobal("fetch", fn);
  return { calls, urls: () => calls.map((c) => c.url) };
}

const ok = (body: Buffer | Uint8Array | null, headers: Record<string, string> = { "content-type": "image/jpeg" }) =>
  new Response(body === null ? null : new Uint8Array(body), { status: 200, headers });
const redirect = (location: string | null, status = 302) =>
  new Response(null, { status, headers: location === null ? {} : { location } });

const resolvesPublic: HostResolver = async () => [PUBLIC_IP];

async function prepare(
  urls: string[],
  options: { maxPhotos?: number; maxEdgePx?: number; resolveHost?: HostResolver; labels?: (string | null)[] } = {},
) {
  return preparePhotos(urls, { listingId: "test:1", resolveHost: resolvesPublic, ...options });
}

async function dims(data: string) {
  const meta = await sharp(Buffer.from(data, "base64")).metadata();
  return { width: meta.width, height: meta.height, format: meta.format };
}

let jpeg: Buffer;
let png: Buffer;
let webp: Buffer;
beforeAll(async () => {
  jpeg = await image(800, 600);
  png = await image(200, 150, "png");
  webp = await image(200, 150, "webp");
});
beforeEach(() => {
  clearAppEnv();
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------

describe("isFetchablePhotoUrl", () => {
  it.each([
    "https://photos.example.com/a.jpg",
    "https://ap.rdcpix.com/abc-m123s.jpg?x=1",
    "https://EXAMPLE.com/UPPER.jpg",
    "https://photos.example.com:443/a.jpg",
  ])("accepts %s", (url) => {
    expect(isFetchablePhotoUrl(url)).toBe(true);
  });

  it.each([
    ["plain http", "http://photos.example.com/a.jpg"],
    ["ftp", "ftp://photos.example.com/a.jpg"],
    ["data URL", "data:image/png;base64,AAAA"],
    ["file URL", "file:///etc/passwd"],
    ["relative demo path", "/demo/photos/exterior-a.svg"],
    ["not a URL", "not a url"],
    ["empty", ""],
    ["IPv4 literal", "https://93.184.216.34/a.jpg"],
    ["private IPv4 literal", "https://10.0.0.1/a.jpg"],
    ["metadata endpoint", "https://169.254.169.254/latest/meta-data/"],
    ["decimal IPv4 literal", "https://2130706433/a.jpg"],
    ["hex IPv4 literal", "https://0x7f.0.0.1/a.jpg"],
    ["short IPv4 literal", "https://127.1/a.jpg"],
    ["IPv6 literal", "https://[::1]/a.jpg"],
    ["IPv4-mapped IPv6 literal", "https://[::ffff:10.0.0.1]/a.jpg"],
    ["localhost", "https://localhost/a.jpg"],
    ["localhost with dot", "https://localhost./a.jpg"],
    ["single-label host", "https://intranet/a.jpg"],
    ["trailing dot", "https://example.com./a.jpg"],
    [".local", "https://printer.local/a.jpg"],
    [".internal", "https://metadata.google.internal/a.jpg"],
    [".localhost", "https://app.localhost/a.jpg"],
    [".lan", "https://nas.lan/a.jpg"],
    [".home", "https://router.home/a.jpg"],
    [".corp", "https://files.corp/a.jpg"],
    [".test", "https://x.test/a.jpg"],
    [".invalid", "https://x.invalid/a.jpg"],
    ["username", "https://user@photos.example.com/a.jpg"],
    ["username and password", "https://user:pass@photos.example.com/a.jpg"],
    ["custom port", "https://photos.example.com:8443/a.jpg"],
    ["port 80 on https", "https://photos.example.com:80/a.jpg"],
  ])("rejects %s", (_name, url) => {
    expect(isFetchablePhotoUrl(url)).toBe(false);
  });
});

describe("isPublicAddress", () => {
  it.each([
    "8.8.8.8",
    "93.184.216.34",
    "1.1.1.1",
    "172.15.255.255",
    "172.32.0.1",
    "2606:4700:4700::1111",
    "2001:4860:4860::8888",
    "2001:200::1",
    "2003::1",
    "2a00:1450:4001::200e",
    "::ffff:8.8.8.8",
  ])("%s is public", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "100.100.100.200",
    "127.0.0.1",
    "127.255.255.254",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.1",
    "192.0.2.1",
    "192.168.1.1",
    "198.18.0.1",
    "198.51.100.7",
    "203.0.113.9",
    "224.0.0.1",
    "239.255.255.255",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fe80::1",
    "febf::1",
    "fc00::1",
    "fd12:3456::1",
    "fd00:ec2::254",
    "ff02::1",
    "2001:db8::1",
    "64:ff9b::a00:1",
    "64:ff9b::808:808",
    "64:ff9b:1::a00:1",
    "100::1",
    "::10.0.0.1",
    "::a00:1",
    "2001::1",
    "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    "2001:10::1",
    "2001:1ff:ffff::1",
    "2002:a00:1::1",
    "2002:7f00:1::1",
    "3fff::1",
    "3fff:fff:ffff::1",
    "fdff:ffff::1",
    "fe80::a%eth0",
    "::ffff:10.0.0.1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:192.168.0.1",
    "::ffff:a00:1",
    "0:0:0:0:0:ffff:10.0.0.1",
  ])("%s is not public", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(["", "example.com", "not an ip", "999.1.1.1", "1.2.3"])("%j is not an address, so not public", (value) => {
    expect(isPublicAddress(value)).toBe(false);
  });
});

// ---------------------------------------------------------------------------

describe("pickSpread", () => {
  const range = (n: number) => Array.from({ length: n }, (_, i) => i);

  it("returns everything, in order, when there is no more than the limit", () => {
    expect(pickSpread(["a", "b", "c"], 3)).toEqual(["a", "b", "c"]);
    expect(pickSpread(["a", "b"], 10)).toEqual(["a", "b"]);
    expect(pickSpread([], 4)).toEqual([]);
  });

  it("returns a copy, not the list it was given", () => {
    const items = ["a", "b"];
    expect(pickSpread(items, 5)).not.toBe(items);
  });

  it("returns nothing for a limit of zero or less", () => {
    expect(pickSpread(["a", "b"], 0)).toEqual([]);
    expect(pickSpread(["a", "b"], -3)).toEqual([]);
  });

  it("a limit of one is the first item (the listing's lead photo)", () => {
    expect(pickSpread(range(9), 1)).toEqual([0]);
  });

  it("always includes the first and the last, evenly spaced between", () => {
    expect(pickSpread(range(5), 3)).toEqual([0, 2, 4]);
    expect(pickSpread(range(31), 4)).toEqual([0, 10, 20, 30]);
    expect(pickSpread(range(45), 2)).toEqual([0, 44]);
  });

  it.each([
    [13, 12],
    [31, 12],
    [45, 12],
    [100, 12],
    [7, 6],
    [1000, 25],
  ])("picks exactly the limit from %i items (limit %i): distinct, in order", (count, max) => {
    const picked = pickSpread(range(count), max);
    expect(picked).toHaveLength(max);
    expect(new Set(picked).size).toBe(max);
    expect([...picked].sort((a, b) => a - b)).toEqual(picked);
    expect(picked[0]).toBe(0);
    expect(picked.at(-1)).toBe(count - 1);
  });

  it("leaves no long run unvisited: neighbors are at most one step apart", () => {
    const picked = pickSpread(range(45), 12);
    const gaps = picked.slice(1).map((value, i) => value - picked[i]);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
  });
});

describe("pickPhotoIndexes", () => {
  const none = (n: number): null[] => Array.from({ length: n }, () => null);
  /** "3 living_room, 1 -, 2 kitchen" -> one label per photo ("-" is a photo without a label). */
  const labels = (spec: string): (string | null)[] =>
    spec.split(",").flatMap((part) => {
      const [count, label] = part.trim().split(" ");
      return Array.from({ length: Number(count) }, () => (label === "-" ? null : label));
    });

  it("returns every position when there is no more than the limit, and nothing for a limit of zero", () => {
    expect(pickPhotoIndexes(labels("1 yard, 2 kitchen"), 3)).toEqual([0, 1, 2]);
    expect(pickPhotoIndexes(labels("1 yard, 2 kitchen"), 10)).toEqual([0, 1, 2]);
    expect(pickPhotoIndexes([], 5)).toEqual([]);
    expect(pickPhotoIndexes(labels("4 kitchen"), 0)).toEqual([]);
    expect(pickPhotoIndexes(labels("4 kitchen"), -1)).toEqual([]);
  });

  it("without any label, spreads the picks evenly from the first photo to the last", () => {
    expect(pickPhotoIndexes(none(31), 4)).toEqual([0, 10, 20, 30]);
    expect(pickPhotoIndexes([undefined, undefined, undefined, undefined, undefined], 3)).toEqual([0, 2, 4]);
    expect(pickPhotoIndexes(["", "", "", "", ""], 3)).toEqual([0, 2, 4]);
  });

  it("keeps the lead photo and every kitchen and bathroom photo, and thins the rooms with the most photos", () => {
    // The shape of a real 31-photo condo listing.
    const listing = labels(
      "1 yard, 3 living_room, 1 -, 3 dining_room, 2 kitchen, 2 dining_room, 1 bathroom, 1 laundry_room, 3 living_room, 2 -, 2 bathroom, 1 -, 3 bedroom, 1 -, 2 bedroom, 1 house_view, 2 porch",
    );
    expect(listing).toHaveLength(31);
    const picked = pickPhotoIndexes(listing, 24);
    expect(picked).toEqual([0, 1, 3, 4, 5, 7, 8, 9, 11, 12, 13, 14, 16, 17, 19, 20, 21, 22, 24, 25, 27, 28, 29, 30]);
    const dropped = listing.map((label, index) => (picked.includes(index) ? null : (label ?? "-"))).filter((label) => label !== null);
    expect(dropped.sort()).toEqual(["-", "bedroom", "bedroom", "dining_room", "dining_room", "living_room", "living_room"]);
  });

  it("shows every kind of room at least once when there are places for all of them", () => {
    const listing = labels("6 house_view, 9 living_room, 1 kitchen, 1 bathroom, 8 bedroom, 1 basement, 1 -, 1 garage, 12 yard");
    const picked = pickPhotoIndexes(listing, 12);
    expect(picked).toHaveLength(12);
    const seen = new Set(picked.map((index) => listing[index] ?? "-"));
    expect([...seen].sort()).toEqual(["-", "basement", "bathroom", "bedroom", "garage", "house_view", "kitchen", "living_room", "yard"]);
  });

  it("limits each key room to a third of the places while other rooms still have photos", () => {
    const listing = labels("1 house_view, 20 kitchen, 20 bathroom, 20 bedroom");
    const picked = pickPhotoIndexes(listing, 12);
    const count = (label: string) => picked.filter((index) => listing[index] === label).length;
    expect(picked).toHaveLength(12);
    expect(picked[0]).toBe(0);
    expect(count("kitchen")).toBe(4);
    expect(count("bathroom")).toBe(4);
    expect(count("bedroom")).toBe(3);
  });

  it("gives key rooms the places the other rooms could not use", () => {
    const listing = labels("1 house_view, 20 kitchen, 2 bedroom");
    const picked = pickPhotoIndexes(listing, 12);
    expect(picked).toHaveLength(12);
    expect(picked.filter((index) => listing[index] === "kitchen")).toHaveLength(9);
    expect(picked.filter((index) => listing[index] === "bedroom")).toHaveLength(2);
  });

  it("a limit of one is the lead photo, whatever the labels", () => {
    expect(pickPhotoIndexes(labels("1 yard, 3 kitchen, 3 bathroom"), 1)).toEqual([0]);
    expect(pickPhotoIndexes(labels("3 kitchen, 3 bathroom"), 1)).toEqual([0]);
  });

  it("with very few places, kitchens and bathrooms take turns", () => {
    const listing = labels("1 yard, 3 living_room, 3 kitchen, 3 bathroom");
    const picked = pickPhotoIndexes(listing, 3);
    expect(picked.map((index) => listing[index])).toEqual(["yard", "kitchen", "bathroom"]);
  });

  it.each([
    [5, 4],
    [31, 24],
    [50, 24],
    [50, 12],
    [200, 40],
    [9, 2],
  ])("picks exactly the limit: %i photos, limit %i, distinct and in listing order", (count, max) => {
    const kinds = ["house_view", "living_room", null, "kitchen", "bathroom", "bedroom", null, "yard"];
    const listing = Array.from({ length: count }, (_, i) => kinds[(i * 7 + Math.floor(i / 3)) % kinds.length]);
    const picked = pickPhotoIndexes(listing, max);
    expect(picked).toHaveLength(max);
    expect(new Set(picked).size).toBe(max);
    expect([...picked].sort((a, b) => a - b)).toEqual(picked);
    expect(picked[0]).toBe(0);
    expect(picked.every((index) => Number.isInteger(index) && index >= 0 && index < count)).toBe(true);
  });
});

describe("preparePhotos: happy path and ordering", () => {
  it("returns nothing for no URLs and never fetches", async () => {
    const { calls } = stubFetch(() => ok(jpeg));
    expect(await prepare([])).toEqual({ photos: [], attempted: 0, failed: 0, available: 0 });
    expect(calls).toHaveLength(0);
  });

  it("downloads, re-encodes as base64 JPEG and reports the real size", async () => {
    stubFetch(() => ok(jpeg));
    const batch = await prepare(["https://photos.example.com/a.jpg"]);
    expect(batch).toMatchObject({ attempted: 1, failed: 0 });
    const [photo] = batch.photos;
    expect(photo.url).toBe("https://photos.example.com/a.jpg");
    expect(photo.mediaType).toBe("image/jpeg");
    expect(await dims(photo.data)).toEqual({ width: 800, height: 600, format: "jpeg" });
    expect(photo).toMatchObject({ width: 800, height: 600 });
  });

  it("converts PNG and WebP sources to JPEG", async () => {
    stubFetch((url) =>
      url.includes("png") ? ok(png, { "content-type": "image/png" }) : ok(webp, { "content-type": "image/webp" }),
    );
    const batch = await prepare(["https://photos.example.com/a.png", "https://photos.example.com/b.webp"]);
    expect(batch.photos).toHaveLength(2);
    for (const photo of batch.photos) expect((await dims(photo.data)).format).toBe("jpeg");
  });

  it("keeps listing order even when later photos finish first", async () => {
    const red = await image(300, 200, "jpeg", { r: 255, g: 0, b: 0 });
    const green = await image(300, 200, "jpeg", { r: 0, g: 255, b: 0 });
    const blue = await image(300, 200, "jpeg", { r: 0, g: 0, b: 255 });
    stubFetch(async (url) => {
      if (url.endsWith("/1.jpg")) await new Promise((resolve) => setTimeout(resolve, 60));
      return ok(url.endsWith("/1.jpg") ? red : url.endsWith("/2.jpg") ? green : blue);
    });
    const batch = await prepare(["https://p.example.com/1.jpg", "https://p.example.com/2.jpg", "https://p.example.com/3.jpg"]);
    expect(batch.photos.map((p) => p.url)).toEqual(["https://p.example.com/1.jpg", "https://p.example.com/2.jpg", "https://p.example.com/3.jpg"]);
    const channels = await Promise.all(batch.photos.map((p) => sharp(Buffer.from(p.data, "base64")).stats().then((s) => s.channels.map((c) => Math.round(c.mean)))));
    expect(channels[0][0]).toBeGreaterThan(200); // red first
    expect(channels[1][1]).toBeGreaterThan(200); // green second
    expect(channels[2][2]).toBeGreaterThan(200); // blue third
  });

  it("drops duplicate URLs, keeping the first occurrence", async () => {
    const { urls } = stubFetch(() => ok(jpeg));
    const batch = await prepare(["https://p.example.com/1.jpg", "https://p.example.com/2.jpg", "https://p.example.com/1.jpg"]);
    expect(batch.photos.map((p) => p.url)).toEqual(["https://p.example.com/1.jpg", "https://p.example.com/2.jpg"]);
    expect(batch.attempted).toBe(2);
    expect(urls().filter((u) => u.endsWith("/1.jpg"))).toHaveLength(1);
  });

  it("with more photos than maxPhotos, picks across the whole set, counting after de-duplication", async () => {
    const { urls } = stubFetch(() => ok(jpeg));
    const input = ["a", "a", "b", "c", "d", "e"].map((n) => `https://p.example.com/${n}.jpg`);
    const batch = await prepare(input, { maxPhotos: 3 });
    expect(batch.photos.map((p) => p.url.slice(-5))).toEqual(["a.jpg", "c.jpg", "e.jpg"]);
    expect(batch.attempted).toBe(3);
    expect(batch.available).toBe(5);
    expect(urls()).toHaveLength(3);
  });

  it("reports how many distinct photos there were to choose from", async () => {
    stubFetch(() => ok(jpeg));
    const few = await prepare(["a", "b", "a"].map((n) => `https://p.example.com/${n}.jpg`), { maxPhotos: 5 });
    expect(few).toMatchObject({ attempted: 2, failed: 0, available: 2 });
    const many = await prepare(Array.from({ length: 31 }, (_, i) => `https://p.example.com/${i}.jpg`), { maxPhotos: 4 });
    expect(many).toMatchObject({ attempted: 4, failed: 0, available: 31 });
    expect(many.photos.map((p) => p.url)).toEqual([0, 10, 20, 30].map((i) => `https://p.example.com/${i}.jpg`));
  });

  it("uses the photo labels to decide which photos to look at", async () => {
    const { urls } = stubFetch(() => ok(jpeg));
    const names = ["front", "living1", "living2", "living3", "kitchen", "bath", "bed1", "bed2"];
    const labels = ["house_view", "living_room", "living_room", "living_room", "kitchen", "bathroom", "bedroom", "bedroom"];
    const batch = await prepare(names.map((n) => `https://p.example.com/${n}.jpg`), { maxPhotos: 5, labels });
    const picked = batch.photos.map((p) => p.url.replace("https://p.example.com/", "").replace(".jpg", ""));
    expect(picked).toEqual(["front", "living1", "kitchen", "bath", "bed1"]);
    expect(batch).toMatchObject({ attempted: 5, failed: 0, available: 8 });
    expect(urls()).toHaveLength(5);
  });

  it("keeps each label with its photo when duplicate addresses are dropped", async () => {
    stubFetch(() => ok(jpeg));
    const names = ["front", "front", "living1", "living2", "living3", "kitchen"];
    const labels = ["house_view", "house_view", "living_room", "living_room", "living_room", "kitchen"];
    const batch = await prepare(names.map((n) => `https://p.example.com/${n}.jpg`), { maxPhotos: 3, labels });
    expect(batch.photos.map((p) => p.url.slice("https://p.example.com/".length))).toEqual(["front.jpg", "living1.jpg", "kitchen.jpg"]);
    expect(batch.available).toBe(5);
  });

  it("ignores labels that do not line up with the photo list", async () => {
    stubFetch(() => ok(jpeg));
    const input = ["a", "b", "c", "d", "e"].map((n) => `https://p.example.com/${n}.jpg`);
    const batch = await prepare(input, { maxPhotos: 3, labels: ["kitchen", "kitchen"] });
    expect(batch.photos.map((p) => p.url.slice(-5))).toEqual(["a.jpg", "c.jpg", "e.jpg"]);
  });

  it("uses MAX_PHOTOS_PER_LISTING when maxPhotos is not given", async () => {
    vi.stubEnv("MAX_PHOTOS_PER_LISTING", "2");
    stubFetch(() => ok(jpeg));
    const batch = await prepare(["a", "b", "c"].map((n) => `https://p.example.com/${n}.jpg`));
    expect(batch.photos).toHaveLength(2);
  });

  it("maxPhotos of 0 fetches nothing", async () => {
    const { calls } = stubFetch(() => ok(jpeg));
    expect(await prepare(["https://p.example.com/a.jpg"], { maxPhotos: 0 })).toEqual({ photos: [], attempted: 0, failed: 0, available: 1 });
    expect(calls).toHaveLength(0);
  });

  it("sends an image Accept header, the configured User-Agent and never follows redirects itself", async () => {
    vi.stubEnv("HTTP_USER_AGENT", "test-agent/1.0");
    const { calls } = stubFetch(() => ok(jpeg));
    await prepare(["https://p.example.com/a.jpg"]);
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Accept).toMatch(/image\//);
    expect(headers["User-Agent"]).toBe("test-agent/1.0");
    expect(calls[0].init.redirect).toBe("manual");
  });
});

describe("preparePhotos: failures are per photo", () => {
  it("skips a photo that fails and still returns the others, in order", async () => {
    stubFetch((url) => (url.endsWith("/2.jpg") ? new Response("nope", { status: 404 }) : ok(jpeg)));
    const batch = await prepare(["https://p.example.com/1.jpg", "https://p.example.com/2.jpg", "https://p.example.com/3.jpg"]);
    expect(batch.photos.map((p) => p.url.slice(-5))).toEqual(["1.jpg", "3.jpg"]);
    expect(batch).toMatchObject({ attempted: 3, failed: 1 });
  });

  it("survives a network error and a server error", async () => {
    stubFetch((url) => {
      if (url.endsWith("/1.jpg")) throw new TypeError("fetch failed");
      if (url.endsWith("/2.jpg")) return new Response("boom", { status: 500 });
      return ok(jpeg);
    });
    const batch = await prepare(["https://p.example.com/1.jpg", "https://p.example.com/2.jpg", "https://p.example.com/3.jpg"]);
    expect(batch.photos).toHaveLength(1);
    expect(batch.failed).toBe(2);
  });

  it("reports every photo failed without throwing", async () => {
    stubFetch(() => new Response("gone", { status: 410 }));
    const batch = await prepare(["https://p.example.com/1.jpg", "https://p.example.com/2.jpg"]);
    expect(batch).toEqual({ photos: [], attempted: 2, failed: 2, available: 2 });
  });

  it("does not fetch relative demo paths", async () => {
    const { calls } = stubFetch(() => ok(jpeg));
    const batch = await prepare(["/demo/photos/exterior-a.svg"]);
    expect(calls).toHaveLength(0);
    expect(batch).toEqual({ photos: [], attempted: 1, failed: 1, available: 1 });
  });
});

describe("preparePhotos: renditions", () => {
  const thumb = "https://ap.rdcpix.com/abc123l-m456s.jpg";

  it("tries the larger rendition first and reports the URL that worked", async () => {
    const { urls } = stubFetch(() => ok(jpeg));
    const batch = await prepare([thumb]);
    expect(urls()[0]).toBe("https://ap.rdcpix.com/abc123l-m456od.jpg");
    expect(urls()).toHaveLength(1);
    expect(batch.photos[0].url).toBe("https://ap.rdcpix.com/abc123l-m456od.jpg");
  });

  it("falls back through the candidates and ends with the URL exactly as the source gave it", async () => {
    const { urls } = stubFetch((url) => (url === thumb ? ok(jpeg) : new Response("no", { status: 404 })));
    const batch = await prepare([thumb]);
    expect(urls()).toHaveLength(3);
    expect(urls()[0]).toContain("od.jpg");
    expect(urls()[1]).toContain("od-w480_h360_x2.webp");
    expect(urls()[2]).toBe(thumb);
    expect(batch.photos[0].url).toBe(thumb);
    expect(batch.failed).toBe(0);
  });

  it("falls back when the larger rendition is not a usable image", async () => {
    const { urls } = stubFetch((url) => (url.endsWith("od.jpg") ? ok(Buffer.from("<html>nope</html>"), { "content-type": "text/html" }) : ok(jpeg)));
    const batch = await prepare([thumb]);
    expect(urls()).toHaveLength(2);
    expect(batch.photos).toHaveLength(1);
  });

  it("does not guess renditions for other hosts", async () => {
    const { urls } = stubFetch(() => ok(jpeg));
    await prepare(["https://photos.example.com/abc-m456s.jpg"]);
    expect(urls()).toEqual(["https://photos.example.com/abc-m456s.jpg"]);
  });
});

describe("preparePhotos: resizing", () => {
  it("downscales so the long edge fits maxEdgePx, keeping the aspect ratio", async () => {
    stubFetch(async () => ok(await image(3000, 2000)));
    const batch = await prepare(["https://p.example.com/big.jpg"], { maxEdgePx: 1000 });
    const [photo] = batch.photos;
    expect(photo.width).toBe(1000);
    expect(photo.height).toBe(667);
    expect(await dims(photo.data)).toMatchObject({ width: 1000, height: 667 });
  });

  it("downscales portrait photos by the height", async () => {
    stubFetch(async () => ok(await image(1500, 3000)));
    const [photo] = (await prepare(["https://p.example.com/tall.jpg"], { maxEdgePx: 1200 })).photos;
    expect(photo.height).toBe(1200);
    expect(photo.width).toBe(600);
  });

  it("never enlarges a small photo", async () => {
    stubFetch(async () => ok(await image(400, 300)));
    const [photo] = (await prepare(["https://p.example.com/small.jpg"], { maxEdgePx: 1280 })).photos;
    expect(photo).toMatchObject({ width: 400, height: 300 });
    expect(await dims(photo.data)).toMatchObject({ width: 400, height: 300 });
  });

  it("uses PHOTO_MAX_EDGE_PX from the environment by default", async () => {
    vi.stubEnv("PHOTO_MAX_EDGE_PX", "600");
    stubFetch(async () => ok(await image(2400, 1200)));
    const [photo] = (await prepare(["https://p.example.com/big.jpg"])).photos;
    expect(Math.max(photo.width, photo.height)).toBe(600);
  });

  it("honors EXIF orientation before measuring", async () => {
    const rotated = await sharp(await image(600, 300)).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    stubFetch(() => ok(rotated));
    const [photo] = (await prepare(["https://p.example.com/rot.jpg"])).photos;
    expect(photo).toMatchObject({ width: 300, height: 600 });
  });

  it("flattens transparency onto white", async () => {
    const transparent = await sharp({ create: { width: 200, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    stubFetch(() => ok(transparent, { "content-type": "image/png" }));
    const [photo] = (await prepare(["https://p.example.com/t.png"])).photos;
    const stats = await sharp(Buffer.from(photo.data, "base64")).stats();
    expect(stats.channels[0].mean).toBeGreaterThan(240);
  });
});

describe("preparePhotos: rejected content", () => {
  const one = (url = "https://p.example.com/x.jpg") => prepare([url]);

  it("rejects HTML and JSON content types", async () => {
    stubFetch(() => ok(jpeg, { "content-type": "text/html; charset=utf-8" }));
    expect((await one()).photos).toHaveLength(0);
    stubFetch(() => ok(jpeg, { "content-type": "application/json" }));
    expect((await one()).photos).toHaveLength(0);
  });

  it("accepts a generic octet-stream or a missing content type when the bytes are an image", async () => {
    stubFetch(() => ok(jpeg, { "content-type": "application/octet-stream" }));
    expect((await one()).photos).toHaveLength(1);
    stubFetch(() => ok(jpeg, {}));
    expect((await one()).photos).toHaveLength(1);
  });

  it("accepts an upper-case image content type (media types are case-insensitive)", async () => {
    stubFetch(() => ok(jpeg, { "content-type": "IMAGE/JPEG" }));
    expect((await one()).photos).toHaveLength(1);
  });

  it("rejects SVG whether it is labeled as svg or as a jpeg", async () => {
    stubFetch(() => ok(SVG, { "content-type": "image/svg+xml" }));
    expect((await one()).photos).toHaveLength(0);
    stubFetch(() => ok(SVG, { "content-type": "image/jpeg" }));
    expect((await one()).photos).toHaveLength(0);
    stubFetch(() => ok(SVG, {}));
    expect((await one()).photos).toHaveLength(0);
  });

  it("rejects bytes that are not an image at all", async () => {
    stubFetch(() => ok(Buffer.from("definitely not an image"), { "content-type": "image/jpeg" }));
    expect((await one()).photos).toHaveLength(0);
  });

  it("rejects an empty body", async () => {
    stubFetch(() => ok(Buffer.alloc(0)));
    expect((await one()).photos).toHaveLength(0);
    stubFetch(() => ok(null));
    expect((await one()).photos).toHaveLength(0);
  });

  it("rejects tiny tracking pixels but accepts a 64 px image", async () => {
    stubFetch(async () => ok(await image(1, 1)));
    expect((await one()).photos).toHaveLength(0);
    stubFetch(async () => ok(await image(63, 40)));
    expect((await one()).photos).toHaveLength(0);
    stubFetch(async () => ok(await image(64, 40)));
    expect((await one()).photos).toHaveLength(1);
  });

  it("rejects a declared content-length over 20 MB without reading the body", async () => {
    let pulled = 0;
    stubFetch(
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              pulled++;
              controller.enqueue(new Uint8Array(1024));
            },
          }),
          { status: 200, headers: { "content-type": "image/jpeg", "content-length": String(25 * 1024 * 1024) } },
        ),
    );
    expect((await one()).photos).toHaveLength(0);
    expect(pulled).toBeLessThanOrEqual(2);
  });

  it("stops reading an oversize body that declares no length, and rejects it", async () => {
    let pulled = 0;
    stubFetch(
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              pulled++;
              controller.enqueue(new Uint8Array(1024 * 1024));
              if (pulled > 200) controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "image/jpeg" } },
        ),
    );
    expect((await one()).photos).toHaveLength(0);
    // 20 MB cap, 1 MB chunks: it must give up shortly after 20 chunks, far below the 200 the stream offers.
    expect(pulled).toBeLessThan(40);
  });

  it("ignores a content-length that understates an oversize body", async () => {
    let pulled = 0;
    stubFetch(
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              pulled++;
              controller.enqueue(new Uint8Array(1024 * 1024));
              if (pulled > 200) controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "image/jpeg", "content-length": "1000" } },
        ),
    );
    expect((await one()).photos).toHaveLength(0);
    expect(pulled).toBeLessThan(40);
  });
});

describe("preparePhotos: network guards", () => {
  const forbiddenUrls: [string, string][] = [
    ["plain http", "http://p.example.com/a.jpg"],
    ["an IPv4 literal", "https://93.184.216.34/a.jpg"],
    ["the metadata address", "https://169.254.169.254/latest/meta-data/"],
    ["an IPv6 literal", "https://[::1]/a.jpg"],
    ["localhost", "https://localhost/a.jpg"],
    ["an internal-looking name", "https://db.internal/a.jpg"],
    ["credentials in the URL", "https://user:pw@p.example.com/a.jpg"],
    ["a custom port", "https://p.example.com:8443/a.jpg"],
  ];

  it.each(forbiddenUrls)("never fetches %s", async (_name, url) => {
    const { calls } = stubFetch(() => ok(jpeg));
    const resolveHost = vi.fn(resolvesPublic);
    const batch = await prepare([url], { resolveHost });
    expect(calls).toHaveLength(0);
    expect(resolveHost).not.toHaveBeenCalled();
    expect(batch).toMatchObject({ attempted: 1, failed: 1, photos: [] });
  });

  it.each([
    ["a private IPv4 address", ["10.0.0.5"]],
    ["loopback", ["127.0.0.1"]],
    ["link-local (cloud metadata)", ["169.254.169.254"]],
    ["IPv6 loopback", ["::1"]],
    ["an IPv6 unique-local address", ["fd00::1"]],
    ["an IPv4-mapped private IPv6 address", ["::ffff:10.0.0.5"]],
    ["an IPv4-mapped loopback in hex form", ["::ffff:7f00:1"]],
    ["a public and a private address together", [PUBLIC_IP, "192.168.0.10"]],
    ["a private address listed after several public ones", [PUBLIC_IP, "8.8.8.8", "10.0.0.1"]],
  ])("never fetches a name that resolves to %s", async (_name, addresses) => {
    const { calls } = stubFetch(() => ok(jpeg));
    const batch = await prepare(["https://p.example.com/a.jpg"], { resolveHost: async () => addresses });
    expect(calls).toHaveLength(0);
    expect(batch.photos).toHaveLength(0);
    expect(batch.failed).toBe(1);
  });

  it("never fetches a name that cannot be resolved, or that resolves to nothing", async () => {
    const { calls } = stubFetch(() => ok(jpeg));
    expect((await prepare(["https://p.example.com/a.jpg"], { resolveHost: async () => Promise.reject(new Error("ENOTFOUND")) })).failed).toBe(1);
    expect((await prepare(["https://p.example.com/a.jpg"], { resolveHost: async () => [] })).failed).toBe(1);
    expect(calls).toHaveLength(0);
  });

  it("checks the resolved address of each distinct host", async () => {
    stubFetch(() => ok(jpeg));
    const seen: string[] = [];
    await prepare(["https://one.example.com/a.jpg", "https://two.example.com/b.jpg"], {
      resolveHost: async (host) => {
        seen.push(host);
        return host === "two.example.com" ? ["10.0.0.9"] : [PUBLIC_IP];
      },
    });
    expect(seen.sort()).toEqual(["one.example.com", "two.example.com"]);
  });

  it("only blocks the offending photo in a mixed batch", async () => {
    stubFetch(() => ok(jpeg));
    const batch = await prepare(["https://good.example.com/a.jpg", "https://evil.example.com/b.jpg"], {
      resolveHost: async (host) => (host === "evil.example.com" ? ["127.0.0.1"] : [PUBLIC_IP]),
    });
    expect(batch.photos.map((p) => p.url)).toEqual(["https://good.example.com/a.jpg"]);
    expect(batch.failed).toBe(1);
  });
});

describe("preparePhotos: redirects", () => {
  const start = "https://p.example.com/a.jpg";

  it.each([
    ["an IPv4 literal", "http://169.254.169.254/latest/meta-data/"],
    ["an https IPv4 literal", "https://10.0.0.1/a.jpg"],
    ["plain http", "http://p.example.com/a.jpg"],
    ["an internal-looking name", "https://admin.internal/a.jpg"],
    ["localhost", "https://localhost/a.jpg"],
    ["a URL with credentials", "https://u:p@other.example.com/a.jpg"],
    ["a custom port", "https://other.example.com:9000/a.jpg"],
    ["a file URL", "file:///etc/passwd"],
    ["an IPv6 literal", "https://[::1]/a.jpg"],
  ])("never fetches a redirect to %s", async (_name, target) => {
    const { urls } = stubFetch((url) => (url === start ? redirect(target) : ok(jpeg)));
    const batch = await prepare([start]);
    expect(urls()).toEqual([start]);
    expect(batch).toMatchObject({ failed: 1, photos: [] });
  });

  it("never fetches a redirect to a host that resolves to a private address", async () => {
    const { urls } = stubFetch((url) => (url === start ? redirect("https://rebind.example.net/a.jpg") : ok(jpeg)));
    const batch = await prepare([start], { resolveHost: async (host) => (host === "rebind.example.net" ? ["10.1.1.1"] : [PUBLIC_IP]) });
    expect(urls()).toEqual([start]);
    expect(batch.photos).toHaveLength(0);
  });

  it("never fetches a redirect to a host that cannot be resolved", async () => {
    const { urls } = stubFetch((url) => (url === start ? redirect("https://gone.example.net/a.jpg") : ok(jpeg)));
    const batch = await prepare([start], {
      resolveHost: async (host) => {
        if (host === "gone.example.net") throw new Error("ENOTFOUND");
        return [PUBLIC_IP];
      },
    });
    expect(urls()).toEqual([start]);
    expect(batch.photos).toHaveLength(0);
  });

  it("stops at a forbidden hop in the middle of a chain", async () => {
    const { urls } = stubFetch((url) => {
      if (url === start) return redirect("https://hop.example.com/b.jpg");
      if (url === "https://hop.example.com/b.jpg") return redirect("http://169.254.169.254/");
      return ok(jpeg);
    });
    const batch = await prepare([start]);
    expect(urls()).toEqual([start, "https://hop.example.com/b.jpg"]);
    expect(batch.photos).toHaveLength(0);
  });

  it("follows redirects to public hosts, resolving relative locations and re-checking each host", async () => {
    const hosts: string[] = [];
    const { urls } = stubFetch((url) => {
      if (url === start) return redirect("/moved/b.jpg", 301);
      if (url === "https://p.example.com/moved/b.jpg") return redirect("https://cdn.example.org/c.jpg", 307);
      return ok(jpeg);
    });
    const batch = await prepare([start], {
      resolveHost: async (host) => {
        hosts.push(host);
        return [PUBLIC_IP];
      },
    });
    expect(urls()).toEqual([start, "https://p.example.com/moved/b.jpg", "https://cdn.example.org/c.jpg"]);
    expect(hosts).toEqual(["p.example.com", "p.example.com", "cdn.example.org"]);
    expect(batch.photos).toHaveLength(1);
  });

  it("gives up after too many redirects (no endless loop)", async () => {
    const { urls } = stubFetch(() => redirect(start));
    const batch = await prepare([start]);
    expect(batch.photos).toHaveLength(0);
    expect(urls().length).toBeLessThanOrEqual(5);
    expect(urls().length).toBeGreaterThan(1);
  });

  it("allows a short chain of three redirects", async () => {
    let hops = 0;
    stubFetch(() => (hops++ < 3 ? redirect(`https://p.example.com/h${hops}.jpg`) : ok(jpeg)));
    expect((await prepare([start])).photos).toHaveLength(1);
  });

  it("fails a redirect that has no Location header, and a malformed one", async () => {
    stubFetch(() => redirect(null));
    expect((await prepare([start])).photos).toHaveLength(0);
    stubFetch(() => redirect("http://[bad"));
    expect((await prepare([start])).photos).toHaveLength(0);
  });
});
