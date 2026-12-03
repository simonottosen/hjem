// The mirror of TestCompsDistanceIsIsotropic in comps_test.go. This file
// recomputes comps in the browser from the same payload the server computed
// them from, so the two have to weight distance the same way or one address
// gets two valuations depending on which one the UI happens to show.

import { expect, it } from "vitest";
import {
  adjustedPremium,
  agePremium,
  computeAdjustedEstimate,
  computeCompsBenchmark,
  computeCompsEstimate,
  compWeights,
  saleKey,
  shareBelow,
  soldBeforeBuilt,
} from "./compute";
import type { Address, Sale } from "./types";

const ORIGIN_LAT = 55.6761; // Copenhagen
const ORIGIN_LON = 12.5683;
const METRE = 1 / 111195; // degrees of latitude
// A degree of longitude is shorter than a degree of latitude by cos(lat).
const EAST_METRE = METRE / Math.cos((ORIGIN_LAT * Math.PI) / 180);

// Crossed over, because `lat` carries the x the server put there and `long`
// carries the y. Writing them straight through would let the test agree with a
// reader that takes the field names at face value.
function at(lat: number, lon: number): Address {
  return {
    full_txt: "", street_name: "", street_number: "", floor: null, door: null,
    zipcode: "1666", municipality_code: "101",
    lat: lon, long: lat,
    building_size: 100, property_size: 0, basement_size: 0,
    rooms: 3, built_year: 1932,
    monthly_owner_expense_dkk: 0, energy_marking: "",
  };
}

function sale(addr_idx: number, amount: number): Sale {
  return { addr_idx, amount, sq_meters: 100, rooms: 3, build_year: 1932,
    when: "2024-05-01T00:00:00Z" };
}

// Four comps the same distance away, two along each axis and priced
// differently by axis. Distance is the only weight that can separate them, so
// an isotropic one has to return the midpoint. Reading the coordinates in the
// order they are named stretches east-west by 1.77x and lands at 38,167.
it("weights comps by true distance, not by one stretched along a single axis", () => {
  const addresses = [
    at(ORIGIN_LAT, ORIGIN_LON),
    at(ORIGIN_LAT + 250 * METRE, ORIGIN_LON),
    at(ORIGIN_LAT - 250 * METRE, ORIGIN_LON),
    at(ORIGIN_LAT, ORIGIN_LON + 250 * EAST_METRE),
    at(ORIGIN_LAT, ORIGIN_LON - 250 * EAST_METRE),
  ];
  const sales = [
    sale(1, 3_000_000), sale(2, 3_000_000), // 30,000 kr/m², north and south
    sale(3, 5_000_000), sale(4, 5_000_000), // 50,000 kr/m², east and west
  ];
  // One priced year, equal to neither side, so the market adjustment is the
  // identity for every comp and cannot skew the average.
  const globalStats = { "2024-01-01T00:00:00Z": { mean: 40000, std: 0, n: 4 } };

  const est = computeCompsEstimate(addresses[0], addresses, sales, globalStats);

  expect(est).not.toBeNull();
  expect(est!.sqm_price).toBeGreaterThan(39600);
  expect(est!.sqm_price).toBeLessThan(40400);
});

// The mirror of TestCompsBenchmarkAsOfAPastDate.
it("prices the neighbours as of a past date, from the sales nearest it", () => {
  const addresses = [0, 1, 2, 3, 4].map((i) => at(ORIGIN_LAT + i * 10 * METRE, ORIGIN_LON));
  const sold = (addr_idx: number, amount: number, year: number): Sale => ({
    ...sale(addr_idx, amount),
    when: `${year}-06-01T00:00:00Z`,
  });
  // Each sold at exactly its year's mean, so adjusted to any year every comp
  // is worth that year's mean and the benchmark has no spread.
  const sales = [
    sold(1, 2_000_000, 2014), sold(2, 2_000_000, 2014),
    sold(3, 4_000_000, 2024), sold(4, 4_000_000, 2024),
  ];
  const globalStats = {
    "2014-01-01T00:00:00Z": { mean: 20000, std: 0, n: 2 },
    "2024-01-01T00:00:00Z": { mean: 40000, std: 0, n: 2 },
  };

  const then = computeCompsBenchmark(addresses[0], addresses, sales, globalStats, Date.UTC(2014, 8, 1));

  expect(then).not.toBeNull();
  expect(then!.sqmPrice).toBeCloseTo(20000, 0);
  expect(then!.logSpread).toBeLessThan(1e-9);
  expect(then!.comps[0].weight).toBeGreaterThan(10 * then!.comps[3].weight);
  expect(shareBelow(then!, 20001)).toBeCloseTo(1);
  expect(shareBelow(then!, 20000)).toBe(0);
});

