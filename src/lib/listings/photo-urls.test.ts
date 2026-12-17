import { describe, expect, it } from "vitest";
import { photoUrlCandidates } from "./photo-urls";

const THUMB = "https://ap.rdcpix.com/34d7ede0760b5c22f2fdc6982729a5b4l-m2441438747s.jpg";
const BASE = "https://ap.rdcpix.com/34d7ede0760b5c22f2fdc6982729a5b4l-m2441438747";

describe("photoUrlCandidates", () => {
  it("offers larger rdcpix renditions first and ends with the original", () => {
    expect(photoUrlCandidates(THUMB, "large")).toEqual([
      `${BASE}od.jpg`,
      `${BASE}od-w480_h360_x2.webp?w=1080&q=75`,
      THUMB,
    ]);
    expect(photoUrlCandidates(THUMB, "thumb")).toEqual([
      `${BASE}od-w480_h360.jpg`,
      `${BASE}od-w480_h360_x2.webp?w=1080&q=75`,
      THUMB,
    ]);
  });

  it("rewrites URLs that already carry a size recipe", () => {
    const sized = `${BASE}od-w480_h360_x2.webp`;
    const candidates = photoUrlCandidates(sized, "large");
    expect(candidates[0]).toBe(`${BASE}od.jpg`);
    expect(candidates.at(-1)).toBe(sized);
  });

  it("does not repeat the original when it is already the best guess", () => {
    const original = `${BASE}od.jpg`;
    expect(photoUrlCandidates(original, "large")).toEqual([`${BASE}od-w480_h360_x2.webp?w=1080&q=75`, original]);
  });

  it("returns candidates over https but keeps the original untouched", () => {
    const http = THUMB.replace("https://", "http://");
    const candidates = photoUrlCandidates(http, "large");
    expect(candidates[0].startsWith("https://")).toBe(true);
    expect(candidates.at(-1)).toBe(http);
  });

  it("leaves other hosts, relative URLs and unknown file names alone", () => {
    expect(photoUrlCandidates("https://example.com/photo-s.jpg", "large")).toEqual(["https://example.com/photo-s.jpg"]);
    expect(photoUrlCandidates("/demo/photos/kitchen-a.svg", "large")).toEqual(["/demo/photos/kitchen-a.svg"]);
    expect(photoUrlCandidates("https://ap.rdcpix.com/logo.png", "thumb")).toEqual(["https://ap.rdcpix.com/logo.png"]);
    expect(photoUrlCandidates("https://notrdcpix.com/xl-m1s.jpg", "thumb")).toEqual(["https://notrdcpix.com/xl-m1s.jpg"]);
    expect(photoUrlCandidates("", "thumb")).toEqual([""]);
  });

  describe("for a photo address of this app", () => {
    const ADDRESS = "/api/realtor-photo?l=0123456789abcdef&p=NOWTEST~1001&m=%231";

    it("asks for the size as a parameter and offers nothing else", () => {
      expect(photoUrlCandidates(ADDRESS, "thumb")).toEqual([`${ADDRESS}&s=thumb`]);
      expect(photoUrlCandidates(ADDRESS, "large")).toEqual([`${ADDRESS}&s=large`]);
    });

    it("replaces a size the address already carries instead of adding a second one", () => {
      expect(photoUrlCandidates(`${ADDRESS}&s=thumb`, "large")).toEqual([`${ADDRESS}&s=large`]);
      expect(photoUrlCandidates(`${ADDRESS}&s=large`, "thumb")).toEqual([`${ADDRESS}&s=thumb`]);
      expect(photoUrlCandidates(`${ADDRESS}&s=large`, "large")).toEqual([`${ADDRESS}&s=large`]);
    });

    it("does not treat an address on another path as a photo address", () => {
      expect(photoUrlCandidates("/api/realtor-photos?l=1", "large")).toEqual(["/api/realtor-photos?l=1"]);
      expect(photoUrlCandidates("/api/realtor-photo", "large")).toEqual(["/api/realtor-photo"]);
      expect(photoUrlCandidates("https://photos.example.test/api/realtor-photo?l=1", "large")).toEqual([
        "https://photos.example.test/api/realtor-photo?l=1",
      ]);
    });
  });
});
