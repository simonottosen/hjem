// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import {
  encodeIndices,
  readConditionAnswers,
  readExclusions,
  readSearchLink,
  readTimeRange,
  useStoredResult,
  writeConditionAnswers,
  writeExclusions,
  writeSearchLink,
  writeTimeRange,
} from "./useStoredResult";
import type { StoredLookup } from "@/lib/types";
import { encodePolyline } from "@/lib/area";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

function openAt(search: string) {
  window.history.replaceState(null, "", `/${search}`);
}

function stubFetch(status: number, body: unknown) {
  const fetch = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const stored: StoredLookup = {
  query: "Flensborggade 40",
  ranges: [500],
  filter: 2,
  created_at: "2026-11-02T12:40:12Z",
  result: {
    primary_idx: 0,
    addresses: [],
    sales: [],
    ranges: null,
    sqmeters: { global: {}, projections: [] },
  },
};

it("hands over a stored result instead of searching again", async () => {
  openAt("?lookup=abc&q=Flensborggade+40&r=500&f=2");
  const fetch = stubFetch(200, stored);
  const onStored = vi.fn();
  const onLink = vi.fn();

  const { result } = renderHook(() => useStoredResult(onStored, onLink, vi.fn()));
  expect(result.current.pending).toBe(true);

  await waitFor(() => expect(onStored).toHaveBeenCalledWith(stored));
  expect(result.current.pending).toBe(false);
  expect(onLink).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledWith("/api/result?id=abc");
});

// The server forgets results after thirty days; a link that outlives its
// result should still show the area it was about.
it("searches the linked address when the stored result is gone", async () => {
  openAt("?lookup=abc&q=Flensborggade+40&r=500&f=2");
  stubFetch(404, { error: "ukendt eller udløbet resultat" });
  const onStored = vi.fn();
  const onLink = vi.fn();

  const { result } = renderHook(() => useStoredResult(onStored, onLink, vi.fn()));

  await waitFor(() =>
    expect(onLink).toHaveBeenCalledWith({ query: "Flensborggade 40", range: "500" })
  );
  expect(result.current.pending).toBe(false);
  expect(onStored).not.toHaveBeenCalled();
});

// A failed fetch is not an expired result: the result may still be there,
// and a search in its place costs minutes and one of the client's lookups to
// show something other than what was sent. The page is told, and can ask again.
it("reports a failed fetch instead of searching, and can try again", async () => {
  openAt("?lookup=abc&q=Flensborggade+40&r=500");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const onStored = vi.fn();
  const onLink = vi.fn();
  const onUnavailable = vi.fn();

  const { result } = renderHook(() => useStoredResult(onStored, onLink, onUnavailable));

  await waitFor(() =>
    expect(onUnavailable).toHaveBeenCalledWith("failed", { query: "Flensborggade 40", range: "500" })
  );
  expect(result.current.pending).toBe(false);
  expect(onLink).not.toHaveBeenCalled();

  const fetch = stubFetch(200, stored);
  result.current.retry();
  await waitFor(() => expect(onStored).toHaveBeenCalledWith(stored));
  expect(fetch).toHaveBeenCalledWith("/api/result?id=abc");
  expect(onLink).not.toHaveBeenCalled();
});

// A server error is a failure too, not a missing result.
it("reports a server error as a failed fetch", async () => {
  openAt("?lookup=abc&q=Flensborggade+40");
  stubFetch(500, {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const onLink = vi.fn();
  const onUnavailable = vi.fn();

  renderHook(() => useStoredResult(vi.fn(), onLink, onUnavailable));

  await waitFor(() => expect(onUnavailable).toHaveBeenCalledWith("failed", expect.anything()));
  expect(onLink).not.toHaveBeenCalled();
});

// With no address to fall back on, an expired result has to be said out loud,
// or the page looks as if no link had been opened.
it("reports an expired result when the link has no address", async () => {
  openAt("?lookup=abc");
  stubFetch(404, { error: "ukendt eller udløbet resultat" });
  const onUnavailable = vi.fn();

  renderHook(() => useStoredResult(vi.fn(), vi.fn(), onUnavailable));

  await waitFor(() => expect(onUnavailable).toHaveBeenCalledWith("expired", null));
});

it("searches a bare address link straight away, on the form's defaults", () => {
  openAt("?q=Flensborggade%2040");
  const fetch = stubFetch(200, {});
  const onLink = vi.fn();

  const { result } = renderHook(() => useStoredResult(vi.fn(), onLink, vi.fn()));

  expect(result.current.pending).toBe(false);
  expect(onLink).toHaveBeenCalledTimes(1);
  expect(onLink).toHaveBeenCalledWith({ query: "Flensborggade 40", range: undefined });
  expect(fetch).not.toHaveBeenCalled();
});

it("does nothing on a page opened without a link", () => {
  const fetch = stubFetch(200, {});
  const onStored = vi.fn();
  const onLink = vi.fn();

  const { result } = renderHook(() => useStoredResult(onStored, onLink, vi.fn()));

  expect(result.current.pending).toBe(false);
  expect(onStored).not.toHaveBeenCalled();
  expect(onLink).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

// f= is from when the page let the user pick the outlier filter. The filter
// is fixed now, so an old link's f= is read past, whatever it says.
it("ignores a radius the form does not offer, and any filter", () => {
  openAt("?q=Flensborggade%2040&r=abc&f=0");
  stubFetch(200, {});
  const onLink = vi.fn();

  renderHook(() => useStoredResult(vi.fn(), onLink, vi.fn()));

  expect(onLink).toHaveBeenCalledWith({ query: "Flensborggade 40", range: undefined });
});

// Flensborggade and the blocks east of it, about 0.1 km².
const AREA: [number, number][] = [
  [12.548, 55.671],
  [12.555, 55.67],
  [12.553, 55.675],
];

it("writes a drawn area into the link in place of the radius", () => {
  writeSearchLink({ query: "Flensborggade 40", range: "250", area: AREA });
  const params = new URLSearchParams(window.location.search);
  expect(params.get("r")).toBeNull();
  expect(params.get("a")).toBe(encodePolyline(AREA));

  expect(readSearchLink(window.location.search).link).toEqual({
    query: "Flensborggade 40",
    range: undefined,
    area: AREA,
  });
});

it("searches a linked drawn area", () => {
  openAt(`?q=Flensborggade%2040&a=${encodeURIComponent(encodePolyline(AREA))}&f=2`);
  stubFetch(200, {});
  const onLink = vi.fn();

  renderHook(() => useStoredResult(vi.fn(), onLink, vi.fn()));

  expect(onLink).toHaveBeenCalledWith({ query: "Flensborggade 40", range: undefined, area: AREA });
});

// Garbage, and a well-formed polyline the server would refuse (a bow-tie),
// both leave the link a radius search rather than one that cannot run.
it("ignores a linked area that is not a usable one", () => {
  const [a, b, c] = AREA;
  const bowTie: [number, number][] = [a, c, b, [12.556, 55.676]];
  for (const bad of ["not-a-polyline", encodePolyline(bowTie)]) {
    expect(readSearchLink(`?q=Flensborggade%2040&r=500&a=${encodeURIComponent(bad)}`).link).toEqual({
      query: "Flensborggade 40",
      range: "500",
      area: undefined,
    });
  }
});

it("writes a link that reads back as the same search", () => {
  writeSearchLink({ query: "Flensborggade 40, 4. tv", range: "750" }, "abc");
  const params = new URLSearchParams(window.location.search);
  expect(params.get("lookup")).toBe("abc");
  expect(params.get("q")).toBe("Flensborggade 40, 4. tv");
  expect(params.get("r")).toBe("750");
  expect(params.get("f")).toBeNull();
  expect(params.get("a")).toBeNull();
});

// The condition answers are not part of the search, but a search rewrites the
// whole link, and must not drop them on the way.
it("keeps the condition answers in the link through a search", () => {
  openAt("?q=Flensborggade%2040&r=250");

  writeConditionAnswers({ owner: true, then: 2, today: 4 });
  writeSearchLink({ query: "Flensborggade 40", range: "500" }, "abc");

  const params = new URLSearchParams(window.location.search);
  expect(params.get("lookup")).toBe("abc");
  expect(params.get("r")).toBe("500");
  expect(params.get("o")).toBe("1");
  expect(readConditionAnswers(window.location.search)).toEqual({ owner: true, then: 2, today: 4 });

  // Taking an answer back takes it out of the link.
  writeConditionAnswers({ owner: true, today: 4 });
  expect(new URLSearchParams(window.location.search).get("c0")).toBeNull();
  expect(readConditionAnswers(window.location.search)).toEqual({ owner: true, then: undefined, today: 4 });

  // As does taking every answer back, ownership with them.
  writeConditionAnswers({});
  expect(new URLSearchParams(window.location.search).get("o")).toBeNull();
  expect(readConditionAnswers(window.location.search)).toEqual({});
});

// Only an owner is asked about the home at purchase, so a non-owner's link
// carries no such answer, and one edited in is not read.
it("keeps a non-owner's link to the condition today", () => {
  openAt("?q=Flensborggade%2040&r=250");
  writeConditionAnswers({ owner: false, then: 2, today: 4 });
  const params = new URLSearchParams(window.location.search);
  expect(params.get("o")).toBe("0");
  expect(params.get("c0")).toBeNull();
  expect(params.get("c1")).toBe("4");

  expect(readConditionAnswers("?q=x&o=0&c0=2&c1=4")).toEqual({ owner: false, today: 4 });
});

// Before the ownership question, both condition questions were put to the
// owner, so a link with answers and no o= reads as an owner's.
it("reads a link from before the ownership question as an owner's", () => {
  expect(readConditionAnswers("?q=x&c0=2&c1=4")).toEqual({ owner: true, then: 2, today: 4 });
  expect(readConditionAnswers("?q=x&c1=4")).toEqual({ owner: true, then: undefined, today: 4 });
  expect(readConditionAnswers("?q=x")).toEqual({});
});

it("ignores a condition answer the page does not offer", () => {
  expect(readConditionAnswers("?q=x&c0=6&c1=god&o=ja")).toEqual({});
  expect(readConditionAnswers("?q=x&c0=2&c1=4&o=ja")).toEqual({});
});

it("keeps the excluded addresses in the link as runs, and reads them back", () => {
  openAt("?lookup=abc&q=Glimvej%2012&r=250");
  writeExclusions(new Set([12, 3, 5, 6, 7, 8, 9]));

  expect(new URLSearchParams(window.location.search).get("x")).toBe("3,5-9,12");
  expect([...readExclusions(window.location.search, 20, 0)].sort((a, b) => a - b)).toEqual([3, 5, 6, 7, 8, 9, 12]);
  expect(new URLSearchParams(window.location.search).get("lookup")).toBe("abc");

  writeExclusions(new Set());
  expect(new URLSearchParams(window.location.search).has("x")).toBe(false);
});

// A link is text anyone can edit, and the indices mean something only within
// the result they came with.
it("reads only exclusions the result has, and never the searched home", () => {
  expect([...readExclusions("?x=0-3,7,99,abc,2-x", 5, 1)].sort()).toEqual([0, 2, 3]);
  expect(readExclusions("?x=0-1000000000", 3, 0).size).toBe(2);
  expect(readExclusions("", 5, 0).size).toBe(0);
});

it("keeps the charts' months in the link, and nothing while they show everything", () => {
  const min = Date.UTC(2010, 2, 14);
  const max = Date.UTC(2026, 10, 3);
  openAt("?lookup=abc&q=Glimvej%2012");

  writeTimeRange([Date.UTC(2014, 5, 20), Date.UTC(2024, 0, 9)], min, max);
  expect(new URLSearchParams(window.location.search).get("t")).toBe("201406-202401");
  expect(readTimeRange(window.location.search, min, max)).toEqual([Date.UTC(2014, 5, 1), Date.UTC(2024, 1, 1) - 1]);

  writeTimeRange([min, max], min, max);
  expect(new URLSearchParams(window.location.search).has("t")).toBe(false);
});

it("holds a linked time range to the result's own span", () => {
  const min = Date.UTC(2010, 2, 14);
  const max = Date.UTC(2026, 10, 3);
  expect(readTimeRange("?t=200001-202612", min, max)).toEqual([min, max]);
  expect(readTimeRange("?t=203001-203112", min, max)).toBeNull();
  expect(readTimeRange("?t=2014-2024", min, max)).toBeNull();
});

it("leaves the exclusions and months out of the link of a new search", () => {
  openAt("?lookup=abc&q=Glimvej%2012&r=250&x=3-5&t=201406-202401");
  writeSearchLink({ query: "Glimvej 12", range: "500" });

  const params = new URLSearchParams(window.location.search);
  expect(params.has("x")).toBe(false);
  expect(params.has("t")).toBe(false);
  expect(encodeIndices([])).toBe("");
});