// The mirror of TestSoldBeforeBuiltIsLeftOut.
it("leaves out a sale of the house that stood before the one there now", () => {
  const addresses = [0, 1, 2, 3, 4].map((i) => ({ ...at(ORIGIN_LAT + i * 10 * METRE, ORIGIN_LON), built_year: 2020 }));
  const sold = (addr_idx: number, amount: number, build_year: number): Sale => ({
    ...sale(addr_idx, amount), build_year, when: "2024-06-01T00:00:00Z",
  });
  const sales = [
    sold(1, 4_000_000, 2020), sold(2, 4_000_000, 2020), sold(3, 4_000_000, 2024),
    sold(4, 1_000_000, 2025), // sold in 2024, the house on the plot built in 2025
  ];

  // The server's mean for 2024, which leaves the sale out too.
  const global = { "2024-01-01T00:00:00Z": { mean: 40000, std: 0, n: 3 } };

  const b = computeCompsBenchmark(addresses[0], addresses, sales, global, Date.UTC(2024, 8, 1));
  expect(b!.comps).toHaveLength(3);
  expect(b!.sqmPrice).toBeCloseTo(40000, 6);
});

it("does not hold the home against a sale of the house that stood before it", () => {
  const { addresses, globalStats } = boughtCheap();
  const sales = [
    { ...sale(0, 3_280_000), build_year: 2025 }, // the home, rebuilt after this sale
    sale(1, 4_000_000), sale(2, 4_000_000), sale(3, 4_000_000), sale(4, 4_000_000),
  ];

  expect(computeAdjustedEstimate(addresses[0], addresses, sales, globalStats, {})).toBeNull();
  const est = computeAdjustedEstimate(addresses[0], addresses, sales, globalStats, { then: 2, today: 4 });
  expect(est!.purchase).toBeNull();
  expect(est!.premium).toBeCloseTo(0.861 * 0.5 * 0.08);
});

// The numbers TestAdjustedPremium in comps_test.go asserts too.
it("keeps three tenths of the gap at purchase, less the condition then, plus the condition today", () => {
  const spread = 0.2;
  const gap = Math.log(0.82); // bought 18 % under the neighbours

  expect(adjustedPremium(spread, gap)).toBeCloseTo(-0.0595, 3);
  expect(adjustedPremium(spread, gap, 2, 4)).toBeCloseTo(0.0524, 3);
  expect(adjustedPremium(spread, gap, 2, 2)).toBeCloseTo(-0.1198, 3);
  expect(adjustedPremium(spread, null, undefined, 4)).toBeCloseTo(0.0861, 3);
  expect(adjustedPremium(spread, null, 3)).toBe(0);
  expect(adjustedPremium(spread, -2)).toBeCloseTo(-0.15);
  expect(adjustedPremium(0.01, null, undefined, 5)).toBeCloseTo(1.755 * 0.5 * 0.08);
  expect(adjustedPremium(0.9, null, undefined, 5)).toBeCloseTo(1.755 * 0.5 * 0.25);
});

// A home bought 18 % under neighbours that all sold at 40,000 kr/m², now and
// then. With no spread among them the condition steps are at their lower
// limit, 0.08.
function boughtCheap() {
  const addresses = [0, 1, 2, 3, 4].map((i) => at(ORIGIN_LAT + i * 10 * METRE, ORIGIN_LON));
  const sales = [
    sale(0, 3_280_000),
    sale(1, 4_000_000), sale(2, 4_000_000), sale(3, 4_000_000), sale(4, 4_000_000),
  ];
  const globalStats = { "2024-01-01T00:00:00Z": { mean: 40000, std: 0, n: 5 } };
  return { addresses, sales, globalStats };
}

it("blends the neighbours and the home's own purchase when nothing is answered", () => {
  const { addresses, sales, globalStats } = boughtCheap();

  const est = computeAdjustedEstimate(addresses[0], addresses, sales, globalStats, {});

  expect(est!.typical).toBe(4_000_000);
  expect(est!.purchase!.typical).toBe(4_000_000);
  expect(est!.purchase!.gap).toBeCloseTo(Math.log(0.82));
  expect(est!.purchase!.shareBelow).toBe(0);
  // Three tenths of the gap in log terms: 4,000,000 × 0.82^0.3.
  expect(est!.value).toBe(Math.round(4_000_000 * Math.pow(0.82, 0.3)));
  expect(est!.shareBelow).toBe(0);
});

it("moves the estimate by the two condition answers", () => {
  const { addresses, sales, globalStats } = boughtCheap();

  const est = computeAdjustedEstimate(addresses[0], addresses, sales, globalStats, { then: 2, today: 4 });

  const step = 0.861 * 0.5 * 0.08;
  expect(est!.conditionThen).toBeCloseTo(-step);
  expect(est!.conditionToday).toBeCloseTo(step);
  expect(est!.kept).toBeCloseTo(0.3 * (Math.log(0.82) + step));
  expect(est!.premium).toBeCloseTo(est!.kept + est!.conditionToday);
  expect(est!.value).toBe(Math.round(4_000_000 * Math.exp(est!.premium)));
});

