import { describe, expect, it } from "vitest";
import { parsePortalLink } from "./link";
import { TEST_LINK, TEST_SEARCH_ID, TEST_TOKEN } from "./test-fixtures";

describe("parsePortalLink", () => {
  it("takes token and searchId out of the portal link", () => {
    const link = parsePortalLink(TEST_LINK);
    expect(link).not.toBeNull();
    expect(link?.token).toBe(TEST_TOKEN);
    expect(link?.searchId).toBe(TEST_SEARCH_ID);
    expect(link?.key).toMatch(/^[0-9a-f]{16}$/);
  });

  it("gives the same key every time for the same link", () => {
    expect(parsePortalLink(TEST_LINK)?.key).toBe(parsePortalLink(TEST_LINK)?.key);
  });

  it("gives a different key for a different token", () => {
    const other = TEST_LINK.replace(TEST_TOKEN, `${TEST_TOKEN}x`);
    expect(parsePortalLink(other)?.key).not.toBe(parsePortalLink(TEST_LINK)?.key);
  });

  it("gives a different key for a different list in the same token's portal", () => {
    const other = TEST_LINK.replace(TEST_SEARCH_ID, "99999999-2222-3333-4444-555555555555");
    expect(parsePortalLink(other)?.key).not.toBe(parsePortalLink(TEST_LINK)?.key);
  });

  it("does not put the token (or any long part of it) into the key", () => {
    const key = parsePortalLink(TEST_LINK)?.key ?? "";
    expect(key).not.toContain(TEST_TOKEN);
    expect(key).not.toContain(TEST_TOKEN.slice(0, 8));
    expect(key).toHaveLength(16);
  });

  it("accepts a link without a searchId and reports it as null", () => {
    const link = parsePortalLink(`https://portal.onehome.com/en-US/properties/list?token=${TEST_TOKEN}`);
    expect(link?.token).toBe(TEST_TOKEN);
    expect(link?.searchId).toBeNull();
  });

  it("ignores surrounding whitespace", () => {
    const link = parsePortalLink(`  \n${TEST_LINK}\t `);
    expect(link?.token).toBe(TEST_TOKEN);
    expect(link?.searchId).toBe(TEST_SEARCH_ID);
    expect(link?.key).toBe(parsePortalLink(TEST_LINK)?.key);
  });

  it("accepts an upper-case host name", () => {
    expect(parsePortalLink(TEST_LINK.replace("portal.onehome.com", "PORTAL.OneHome.com"))?.token).toBe(TEST_TOKEN);
  });

  it.each([
    ["an http link", TEST_LINK.replace("https:", "http:")],
    ["another host", TEST_LINK.replace("portal.onehome.com", "portal.example.test")],
    ["a look-alike host", TEST_LINK.replace("portal.onehome.com", "portal.onehome.com.evil.test")],
    ["a host that merely ends like the portal", TEST_LINK.replace("portal.onehome.com", "evilportal.onehome.com")],
    ["a user-info trick", TEST_LINK.replace("https://portal.onehome.com", "https://portal.onehome.com@evil.test")],
    ["a missing token", "https://portal.onehome.com/en-US/properties/list?SMS=0"],
    ["an empty token", "https://portal.onehome.com/en-US/properties/list?token=&SMS=0"],
    ["a blank token", "https://portal.onehome.com/en-US/properties/list?token=%20%20"],
    ["garbage", "not a link at all"],
    ["an empty string", ""],
    ["only spaces", "   "],
  ])("rejects %s", (_name, raw) => {
    expect(parsePortalLink(raw)).toBeNull();
  });

  it.each([
    ["with spaces", "not an id"],
    ["with a slash", "abc/../../def"],
    ["too short", "abc"],
    ["with a quote", "11111111-2222-3333-4444-5555555555'5"],
    ["too long", "a".repeat(65)],
  ])("turns a searchId that is not id-like (%s) into null", (_name, id) => {
    const link = parsePortalLink(`https://portal.onehome.com/x?token=${TEST_TOKEN}&searchId=${encodeURIComponent(id)}`);
    expect(link).not.toBeNull();
    expect(link?.searchId).toBeNull();
  });

  it("never throws on odd input", () => {
    for (const raw of ["http://", "https://", "//portal.onehome.com/?token=x", "\u0000", "https://portal.onehome.com:99999/?token=x"]) {
      expect(() => parsePortalLink(raw)).not.toThrow();
    }
  });
});
