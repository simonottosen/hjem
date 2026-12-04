// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AreaPicker } from "./AreaPicker";

// As a page left open across a deploy finds it: the map chunk is gone.
vi.mock("./AreaPickerCanvas", () => {
  throw new Error("Failed to fetch dynamically imported module");
});

const reload = vi.fn();
const realLocation = window.location;

beforeEach(() => {
  sessionStorage.clear();
  reload.mockClear();
  Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
});

afterEach(() => {
  cleanup();
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
});

const props = { query: "Glimvej 12, 2650 Hvidovre", area: null, onAreaChange: () => {} };

it("loads the page again when the map cannot be loaded", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  render(<AreaPicker {...props} />);
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(screen.queryByText(/Kortet kunne ikke indlæses/)).toBeNull();
});

it("says the map failed, rather than loading the page again and again", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  sessionStorage.setItem("hjem:map-reloaded", "1");
  render(<AreaPicker {...props} />);
  expect(await screen.findByText(/Kortet kunne ikke indlæses/)).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
});
