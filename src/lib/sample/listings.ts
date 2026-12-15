/**
 * Demo mode only: FICTIONAL listings around Painesville, OH (ZIP 44077).
 *
 * Used when no listings API key is configured, so the whole app can be tried
 * without any keys. None of these properties exist: the street names are
 * invented, there is no listing URL, and the brokerage field says so. Postal
 * cities and ZIP codes are real so the map, municipality and road/rail stages
 * have something real to work on; safety scores come from the equally
 * fictional areas in ./areas.
 *
 * The set is shaped to exercise every branch of the search: about 20 match the
 * default search; the rest are out of budget (comp pool only), the wrong type,
 * under contract, outside the default 10-mile radius, or missing coordinates.
 *
 * List and sale dates are stored as "days ago" and resolved when read, so
 * days-on-market never goes stale.
 */
import type { AreaResolution } from "../modules";
import type { LatLng, ListingStatus } from "../types";
import type { SoldComp, SourceListing } from "../listings/source";
import { classifyPropertyType } from "../listings/property-types";
import { SAMPLE_AREAS, type SampleAreaId } from "./areas";

// ---------------------------------------------------------------------------
// Coordinates: the ONLY place positions are defined. Most are points on real
// residential streets taken from data/geo/demo-candidates.json, chosen so the
// default search shows every filter at work (some near a highway, some near a
// rail line, most clear of both); the rest are approximate. They may be
// replaced wholesale; nothing else in the app depends on their exact values.
// `null` = location withheld.
// ---------------------------------------------------------------------------

const COORDINATES: Record<string, LatLng | null> = {
  "larkspur-commons-2b": { lat: 41.688933, lng: -81.283241 },
  "wexmoor-court-104": { lat: 41.672245, lng: -81.338289 },
  "tidewater-glen-3": { lat: 41.736762, lng: -81.242159 },
  "cobaltwood-ct-12": { lat: 41.710997, lng: -81.263782 },
  "fenwhistle-way-7c": { lat: 41.732061, lng: -81.261541 },
  "quillmont-dr-210": { lat: 41.713319, lng: -81.238654 },
  "harrowgate-commons-5": { lat: 41.727, lng: -81.228 },
  "silverkettle-rd-18": { lat: 41.745212, lng: -81.207186 },
  "juniper-lantern-ct-6": { lat: 41.746008, lng: -81.082302 },
  "marrowstone-ln-b": { lat: 41.658273, lng: -81.233792 },
  "bellwether-pointe-301": { lat: 41.674851, lng: -81.249105 },
  "copperfield-loop-9": { lat: 41.666, lng: -81.339 },
  "thistledown-ct-4a": { lat: 41.700306, lng: -81.326511 },
  "ambergate-dr-15": { lat: 41.7625, lng: -81.0575 },
  "wrenfield-commons-22": { lat: 41.766, lng: -81.07 },
  "starling-row-8": { lat: 41.579962, lng: -81.272949 },
  "mosswick-terrace-2": { lat: 41.611285, lng: -81.135576 },
  "kestrel-hollow-11": { lat: 41.653976, lng: -81.228745 },
  "ravensmoor-ct-1c": { lat: 41.677553, lng: -81.267451 },
  "brindlewood-ct-3": { lat: 41.732884, lng: -81.195552 },
  "glenhaven-pointe-402": { lat: 41.645947, lng: -81.227903 },
  "lakemist-shores-6": { lat: 41.754325, lng: -81.13075 },
  "pennywhistle-ln-14": { lat: 41.700091, lng: -81.34302 },
  "orchard-crest-ct-5": { lat: 41.76, lng: -81.09 },
  "hollowbrook-rd-77": { lat: 41.6699, lng: -81.281986 },
  "saltmarsh-ct-9": { lat: 41.769672, lng: -81.217418 },
  "aldergrove-commons-12": { lat: 41.595464, lng: -81.37326 },
  "bayberry-landing-3": { lat: 41.730283, lng: -80.946322 },
  "cindervale-ct-2": null,
  // Recent sales (comparables only).
  "sold-larkspur-commons-1a": { lat: 41.689133, lng: -81.282941 },
  "sold-wexmoor-court-212": { lat: 41.672445, lng: -81.337989 },
  "sold-bellwether-pointe-105": { lat: 41.675051, lng: -81.248805 },
  "sold-ambergate-dr-3": { lat: 41.7627, lng: -81.0572 },
};

/** Center of the demo data (the ZIP 44077 centroid). */
export const SAMPLE_CENTER: LatLng = { lat: 41.7079, lng: -81.199 };

export const SAMPLE_BROKERAGE = "Sample data - not a real listing";

// ---------------------------------------------------------------------------
// Listing data
// ---------------------------------------------------------------------------

type DemoPhoto =
  | "exterior-a"
  | "exterior-b"
  | "exterior-c"
  | "living-a"
  | "living-b"
  | "kitchen-a"
  | "kitchen-b"
  | "bedroom-a"
  | "bedroom-b"
  | "bath-a"
  | "bath-b"
  | "balcony-a";

type SampleCity =
  | { city: "Painesville"; zip: "44077"; county: "Lake" }
  | { city: "Concord"; zip: "44077"; county: "Lake" }
  | { city: "Fairport Harbor"; zip: "44077"; county: "Lake" }
  | { city: "Mentor"; zip: "44060"; county: "Lake" }
  | { city: "Perry"; zip: "44081"; county: "Lake" }
  | { city: "Madison"; zip: "44057"; county: "Lake" }
  | { city: "Willoughby"; zip: "44094"; county: "Lake" }
  | { city: "Chardon"; zip: "44024"; county: "Geauga" }
  | { city: "Geneva"; zip: "44041"; county: "Ashtabula" };

