// @vitest-environment jsdom

// The mirror of TestExcludedSalesKeepTheMarketIndex in comps_test.go, which
// has the reasoning: unticking a sale takes it out of the comps and leaves the
// yearly means the comps are market-adjusted by as the server sent them.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useFilteredData } from "./useFilteredData";
import type { Address, LookupResponse, Sale } from "@/lib/types";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 8, 1));
});
afterEach(() => {
  vi.useRealTimers();
});

function lookup(): LookupResponse {
  const addresses: Address[] = Array.from({ length: 11 }, (_, i) => ({
    full_txt: "", street_name: "", street_number: "", floor: null, door: null,
    zipcode: "1666", municipality_code: "101",
    lat: 12.5683, long: 55.6761 + i * 0.0001,
    building_size: 100, property_size: 0, basement_size: 0,
    rooms: 3, built_year: 1932,
    monthly_owner_expense_dkk: 0, energy_marking: "",
  }));
  const sale = (addr_idx: number, amount: number, when: string): Sale => ({
    addr_idx, amount, sq_meters: 100, rooms: 3, build_year: 1932, when,
  });
  const sales = [
    ...[1, 2, 3, 4, 5, 6].map((i) => sale(i, 4_000_000, "2025-06-01T00:00:00Z")),
    sale(7, 3_600_000, "2026-02-01T00:00:00Z"), sale(8, 3_600_000, "2026-03-01T00:00:00Z"),
    sale(9, 6_000_000, "2026-06-01T00:00:00Z"), sale(10, 6_000_000, "2026-07-01T00:00:00Z"),
  ];
  // What SalesStatistics makes of these sales.
  const global = {
    "2025-01-01T00:00:00Z": { mean: 40000, std: 0, n: 6 },
    "2026-01-01T00:00:00Z": { mean: 48000, std: 12000, n: 4 },
  };
  return {
    primary_idx: 0, addresses, sales, sqmeters: { global, projections: [] },
  } as unknown as LookupResponse;
}

it("takes unticked sales out of the comps but keeps the server's market index", () => {
  const data = lookup();

  const { result } = renderHook(() => useFilteredData(data, new Set([9, 10])));

  // 44,919 as in comps_test.go; recomputing the means from the sales left
  // gave 36,000, a quarter under the 48,059 of all sales.
  expect(result.current!.comps_estimate!.sqm_price).toBe(44919);
  expect(result.current!.sales).toHaveLength(8);
  expect(result.current!.sqmeters).toBe(data.sqmeters);
});
