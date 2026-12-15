/**
 * Deterministic JSON: object keys are sorted so the same value always
 * serializes to the same string. `undefined` properties are dropped, exactly
 * as JSON.stringify does, so a value survives a JSON round trip unchanged.
 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    // Dates and anything else with toJSON serialize through it, as in JSON.stringify.
    const withToJson = value as { toJSON?: () => unknown };
    if (typeof withToJson.toJSON === "function") return sortKeys(withToJson.toJSON());
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const v = source[key];
      if (v !== undefined) out[key] = sortKeys(v);
    }
    return out;
  }
  return value;
}