const PAINESVILLE: SampleCity = { city: "Painesville", zip: "44077", county: "Lake" };
const CONCORD: SampleCity = { city: "Concord", zip: "44077", county: "Lake" };
const FAIRPORT: SampleCity = { city: "Fairport Harbor", zip: "44077", county: "Lake" };
const MENTOR: SampleCity = { city: "Mentor", zip: "44060", county: "Lake" };
const PERRY: SampleCity = { city: "Perry", zip: "44081", county: "Lake" };
const MADISON: SampleCity = { city: "Madison", zip: "44057", county: "Lake" };
const WILLOUGHBY: SampleCity = { city: "Willoughby", zip: "44094", county: "Lake" };
const CHARDON: SampleCity = { city: "Chardon", zip: "44024", county: "Geauga" };
const GENEVA: SampleCity = { city: "Geneva", zip: "44041", county: "Ashtabula" };

type RawType = "condos" | "apartment" | "coop" | "townhomes" | "single_family";

interface SampleSpec {
  slug: string;
  area: SampleAreaId;
  status: ListingStatus;
  line: string;
  unit: string | null;
  place: SampleCity;
  rawType: RawType;
  price: number;
  beds: number;
  baths: number;
  sqft: number | null;
  yearBuilt: number;
  stories: number;
  garageSpaces: number | null;
  hoa: number | null;
  tax: number;
  listedDaysAgo: number;
  priceReduction: number | null;
  description: string;
  features: string[];
  photos: DemoPhoto[];
}