// The numbers TestAgePremium in comps_test.go asserts too.
it("lifts a young house by its measured age premium until its condition is answered", () => {
  const ages: [number, number][] = [[-1, 0], [0, 0.058], [5, 0.058], [6, 0.036], [10, 0.036], [15, 0.026], [25, 0.012], [26, 0]];
  for (const [age, want] of ages) expect(agePremium(age)).toBe(want);

  const gap = Math.log(0.82);
  expect(adjustedPremium(0.2, null, undefined, undefined, undefined, 4)).toBeCloseTo(0.058, 9);
  expect(adjustedPremium(0.2, null, undefined, 3, undefined, 4)).toBe(0);
  expect(adjustedPremium(0.2, gap, undefined, undefined, 1, 12)).toBeCloseTo(0.026 + 0.3 * (gap - 0.058), 9);

  // A house from 2020 with no sale of its own, seen in 2024.
  const { addresses, sales, globalStats } = boughtCheap();
  const home = { ...addresses[0], built_year: 2020 };
  const now = Date.UTC(2024, 8, 1);
  const est = computeAdjustedEstimate(home, addresses, sales.slice(1), globalStats, {}, now);
  expect(est!.premium).toBeCloseTo(0.058, 9);
  expect(est!.ageFrom).toBe(2020);
  const answered = computeAdjustedEstimate(home, addresses, sales.slice(1), globalStats, { today: 3 }, now);
  expect(answered!.premium).toBe(0);
  expect(answered!.ageFrom).toBeNull();
});

// The mirror of TestSoldAsPlotIsLeftOut.
it("leaves out a sale in its house's build year priced far under the year's level", () => {
  const addresses = [0, 1, 2, 3, 4].map((i) => ({ ...at(ORIGIN_LAT + i * 10 * METRE, ORIGIN_LON), built_year: 2024 }));
  const sold = (addr_idx: number, amount: number): Sale => ({
    ...sale(addr_idx, amount), build_year: 2024, when: "2024-06-01T00:00:00Z",
  });
  const sales = [sold(1, 4_000_000), sold(2, 4_000_000), sold(3, 4_000_000), sold(4, 1_000_000)];
  const globalStats = { "2024-01-01T00:00:00Z": { mean: 40000, std: 0, n: 4 } };

  const b = computeCompsBenchmark(addresses[0], addresses, sales, globalStats, Date.UTC(2024, 8, 1));
  expect(b!.comps).toHaveLength(3);
  expect(b!.sqmPrice).toBeCloseTo(40000, 6);
  expect(soldBeforeBuilt(sales[0], addresses[1], globalStats)).toBe(false);
  expect(soldBeforeBuilt(sales[3], addresses[4], globalStats)).toBe(true);
});

it("adjusts a home with no sale of its own only once its condition today is answered", () => {
  const { addresses, sales, globalStats } = boughtCheap();
  const neighbours = sales.slice(1);

  expect(computeAdjustedEstimate(addresses[0], addresses, neighbours, globalStats, { then: 2 })).toBeNull();

  const est = computeAdjustedEstimate(addresses[0], addresses, neighbours, globalStats, { then: 2, today: 5 });
  expect(est!.purchase).toBeNull();
  expect(est!.premium).toBeCloseTo(1.755 * 0.5 * 0.08);
  expect(est!.shareBelow).toBeCloseTo(1);
});

// The page's own: the sales table says how much each sale counts, so each
// comp knows which sale it is.
it("says how much each sale counts, against the one that counts most", () => {
  const addresses = [0, 1, 2, 3].map((i) => ({ ...at(ORIGIN_LAT + i * 10 * METRE, ORIGIN_LON), built_year: 2020 }));
  const sold = (addr_idx: number, when: string): Sale => ({ ...sale(addr_idx, 4_000_000), build_year: 2020, when });
  const sales = [sold(1, "2024-06-01T00:00:00Z"), sold(2, "2024-06-01T00:00:00Z"), sold(3, "2022-06-01T00:00:00Z")];
  const global = {
    "2024-01-01T00:00:00Z": { mean: 40000, std: 0, n: 2 },
    "2022-01-01T00:00:00Z": { mean: 40000, std: 0, n: 1 },
  };

  const weights = compWeights(computeCompsBenchmark(addresses[0], addresses, sales, global, Date.UTC(2024, 8, 1))!);

  expect(weights.size).toBe(3);
  // The nearest of the two recent sales counts most; the older one least.
  expect(weights.get(saleKey(1, "2024-06-01T00:00:00Z"))).toBe(1);
  expect(weights.get(saleKey(2, "2024-06-01T00:00:00Z"))!).toBeLessThan(1);
  expect(weights.get(saleKey(3, "2022-06-01T00:00:00Z"))!).toBeLessThan(weights.get(saleKey(2, "2024-06-01T00:00:00Z"))!);
});
