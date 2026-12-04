// @vitest-environment jsdom

import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { EstimateMethods } from "./EstimateMethods";
import { response } from "@/test/fixtures";

afterEach(cleanup);

const comps_estimate = {
  value: 4_000_000,
  sqm_price: 40_000,
  low: 3_600_000,
  high: 4_400_000,
  confidence: "high" as const,
  num_comps: 12,
};

const adjusted = {
  value: 4_500_000,
  low: 4_100_000,
  high: 4_900_000,
  sqmPrice: 45_000,
  typicalSqm: 40_000,
  typical: 4_000_000,
  premium: 0.12,
  kept: 0.1,
  conditionThen: 0,
  conditionToday: 0.02,
  ageFrom: null,
  shareBelow: 0.7,
  purchase: null,
};

const sqmeters = { global: { "2026-01-01T00:00:00Z": { mean: 35_000, std: 0, n: 9 } }, projections: [] };

it("gives each method its exact figure, the adjusted one first", () => {
  render(<EstimateMethods data={response({ comps_estimate, sqmeters })} adjusted={adjusted} />);

  const labels = screen.getAllByRole("img").map((bar) => bar.getAttribute("aria-label"));
  expect(labels).toEqual([
    "Justeret for din boligs stand: 4.500.000 kr, interval 4.100.000 kr–4.900.000 kr",
    "Sammenlignelige salg: 4.000.000 kr, interval 3.600.000 kr–4.400.000 kr",
    "Simpel m²-pris: 3.500.000 kr",
  ]);
  expect(screen.getByText("~4.500.000 kr")).toBeTruthy();
  expect(screen.getByText(/40\.000 kr\/m² · høj tillid · 12 boliger/)).toBeTruthy();
  expect(screen.getByText(/35\.000 kr\/m² × 100 m²/)).toBeTruthy();
});

it("starts with comparable sales when there is nothing to adjust by", () => {
  render(<EstimateMethods data={response({ comps_estimate })} adjusted={null} />);

  expect(screen.queryByText("Justeret for din boligs stand")).toBeNull();
  expect(screen.getByText("Sammenlignelige salg")).toBeTruthy();
});

// Three outcomes, three renderings. A failed fetch used to be indistinguishable
// from a property with no public valuation, because both simply omitted the
// figure, so a Dingeo outage looked like an ordinary result.
it("says the public valuation was unavailable rather than omitting it", () => {
  render(<EstimateMethods data={response({ comps_estimate, valuation_unavailable: true })} adjusted={null} />);

  expect(screen.getByText("Gns. offentlige vurderinger")).toBeTruthy();
  expect(screen.getByText("Ikke tilgængelig")).toBeTruthy();
});

it("omits the public valuation when the property genuinely has none", () => {
  render(<EstimateMethods data={response({ comps_estimate })} adjusted={null} />);

  expect(screen.queryByText("Gns. offentlige vurderinger")).toBeNull();
  expect(screen.queryByText("Ikke tilgængelig")).toBeNull();
});

it("shows the public valuations, each of them under their mean", () => {
  const valuation = {
    adresseId: "x",
    includedEvals: [
      { name: "Skat", link: "a", value: 4_000_000 },
      { name: "Realkredit", link: "b", value: 5_000_000 },
    ],
    outlierEvals: [],
    minVal: 4_000_000,
    maxVal: 5_000_000,
    mean: 4_500_000,
    standdev: 0,
    countEvals: 2,
  };
  render(<EstimateMethods data={response({ comps_estimate, valuation })} adjusted={null} />);

  expect(
    screen.getByRole("img", { name: "Gns. offentlige vurderinger: 4.500.000 kr, interval 4.000.000 kr–5.000.000 kr" })
  ).toBeTruthy();
  expect(screen.getByText("Vis de 2 vurderinger")).toBeTruthy();
  expect(screen.getByText("Realkredit").nextSibling?.textContent).toBe("5.000.000 kr");
});
