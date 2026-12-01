// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AddressCombobox } from "./AddressCombobox";
import { suggestAddresses, type AddressSuggestion } from "@/lib/api";

vi.mock("@/lib/api", () => ({ suggestAddresses: vi.fn() }));
const suggest = vi.mocked(suggestAddresses);

beforeEach(() => {
  suggest.mockReset();
});
afterEach(cleanup);

const BUILDING: AddressSuggestion = { titel: "Flensborggade 40, 1669 København V", kind: "husnummer" };
const UNITS: AddressSuggestion[] = [
  { titel: "Flensborggade 40, 4. tv, 1669 København V", kind: "adresse" },
  { titel: "Flensborggade 40, 4. th, 1669 København V", kind: "adresse" },
];

const input = () => screen.getByRole("combobox", { name: "Adresse" }) as HTMLInputElement;
const type = (text: string) => fireEvent.change(input(), { target: { value: text } });

it("waits for a pause in typing, then lists addresses to pick from", async () => {
  suggest.mockResolvedValue(UNITS);
  const onSelect = vi.fn();
  render(<AddressCombobox onSelect={onSelect} />);

  type("Fle");
  type("Flensb");
  type("Flensborggade 40");

  fireEvent.click(await screen.findByRole("option", { name: /4\. tv/ }));

  expect(suggest).toHaveBeenCalledTimes(1);
  expect(suggest.mock.calls[0][0]).toBe("Flensborggade 40");
  expect(onSelect).toHaveBeenCalledWith("Flensborggade 40, 4. tv, 1669 København V");
});

// A building is not a home: picking it lists the homes in it instead.
it("opens a building to list its units", async () => {
  suggest.mockImplementation(async (q) => (q === BUILDING.titel ? UNITS : [BUILDING]));
  const onSelect = vi.fn();
  render(<AddressCombobox onSelect={onSelect} />);

  type("Flensborggade 4");
  fireEvent.click(await screen.findByRole("option", { name: /Flensborggade 40, 1669/ }));

  expect(onSelect).not.toHaveBeenCalled();
  expect(input().value).toBe(BUILDING.titel);
  expect(await screen.findByRole("option", { name: /4\. th/ })).toBeTruthy();
});

it("picks with the keyboard", async () => {
  suggest.mockResolvedValue(UNITS);
  const onSelect = vi.fn();
  render(<AddressCombobox onSelect={onSelect} />);

  type("Flensborggade 40");
  await screen.findByRole("option", { name: /4\. tv/ });
  fireEvent.keyDown(input(), { key: "ArrowDown" });
  fireEvent.keyDown(input(), { key: "Enter" });

  expect(onSelect).toHaveBeenCalledWith("Flensborggade 40, 4. th, 1669 København V");
});

// Esc puts the list away; Enter then has nothing on screen to pick.
it("does not pick from a list put away with Esc", async () => {
  suggest.mockResolvedValue(UNITS);
  const onSelect = vi.fn();
  render(<AddressCombobox onSelect={onSelect} />);

  type("Flensborggade 40");
  await screen.findByRole("option", { name: /4\. tv/ });
  fireEvent.keyDown(input(), { key: "Escape" });
  fireEvent.keyDown(input(), { key: "Enter" });

  expect(onSelect).not.toHaveBeenCalled();
});

// The address has to come from the list, so Enter on bare text does nothing,
// and text too short to narrow anything is not looked up.
it("does not take typed text as an address", async () => {
  suggest.mockResolvedValue([]);
  const onSelect = vi.fn();
  render(<AddressCombobox onSelect={onSelect} />);

  type("Fl");
  fireEvent.keyDown(input(), { key: "Enter" });
  type("Ikke en vej");
  expect(await screen.findByText("Ingen adresser fundet")).toBeTruthy();
  fireEvent.keyDown(input(), { key: "Enter" });

  expect(onSelect).not.toHaveBeenCalled();
  expect(suggest).toHaveBeenCalledTimes(1);
});

// An answer to text since typed over must not replace the answer to what is
// in the box now, however late it arrives.
it("keeps a late answer to older text out of the list", async () => {
  let answerOld: (rows: AddressSuggestion[]) => void = () => {};
  suggest.mockImplementation((q) =>
    q === "Flensborggade"
      ? new Promise((resolve) => (answerOld = resolve))
      : Promise.resolve(UNITS)
  );
  render(<AddressCombobox onSelect={vi.fn()} />);

  type("Flensborggade");
  await vi.waitFor(() => expect(suggest).toHaveBeenCalledTimes(1));
  type("Flensborggade 40");
  await screen.findByRole("option", { name: /4\. tv/ });

  answerOld([BUILDING]);
  await new Promise((r) => setTimeout(r, 0));

  expect(screen.queryByRole("option", { name: /Flensborggade 40, 1669/ })).toBeNull();
  expect(screen.getAllByRole("option")).toHaveLength(2);
});

it("says when the addresses could not be fetched", async () => {
  suggest.mockRejectedValue(new Error("Adresserne kunne ikke hentes. Prøv igen."));
  render(<AddressCombobox onSelect={vi.fn()} />);

  type("Flensborggade");

  expect(await screen.findByText("Adresserne kunne ikke hentes. Prøv igen.")).toBeTruthy();
});
