/**
 * Deterministic JSON: object keys are sorted so the same value always
 * serializes to the same string. `undefined` properties are dropped, exactly
 * as JSON.stringify does, so a value survives a JSON round trip unchanged.
 *
 * The text is assembled directly instead of through an intermediate object:
 * every own key is written out, including "__proto__" (which JSON.parse
 * creates as an ordinary property, but which would silently vanish if it were
 * assigned to a plain object). Signatures are computed over this text, so no
 * key may be able to hide from it.
 */
export function stableStringify(value: unknown): string {
  // Like JSON.stringify, a top-level undefined/function/symbol yields undefined.
  return serialize(value) as string;
}

function serialize(value: unknown): string | undefined {
  if (value === null) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => serialize(item) ?? "null").join(",")}]`;
  // Dates and anything else with toJSON serialize through it, as in JSON.stringify.
  const withToJson = value as { toJSON?: () => unknown };
  if (typeof withToJson.toJSON === "function") return serialize(withToJson.toJSON());
  // Boxed primitives unwrap, as in JSON.stringify.
  if (value instanceof Number || value instanceof String || value instanceof Boolean) return JSON.stringify(value);
  const source = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(source).sort()) {
    const text = serialize(source[key]);
    if (text !== undefined) parts.push(`${JSON.stringify(key)}:${text}`);
  }
  return `{${parts.join(",")}}`;
}
