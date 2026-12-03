import { expect, it } from "vitest";
import { inRange, marketSentence, marketSeries, ownSalePoints, presetRange } from "./market";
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
