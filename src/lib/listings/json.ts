/**
 * Guarded accessors for provider JSON of unknown shape.
 *
 * Provider responses are parsed as `unknown` and read only through these
 * helpers, so a renamed or missing field becomes `null` instead of a crash or
 * a silently wrong value. None of them coerce booleans or guess: a value that
 * is not clearly what was asked for is `null`.
 */

export type JsonRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Walk `path` through nested objects / arrays; undefined at the first gap. */
export function at(value: unknown, ...path: (string | number)[]): unknown {
  let current: unknown = value;
  for (const key of path) {
    if (typeof key === "number") {
      if (!Array.isArray(current)) return undefined;
      current = current[key];
    } else {
      if (!isRecord(current)) return undefined;
      current = current[key];
    }
  }
  return current;
}

/** First of several paths that yields a non-null value. */
export function firstAt(value: unknown, paths: (string | number)[][]): unknown {
  for (const path of paths) {
    const found = at(value, ...path);
    if (found !== undefined && found !== null) return found;
  }
  return undefined;
}

/**
 * A finite number, or a numeric string such as "1,250" or "$189,900".
 * Anything else (including "", "N/A", booleans) is null.
 */
export function asNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/** A number that must be > 0 (prices, areas, counts where 0 means "unknown"). */
export function asPositive(value: unknown): number | null {
  const n = asNumber(value);
  return n !== null && n > 0 ? n : null;
}

/** A non-empty trimmed string. */
export function asString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/** An identifier that may arrive as a string or an integer. */
export function asId(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return asString(value);
}

export function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Compact description of an object's top-level keys, for shape-mismatch logs. */
export function describeKeys(value: unknown, limit = 12): string {
  if (Array.isArray(value)) return `array(${value.length})`;
  if (!isRecord(value)) return value === null ? "null" : typeof value;
  const keys = Object.keys(value);
  if (keys.length === 0) return "{}";
  const shown = keys.slice(0, limit).join(",");
  return keys.length > limit ? `${shown},+${keys.length - limit} more` : shown;
}
