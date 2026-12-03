// @vitest-environment jsdom

import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SearchForm, type AreaMode } from "./SearchForm";
import type { LonLat } from "@/lib/area";
import type { HomeAnswers } from "./ConditionPicker";

// The address list and the map have tests of their own; here they only need
// to hand back an address and to be there or not.
vi.mock("./AddressCombobox", () => ({
  AddressCombobox: ({ onSelect }: { onSelect: (a: string) => void }) => (
    <div>
      <button type="button" onClick={() => onSelect("Flensborggade 40, 4. tv, 1669 København V")}>
        vælg Flensborggade
      </button>
      <button type="button" onClick={() => onSelect("Vestergade 1, 8000 Aarhus C")}>
        vælg Vestergade
      </button>
    </div>
  ),
}));
vi.mock("./AreaPicker", () => ({ AreaPicker: () => <div>kort</div> }));

afterEach(cleanup);

const FLENSBORGGADE = "Flensborggade 40, 4. tv, 1669 København V";
const AREA: LonLat[] = [
  [12.548, 55.671],
  [12.555, 55.67],
  [12.553, 55.675],
];

function Harness({
  initialQuery = FLENSBORGGADE,
  initialMode = "radius",
  initialArea = null,
}: {
  initialQuery?: string;
  initialMode?: AreaMode;
  initialArea?: LonLat[] | null;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [range, setRange] = useState("250");
  const [mode, setMode] = useState<AreaMode>(initialMode);
  const [area, setArea] = useState<LonLat[] | null>(initialArea);
  const [condition, setCondition] = useState<HomeAnswers>({});
  return (
    <SearchForm
      query={query}
      range={range}
      mode={mode}
      area={area}
      condition={condition}
      onQueryChange={setQuery}
      onRangeChange={setRange}
      onModeChange={setMode}
      onAreaChange={setArea}
      onConditionChange={setCondition}
      onSearch={vi.fn()}
      isLoading={false}
    />
  );
}

const searchButton = () => screen.getByRole("button", { name: "Søg" }) as HTMLButtonElement;
const radii = () => screen.queryByRole("radiogroup", { name: "Søgeradius" });
const option = (name: string) => screen.getByRole("radio", { name: new RegExp(name) });
const ownerAnswer = (name: "Ja" | "Nej") =>
  within(screen.getByRole("radiogroup", { name: "Ejer du boligen?" })).getByRole("radio", { name });

it("asks for the address first, and for the area once one is picked", () => {
  render(<Harness initialQuery="" />);
  expect(screen.queryByRole("radiogroup", { name: "Område" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Søg" })).toBeNull();
  // The outlier filter is the estimate's own now, not a choice on the form.
  expect(screen.queryByText("Filtrering")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "vælg Flensborggade" }));

  expect(screen.getByText(FLENSBORGGADE)).toBeTruthy();
  expect(screen.getByRole("radiogroup", { name: "Område" })).toBeTruthy();
  expect(searchButton().disabled).toBe(false);
});

it("takes the radius from its buttons", () => {
  render(<Harness />);
  expect(option("250 m").getAttribute("aria-checked")).toBe("true");

  fireEvent.click(option("500 m"));

  expect(option("500 m").getAttribute("aria-checked")).toBe("true");
  expect(option("250 m").getAttribute("aria-checked")).toBe("false");
});

it("swaps the radius for a map to draw on, and holds the search until there is an area", () => {
  render(<Harness />);
  expect(radii()).not.toBeNull();

  fireEvent.click(option("Tegn på kortet"));

  expect(radii()).toBeNull();
  expect(screen.getByText("kort")).toBeTruthy();
  expect(screen.getByText("Tryk på Tegn, og tegn rundt om området")).toBeTruthy();
  expect(searchButton().disabled).toBe(true);
});

// An area drawn around one address says nothing about another's.
it("drops a drawn area when another address is picked", () => {
  render(<Harness initialMode="area" initialArea={AREA} />);
  expect(screen.getByText(/Område: 0,1\d km²/)).toBeTruthy();

  // Picking the same address again changes nothing.
  fireEvent.click(screen.getByRole("button", { name: "Skift" }));
  fireEvent.click(screen.getByRole("button", { name: "vælg Flensborggade" }));
  expect(screen.getByText(/Område: 0,1\d km²/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Skift" }));
  // Mid-change, the old address is not searchable from a hidden step.
  expect(screen.queryByRole("button", { name: "Søg" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "vælg Vestergade" }));

  expect(screen.getByText("Vestergade 1, 8000 Aarhus C")).toBeTruthy();
  expect(screen.getByText("Tryk på Tegn, og tegn rundt om området")).toBeTruthy();
  expect(searchButton().disabled).toBe(true);
});

it("keeps the address when changing it is called off", () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Skift" }));
  fireEvent.click(screen.getByRole("button", { name: "Annuller" }));

  expect(screen.getByText(FLENSBORGGADE)).toBeTruthy();
  expect(searchButton().disabled).toBe(false);
});

it("searches a drawn area once there is one, and gives the radius back on request", () => {
  render(<Harness initialMode="area" initialArea={AREA} />);
  expect(searchButton().disabled).toBe(false);

  fireEvent.click(option("Radius"));

  expect(radii()).not.toBeNull();
  expect(searchButton().disabled).toBe(false);
});

// The condition questions are the user's to answer or leave. None holds the
// search back, and an answer can be taken back by pressing it again.
it("asks for the home's condition without waiting for an answer", () => {
  render(<Harness />);
  fireEvent.click(ownerAnswer("Ja"));
  const then = within(screen.getByRole("radiogroup", { name: "Da du købte den" }));
  const today = within(screen.getByRole("radiogroup", { name: "I dag, inkl. det du har renoveret" }));
  expect(searchButton().disabled).toBe(false);

  fireEvent.click(then.getByRole("radio", { name: "Slidt" }));
  fireEvent.click(today.getByRole("radio", { name: "God" }));

  expect(then.getByRole("radio", { name: "Slidt" }).getAttribute("aria-checked")).toBe("true");
  expect(today.getByRole("radio", { name: "God" }).getAttribute("aria-checked")).toBe("true");
  expect(today.getByRole("radio", { name: "Slidt" }).getAttribute("aria-checked")).toBe("false");

  fireEvent.click(then.getByRole("radio", { name: "Slidt" }));

  expect(then.getByRole("radio", { name: "Slidt" }).getAttribute("aria-checked")).toBe("false");
  expect(searchButton().disabled).toBe(false);
});

// Only an owner knows what the home was like when bought. Until it is said
// whose home it is, no condition question is asked; someone else is asked only
// about today.
it("asks whether the home is the user's own before its condition", () => {
  render(<Harness />);
  expect(screen.queryByRole("radiogroup", { name: /Da du købte den|I dag|Standen i dag/ })).toBeNull();
  expect(searchButton().disabled).toBe(false);

  fireEvent.click(ownerAnswer("Ja"));
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "Da du købte den" })).getByRole("radio", { name: "Slidt" }));
  fireEvent.click(
    within(screen.getByRole("radiogroup", { name: "I dag, inkl. det du har renoveret" })).getByRole("radio", { name: "God" })
  );

  fireEvent.click(ownerAnswer("Nej"));
  expect(screen.queryByRole("radiogroup", { name: "Da du købte den" })).toBeNull();
  const today = within(screen.getByRole("radiogroup", { name: "Standen i dag" }));
  expect(today.getByRole("radio", { name: "God" }).getAttribute("aria-checked")).toBe("true");

  // Back to Ja, the at-purchase answer is not there to come back: "Nej" took
  // it out.
  fireEvent.click(ownerAnswer("Ja"));
  const then = within(screen.getByRole("radiogroup", { name: "Da du købte den" }));
  expect(then.getByRole("radio", { name: "Slidt" }).getAttribute("aria-checked")).toBe("false");

  // Taking the ownership answer back takes the questions away again.
  fireEvent.click(ownerAnswer("Ja"));
  expect(ownerAnswer("Ja").getAttribute("aria-checked")).toBe("false");
  expect(screen.queryByRole("radiogroup", { name: /Da du købte den|I dag|Standen i dag/ })).toBeNull();
  expect(searchButton().disabled).toBe(false);
});