const SPECS: readonly SampleSpec[] = [
  // ---- Matches the default search (condo / apartment / coop, $150k-$250k, <= 10 mi) ----
  {
    slug: "larkspur-commons-2b",
    area: "harborview",
    status: "for_sale",
    line: "412 Larkspur Commons Dr",
    unit: "Unit 2B",
    place: PAINESVILLE,
    rawType: "condos",
    price: 184_900,
    beds: 2,
    baths: 2,
    sqft: 1_120,
    yearBuilt: 1998,
    stories: 1,
    garageSpaces: 1,
    hoa: 265,
    tax: 2_840,
    listedDaysAgo: 12,
    priceReduction: null,
    description:
      "Bright second-floor end unit a short walk from the town square. Split two-bedroom layout with the primary suite on one side and the guest room and hall bath on the other. Kitchen was updated in 2021 with quartz counters, white shaker cabinets and stainless appliances. In-unit laundry, attached one-car garage with storage loft, and a covered balcony facing the courtyard. Furnace and water heater replaced 2019. HOA covers exterior maintenance, snow removal, landscaping, water and trash. Well-run association with healthy reserves and no special assessments.",
    features: ["central_air", "garage_1_or_more", "laundry_in_unit", "balcony", "updated_kitchen"],
    photos: ["exterior-a", "living-a", "kitchen-a", "bedroom-a", "bedroom-b", "bath-a", "bath-b", "balcony-a"],
  },
  {
    slug: "wexmoor-court-104",
    area: "mapleRidge",
    status: "for_sale",
    line: "88 Wexmoor Ct",
    unit: "Unit 104",
    place: MENTOR,
    rawType: "condos",
    price: 239_500,
    beds: 2,
    baths: 2,
    sqft: 1_380,
    yearBuilt: 2006,
    stories: 1,
    garageSpaces: 2,
    hoa: 310,
    tax: 3_610,
    listedDaysAgo: 5,
    priceReduction: null,
    description:
      "Ranch-style condo with no steps from the attached two-car garage. Open great room with gas fireplace and vaulted ceiling, eat-in kitchen with granite and a pantry, and a primary suite with walk-in closet and double vanity. Sunroom leads to a private patio backing to trees. Newer roof (2022) paid by the association. Close to shopping, the library and the freeway. Pets allowed with restrictions. Rentals capped by the association.",
    features: ["central_air", "fireplace", "garage_2_or_more", "single_story", "patio", "pets_allowed"],
    photos: ["exterior-b", "living-b", "kitchen-b", "bedroom-a", "bath-a", "bath-b", "exterior-c"],
  },
  {
    slug: "tidewater-glen-3",
    area: "harborview",
    status: "for_sale",
    line: "17 Tidewater Glen",
    unit: "Unit 3",
    place: FAIRPORT,
    rawType: "condos",
    price: 199_000,
    beds: 2,
    baths: 1.5,
    sqft: 1_040,
    yearBuilt: 1984,
    stories: 2,
    garageSpaces: 1,
    hoa: 240,
    tax: 2_390,
    listedDaysAgo: 34,
    priceReduction: null,
    description:
      "Two-level townhouse-style condo a few blocks from the beach and the lighthouse. Living room with sliding door to a fenced patio, half bath on the main level, two bedrooms and a full bath upstairs. Original 1980s kitchen is clean but dated, with laminate counters and oak cabinets. Windows replaced 2015. One-car detached garage in a shared bank. The association is replacing balconies in 2025-26; a special assessment of $3,800 per unit has been approved and is payable by the seller.",
    features: ["garage_1_or_more", "patio", "beach_nearby", "special_assessment"],
    photos: ["exterior-c", "living-a", "kitchen-b", "bedroom-b", "bath-b", "exterior-a"],
  },
  {
    slug: "cobaltwood-ct-12",
    area: "oldDepot",
    status: "for_sale",
    line: "230 Cobaltwood Ct",
    unit: "Apt 12",
    place: PAINESVILLE,
    rawType: "apartment",
    price: 152_000,
    beds: 1,
    baths: 1,
    sqft: 720,
    yearBuilt: 1966,
    stories: 1,
    garageSpaces: null,
    hoa: 285,
    tax: 1_870,
    listedDaysAgo: 61,
    priceReduction: null,
    description:
      "One-bedroom apartment-style condo on the third floor of a mid-century brick building near the rail depot. Elevator, secured entry and coin laundry in the basement. Hardwood floors under the carpet per seller. Kitchen and bath are original and will need updating. Wall air conditioner, heat included in the HOA along with water, sewer, trash and exterior maintenance. Assigned surface parking space. Building has had recent roof work. Sold as-is.",
    features: ["elevator", "heat_included", "assigned_parking", "as_is"],
    photos: ["exterior-b", "living-b", "kitchen-a", "bedroom-b", "bath-a"],
  },
  {
    slug: "fenwhistle-way-7c",
    area: "oldDepot",
    status: "for_sale",
    line: "7 Fenwhistle Way",
    unit: "Unit 7C",
    place: PAINESVILLE,
    rawType: "condos",
    price: 164_900,
    beds: 2,
    baths: 1,
    sqft: 905,
    yearBuilt: 1972,
    stories: 1,
    garageSpaces: 1,
    hoa: 230,
    tax: 2_050,
    listedDaysAgo: 48,
    priceReduction: 5_000,
    description:
      "Price improved! Ground-floor two-bedroom with a walkout patio to the common lawn, so no stairs from parking to front door. New furnace and central air in 2023, and new LVP flooring throughout. The kitchen has newer appliances but the original 1970s cabinets and laminate counters. Full hall bath with tub and updated vanity. Carport space plus a storage locker in the building. Walk to the Old Depot shops and the bus line. HOA includes water, trash, snow removal and lawn care.",
    features: ["central_air", "new_furnace", "ground_floor", "walkout", "storage"],
    photos: ["exterior-a", "living-a", "kitchen-b", "bedroom-a", "bath-b", "balcony-a"],
  },
  {
    slug: "quillmont-dr-210",
    area: "oldDepot",
    status: "for_sale",
    line: "1450 Quillmont Dr",
    unit: "Unit 210",
    place: PAINESVILLE,
    rawType: "condos",
    price: 158_500,
    beds: 2,
    baths: 2,
    sqft: 1_010,
    yearBuilt: 1979,
    stories: 1,
    garageSpaces: null,
    hoa: 395,
    tax: 2_210,
    listedDaysAgo: 96,
    priceReduction: null,
    description:
      "Spacious 2 bed 2 bath on the second floor. Needs some TLC. Large living room, dining area, galley kitchen with older appliances. Primary bedroom has its own bath. Balcony off living room. Complex has pool and clubhouse. HOA includes heat, water, pool. Carpet throughout. Some windows original. Close to shopping and highway. Investors welcome, rentals allowed. Priced to sell. Buyer to verify all information including room sizes, taxes and HOA. Sold as-is, seller will make no repairs.",
    features: ["pool", "clubhouse", "heat_included", "balcony"],
    photos: ["exterior-c", "living-b", "kitchen-a", "bedroom-b", "bath-a"],
  },
  {
    slug: "harrowgate-commons-5",
    area: "oldDepot",
    status: "for_sale",
    line: "52 Harrowgate Commons",
    unit: "Unit 5",
    place: PAINESVILLE,
    rawType: "condos",
    price: 176_000,
    beds: 2,
    baths: 1.5,
    sqft: 1_150,
    yearBuilt: 1988,
    stories: 2,
    garageSpaces: 1,
    hoa: 255,
    tax: 2_460,
    listedDaysAgo: 23,
    priceReduction: null,
    description:
      "End-unit townhouse-style condo with an attached garage and a private entrance. Main floor has an updated half bath, a living room with bay window and a kitchen with newer counters and a dishwasher. Upstairs are two generous bedrooms and a full bath with double sinks. Partially finished basement adds a rec room and laundry. Water heater 2021. Close to the depot district restaurants and the riverside trail.",
    features: ["garage_1_or_more", "basement", "end_unit", "private_entrance"],
    photos: ["exterior-a", "living-a", "kitchen-a", "bedroom-a", "bedroom-b", "bath-b", "exterior-b"],
  },
  {
    slug: "silverkettle-rd-18",
    area: "lakeshore",
    status: "for_sale",
    line: "618 Silverkettle Rd",
    unit: "Unit 18",
    place: PAINESVILLE,
    rawType: "condos",
    price: 212_000,
    beds: 2,
    baths: 2,
    sqft: 1_260,
    yearBuilt: 2001,
    stories: 1,
    garageSpaces: 1,
    hoa: 280,
    tax: 3_020,
    listedDaysAgo: 9,
    priceReduction: null,
    description:
      "Lovingly maintained first-floor ranch condo in a quiet lakeside community. Open floor plan with a gas fireplace, a kitchen with breakfast bar and maple cabinets, and a four-season room overlooking the pond. Primary bedroom with private bath and walk-in closet. Laundry room off the attached garage. Furnace and AC replaced in 2020. Community clubhouse with fitness room. Minutes from the state park beach.",
    features: ["central_air", "fireplace", "garage_1_or_more", "single_story", "clubhouse", "waterfront_view"],
    photos: ["exterior-b", "living-a", "living-b", "kitchen-b", "bedroom-a", "bath-a", "bath-b", "balcony-a"],
  },
  {
    slug: "juniper-lantern-ct-6",
    area: "lakeshore",
    status: "for_sale",
    line: "6 Juniper Lantern Ct",
    unit: null,
    place: PERRY,
    rawType: "condos",
    price: 189_900,
    beds: 2,
    baths: 2,
    sqft: 1_190,
    yearBuilt: 1995,
    stories: 1,
    garageSpaces: 2,
    hoa: null,
    tax: 2_690,
    listedDaysAgo: 17,
    priceReduction: null,
    description:
      "Detached-style cluster condo with a two-car garage in a small, self-managed association of eight homes. Vaulted living room with ceiling fan, kitchen with island and pantry, and two bedrooms that each have their own bath. Rear deck backs to farmland with long sunset views. The association has no formal monthly fee; owners split the cost of snow plowing and mowing as bills come in, and there is no reserve fund. Ask for the association minutes and the last two years of shared expenses.",
    features: ["garage_2_or_more", "deck", "single_story", "self_managed_hoa"],
    photos: ["exterior-c", "living-b", "kitchen-a", "bedroom-a", "bath-b", "exterior-a"],
  },
  {
    slug: "marrowstone-ln-b",
    area: "quarryHill",
    status: "for_sale",
    line: "3310 Marrowstone Ln",
    unit: "Unit B",
    place: CONCORD,
    rawType: "condos",
    price: 247_900,
    beds: 3,
    baths: 2.5,
    sqft: 1_590,
    yearBuilt: 2008,
    stories: 2,
    garageSpaces: 2,
    hoa: 335,
    tax: 4_150,
    listedDaysAgo: 3,
    priceReduction: null,
    description:
      "Rare three-bedroom side-by-side condo in a wooded Concord community. First-floor primary suite with tray ceiling and tiled walk-in shower. Kitchen with granite, island and stainless appliances opens to a great room with a stone fireplace. Two more bedrooms and a loft upstairs. Full basement plumbed for a bath. Two-car attached garage. Close to the metroparks and the hospital campus. HOA includes snow, lawn and exterior insurance.",
    features: ["central_air", "fireplace", "garage_2_or_more", "basement", "first_floor_primary"],
    photos: [
      "exterior-a",
      "exterior-b",
      "living-a",
      "kitchen-a",
      "kitchen-b",
      "bedroom-a",
      "bedroom-b",
      "bath-a",
      "bath-b",
    ],
  },
  {
    slug: "bellwether-pointe-301",
    area: "quarryHill",
    status: "for_sale",
    line: "940 Bellwether Pointe",
    unit: "Unit 301",
    place: CONCORD,
    rawType: "condos",
    price: 226_000,
    beds: 2,
    baths: 2,
    sqft: 1_300,
    yearBuilt: 2004,
    stories: 1,
    garageSpaces: 1,
    hoa: 360,
    tax: 3_380,
    listedDaysAgo: 41,
    priceReduction: null,
    description:
      "Top-floor unit in an elevator building with heated underground parking and a storage cage. Split-bedroom plan, nine-foot ceilings, gas fireplace and a large covered balcony with tree views. The kitchen is original to 2004 with builder-grade cabinets and laminate counters, but well kept. In-unit laundry. HOA covers water, sewer, trash, gas for the fireplace, building insurance and elevator service. Reserve study completed last year; the association reports it is fully funded. No pets over 25 pounds.",
    features: ["elevator", "garage_1_or_more", "balcony", "fireplace", "laundry_in_unit", "top_floor"],
    photos: ["exterior-b", "living-b", "kitchen-a", "bedroom-a", "bath-a", "balcony-a", "bath-b"],
  },
  {
    slug: "copperfield-loop-9",
    area: "mapleRidge",
    status: "for_sale",
    line: "9 Copperfield Loop",
    unit: null,
    place: MENTOR,
    rawType: "condos",
    price: 219_900,
    beds: 2,
    baths: 2,
    sqft: 1_240,
    yearBuilt: 1999,
    stories: 1,
    garageSpaces: 2,
    hoa: 290,
    tax: 3_240,
    listedDaysAgo: 72,
    priceReduction: 10_000,
    description:
      "New price. Freestanding ranch condo on a cul-de-sac with a two-car garage and no stairs anywhere. Living room with cathedral ceiling, dining area with slider to a paver patio, and a kitchen with oak cabinets and newer refrigerator. Primary bath has a walk-in shower with grab bars. Roof is 2010 and is the owner's responsibility under this association's rules. Easy drive to the mall and the hospital.",
    features: ["garage_2_or_more", "single_story", "patio", "cul_de_sac"],
    photos: ["exterior-a", "living-a", "kitchen-b", "bedroom-b", "bath-a", "exterior-c"],
  },
  {
    slug: "thistledown-ct-4a",
    area: "mapleRidge",
    status: "for_sale",
    line: "4 Thistledown Ct",
    unit: "Unit 4A",
    place: MENTOR,
    rawType: "coop",
    price: 155_000,
    beds: 2,
    baths: 1,
    sqft: null,
    yearBuilt: 1963,
    stories: 1,
    garageSpaces: null,
    hoa: 420,
    tax: 1_960,
    listedDaysAgo: 29,
    priceReduction: null,
    description:
      "Cooperative apartment: board approval is required and financing is limited to lenders familiar with co-ops, so plan on a larger down payment. The monthly carrying charge includes heat, water, the building's property taxes and its underlying mortgage, which is why it is higher than a typical condo fee. Two bedrooms, one bath, hardwood floors, and a kitchen updated about ten years ago. Laundry room and bike storage in the building. Square footage was not provided by the seller.",
    features: ["heat_included", "hardwood_floors", "board_approval"],
    photos: ["exterior-c", "living-b", "kitchen-a", "bedroom-a", "bath-b"],
  },
  {
    slug: "ambergate-dr-15",
    area: "orchardPark",
    status: "for_sale",
    line: "2215 Ambergate Dr",
    unit: "Unit 15",
    place: MADISON,
    rawType: "condos",
    price: 171_500,
    beds: 2,
    baths: 2,
    sqft: 1_090,
    yearBuilt: 1992,
    stories: 1,
    garageSpaces: 1,
    hoa: 195,
    tax: 2_280,
    listedDaysAgo: 19,
    priceReduction: null,
    description:
      "Affordable two-bedroom, two-bath ranch condo with an attached garage. Galley kitchen with newer range and microwave, living room with skylight, and a patio facing open space. New water heater in 2024. The original 1992 furnace and air conditioner are still in service. Low HOA covers lawn, snow and exterior paint; owners insure their own roofs. Quiet street close to the village center, schools and the township park. Quick occupancy possible.",
    features: ["garage_1_or_more", "single_story", "patio", "skylight"],
    photos: ["exterior-b", "living-a", "kitchen-b", "bedroom-b", "bath-a"],
  },
  {
    slug: "wrenfield-commons-22",
    area: "orchardPark",
    status: "for_sale",
    line: "22 Wrenfield Commons",
    unit: null,
    place: MADISON,
    rawType: "condos",
    price: 205_000,
    beds: 3,
    baths: 2,
    sqft: 1_420,
    yearBuilt: 2003,
    stories: 2,
    garageSpaces: 1,
    hoa: 210,
    tax: 2_880,
    listedDaysAgo: 54,
    priceReduction: null,
    description:
      "Three-bedroom, two-story condo with a finished lower level. Main floor offers a living room with gas fireplace, a dining room and a kitchen with an island. Upstairs: primary bedroom with walk-in closet, two more bedrooms and a full bath. The lower level has a family room and laundry. Carpet is worn in places and the paint is tired, priced accordingly. One-car garage plus driveway parking.",
    features: ["fireplace", "garage_1_or_more", "finished_basement"],
    photos: ["exterior-a", "living-b", "kitchen-a", "bedroom-a", "bedroom-b", "bath-b"],
  },
  {
    slug: "starling-row-8",
    area: "millbrook",
    status: "for_sale",
    line: "8 Starling Row",
    unit: null,
    place: CHARDON,
    rawType: "condos",
    price: 194_500,
    beds: 2,
    baths: 2,
    sqft: 1_210,
    yearBuilt: 1990,
    stories: 1,
    garageSpaces: 1,
    hoa: 250,
    tax: 2_970,
    listedDaysAgo: 88,
    priceReduction: 7_500,
    description:
      "Reduced. Ranch condo near the historic square with an attached garage and a screened porch. Bathrooms updated in 2022; the kitchen is original with oak cabinets and an older electric range. The furnace dates from 1990 and is still running, and the seller will credit $3,000 toward its replacement. This is a heavy snow area and plowing is included in the HOA. Walk to the farmers market, library and coffee shops. Pre-listing inspection report available.",
    features: ["garage_1_or_more", "screened_porch", "single_story", "seller_credit"],
    photos: ["exterior-c", "living-a", "kitchen-a", "bedroom-a", "bath-a", "bath-b"],
  },
  {
    slug: "mosswick-terrace-2",
    area: "millbrook",
    status: "for_sale",
    line: "2 Mosswick Terrace",
    unit: "Unit 2",
    place: CHARDON,
    rawType: "apartment",
    price: 162_000,
    beds: 1,
    baths: 1,
    sqft: 780,
    yearBuilt: 1974,
    stories: 1,
    garageSpaces: null,
    hoa: 205,
    tax: 2_010,
    listedDaysAgo: 14,
    priceReduction: null,
    description:
      "Updated one-bedroom flat in a small four-unit building. Kitchen redone in 2023 with butcher-block counters and new appliances; the bath has a new vanity and tile surround. Private entrance, off-street parking for one car and a shared backyard. Electric baseboard heat with a ductless mini-split for cooling. Four-unit association with a modest reserve. Ideal for a first-time buyer or a downsizer who wants low maintenance near the square.",
    features: ["updated_kitchen", "private_entrance", "mini_split", "off_street_parking"],
    photos: ["exterior-a", "living-b", "kitchen-b", "bedroom-b", "bath-b"],
  },
  {
    slug: "kestrel-hollow-11",
    area: "lakeshore",
    status: "for_sale",
    line: "11 Kestrel Hollow",
    unit: null,
    place: PAINESVILLE,
    rawType: "condos",
    price: 233_000,
    beds: 2,
    baths: 2,
    sqft: 1_450,
    yearBuilt: 2007,
    stories: 1,
    garageSpaces: 2,
    hoa: 275,
    tax: 3_470,
    listedDaysAgo: 7,
    priceReduction: null,
    description:
      "Like-new ranch condo with a den, two bedrooms and two full baths. Hardwood in the great room, kitchen with cherry cabinets, granite and a breakfast nook, and a primary suite with soaking tub and separate shower. Two-car garage with epoxy floor. Patio with retractable awning. Professionally managed association with strong reserves. Furnace, AC and water heater all serviced annually with records available.",
    features: ["central_air", "garage_2_or_more", "single_story", "den", "patio", "hardwood_floors"],
    photos: [
      "exterior-b",
      "exterior-c",
      "living-a",
      "kitchen-a",
      "kitchen-b",
      "bedroom-a",
      "bath-a",
      "balcony-a",
    ],
  },
  {
    slug: "ravensmoor-ct-1c",
    area: "harborview",
    status: "for_sale",
    line: "305 Ravensmoor Ct",
    unit: "Unit 1C",
    place: PAINESVILLE,
    rawType: "condos",
    price: 168_000,
    beds: 1,
    baths: 1,
    sqft: 860,
    yearBuilt: 1985,
    stories: 1,
    garageSpaces: 1,
    hoa: 175,
    tax: 2_140,
    listedDaysAgo: 26,
    priceReduction: null,
    description:
      "Ground-floor one-bedroom with a walkout to a private patio and small garden. Fresh paint, new carpet in the bedroom and a kitchen with newer counters and a dishwasher. Washer and dryer in the unit. Detached garage space included. Low HOA covers exterior, snow and lawn; the roof was replaced by the association in 2018. River overlook trail at the end of the street. Great starter home or downsizer with almost no stairs.",
    features: ["ground_floor", "walkout", "laundry_in_unit", "garage_1_or_more"],
    photos: ["exterior-a", "living-a", "kitchen-b", "bedroom-b", "bath-a", "balcony-a"],
  },

  // ---- Outside the default budget: comp pool only ----
  {
    slug: "brindlewood-ct-3",
    area: "oldDepot",
    status: "for_sale",
    line: "3 Brindlewood Ct",
    unit: "Unit 3",
    place: PAINESVILLE,
    rawType: "condos",
    price: 119_900,
    beds: 1,
    baths: 1,
    sqft: 650,
    yearBuilt: 1962,
    stories: 1,
    garageSpaces: null,
    hoa: 140,
    tax: 1_520,
    listedDaysAgo: 112,
    priceReduction: 9_100,
    description:
      "Cash buyers only: the building is not currently approved for most loan programs because of pending litigation between the association and the original builder. Small one-bedroom with original kitchen and bath, window air conditioner and a wall heater. Needs flooring and paint throughout. Shared laundry in the basement. Street parking only. HOA includes water and trash. Priced for an investor or a buyer comfortable with the risk; details of the lawsuit available to serious buyers.",
    features: ["cash_only", "as_is", "street_parking"],
    photos: ["exterior-c", "living-b", "kitchen-a", "bedroom-b", "bath-b"],
  },
  {
    slug: "glenhaven-pointe-402",
    area: "quarryHill",
    status: "for_sale",
    line: "402 Glenhaven Pointe",
    unit: null,
    place: CONCORD,
    rawType: "condos",
    price: 274_900,
    beds: 3,
    baths: 2.5,
    sqft: 1_600,
    yearBuilt: 2008,
    stories: 2,
    garageSpaces: 2,
    hoa: 380,
    tax: 4_200,
    listedDaysAgo: 21,
    priceReduction: null,
    description:
      "Premium end-unit condo backing to woods. Two-story foyer, open kitchen with quartz island and gas range, great room with stone fireplace, a first-floor primary suite and two bedrooms upstairs. Finished lower level with a wet bar and a third full bath rough-in. Two-car attached garage with storage. Community pool and walking paths. Professionally managed association with healthy reserves. Furnace and air conditioner replaced in 2022.",
    features: ["central_air", "fireplace", "garage_2_or_more", "finished_basement", "pool", "end_unit"],
    photos: ["exterior-a", "exterior-b", "living-a", "kitchen-a", "bedroom-a", "bedroom-b", "bath-a", "bath-b"],
  },
  {
    slug: "lakemist-shores-6",
    area: "lakeshore",
    status: "for_sale",
    line: "6 Lakemist Shores",
    unit: "Unit 6",
    place: PERRY,
    rawType: "condos",
    price: 329_000,
    beds: 2,
    baths: 2,
    sqft: 1_550,
    yearBuilt: 2005,
    stories: 1,
    garageSpaces: 2,
    hoa: 410,
    tax: 4_100,
    listedDaysAgo: 37,
    priceReduction: null,
    description:
      "Lake-view condo with a wall of windows and a wide deck facing the water. Kitchen and both baths renovated in 2021, with heated floors in the primary bath. Two-car attached garage. The association maintains the bluff stairs down to a private beach and is funding shoreline protection over the next five years, which is part of why the fee is high. A bluff erosion study is available on request. Rare offering in this small community.",
    features: ["lake_view", "deck", "garage_2_or_more", "renovated", "private_beach"],
    photos: ["exterior-b", "living-b", "kitchen-b", "bedroom-a", "bath-a", "balcony-a"],
  },

  // ---- Wrong property type ----
  {
    slug: "pennywhistle-ln-14",
    area: "mapleRidge",
    status: "for_sale",
    line: "14 Pennywhistle Ln",
    unit: null,
    place: MENTOR,
    rawType: "townhomes",
    price: 214_900,
    beds: 3,
    baths: 1.5,
    sqft: 1_480,
    yearBuilt: 1978,
    stories: 2,
    garageSpaces: 1,
    hoa: 160,
    tax: 3_090,
    listedDaysAgo: 15,
    priceReduction: null,
    description:
      "Fee-simple townhome with three bedrooms, a fenced backyard and an attached one-car garage. Main level has a living room, eat-in kitchen with newer appliances and an updated half bath; upstairs are three bedrooms and the original full bath. New roof in 2021. Small HOA covers common-area mowing only; owners handle their own snow and exterior. Close to schools, the rec center and the freeway. Basement storage and laundry.",
    features: ["fenced_yard", "garage_1_or_more"],
    photos: ["exterior-a", "living-a", "kitchen-a", "bedroom-a", "bath-b"],
  },
  {
    slug: "orchard-crest-ct-5",
    area: "orchardPark",
    status: "for_sale",
    line: "5 Orchard Crest Ct",
    unit: null,
    place: MADISON,
    rawType: "townhomes",
    price: 189_500,
    beds: 2,
    baths: 1.5,
    sqft: 1_220,
    yearBuilt: 1997,
    stories: 2,
    garageSpaces: 1,
    hoa: 150,
    tax: 2_560,
    listedDaysAgo: 30,
    priceReduction: null,
    description:
      "Two-bedroom townhome with a loft, a one-car garage and a patio facing the old orchard. Kitchen with pantry and newer appliances, living room with ceiling fan and a half bath on the main level. Upstairs are two bedrooms, the loft and a full bath. The owner maintains the roof and exterior under this association, which keeps the monthly fee low. Furnace 2017. Quiet location close to the village and the lake.",
    features: ["garage_1_or_more", "patio", "loft"],
    photos: ["exterior-c", "living-b", "kitchen-b", "bedroom-b", "bath-a"],
  },
  {
    slug: "hollowbrook-rd-77",
    area: "quarryHill",
    status: "for_sale",
    line: "77 Hollowbrook Rd",
    unit: null,
    place: CONCORD,
    rawType: "single_family",
    price: 239_000,
    beds: 3,
    baths: 1.5,
    sqft: 1_350,
    yearBuilt: 1968,
    stories: 1,
    garageSpaces: 2,
    hoa: null,
    tax: 3_310,
    listedDaysAgo: 10,
    priceReduction: null,
    description:
      "Brick ranch on a half-acre lot with a two-car garage, a full basement and a large, level backyard. Hardwood floors in the living room and bedrooms, an updated kitchen with newer cabinets, and the original 1960s bath. Furnace 2016, roof 2014. No HOA. Mature trees, a garden shed and a long driveway. Convenient to the township park and shopping, with a short drive to the freeway.",
    features: ["basement", "garage_2_or_more", "hardwood_floors", "no_hoa"],
    photos: ["exterior-a", "exterior-b", "living-a", "kitchen-a", "bedroom-a", "bath-a"],
  },

  // ---- Under contract: comp pool only ----
  {
    slug: "saltmarsh-ct-9",
    area: "harborview",
    status: "pending",
    line: "9 Saltmarsh Ct",
    unit: "Unit 9",
    place: FAIRPORT,
    rawType: "condos",
    price: 184_900,
    beds: 2,
    baths: 1.5,
    sqft: 1_080,
    yearBuilt: 1986,
    stories: 2,
    garageSpaces: 1,
    hoa: 245,
    tax: 2_410,
    listedDaysAgo: 18,
    priceReduction: null,
    description:
      "Pending sale, backup offers welcome. Two-story condo steps from the harbor with an updated kitchen, two bedrooms, one and a half baths and an attached garage. The association replaced the siding and gutters in 2020 and has no assessments planned. Patio off the living room, laundry in the lower level and a storage closet in the garage. Walk to the beach, the marina and the small downtown.",
    features: ["garage_1_or_more", "updated_kitchen"],
    photos: ["exterior-c", "living-a", "kitchen-b", "bedroom-a", "bath-b"],
  },

  // ---- Outside the default 10-mile radius ----
  {
    slug: "aldergrove-commons-12",
    area: "mapleRidge",
    status: "for_sale",
    line: "12 Aldergrove Commons",
    unit: "Unit 12",
    place: WILLOUGHBY,
    rawType: "condos",
    price: 199_900,
    beds: 2,
    baths: 2,
    sqft: 1_150,
    yearBuilt: 1997,
    stories: 1,
    garageSpaces: 1,
    hoa: 300,
    tax: 3_150,
    listedDaysAgo: 11,
    priceReduction: null,
    description:
      "Second-floor two-bedroom near the downtown shops with an attached garage, a gas fireplace and a balcony overlooking the courtyard. The kitchen was updated with stainless appliances and new counters. Split-bedroom layout with two full baths. HOA includes water, the clubhouse and the community pool. Close to the commuter routes and the river trail. Well-managed complex with a strong owner-occupancy rate.",
    features: ["garage_1_or_more", "fireplace", "balcony", "pool"],
    photos: ["exterior-b", "living-a", "kitchen-a", "bedroom-b", "bath-a", "balcony-a"],
  },
  {
    slug: "bayberry-landing-3",
    area: "orchardPark",
    status: "for_sale",
    line: "3 Bayberry Landing",
    unit: null,
    place: GENEVA,
    rawType: "condos",
    price: 172_000,
    beds: 2,
    baths: 2,
    sqft: 1_100,
    yearBuilt: 2000,
    stories: 1,
    garageSpaces: 1,
    hoa: 220,
    tax: 2_330,
    listedDaysAgo: 44,
    priceReduction: null,
    description:
      "Ranch condo with an attached garage, two bedrooms and two full baths, close to the wineries and the lake. Newer carpet and paint, with an original kitchen that is clean and functional. Patio backs to a tree line for privacy. HOA covers lawn, snow and exterior maintenance. Quiet community of mostly owner-occupants. Easy access to the interstate and the state park beaches.",
    features: ["garage_1_or_more", "single_story", "patio"],
    photos: ["exterior-a", "living-b", "kitchen-b", "bedroom-a", "bath-b"],
  },

  // ---- Location withheld by the seller ----
  {
    slug: "cindervale-ct-2",
    area: "lakeshore",
    status: "for_sale",
    line: "Address withheld",
    unit: null,
    place: PAINESVILLE,
    rawType: "condos",
    price: 179_000,
    beds: 2,
    baths: 1,
    sqft: 980,
    yearBuilt: 1982,
    stories: 1,
    garageSpaces: 1,
    hoa: 225,
    tax: 2_300,
    listedDaysAgo: 6,
    priceReduction: null,
    description:
      "The seller has asked that the exact address be withheld until a showing is scheduled. Two-bedroom first-floor condo with an attached garage, newer windows and a remodeled bath with a walk-in shower. Kitchen with oak cabinets and newer appliances. Laundry hookups in the unit. HOA covers water, trash, snow and lawn. Contact the listing agent for the address and showing instructions.",
    features: ["garage_1_or_more", "ground_floor"],
    photos: ["exterior-c", "living-a", "kitchen-a", "bedroom-a", "bath-a"],
  },
];

