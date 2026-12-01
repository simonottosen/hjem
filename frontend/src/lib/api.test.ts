import { afterEach, expect, it, vi } from "vitest";
import { locateAddress, postBoligaIngest, startLookup, suggestAddresses } from "./api";

afterEach(() => vi.unstubAllGlobals());

function stubFetch(response: unknown) {
  const fetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 202,
    json: async () => response,
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

it("carries the ingest token from the lookup to the upload", async () => {
  const fetch = stubFetch({ lookup_id: "abc123", ingest_token: "s3cret" });

  const session = await startLookup("Vestergade 1", 500, null);
  expect(session).toEqual({ lookupId: "abc123", ingestToken: "s3cret" });

  await postBoligaIngest(session, { fetched: [], failed: [] });

  // Without the token the server answers 403 and refetches every street
  // itself, which is the whole of the relay's saving given up.
  const body = JSON.parse(vi.mocked(fetch).mock.calls[1][1].body);
  expect(body).toMatchObject({ lookup_id: "abc123", ingest_token: "s3cret" });
});

// The outlier rule is the estimate's own, so every search carries the same.
it("sends a radius search as one range and no area", async () => {
  const fetch = stubFetch({ lookup_id: "abc123", ingest_token: "s3cret" });

  await startLookup("Vestergade 1", 500, "prev");

  const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1].body);
  expect(body).toEqual({ q: "Vestergade 1", ranges: [500], filter_below_std: 1, previous_lookup_id: "prev" });
});

// The server takes ranges or area, never both, so a drawn search must not
// carry the radius the form still remembers.
it("sends a drawn search as its area instead of a range", async () => {
  const fetch = stubFetch({ lookup_id: "abc123", ingest_token: "s3cret" });
  const area: [number, number][] = [
    [12.548, 55.671],
    [12.555, 55.67],
    [12.553, 55.675],
  ];

  await startLookup("Vestergade 1", 500, null, area);

  const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1].body);
  expect(body.area).toEqual(area);
  expect(body).not.toHaveProperty("ranges");
});

it("locates an address, or explains in the server's words why not", async () => {
  const fetch = stubFetch({ address: "Flensborggade 40, 1669 København V", lat: 55.671, lon: 12.548 });
  await expect(locateAddress("Flensborggade 40")).resolves.toEqual({
    address: "Flensborggade 40, 1669 København V",
    lat: 55.671,
    lon: 12.548,
  });
  expect(fetch).toHaveBeenCalledWith("/api/locate?q=Flensborggade%2040");

  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: "adressen er ikke entydig, angiv den mere præcist" }),
    })
  );
  await expect(locateAddress("Vestergade")).rejects.toThrow("Adressen er ikke entydig, angiv den mere præcist");
});

it("lists the addresses matching what has been typed", async () => {
  const rows = [{ titel: "Flensborggade 40, 4. tv, 1669 København V", kind: "adresse" }];
  const fetch = stubFetch(rows);
  await expect(suggestAddresses("Flensborggade 40")).resolves.toEqual(rows);
  expect(fetch.mock.calls[0][0]).toBe("/api/suggest?q=Flensborggade%2040");

  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 502, json: async () => ({ error: "x" }) }));
  await expect(suggestAddresses("Flensborggade")).rejects.toThrow("Adresserne kunne ikke hentes. Prøv igen.");

  // Over the limit, the server's explanation says to wait.
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({ error: "for mange adresseopslag fra denne forbindelse — vent et øjeblik" }),
    })
  );
  await expect(suggestAddresses("Flensborggade")).rejects.toThrow(
    "For mange adresseopslag fra denne forbindelse — vent et øjeblik"
  );
});
