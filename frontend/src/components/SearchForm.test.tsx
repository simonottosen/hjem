// @vitest-environment jsdom

import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SearchForm, type AreaMode } from "./SearchForm";
import type { LonLat } from "@/lib/area";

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
  return (
    <SearchForm
      query={query}
      range={range}
      mode={mode}
      area={area}
      onQueryChange={setQuery}
      onRangeChange={setRange}
      onModeChange={setMode}
      onAreaChange={setArea}
      onSearch={vi.fn()}
      isLoading={false}
    />
  );
}

const searchButton = () => screen.getByRole("button", { name: "Søg" }) as HTMLButtonElement;
const radii = () => screen.queryByRole("radiogroup", { name: "Søgeradius" });
const option = (name: string) => screen.getByRole("radio", { name: new RegExp(name) });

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
