/**
 * Distance math and search-center lookup for the listings module.
 */
import zipcodes from "zipcodes";
import { ApiError } from "../api/server";
import type { LatLng } from "../types";

const EARTH_RADIUS_MILES = 3958.7613;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/** Great-circle distance in miles. */
export function haversineMiles(a: LatLng, b: LatLng): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function roundMiles(miles: number): number {
  return Math.round(miles * 100) / 100;
}

/** Plausible coordinate: in range and not the (0, 0) placeholder some feeds use. */
export function isValidLatLng(lat: number | null, lng: number | null): boolean {
  if (lat === null || lng === null) return false;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
  return !(lat === 0 && lng === 0);
}

export interface SearchCenter extends LatLng {
  zip: string;
  /** e.g. "Painesville, OH 44077". */
  label: string;
}

/**
 * Centroid of a ZIP from the offline `zipcodes` table. Offline on purpose: the
 * center decides which listings are "in range", so it must not depend on (or
 * spend quota with) the listings provider's own geocoder.
 */
export function resolveCenter(zip: string): SearchCenter {
  const record = /^\d{5}$/.test(zip) ? zipcodes.lookup(zip) : undefined;
  if (!record || !Number.isFinite(record.latitude) || !Number.isFinite(record.longitude)) {
    throw new ApiError("bad_request", `Unknown ZIP code "${zip}". Enter a 5-digit US ZIP code.`);
  }
  return {
    zip: record.zip,
    lat: record.latitude,
    lng: record.longitude,
    label: `${record.city}, ${record.state} ${record.zip}`,
  };
}

/**
 * ZIP codes around `zip`, nearest centroid first. Used by providers that can
 * only search one postal code at a time.
 */
export function zipsAround(zip: string, radiusMiles: number): { zip: string; distanceMiles: number }[] {
  const center = zipcodes.lookup(zip);
  if (!center) return [];
  return zipcodes
    .radius(zip, radiusMiles, true)
    .map((r) => ({
      zip: r.zip,
      distanceMiles: haversineMiles(
        { lat: center.latitude, lng: center.longitude },
        { lat: r.latitude, lng: r.longitude },
      ),
    }))
    .sort((a, b) => a.distanceMiles - b.distanceMiles || a.zip.localeCompare(b.zip));
}
