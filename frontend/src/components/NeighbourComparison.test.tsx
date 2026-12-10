// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NeighbourComparison } from "./NeighbourComparison";
import type { AdjustedEstimate } from "@/lib/compute";
import { address } from "@/test/fixtures";

afterEach(cleanup);

// Bought 18 % under the neighbours in worn condition, good today.
const RENOVATED: AdjustedEstimate = {
  value: 4_215_166,
  low: 3_500_000,
  high: 4_850_000,
  sqmPrice: 42_152,
  typicalSqm: 40_000,
  typical: 4_000_000,
  premium: 0.0524,
  kept: -0.0337,
  conditionThen: -0.0861,
  conditionToday: 0.0861,
  ageFrom: null,
  shareBelow: 0.58,
  purchase: {
    when: "2016-03-01T00:00:00Z",
    amount: 2_460_000,
    typical: 3_000_000,
    sqmPrice: 24_600,
    typicalSqm: 30_000,
    gap: Math.log(0.82),
    capped: false,
    shareBelow: 0.2,
    neighbours: [
      { gap: 0, weight: 1, addrIdx: 1, when: "2015-09-01T00:00:00Z", amount: 3_000_000, sqmPrice: 25_000, adjustedSqmPrice: 30_000 },
    ],
  },
};

it("shows the home against its neighbours at purchase and today, and how the figure is made", () => {
  render(
    <NeighbourComparison
      estimate={RENOVATED}
      typical={4_000_000}
      typicalSqm={40_000}
      condition={{ owner: true, then: 2, today: 4 }}
      onConditionChange={vi.fn()}
    />
  );

  expect(screen.getByText(/^Ved købet · /)).toBeTruthy();
  expect(screen.getByText("2.460.000 kr")).toBeTruthy();
  // The home and its neighbours per m² too, which is what compares.
  expect(screen.getByText("· 24.600 kr/m²")).toBeTruthy();
  expect(screen.getByText("· 42.152 kr/m²")).toBeTruthy();
  expect(screen.getByText(/dengang \(~3\.000\.000 kr, 30\.000 kr\/m²\)/)).toBeTruthy();
  expect(screen.getByText(/naboer \(~4\.000\.000 kr, 40\.000 kr\/m²\)/)).toBeTruthy();
  expect(screen.getByText(/18 % under sammenlignelige naboer dengang/)).toBeTruthy();
  expect(screen.getByText(/dyrere end 20 % af dem/)).toBeTruthy();
  expect(screen.getByText("~4.215.166 kr")).toBeTruthy();
  expect(screen.getByText(/5 % over sammenlignelige naboer/)).toBeTruthy();

  expect(screen.getByText("Heraf stand ved købet (Slidt)").nextSibling?.textContent).toBe("−8,2 %");
  expect(screen.getByText("Regnes for varigt (30 % af resten)").nextSibling?.textContent).toBe("−3,3 %");
  expect(screen.getByText("Stand i dag (God)").nextSibling?.textContent).toBe("+9,0 %");
  expect(screen.getByText("I dag i forhold til naboerne").nextSibling?.textContent).toBe("+5,4 %");
  // Worn to good is 0.1722 in log price: 15.8 % of today's value.
  expect(screen.getByText("666.794 kr")).toBeTruthy();
});

it("hands a changed answer on, keeping the other", () => {
  const onConditionChange = vi.fn();
  render(
    <NeighbourComparison
      estimate={RENOVATED}
      typical={4_000_000}
      typicalSqm={40_000}
      condition={{ owner: true, then: 2, today: 4 }}
      onConditionChange={onConditionChange}
    />
  );

  fireEvent.click(
    within(screen.getByRole("radiogroup", { name: "Stand ved købet" })).getByRole("radio", { name: "Dårlig" })
  );

  expect(onConditionChange).toHaveBeenCalledWith({ owner: true, then: 1, today: 4 });
});

