import { expect, it } from "vitest";
import {
  inRange,
  lastYearRange,
  marketSentence,
  marketSeries,
  monthlySentence,
  monthlySeries,
  ownSalePoints,
  presetRange,
} from "./market";
import { readTimeRange } from "@/hooks/useStoredResult";
import { address, response } from "@/test/fixtures";

const global = {
  "2026-01-01T00:00:00Z": { mean: 48_000, std: 0, n: 9 },
  "2016-01-01T00:00:00Z": { mean: 30_000, std: 0, n: 14 },
  "2025-01-01T00:00:00Z": { mean: 44_000, std: 0, n: 11 },
  "2010-01-01T00:00:00Z": { mean: 0, std: 0, n: 0 },
};

it("orders the yearly means and leaves out a year without one", () => {
  const points = marketSeries(global);

  expect(points.map((p) => [p.year, p.mean, p.n])).toEqual([
    [2016, 30_000, 14],
    [2025, 44_000, 11],
    [2026, 48_000, 9],
  ]);
  expect(points[0].t).toBe(Date.UTC(2016, 6, 1));
});

it("says how far the market has moved over the years in view, and over the last", () => {
  expect(marketSentence(marketSeries(global))).toBe(
    "Kvadratmeterprisen i området er steget 60 % på 10 år, fra 30.000 til 48.000 kr/m². Fra 2025 til 2026: +9,1 %."
  );
  expect(marketSentence(marketSeries(global).slice(1).reverse().map((p, i) => ({ ...p, year: 2025 + i })))).toBe(
    "Kvadratmeterprisen i området er faldet 8,3 % på 1 år, fra 48.000 til 44.000 kr/m²."
  );
  expect(marketSentence(marketSeries(global).slice(0, 1))).toBeNull();
});

// A period starts on the first of January, so the link's months give it back
// exactly, and it keeps every year it touches.
it("cuts a period of whole years off the end of the domain", () => {
  const domain: [number, number] = [Date.UTC(1993, 4, 3), Date.UTC(2026, 8, 24)];

  expect(presetRange(5, domain)).toEqual([Date.UTC(2021, 0, 1), domain[1]]);
  expect(presetRange(null, domain)).toEqual(domain);
  expect(presetRange(50, domain)).toEqual(domain);
  expect(inRange(marketSeries(global), presetRange(5, domain)).map((p) => p.year)).toEqual([2025, 2026]);
});

it("places the home's own sales by their price per m², but not a sale of the house before", () => {
  const data = response({
    addresses: [address({ built_year: 2000 })],
    sales: [
      { addr_idx: 0, amount: 3_000_000, sq_meters: 100, rooms: 4, build_year: 2000, when: "2016-03-01T00:00:00Z" },
      { addr_idx: 0, amount: 900_000, sq_meters: 100, rooms: 4, build_year: 2000, when: "1998-03-01T00:00:00Z" },
    ],
    sqmeters: { global, projections: [] },
  });

  expect(ownSalePoints(data)).toEqual([
    { t: Date.UTC(2016, 2, 1), sqmPrice: 30_000, amount: 3_000_000, when: "2016-03-01T00:00:00Z" },
  ]);
});

it("takes the last year as the twelve months up to the latest sale, which a link carries unchanged", () => {
  const domain: [number, number] = [Date.UTC(2010, 4, 2), Date.UTC(2026, 10, 20)];
  const range = lastYearRange(domain);

  expect(range).toEqual([Date.UTC(2025, 11, 1), domain[1]]);
  // What writeTimeRange puts in the link reads back as the same period.
  expect(readTimeRange("?t=202512-202611", ...domain)).toEqual(range);
  expect(lastYearRange([Date.UTC(2026, 3, 9), domain[1]])).toEqual([Date.UTC(2026, 3, 9), domain[1]]);
});

it("averages the year's sales month by month, by the rules of the yearly means", () => {
  const sale = (addr_idx: number, amount: number, when: string) => ({
    addr_idx,
    amount,
    sq_meters: 999,
    rooms: 4,
    build_year: 0,
    when,
  });
  const data = response({
    addresses: [
      address({ building_size: 100 }),
      address({ building_size: 0 }),
      address({ building_size: 100, built_year: 2026 }),
    ],
    sales: [
      sale(0, 4_000_000, "2026-03-04T00:00:00Z"),
      sale(0, 5_000_000, "2026-03-28T00:00:00Z"),
      sale(0, 3_000_000, "2026-01-10T00:00:00Z"),
      // Outside the period.
      sale(0, 9_000_000, "2025-11-30T00:00:00Z"),
      // No registered area.
      sale(1, 9_000_000, "2026-03-10T00:00:00Z"),
      // Of the house before the one built in 2026.
      sale(2, 9_000_000, "2025-12-10T00:00:00Z"),
    ],
  });
  const points = monthlySeries(data, [Date.UTC(2025, 11, 1), Date.UTC(2026, 10, 20)]);

  // The price over the address's area, not the sale's.
  expect(points.map((p) => [p.year, p.month, p.mean, p.n])).toEqual([
    [2026, 0, 30_000, 1],
    [2026, 2, 45_000, 2],
  ]);
  expect(points[0].t).toBe(Date.UTC(2026, 0, 15));
  expect(monthlySentence(points)).toBe(
    "Det seneste år er der solgt 3 boliger i området, til i gennemsnit 40.000 kr/m². Hver prik er en måneds gennemsnit."
  );
  expect(monthlySentence([])).toBeNull();
});