interface SoldSpec {
  slug: string;
  line: string;
  place: SampleCity;
  rawType: RawType;
  price: number;
  beds: number;
  baths: number;
  sqft: number | null;
  yearBuilt: number;
  hoa: number | null;
  soldDaysAgo: number;
}

const SOLD_SPECS: readonly SoldSpec[] = [
  {
    slug: "sold-larkspur-commons-1a",
    line: "412 Larkspur Commons Dr Unit 1A",
    place: PAINESVILLE,
    rawType: "condos",
    price: 176_000,
    beds: 2,
    baths: 2,
    sqft: 1_120,
    yearBuilt: 1998,
    hoa: 265,
    soldDaysAgo: 64,
  },
  {
    slug: "sold-wexmoor-court-212",
    line: "88 Wexmoor Ct Unit 212",
    place: MENTOR,
    rawType: "condos",
    price: 228_000,
    beds: 2,
    baths: 2,
    sqft: 1_380,
    yearBuilt: 2006,
    hoa: 310,
    soldDaysAgo: 101,
  },
  {
    slug: "sold-bellwether-pointe-105",
    line: "940 Bellwether Pointe Unit 105",
    place: CONCORD,
    rawType: "condos",
    price: 214_500,
    beds: 2,
    baths: 2,
    sqft: 1_300,
    yearBuilt: 2004,
    hoa: 360,
    soldDaysAgo: 38,
  },
  {
    slug: "sold-ambergate-dr-3",
    line: "2215 Ambergate Dr Unit 3",
    place: MADISON,
    rawType: "condos",
    price: 159_000,
    beds: 2,
    baths: 2,
    sqft: 1_090,
    yearBuilt: 1992,
    hoa: 195,
    soldDaysAgo: 150,
  },
];

