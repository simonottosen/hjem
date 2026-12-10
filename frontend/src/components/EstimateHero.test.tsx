// @vitest-environment jsdom

import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EstimateHero } from "./EstimateHero";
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
  value: 4_512_345,
  low: 4_100_000,
  high: 4_900_000,
  sqmPrice: 45_123,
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

it("leads with the estimate adjusted for the home, rounded, and its interval", () => {
  render(<EstimateHero data={response({ comps_estimate })} adjusted={adjusted} />);

  expect(screen.getByText("~4,51 mio. kr")).toBeTruthy();
  expect(screen.getByText("Estimeret værdi i dag, justeret for din boligs stand")).toBeTruthy();
  expect(screen.getByRole("img", { name: "Bedste estimerede interval: 4.100.000 kr–4.900.000 kr" })).toBeTruthy();
  expect(screen.getByText("Høj tillid · 12 sammenlignelige boliger")).toBeTruthy();
  expect(screen.getByText("100 m² · 4 vær. · fra 1930 · energimærke C")).toBeTruthy();
  // Per m², which is what compares between homes: the figure and its range.
  expect(screen.getByText(/^45\.123 kr\/m²/).textContent).toBe("45.123 kr/m² × 100 m²");
  expect(screen.getByText("41.000 kr/m²")).toBeTruthy();
  expect(screen.getByText("49.000 kr/m²")).toBeTruthy();
});

it("leads with comparable sales when there is nothing to adjust by", () => {
  render(<EstimateHero data={response({ comps_estimate })} adjusted={null} />);

  expect(screen.getByText("~4,00 mio. kr")).toBeTruthy();
  expect(screen.getByText(/^40\.000 kr\/m²/).textContent).toBe("40.000 kr/m² × 100 m²");
  expect(screen.getByText("Estimeret værdi i dag, ud fra sammenlignelige salg")).toBeTruthy();
});

it("says so when there is too little to estimate from", () => {
  render(<EstimateHero data={response()} adjusted={null} />);

  expect(screen.getByText("Ikke nok data")).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
});

it("holds the estimate against the home's latest sale", () => {
  const sales = [{ addr_idx: 0, amount: 2_000_000, sq_meters: 100, rooms: 4, build_year: 1930, when: "2016-03-01T00:00:00Z" }];
  render(<EstimateHero data={response({ comps_estimate, sales })} adjusted={null} />);

  expect(
    screen.getByText(/Seneste salg: 2\.000\.000 kr \(20\.000 kr\/m²\), 1\. mar\. 2016\. Estimatet ligger 100 % over\./)
  ).toBeTruthy();
});

// The old house's price says nothing about the new one, so nothing is
// measured against it.
it("does not hold the estimate against a sale of the house that stood before", () => {
  const sales = [{ addr_idx: 0, amount: 2_000_000, sq_meters: 100, rooms: 4, build_year: 2022, when: "2019-02-26T00:00:00Z" }];
  render(<EstimateHero data={response({ comps_estimate, sales })} adjusted={null} />);

  expect(screen.getByText(/før det nuværende hus fra 2022/)).toBeTruthy();
  // Nor is it given per m²: the old house's price over the new one's area.
  expect(screen.getByText(/Seneste salg:/).textContent).not.toMatch(/kr\/m²/);
  expect(screen.queryByText(/Estimatet ligger/)).toBeNull();
});

// The range is the comps' spread, which on earlier sales held about half of
// the prices. The page says so one press away, not under the figure.
it("explains what the interval holds behind its info button", () => {
  render(<EstimateHero data={response({ comps_estimate })} adjusted={adjusted} />);

  expect(screen.queryByText(/halvdelen/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Om intervallet" }));
  expect(screen.getByRole("dialog").textContent).toMatch(/omkring halvdelen af de faktiske priser inden for intervallet/);
});
