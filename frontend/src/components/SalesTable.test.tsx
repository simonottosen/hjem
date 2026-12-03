// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { SalesTable } from "./SalesTable";
import { saleKey } from "@/lib/compute";
import { address, response } from "@/test/fixtures";

afterEach(cleanup);

const sale = (addr_idx: number, when: string) => ({ addr_idx, amount: 3_000_000, sq_meters: 100, rooms: 4, build_year: 1930, when });

// The table opens on what the section is about: the sales the estimate rests
// on, heaviest first, and after them the ones that count for nothing.
it("lists the sales that count most first, with how much each counts", () => {
  const data = response({
    addresses: [address(), address({ full_txt: "Nyvej 2" }), address({ full_txt: "Tungvej 3" }), address({ full_txt: "Letvej 4" })],
    sales: [sale(1, "2026-05-01T00:00:00Z"), sale(2, "2020-05-01T00:00:00Z"), sale(3, "2024-05-01T00:00:00Z")],
  });
  const weights = new Map([
    [saleKey(2, "2020-05-01T00:00:00Z"), 1],
    [saleKey(3, "2024-05-01T00:00:00Z"), 0.4],
  ]);
  render(<SalesTable data={data} weights={weights} excludedAddrs={new Set()} onToggleExcluded={vi.fn()} />);

  const table = within(screen.getByRole("table"));
  expect(table.getByText("Vægt")).toBeTruthy();
  const rows = table.getAllByRole("row").slice(1);
  expect(rows.map((r) => within(r).getAllByRole("cell")[1].textContent)).toEqual(["Tungvej 3", "Letvej 4", "Nyvej 2"]);
  expect(within(rows[0]).getByRole("img", { name: "Tæller 100 % af det salg, der tæller mest" })).toBeTruthy();
  expect(within(rows[1]).getByRole("img", { name: "Tæller 40 % af det salg, der tæller mest" })).toBeTruthy();
  expect(within(rows[2]).queryByRole("img")).toBeNull();
});
