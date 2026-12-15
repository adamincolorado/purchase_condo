import { describe, expect, it } from "vitest";
import { stableStringify } from "./stable";

describe("stableStringify", () => {
  it("is independent of key order", () => {
    expect(stableStringify({ a: 1, b: 2 })).toBe(stableStringify({ b: 2, a: 1 }));
    expect(stableStringify({ b: 2, a: 1, c: 3 })).toBe('{"a":1,"b":2,"c":3}');
  });

  it("sorts keys at every nesting level", () => {
    const x = { z: { b: 1, a: { y: 1, x: 2 } }, a: [{ d: 1, c: 2 }] };
    const y = { a: [{ c: 2, d: 1 }], z: { a: { x: 2, y: 1 }, b: 1 } };
    expect(stableStringify(x)).toBe(stableStringify(y));
    expect(stableStringify(x)).toBe('{"a":[{"c":2,"d":1}],"z":{"a":{"x":2,"y":1},"b":1}}');
  });

  it("keeps array order", () => {
    expect(stableStringify([3, 1, 2])).toBe("[3,1,2]");
    expect(stableStringify([3, 1, 2])).not.toBe(stableStringify([1, 2, 3]));
  });

  it("drops undefined object properties, like JSON.stringify", () => {
    expect(stableStringify({ a: 1, b: undefined })).toBe('{"a":1}');
    expect(stableStringify({ a: 1, b: undefined })).toBe(stableStringify({ a: 1 }));
    expect(stableStringify({ a: { b: undefined } })).toBe('{"a":{}}');
  });

  it("keeps null and distinguishes it from a missing key", () => {
    expect(stableStringify({ a: null })).toBe('{"a":null}');
    expect(stableStringify({ a: null })).not.toBe(stableStringify({}));
  });

  it("serializes primitives", () => {
    expect(stableStringify(1)).toBe("1");
    expect(stableStringify("x")).toBe('"x"');
    expect(stableStringify(true)).toBe("true");
    expect(stableStringify(null)).toBe("null");
    expect(stableStringify([])).toBe("[]");
    expect(stableStringify({})).toBe("{}");
  });

  it("matches a JSON round trip", () => {
    const value = { b: [1, { y: "é", x: null }], a: 0.5, c: "line\nbreak" };
    expect(JSON.parse(stableStringify(value))).toEqual(value);
  });

  it("is not confused by keys that look like numbers", () => {
    expect(stableStringify({ 10: "a", 2: "b" })).toBe(stableStringify({ 2: "b", 10: "a" }));
  });

  // Known divergence: a Date is an object with no own keys, so it collapses to {}
  // instead of its ISO string (JSON.stringify would call toJSON). Two different
  // dates therefore produce the same signature and cache key.
  it("serializes a Date like JSON.stringify does", () => {
    expect(stableStringify({ at: new Date("2026-01-01T00:00:00Z") })).toBe('{"at":"2026-01-01T00:00:00.000Z"}');
  });
});
