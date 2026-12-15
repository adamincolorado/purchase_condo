/** Minimal typings for the `zipcodes` package (offline US ZIP centroid table). */
declare module "zipcodes" {
  export interface ZipCodeRecord {
    zip: string;
    latitude: number;
    longitude: number;
    city: string;
    state: string;
    country: string;
  }

  /** Centroid and postal city for a ZIP code; undefined when unknown. */
  export function lookup(zip: string | number): ZipCodeRecord | undefined;
  /** ZIP codes whose centroid lies within `miles` of the given ZIP's centroid. */
  export function radius(zip: string | number, miles: number): string[];
  export function radius(zip: string | number, miles: number, full: true): ZipCodeRecord[];
  /** Miles between two ZIP centroids; null when either is unknown. */
  export function distance(zipA: string | number, zipB: string | number): number | null;
  export function lookupByName(city: string, state: string): ZipCodeRecord[];
  export function lookupByCoords(latitude: number, longitude: number): ZipCodeRecord | null;

  const zipcodes: {
    lookup: typeof lookup;
    radius: typeof radius;
    distance: typeof distance;
    lookupByName: typeof lookupByName;
    lookupByCoords: typeof lookupByCoords;
  };
  export default zipcodes;
}
