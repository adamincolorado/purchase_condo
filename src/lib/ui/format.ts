/** Display formatting. All figures are rendered in a monospace face with tabular numerals. */

const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const int = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const dec1 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1, minimumFractionDigits: 1 });

export const EM_DASH = "—";

export function usd(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? EM_DASH : usd0.format(value);
}

/** $187k / $1.2M for tight places such as map popups and range labels. */
export function usdCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return EM_DASH;
  if (Math.abs(value) >= 1_000_000) return `$${(value / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (Math.abs(value) >= 1_000) return `$${Math.round(value / 1_000)}k`;
  return `$${Math.round(value)}`;
}

export function num(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? EM_DASH : int.format(value);
}

export function decimal1(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? EM_DASH : dec1.format(value);
}

export function feet(value: number): string {
  return `${int.format(Math.round(value))} ft`;
}

export function miles(value: number): string {
  return `${dec1.format(value)} mi`;
}

/** 0.8 -> "0.8x", 1.45 -> "1.4x" (multiples of the national rate). */
export function multiple(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? EM_DASH : `${value.toFixed(2).replace(/0$/, "")}x`;
}

export function pricePerSqft(price: number, sqft: number | null): number | null {
  return sqft && sqft > 0 ? price / sqft : null;
}

export function dateShort(iso: string | null | undefined): string {
  if (!iso) return EM_DASH;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return EM_DASH;
  return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return EM_DASH;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return EM_DASH;
  return d.toLocaleString("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function plural(n: number, singular: string, pluralForm = `${singular}s`): string {
  return `${int.format(n)} ${n === 1 ? singular : pluralForm}`;
}

export function costUsd(value: number | null | undefined): string {
  if (value === null || value === undefined) return "unknown";
  return value < 0.01 ? "under $0.01" : `$${value.toFixed(2)}`;
}

export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

export function bedsBaths(beds: number | null, baths: number | null): string {
  const b = beds === null ? EM_DASH : beds === 0 ? "Studio" : `${beds} bd`;
  const t = baths === null ? EM_DASH : `${baths} ba`;
  return `${b} / ${t}`;
}

export function titleCase(value: string): string {
  return value.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * One street-line formatter for every place an address is shown.
 * "Unit 2B" / "Apt 3" read as written after a comma; a bare code ("204", "B") gets a "#";
 * a unit that already starts with "#" is kept as is.
 */
export function addressLine(address: { line: string; unit: string | null }): string {
  const unit = address.unit?.trim().replace(/\s+/g, " ");
  if (!unit) return address.line;
  if (unit.startsWith("#")) return `${address.line} ${unit}`;
  const isBareCode = /^[A-Za-z0-9-]{1,6}$/.test(unit) && !/^(unit|apt|apartment|suite|ste|bldg|building|fl|floor)\d/i.test(unit);
  return isBareCode ? `${address.line} #${unit}` : `${address.line}, ${unit}`;
}
