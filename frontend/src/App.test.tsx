// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import App from "./App";
import type { StoredLookup } from "@/lib/types";

// The drawing map needs WebGL, which jsdom has not got; whether it is shown is
// all that matters here.
vi.mock("@/components/AreaPicker", () => ({ AreaPicker: () => <div>kort</div> }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

// A link to a lookup that found nothing still says nothing about today: the
// area may have had sales since, so the page has to say how old it is.
it("says when a linked result with no sales was made", async () => {
  const stored: StoredLookup = {
    query: "Flensborggade 40",
    ranges: [250],
    filter: 1,
    created_at: "2026-11-02T12:40:12Z",
    result: {
      primary_idx: 0,
      addresses: [],
      sales: [],
      ranges: null,
      sqmeters: { global: {}, projections: [] },
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => stored })
  );
  window.history.replaceState(null, "", "/?lookup=abc&q=Flensborggade+40&r=250&f=1");

  render(<App />);

  await screen.findByText(/Ingen sammenlignelige salg fundet/);
  expect(screen.getByText(/Resultat fra/).textContent).toContain("2. nov. 2026");
});

// A drawn search has no radius to go back to; showing the radius buttons
// would make the next search a different one from the result on screen.
it("restores a linked result's drawn area", async () => {
  const stored: StoredLookup = {
    query: "Flensborggade 40",
    ranges: [],
    area: [
      [12.548, 55.671],
      [12.555, 55.67],
      [12.553, 55.675],
    ],
    filter: 1,
    created_at: "2026-11-02T12:40:12Z",
    result: {
      primary_idx: 0,
      addresses: [],
      sales: [],
      ranges: null,
      sqmeters: { global: {}, projections: [] },
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => stored })
  );
  window.history.replaceState(null, "", "/?lookup=abc&q=Flensborggade+40&a=x&f=1");

  render(<App />);

  await screen.findByText(/Prøv at tegne et større område/);
  // Above the result, the search is one line until asked to change.
  expect(screen.getByText(/Tegnet område 0,1\d km²/)).toBeTruthy();
  expect(screen.queryByRole("radiogroup", { name: "Område" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Ændr søgning" }));

  expect(screen.getByRole("radio", { name: /Tegn på kortet/ }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByText(/Område: 0,1\d km²/)).toBeTruthy();
  expect(screen.queryByRole("radiogroup", { name: "Søgeradius" })).toBeNull();
});

// A link gives the address outright: it does not have to be picked again.
it("searches a linked address straight away, without the list", async () => {
  const fetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 202,
    json: async () => ({ lookup_id: "abc", ingest_token: "t" }),
  });
  vi.stubGlobal("fetch", fetch);
  window.history.replaceState(null, "", "/?q=Flensborggade+40%2C+4.+tv%2C+1669+K%C3%B8benhavn+V&r=500&f=-1");

  render(<App />);

  await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/lookup", expect.anything()));
  const body = JSON.parse(fetch.mock.calls.find((c) => c[0] === "/api/lookup")![1].body);
  expect(body).toMatchObject({
    q: "Flensborggade 40, 4. tv, 1669 København V",
    ranges: [500],
    filter_below_std: 1,
  });
  expect(screen.getByText("Flensborggade 40, 4. tv, 1669 København V")).toBeTruthy();
  expect(screen.getByText(/Radius 500 m/)).toBeTruthy();
  expect(new URLSearchParams(window.location.search).get("f")).toBeNull();
});

// A result that could not be fetched may still exist: the page says so and
// offers to try again, with the address filled in but not searched.
it("says when a linked result could not be fetched, and searches nothing", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
  vi.stubGlobal("fetch", fetch);
  window.history.replaceState(null, "", "/?lookup=abc&q=Flensborggade+40%2C+4.+tv%2C+1669+K%C3%B8benhavn+V&r=500");

  render(<App />);

  await screen.findByText(/Det gemte resultat fra linket kunne ikke hentes/);
  expect(screen.getByText(/Adressen er udfyldt herunder/)).toBeTruthy();
  expect(screen.getByText("Flensborggade 40, 4. tv, 1669 København V")).toBeTruthy();
  expect(fetch.mock.calls.some((c) => c[0] === "/api/lookup")).toBe(false);

  const stored: StoredLookup = {
    query: "Flensborggade 40, 4. tv, 1669 København V",
    ranges: [500],
    filter: 1,
    created_at: "2026-11-02T12:40:12Z",
    result: { primary_idx: 0, addresses: [], sales: [], ranges: null, sqmeters: { global: {}, projections: [] } },
  };
  fetch.mockResolvedValue({ ok: true, status: 200, json: async () => stored });
  fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));

  await screen.findByText(/Ingen sammenlignelige salg fundet/);
  expect(screen.queryByText(/kunne ikke hentes/)).toBeNull();
});

// Expired, and no address in the link to search instead.
it("says when a linked result has expired and the link has no address", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({ error: "ukendt eller udløbet resultat" }) })
  );
  window.history.replaceState(null, "", "/?lookup=abc");

  render(<App />);

  await screen.findByText(/Resultatet fra linket gemmes ikke længere/);
  expect(screen.queryByRole("button", { name: "Prøv igen" })).toBeNull();
});