// A home with no sale of its own has no purchase to answer for, and until its
// condition today is given there is nothing to adjust: what is shown is the
// neighbours' figure, and the one question that can be asked.
it("asks only for the condition today when the home has no sale", () => {
  render(
    <NeighbourComparison estimate={null} typical={4_000_000}
      typicalSqm={40_000} condition={{ owner: true }} onConditionChange={vi.fn()} />
  );

  expect(screen.getByText("~4.000.000 kr")).toBeTruthy();
  expect(screen.queryByRole("radiogroup", { name: "Stand ved købet" })).toBeNull();
  expect(screen.getByRole("radiogroup", { name: "Stand i dag, inkl. det du har renoveret" })).toBeTruthy();
  expect(screen.queryByText("I dag i forhold til naboerne")).toBeNull();
});

// Someone checking the price of a home that is not theirs knows only what it
// is like now. Its sale is still a fact about it, but it is the last sale, not
// their purchase.
it("shows a non-owner the last sale, and asks only for the condition today", () => {
  render(
    <NeighbourComparison
      estimate={{ ...RENOVATED, conditionThen: 0 }}
      typical={4_000_000}
      typicalSqm={40_000}
      condition={{ owner: false, today: 4 }}
      onConditionChange={vi.fn()}
    />
  );

  const owner = within(screen.getByRole("radiogroup", { name: "Ejer du boligen?" }));
  expect(owner.getByRole("radio", { name: "Nej" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByText(/^Seneste salg · /)).toBeTruthy();
  expect(screen.queryByText(/Ved købet/)).toBeNull();
  expect(screen.getByText("2.460.000 kr")).toBeTruthy();
  expect(screen.queryByRole("radiogroup", { name: "Stand ved købet" })).toBeNull();
  expect(screen.getByRole("radiogroup", { name: "Standen i dag" })).toBeTruthy();
  expect(screen.getByText("Forskel til naboerne ved seneste salg")).toBeTruthy();
  expect(screen.queryByText(/Heraf stand ved købet/)).toBeNull();
  // Nothing is taken off the gap first, so there is no "rest" of it.
  expect(screen.getByText("Regnes for varigt (30 % af forskellen)")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Sådan regner vi" }));
  expect(screen.getByText(/30 % af forskellen ved seneste salg regnes for varig/)).toBeTruthy();
});

// Until it is known whose home it is, there is no condition question to ask,
// but the figures from the sale on record stand.
it("asks whose home it is before any condition question", () => {
  const onConditionChange = vi.fn();
  render(
    <NeighbourComparison
      estimate={{ ...RENOVATED, conditionThen: 0, conditionToday: 0 }}
      typical={4_000_000}
      typicalSqm={40_000}
      condition={{}}
      onConditionChange={onConditionChange}
    />
  );

  expect(screen.queryByRole("radiogroup", { name: /Stand/ })).toBeNull();
  expect(screen.getByText(/^Seneste salg · /)).toBeTruthy();
  expect(screen.getByText("~4.215.166 kr")).toBeTruthy();

  fireEvent.click(
    within(screen.getByRole("radiogroup", { name: "Ejer du boligen?" })).getByRole("radio", { name: "Ja" })
  );
  expect(onConditionChange).toHaveBeenCalledWith({ owner: true });
});

// Saying the home is not one's own takes back an answer only an owner could
// give.
it("drops the condition at purchase when the answer turns to Nej", () => {
  const onConditionChange = vi.fn();
  render(
    <NeighbourComparison
      estimate={RENOVATED}
      typical={4_000_000}
      typicalSqm={40_000}
      condition={{ owner: true, then: 2, today: 4 }}
      onConditionChange={onConditionChange}
    />
  );

  fireEvent.click(
    within(screen.getByRole("radiogroup", { name: "Ejer du boligen?" })).getByRole("radio", { name: "Nej" })
  );
  expect(onConditionChange).toHaveBeenCalledWith({ owner: false, today: 4 });
});

it("shows a sale of the house before the one there now, says why it is not used, and asks no condition at purchase", () => {
  render(
    <NeighbourComparison
      estimate={null}
      replacedSale={{ when: "2019-02-26T00:00:00Z", amount: 3_600_000, builtYear: 2022 }}
      typical={10_000_000}
      typicalSqm={45_000}
      condition={{ owner: true }}
      onConditionChange={vi.fn()}
    />
  );

  expect(screen.getByText(/^Ved købet · /)).toBeTruthy();
  // No kr/m² for it: the old house's price over today's area is none.
  expect(screen.getByText("3.600.000 kr").parentElement!.textContent).toBe("3.600.000 kr");
  expect(screen.getByText(/Solgt som grund eller før det nuværende hus fra 2022/)).toBeTruthy();
  // Shown, so that its absence is not mistaken for a fault, but not answerable.
  const then = within(screen.getByRole("radiogroup", { name: "Stand ved købet" }));
  expect(then.getAllByRole("radio").every((r) => (r as HTMLButtonElement).disabled)).toBe(true);
  expect(screen.getByText(/Ikke relevant: købet var af grunden eller af huset/)).toBeTruthy();
  expect(screen.getByRole("radiogroup", { name: "Stand i dag, inkl. det du har renoveret" })).toBeTruthy();
});

// A house from 2022 with no usable sale and no answer is lifted by its age,
// and the card says so where the answer would go.
it("says when a young house's age stands in for its condition today", () => {
  render(
    <NeighbourComparison
      estimate={{ ...RENOVATED, premium: 0.058, kept: 0, conditionThen: 0, conditionToday: 0.058, ageFrom: 2022, purchase: null }}
      replacedSale={{ when: "2019-02-26T00:00:00Z", amount: 3_600_000, builtYear: 2022 }}
      typical={10_000_000}
      typicalSqm={45_000}
      condition={{ owner: true }}
      onConditionChange={vi.fn()}
    />
  );

  expect(screen.getByText("Ikke besvaret: regnet som et nyere hus fra 2022.")).toBeTruthy();
  expect(screen.getByText("Nyere hus (fra 2022)").nextSibling?.textContent).toBe("+6,0 %");
  expect(screen.queryByText(/Regnes for varigt/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Sådan regner vi" }));
  expect(screen.getByText(/Uden svar regnes et hus på højst 25 år/)).toBeTruthy();
});

// The questions were asked in the search, so on the result they are a closed
// box that says what was answered and opens to change it.
it("keeps the questions in a closed box that sums up the answers", () => {
  render(
    <NeighbourComparison
      estimate={RENOVATED}
      typical={4_000_000}
      typicalSqm={40_000}
      condition={{ owner: true, then: 2, today: 4 }}
      onConditionChange={vi.fn()}
    />
  );

  const box = screen.getByText("Dine svar om boligen").closest("details")!;
  expect(box.open).toBe(false);
  expect(within(box).getByText("Ejer boligen · Slidt ved købet · God i dag")).toBeTruthy();
  expect(within(box).getByRole("radiogroup", { name: "Ejer du boligen?", hidden: true })).toBeTruthy();
});

it("says in the closed box when nothing has been answered", () => {
  render(<NeighbourComparison estimate={null} typical={4_000_000}
      typicalSqm={40_000} condition={{}} onConditionChange={vi.fn()} />);

  expect(screen.getByText(/^Ikke besvaret\. Fold ud for at justere/)).toBeTruthy();
});

// Pointing at a strip names the neighbour nearest the pointer; leaving it
// takes the note away again.
it("names the neighbour a dot is when it is pointed at", () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, width: 200 } as DOMRect);
  render(
    <NeighbourComparison
      estimate={RENOVATED}
      typical={4_000_000}
      typicalSqm={40_000}
      addresses={[address({ full_txt: "Min Vej 1" }), address({ full_txt: "Nabovej 7, 2650 Hvidovre" })]}
      condition={{ owner: true, then: 2, today: 4 }}
      onConditionChange={() => {}}
    />
  );
  const strip = screen.getByRole("img", { name: /Ved salget/ }).parentElement!;
  expect(screen.queryByRole("status")).toBeNull();

  fireEvent.pointerMove(strip, { clientX: 100, pointerType: "mouse" });
  const note = screen.getByRole("status");
  expect(note.textContent).toContain("Nabovej 7, 2650 Hvidovre");
  expect(note.textContent).toContain("3.000.000 kr · 25.000 kr/m² · 1. sep. 2015");
  expect(note.textContent).toContain("Svarer til 30.000 kr/m² ved købet, +0,0 % mod den typiske nabo");

  fireEvent.pointerLeave(strip, { pointerType: "mouse" });
  expect(screen.queryByRole("status")).toBeNull();
  vi.restoreAllMocks();
});
