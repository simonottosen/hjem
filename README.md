# Hjem

A Danish property valuation tool. Pick any Danish address from a live list, then a search radius or an area drawn on the map, and Hjem aggregates recent sales from [Boliga.dk](https://www.boliga.dk), canonical address data from [Datafordeleren](https://datafordeler.dk) and [Adressevælgeren](https://adressevaelger.dk), and public valuations from [Dingeo](https://www.dingeo.dk) to produce three independent price estimates.

Built for home buyers who want a data-driven baseline before negotiating — without relying solely on an estate agent's appraisal.

![Hjem example showing analysis for Palnatokesvej 34, Odense](./example.png)

## Features

- **Comparable sales estimate** — Gaussian-weighted analysis of recent nearby sales, adjusted for size, room count, build year, and geographic distance, then market-adjusted to current price levels using the area trend
- **Square-meter average estimate** — the area's mean DKK/m² for the chosen radius multiplied by the property's size
- **Public valuations** — aggregated mean of external valuation models (Skat, Realkredit, Geomatics AVM, Vertex AI, and others) fetched from Dingeo
- **One-column result, answer first** — one rounded figure with its range, then how it was made (every method on one DKK axis), the home against its comparable neighbours, the area's DKK/m² year by year, and the sales behind it
- **Sortable sales table** — every sale in the radius with DKK/m², deviation from the mean, and how much it counts in the estimate
- **Address exclusion** — remove individual addresses from the table to recalculate estimates
- **IQR outlier filtering** — robust interquartile-range filtering. The page applies it at a fixed sensitivity (`filter_below_std: 1`); the API still takes other values
- **Whole-building sale removal** — automatically discards bulk portfolio transactions where the same total price appears across three or more apartments at the same address on the same date
- **Year-over-year change** — shown for the most recent sale, estimated value, and DKK/m²
- **Partial results with warnings** — if some streets fail to fetch, available data is returned alongside a warning rather than aborting
- **Caching** — Boliga data is cached for 3 days in PostgreSQL or SQLite; address query results are cached for one year. Failed and empty lookups are never cached, so a query that resolves to nothing today is retried rather than pinned as nonexistent

## Quick Start with Docker

```shell
docker run -p 8080:8080 ghcr.io/simonottosen/hjem
```

Open `http://localhost:8080` in your browser.

## Running Locally

Prerequisites: **Go 1.23+** and **Node.js 22+**.

Build the frontend bundle first, then start the Go server:

```shell
# 1. Build the React frontend (output goes to frontend/dist/)
cd frontend
npm install
npm run build
cd ..

# 2. Start the backend (defaults: port 8080, SQLite hjem.db)
go run app/main.go
```

For active frontend development, run both processes simultaneously. Vite proxies `/api` and `/download` to the Go backend at `:8080`:

```shell
# Terminal 1 — Go backend
go run app/main.go

# Terminal 2 — Vite dev server at :3000
cd frontend
npm run dev
```

### CLI Flags

| Flag | Default | Description |
|------|---------|-------------|
| `-port` | `8080` | Port the HTTP server listens on |
| `-db-file` | `hjem.db` | Path to the SQLite database file |

Example:

```shell
go run app/main.go -port 9090 -db-file /var/data/hjem.db
```

## Docker Deployment

### Minimal (SQLite, no Dingeo)

```shell
docker run -p 8080:8080 ghcr.io/simonottosen/hjem
```

SQLite is used by default. The database file is written to `/data/hjem.db` inside the container.

### With a persistent data volume

```shell
docker run -p 8080:8080 -v $(pwd)/data:/data ghcr.io/simonottosen/hjem
```

### With PostgreSQL

Set `POSTGRES_PASSWORD` to switch from SQLite to PostgreSQL. The server retries the connection for about 15 seconds on startup and then exits if PostgreSQL is still unreachable — it does not fall back to SQLite, so run it with a restart policy (e.g. `--restart unless-stopped`) if the database may come up after it.

```shell
docker run -p 8080:8080 \
  -e POSTGRES_PASSWORD=yourpassword \
  -e POSTGRES_HOST=postgres \
  -e POSTGRES_PORT=5432 \
  -e POSTGRES_DB=hjem \
  ghcr.io/simonottosen/hjem
```

Create the database before starting:

```shell
docker exec -it postgres psql -U postgres -c "CREATE DATABASE hjem;"
```

### With Dingeo valuations via FlareSolverr

Dingeo is protected by Cloudflare bot detection. To enable the public valuations panel, run [FlareSolverr](https://github.com/FlareSolverr/FlareSolverr) and point `FLARESOLVERR_URL` at it. Without this variable, Dingeo lookups are skipped and the rest of the tool continues normally.

```shell
docker run -p 8080:8080 \
  -e FLARESOLVERR_URL=http://flaresolverr:8191 \
  ghcr.io/simonottosen/hjem
```

### Build from source

```shell
docker build -t hjem .
docker run -p 8080:8080 hjem
```

The multi-stage Dockerfile builds the React frontend with Node 22 Alpine, then compiles the Go binary with CGO enabled (required for SQLite), and produces a minimal Alpine final image.

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `DATAFORDELER_API_KEY` | **Yes** | — | API key for [Datafordeleren](https://datafordeler.dk), used for nearby-address radius search. The server refuses to start without it |
| `DATAFORDELER_GRAPHQL_URL` | No | `https://graphql.datafordeler.dk/DAR/v3` | Override the DAR GraphQL endpoint |
| `BBR_GRAPHQL_URL` | No | `https://graphql.datafordeler.dk/BBR/v2` | Override the BBR GraphQL endpoint used for property types |
| `ADRESSEVAELGER_TOKEN` | No | `adressevaelger123` | Token for [Adressevælgeren](https://adressevaelger.dk). The parameter is mandatory on every request, but user management is not yet implemented, so the documented public token is the default |
| `ADRESSEVAELGER_URL` | No | `https://adressevaelger.dk` | Override the Adressevælger base URL |
| `POSTGRES_PASSWORD` | No | — | Enables PostgreSQL. If set, the server connects to PostgreSQL instead of SQLite |
| `POSTGRES_HOST` | No | `localhost` | PostgreSQL host |
| `POSTGRES_PORT` | No | `8777` | PostgreSQL port |
| `POSTGRES_USER` | No | `postgres` | PostgreSQL user |
| `POSTGRES_DB` | No | `hjem` | PostgreSQL database name |
| `FLARESOLVERR_URL` | No | — | URL of a running FlareSolverr instance (e.g. `http://flaresolverr:8191`). Enables Dingeo valuation fetching |
| `OPEN_ROUTER_API` | No | — | [OpenRouter](https://openrouter.ai) key. Enables the text filter (beta) on results |
| `OPENROUTER_URL` | No | `https://openrouter.ai/api/alpha/decisions` | Override the OpenRouter Decisions endpoint |

## API Reference

All endpoints are served by the Go backend. The frontend is embedded into the binary at build time.

### `GET /`

Returns the single-page web application.

### `POST /api/lookup`

Starts an asynchronous property lookup. Returns `202 Accepted` immediately. Poll `/api/progress` for status and results.

Request body:

```json
{
  "q": "Palnatokesvej 34, st. tv, 5000",
  "ranges": [500],
  "filter_below_std": 1
}
```

| Field | Type | Description |
|-------|------|-------------|
| `q` | string | Danish address query string (see [Address resolution](#address-resolution)) |
| `ranges` | array of int | Search radii in metres, e.g. `[250, 500]`. Send either `ranges` or `area` |
| `area` | array of `[lon, lat]` | A drawn polygon searched instead of a radius, e.g. `[[12.550, 55.670], [12.555, 55.670], [12.5525, 55.673]]`. 3–200 distinct vertices once rounded to 5 decimals (a point repeating the one before it, such as a closing repeat of the first, is dropped), inside Denmark, not self-intersecting, and between 100 m² and π·1000² m² (≈3.14 km², the largest radius search) |
| `filter_below_std` | int | IQR multiplier for outlier filtering. `0` disables filtering. `1` uses multiplier `1.5` (strict), `2` uses `2.0`, `3` uses `2.5` (lenient) |
| `previous_lookup_id` | string | Optional. The caller's own previous `lookup_id`; that lookup is cancelled. Other clients' lookups are unaffected |

Response:

```json
{ "status": "accepted", "lookup_id": "eca0a74c2acd8e0ba8f916f9b30ad032" }
```

Each lookup gets its own session, so concurrent users do not interfere. The
returned `lookup_id` is required to poll for progress, and knowing it is what
authorises cancelling or reading that lookup — ids are 128 bits of
`crypto/rand`.

At most 8 lookups may be in flight at once; beyond that the server replies
`429 Too Many Requests` rather than degrading every user's search against
Boliga's shared rate limit. Finished lookups do not count towards the limit
and stay readable for 15 minutes before being evicted.

### `GET /api/progress?id=<lookup_id>`

Returns the current stage of that lookup and, once complete, its full result
payload. An unknown or expired `id` returns `404 Not Found`, which tells the
client to stop polling rather than wait on an id that will never advance.

```json
{
  "stage": "done",
  "message": "Faerdig!",
  "current": 0,
  "total": 0,
  "elapsed_ms": 4821,
  "warnings": [],
  "result": { ... }
}
```

Progress stages in order: `idle` → `dawa` → `boliga_list` → `done` (or `error`).

The `dawa` stage name is kept for wire compatibility with existing frontend builds; it now covers the Adressevælgeren and Datafordeleren lookups.

The `result` field is populated only when `stage` is `"done"`.

### `GET /api/health`

Returns operational metrics as JSON.

```json
{
  "uptime_seconds": 3600,
  "total_lookups": 42,
  "cache": { "hits": 310, "misses": 28 },
  "boliga": {
    "total_ok": 118,
    "total_fail": 2,
    "error_rate_pct": 1.67
  },
  "recent_errors": []
}
```

### `GET /metrics`

Exposes Prometheus metrics in the standard text exposition format.

| Metric | Type | Description |
|--------|------|-------------|
| `hjem_uptime_seconds` | gauge | Seconds since server start |
| `hjem_lookups_total` | counter | Total address lookups performed |
| `hjem_cache_hits_total` | counter | Boliga data served from cache |
| `hjem_cache_misses_total` | counter | Boliga data fetched from the network |
| `hjem_boliga_requests_total{result="ok"}` | counter | Successful Boliga API calls |
| `hjem_boliga_requests_total{result="fail"}` | counter | Failed Boliga API calls |
| `hjem_recent_errors{type="..."}` | gauge | Recent errors grouped by type (last 20) |

A Grafana dashboard is available at `grafana/dashboard.json`.

### `GET /download/csv`

Downloads all sales for a given address and radius as a CSV file.

Query parameters: `q` (address string) and `range` (radius in metres), or `a` in place of `range` — a drawn area as a [Google encoded polyline](https://developers.google.com/maps/documentation/utilities/polylinealgorithm) at precision 5, held to the same limits as `area` on a lookup.

Example: `/download/csv?q=Palnatokesvej+34+5000&range=500`

### `GET /api/locate?q=<address>`

Resolves an address to a point, so the page can centre its map before the user draws an area. Not counted against the per-client lookup limit, but limited per client on its own: 20 at once, then one more every 10 seconds (`429` with `Retry-After` beyond). The answer is cached like a lookup's own address resolution.

```json
{ "address": "Flensborggade 40, 4. tv, 1669 København V", "lat": 55.6700, "lon": 12.5500 }
```

`400` for a blank query, `404` when nothing matches, `409` when the match is not unique.

### `GET /api/suggest?q=<text>`

The addresses matching partly typed text, for the page's address list. A `husnummer` is a building (the page searches its title again to list its units); an `adresse` is a unit, or a house that is its own, and is what a lookup is run for. Text typed without Danish letters is retried with them restored when it matches nothing. Under 3 characters returns `[]`. Answers are kept in memory for 10 minutes. Not counted against the per-client lookup limit, but limited per client on its own: 60 at once, then one more a second (`429` with `Retry-After` beyond). `502` when Adressevælgeren fails or is busy.

Both address endpoints refuse a request a browser made for another website (`Sec-Fetch-Site: cross-site`) with `403`, and all calls to Adressevælgeren share 8 slots, so a crowd of clients slows the list down rather than getting the server blocked.

```json
[{ "titel": "Flensborggade 40, 4. tv, 1669 København V", "kind": "adresse" }]
```

### `GET /api/result?id=<result_id>`

Returns a stored lookup by its share id: `{query, ranges, area, filter, created_at, result}`. `area` is present only for an area search, in the same `[lon, lat]` shape the lookup was sent.

The page's link (`?lookup=<result_id>&q=…&r=…`) also carries what the reader has done to the result, so that the "Del" button by the result shares it as it looks: the condition answers (`o`, `c0`, `c1`), the excluded addresses as `x` (`addr_idx` runs, `3,5-9,12`, whether ticked off by hand or removed by the text filter; the sentence itself is not carried) and the charts' months as `t` (`201406-202401`). `x` and `t` index into one stored result, so a link whose result has expired searches its address afresh without them. "Del" opens the phone's share sheet where there is one, and otherwise copies the link.

### `POST /api/interpret` (beta)

Filters a stored result by a written sentence, such as "Fjern alle lejligheder i stuen" or "Fjern de dyreste villaer". Body `{"result_id": "…", "text": "…"}` (3–200 characters); answer `{"exclude": [addr_idx, …], "include": null, "understood": "fjern lejligheder, stuen"}`. A sentence that puts addresses back, such as "Medtag Saxogade igen", answers `{"exclude": [], "include": [addr_idx, …], …}` instead. A street name is matched in the server too, with a misspelling allowed in a long one; "Fjern alt" removes everything only when the sentence says nothing else. Only the sentence is sent to the model (Perplexity Decider Flash on OpenRouter), never the addresses; numbers, directions and floors are read by the server itself. The searched home is never excluded.

Off (`503`) without `OPEN_ROUTER_API`. Limited per client (5 at once, then one more every 30 seconds) and for the whole server (16 a minute, 800 a UTC day), with `429` and `Retry-After` beyond; `403` for `Sec-Fetch-Site: cross-site`; `404` for an unknown or expired result. Answers are cached for 10 minutes. Counted in `/metrics` as `hjem_interpret_requests_total{result=…}` and `hjem_interpret_tokens_total`.

## How the Three Estimates Work

### 1. Comparable Sales (Comps)

The comps estimate uses a weighted average of recent nearby sales, adjusted to reflect current market levels.

Each comparable sale is scored by four independent weights that are multiplied together:

| Factor | Method | Parameters |
|--------|--------|------------|
| Recency | Exponential decay | Half-life ~2.3 years (`lambda = 0.3`) |
| Size similarity | Gaussian | Sigma = 25% size difference |
| Room count similarity | Gaussian | Sigma = 1.5 rooms |
| Build year similarity | Gaussian | Sigma = 20 years |
| Geographic distance | Half-weight decay | Half-weight at 200 m |

Before weighting, each sale's DKK/m² price is market-adjusted by the ratio of the area's current mean DKK/m² to the mean in the sale's year. This corrects for market appreciation over time.

A minimum of 3 comparable sales are required to produce an estimate. Up to 30 comparables (by weight) are used. The output includes a point estimate, lower and upper bounds (one weighted standard deviation), and a confidence level (`high`, `medium`, or `low`) based on the number of comparables and the spread of the range.

The primary address's own sales are excluded from the comparable pool.

A sale listed with a build year after the year it sold is left out of the comps, the yearly means and the home's own purchase. Boliga lists every sale with the size and build year of the building on the plot today, so for a house torn down and rebuilt after a sale the row is the old house's price (or the plot's) over the new house's area. Such sales stay in the sales table, marked "Før nybyggeri". A sale in the year the house was built is kept when it is the first sale of a new house, and left out the same way when it is the plot's: priced under `exp(−0.5)`, 61 %, of that year's mean DKK/m². Of 1,158 such sales in 18 postcodes, one group sold at about 37 % of the year's mean and the other at about 30 % over it; the cut takes 55 % of them, against 3 % of houses aged two to five.

### 2. Square-Meter Average

The area's mean DKK/m² across all sales in the selected radius (after outlier filtering) is multiplied by the primary property's floor area. This estimate does not account for individual property characteristics and is most useful as a market-level sanity check.

Year-over-year projections are generated for properties with prior sales by applying the ratio of that sale's DKK/m² to the area mean at the time, then scaling forward using the area's trend.

### 3. Public Valuations (Dingeo)

Dingeo aggregates valuations from multiple external models including the Danish tax authority (Skat), Realkredit Danmark, Geomatics AVM, and Vertex AI. Hjem fetches the mean and individual model values for the primary address. This estimate is optional and requires FlareSolverr (see [Environment Variables](#environment-variables)).

### Adjusted for the home itself

The comps estimate says what the neighbours sell for and nothing about the searched home. The indexed purchase price ("Simpel m²-pris") says the opposite: that the gap the home had to its neighbours on the day it was bought is permanent. "Justeret for din boligs stand" lies between the two, and takes optional answers about the home's condition (1 "Dårlig" to 5 "Som ny"). The page first asks whether the home is the user's own ("Ejer du boligen?"): an owner is asked about its condition at purchase and today, anyone else only about today, since someone checking a price cannot know what the home was like when it was last sold. Until that is answered, no condition is asked.

Everything is in log price per m²:

```
gap      = ln(paid per m² / comps estimate as of the purchase date)     bounded to ±0.5
step(c)  = z(c) · 0.5 · spread         z = −1.755, −0.861, 0, +0.861, +1.755
premium  = step(today) + 0.3 · (gap − step(then))
value    = comps estimate today · exp(premium) · m²
```

- The comps estimate as of a past date is the same calculation with every weight and index taken from that date (`ComputeCompsBenchmark`).
- `spread` is the weighted log spread of the comparables, held between 0.08 and 0.25. A condition answer is read as a place among the homes sold in the area (worst tenth, next fifth, middle two fifths, next fifth, best tenth), so a step is smaller where the neighbours' prices lie close together.
- With no answers the value is the comps estimate moved 30 % of the way, in log terms, towards the indexed purchase price. With no ordinary sale of the home on record, only today's condition counts, and the line appears once it is answered, or at once for a house young enough for its age to count (below).
- The range is the comps' spread, narrowed by `√(1 − 0.3²)` when a purchase is known.

Without an answer about the condition at purchase, as for anyone but the owner, `step(then)` is 0: the gap at the last sale is kept at 30 % with none of it put down to condition.

A house of at most 25 years is the exception: an unanswered question counts as what its age, at that date, is worth over its comps, and any answer replaces it. That is +0.058 at ages 0–5, +0.036 at 6–10, +0.026 at 11–15 and +0.012 at 16–25, the mean gap by age at sale on 48,393 house sales since 2010 in 18 postcodes with recent building (`cmd/new-build`, December 2026; 95 % CI +0.045 to +0.070 at ages 1–3), measured beyond what the comps' own build-year weight already gives. So a young house gets a line of its own with nothing answered, a little over its comps (about half a "God" step, never "Som ny"), and one bought young has that part of its purchase gap put down to age rather than kept. The card says when the age counts ("Nyere hus").

The answers are kept in the link as `o` (owner, `1` or `0`), `c0` and `c1` and change no lookup, so they can be changed with the result showing. `c0` is kept only beside `o=1`, and a link from before the ownership question, with `c0` or `c1` and no `o=`, is read as the owner's. The card "Din bolig mod naboerne" asks the same questions and shows how the figure is made; for a non-owner it labels the sale as the last one ("Seneste salg") rather than the purchase.

Where the two constants come from:

- **0.3** is measured. `go run ./cmd/repeat-sales -db <copy of the database> -cache <file>` fetches the full sale history of a sample of homes from Boliga, and for every home sold twice regresses its gap at the later sale on its gap at the earlier one. On 871 pairs from 283 homes (flats on Vesterbro, houses in Hvidovre, December 2026) the slope is 0.47 over all pairs and 0.31 ± 0.05 where the later sale is from 2010 on. It is not sharp: by the period of the later sale it is 0.62, 0.03 and 0.18 (2010–14, 2015–19, 2020 on), and any weight from 0 to 0.3 predicts the later price about equally well. The indexed purchase price alone (weight 1) is clearly worse. The houses in the sample (51 pairs) show no persistence at all.
- **0.5**, the share of the spread that is condition, is an assumption. No register records condition, and homes BBR lists as rebuilt between two sales sold no higher the second time than the rest. At the widest spread the outermost answers are worth about a fifth either way, which is where hedonic studies of renovated Danish homes end.

## Data Sources and Limitations

### Data sources

| Source | What it provides | API |
|--------|-----------------|-----|
| [Boliga.dk](https://www.boliga.dk) | Historical sale prices, property size, rooms, build year | `https://api.boliga.dk/api/v2/sold/search/results` |
| [Adressevælgeren](https://adressevaelger.dk) | Free-text (phonetic) address search, historical-address washing, and street/postal/municipality lookup by address id | `https://adressevaelger.dk/adresser`, `https://adressevaelger.dk/vask/` |
| [Datafordeleren (DAR)](https://datafordeler.dk) | Nearby-address radius search over the official address register | `https://graphql.datafordeler.dk/DAR/v3` |
| [Dingeo](https://www.dingeo.dk) | Aggregated public valuation models | Via FlareSolverr or direct request |

Address data came from [DAWA](https://dawadocs.dataforsyningen.dk) until it shut down on 1 Oct 2026. Klimadatastyrelsen's [mapping guide](https://confluence.kds.dk/display/DML/Mapning+fra+DAWA+til+Datafordeleren) splits the replacement across two services, which is why both appear above: Datafordeleren's DAR GraphQL only supports exact matching (`eq`/`in`/`startsWith`) and cannot do free-text search, while Adressevælgeren has no radius search.

Coordinates from both services are EPSG:25832 (ETRS89 / UTM zone 32N) easting/northing in metres, not WGS84 degrees; `datafordeler.go` projects them.

DAR serves at most 1000 nodes per page and rejects any larger `first`, so each of the three radius-search queries is walked with `pageInfo.endCursor` until exhausted. This matters for dense areas: a 500 m search in central Copenhagen returns over 2000 access points, so reading only the first page silently under-samples the comps by more than half.

### Address resolution

A query is resolved to exactly one address id by `adressevaelger.go`, trying three
steps in order and stopping at the first hit:

1. **Phonetic search** (`/adresser/soeg`) — case-insensitive, implicit wildcard.
   Handles ordinary typos and partial input.
2. **Re-spelling** — the same search retried with Danish letters restored in the
   street name (`Norrebrogade` → `Nørrebrogade`, `Osterbrogade` → `Østerbrogade`).
   Phonetic search returns nothing for ASCII spellings, which is common when typing
   on a non-Danish keyboard. Only the street name is varied; the postal code already
   disambiguates the town.
3. **Adressevask** (`/vask/`) — the only endpoint that knows superseded address
   designations, so it resolves historical input such as a street number that has
   since been renumbered. It requires a full address including postal code.
   Adressevask has spelling tolerance of its own, but not the same as the search's
   (it resolves `Hojgaardsvej` and not `Norrebrogade`), so an address that is both
   historical *and* ASCII-spelled needs the step-2 variants here too. Those are
   only retried on vaskestatus `-800`, the one failure code that means the street
   name was the part that did not match.

Two classes of result are refused rather than returned, because both would value a
different property than the one asked about:

- **A dead address.** DAR exposes four lifecycle statuses for an address; only
  *gældende* (3) and *foreløbig* (2, a real address for a building under
  construction) are accepted. *Nedlagt* (4, since removed) and *henlagt* (5,
  provisional and abandoned before ever being used) are not.
- **An interval match.** Given a range like `Christiansborg Slot 1-5`, Adressevask
  answers with a single house number from one end of the range (vaskestatus `800`
  or `700`). Only the codes that identify one specific house number — `1000` and
  `900` — are accepted.

A query that survives every step without a hit is reported as not found.

### What Boliga data includes

Only **regular arm's-length sales** (`"Alm. Salg"`) are included. Family transfers, forced sales, and other non-market transactions are filtered out. Whole-building portfolio transactions — where the same total price is recorded against three or more apartments at the same street and number on the same date — are also removed, as these do not represent individual property prices.

### What the estimates do not account for

- Interior renovations, extensions, or structural changes
- The current condition and maintenance state of the property
- Shifts in neighbourhood desirability or planned infrastructure
- Prevailing interest rates and financing conditions
- Property-specific features (garden size, views, parking, etc.)

All three estimates are statistical models based on comparable transactions and should be treated as informed baselines, not appraisals.

## Running Tests

```shell
go test ./...
```

## Project Structure

```
.
├── api.go           # HTTP routes and lookup orchestration
├── area.go          # Drawn-area search: validation, WKT, polyline decoding
├── boliga.go        # Boliga.dk scraper with 3-day DB caching
├── comps.go         # Gaussian-weighted comparable sales estimation
├── adressevaelger.go # Adressevælgeren free-text search and address enrichment
├── datafordeler.go  # Datafordeleren DAR radius search and EPSG:25832 projection
├── dawa.go          # Address model and the URL-keyed address query cache
├── dingeo.go        # Dingeo + FlareSolverr valuation fetcher
├── health.go        # /api/health and /metrics handlers
├── http.go          # Shared HTTP client with retry/backoff logic
├── math.go          # IQR outlier filtering and year-over-year stats
├── models.go        # GORM domain models (Address, Sale, DawaQueryCache)
├── progress.go      # Async progress tracking with mutex
├── sessions.go      # Per-lookup session state: id, progress, cancellation, TTL
├── app/
│   └── main.go      # Entry point: CLI flags, DB init, server start
├── frontend/
│   ├── src/
│   │   ├── App.tsx                  # Root state and progress polling
│   │   ├── hooks/useSearch.ts       # POST /api/lookup
│   │   ├── hooks/useProgress.ts     # Poll /api/progress
│   │   ├── hooks/useFilteredData.ts # Client-side address exclusion
│   │   ├── lib/compute.ts           # Client-side comps and the adjusted estimate
│   │   ├── lib/market.ts            # The market chart's series, periods and sentence
│   │   ├── lib/api.ts               # fetch() wrappers
│   │   └── lib/types.ts             # TypeScript interfaces
│   └── package.json
├── grafana/
│   └── dashboard.json   # Importable Grafana dashboard
└── Dockerfile
```

## Asynchronous Request Model

Lookups do not block the HTTP response. When the frontend sends `POST /api/lookup`, the server spawns a goroutine and returns `202 Accepted` with a `lookup_id` immediately. The frontend polls `GET /api/progress?id=<lookup_id>` every ~2 s. The server writes to that lookup's own `Progress` struct as each stage completes (address lookup, Boliga fetch, estimation, Dingeo). This avoids timeout issues with long-running reverse-proxy setups.

Each lookup owns its `Progress` and its cancellation function, held in a
session keyed by `lookup_id` (`sessions.go`). A client that starts a new search
passes its previous `lookup_id`, which cancels that lookup and discards its
result — but only that one. Concurrent searches by different clients run
independently; a lookup taking four minutes is not disturbed by someone else
searching in the meantime.

An in-flight lookup is never evicted on age, because eviction cancels it and
losing a slow-but-healthy search would be worse than holding the memory. A
lookup still running after 30 minutes is treated as wedged and cancelled so it
stops occupying one of the 8 concurrency slots.

## License

MIT. Originally created by [Thomas Panum](https://github.com/tpanum). Maintained by [Simon Ottosen](https://github.com/simonottosen).

This tool reads only from publicly available sources. Use at your own risk.