// ---------------------------------------------------------------------------
// Accessors
// ---------------------------------------------------------------------------

const ID_PREFIX = "sample:";
const DAY_MS = 86_400_000;
const AREA_BY_ID = new Map(SPECS.map((s) => [`${ID_PREFIX}${s.slug}`, s.area]));

function isoDaysAgo(now: Date, days: number): string {
  return new Date(now.getTime() - days * DAY_MS).toISOString().slice(0, 10);
}

function photoPath(name: DemoPhoto): string {
  return `/demo/photos/${name}.svg`;
}

/** Every sample listing as a source would return it, with dates resolved against `now`. */
export function sampleListings(now: Date = new Date()): SourceListing[] {
  return SPECS.map((s) => ({
    id: `${ID_PREFIX}${s.slug}`,
    source: "sample",
    sourceId: s.slug,
    url: null,
    status: s.status,
    address: {
      line: s.line,
      unit: s.unit,
      city: s.place.city,
      state: "OH",
      zip: s.place.zip,
      county: s.place.county,
      neighborhood: null,
    },
    location: COORDINATES[s.slug] ?? null,
    price: s.price,
    propertyType: classifyPropertyType(s.rawType),
    rawPropertyType: s.rawType,
    beds: s.beds,
    baths: s.baths,
    sqft: s.sqft,
    lotSqft: null,
    yearBuilt: s.yearBuilt,
    stories: s.stories,
    garageSpaces: s.garageSpaces,
    hoaFeeMonthly: s.hoa,
    taxAnnual: s.tax,
    listDate: isoDaysAgo(now, s.listedDaysAgo),
    daysOnMarket: s.listedDaysAgo,
    priceReduction: s.priceReduction,
    description: s.description,
    features: [...s.features],
    photos: s.photos.map(photoPath),
    photoCount: s.photos.length,
    detailsComplete: true,
    brokerage: SAMPLE_BROKERAGE,
    fetchedAt: now.toISOString(),
  }));
}

/** Fictional recent sales near the sample listings. */
export function sampleSoldComps(now: Date = new Date()): SoldComp[] {
  return SOLD_SPECS.flatMap((s) => {
    const location = COORDINATES[s.slug];
    if (!location) return [];
    return [
      {
        id: `${ID_PREFIX}${s.slug}`,
        address: s.line,
        city: s.place.city,
        price: s.price,
        sqft: s.sqft,
        beds: s.beds,
        baths: s.baths,
        yearBuilt: s.yearBuilt,
        hoaFeeMonthly: s.hoa,
        propertyType: classifyPropertyType(s.rawType),
        location,
        soldDate: isoDaysAgo(now, s.soldDaysAgo),
      },
    ];
  });
}

/** True for ids of bundled sample listings (not merely anything starting with "sample:"). */
export function isSampleListingId(id: string): boolean {
  return AREA_BY_ID.has(id);
}

/** The fictional demo area a sample listing belongs to; null for any other id. */
export function sampleAreaForListing(id: string): AreaResolution | null {
  const areaId = AREA_BY_ID.get(id);
  return areaId ? { area: SAMPLE_AREAS[areaId], tractGeoid: null } : null;
}
