# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this project is

**Hjem** is a Danish property valuation tool. Users enter an address and a radius, and the app aggregates recent sales data from Boliga.dk, address data from Datafordeleren (DAR) and Adressevælgeren, and public valuations from Dingeo to produce three estimates: comparable sales (comps), square-meter average, and public valuations.

## Commands

### Backend (Go)
```bash
cd /path/to/repo
go build ./...                  # Build
go test ./...                   # Run all tests
go test -run TestBoliga         # Run single test
go run app/main.go              # Start server (default :8080, SQLite hjem.db)
go run app/main.go --port 9090 --db-file custom.db
```

### Frontend (React/Vite)
```bash
cd frontend
npm install
npm run dev     # Dev server at :3000, proxies /api to localhost:8080
npm run build   # tsc + vite build → dist/index.html + dist/app-<hash>.js (CSS injected into JS)
```

### Docker (full stack)
```bash
docker build -t hjem .
docker run -p 8080:8080 hjem
```

### Environment variables
- `DATAFORDELER_API_KEY` — **required**. Datafordeleren API key for the nearby-address radius search; the server refuses to boot without it
- `DATAFORDELER_GRAPHQL_URL` — override the DAR GraphQL endpoint (default `https://graphql.datafordeler.dk/DAR/v3`)
- `BBR_GRAPHQL_URL` — override the BBR GraphQL endpoint used for property types (default `https://graphql.datafordeler.dk/BBR/v2`; same `DATAFORDELER_API_KEY`)
- `ADRESSEVAELGER_TOKEN` — Adressevælger token (default: the documented public `adressevaelger123`; the parameter is mandatory but not yet tied to an account)
- `ADRESSEVAELGER_URL` — override the Adressevælger base URL (used by tests to point at an httptest server)
- `POSTGRES_PASSWORD` — if set, uses PostgreSQL instead of SQLite (also needs `POSTGRES_HOST`, `POSTGRES_USER`, `POSTGRES_DB`)
- `FLARESOLVERR_URL` — enables Dingeo valuation fetching (bypasses Cloudflare)
- `OPEN_ROUTER_API` — OpenRouter key; enables the text filter (beta). Without it `/api/interpret` answers 503 and the page hides the box
- `OPENROUTER_URL` — override the OpenRouter Decisions endpoint (used by tests)

## Architecture

### Request lifecycle
1. The page has the user pick the address from a live list (`GET /api/suggest?q=` → `[{titel, kind}]`, kept 10 minutes in memory, not charged to the lookup budget; a `husnummer` row is a building, which the page opens to list its units, and an `adresse` row is picked), then choose a radius or draw an area. Frontend `POST /api/lookup` (the picked address + `ranges`, or address + a drawn `area` of `[lon, lat]` vertices — exactly one of the two) → immediate 202 Accepted carrying a `lookup_id`. Both are validated before the lookup is charged to the client's budget. To draw an area the page first calls `GET /api/locate?q=` (address → `{address, lat, lon}`, cached, not charged to the lookup budget) to centre its map. Both address endpoints have their own per-client token buckets (suggest: burst 60, then 1/s; locate: burst 20, then 1 per 10 s; 429 with `Retry-After` beyond), refuse `Sec-Fetch-Site: cross-site` with 403, and every call to Adressevælgeren waits for one of 8 shared slots (`ratelimit.go`, `avGet`)
2. Backend creates a session (`sessions.go`) and spawns a goroutine running `runLookup()` in `api.go`
3. Frontend polls `GET /api/progress?id=<lookup_id>` every ~2s until `done: true`. A 404 means the session was replaced or expired, and the client stops polling instead of hanging
4. Backend updates that session's own `Progress` struct (in `progress.go`) as each stage completes:
   - Adressevælger free-text address lookup → DAR radius (or drawn-area) search for nearby addresses
   - Boliga sales scrape (cached 3 days in DB via GORM)
   - Comps estimation (weighted by recency, size, rooms, age, distance)
   - Square-meter aggregation by year
   - Dingeo valuations (optional, skipped if FlareSolverr unavailable)
5. The finished response is stored (`storedlookup.go`) under a share id, separate from the `lookup_id`, and returned as `result_id`. The page writes `?lookup=<result_id>&q=…&r=…` (or `a=<polyline>` in place of `r=` for an area) into the address bar; opening that link fetches `GET /api/result?id=` and renders without re-running the lookup. A `q=` link needs no pick from the list. The outlier filter is no longer the user's choice: every search sends `filter_below_std: 1` (`OUTLIER_FILTER_SIGMA` in `lib/api.ts`), and an older link's `f=` is ignored. Stored results expire after 30 days, after which the link falls back to searching `q` afresh
6. Text filter (beta): on a stored result the page can send `POST /api/interpret` `{result_id, text}` → `{exclude: [addr_idx], include, understood}` (`include` is a list, and `exclude` empty, when the sentence puts addresses back: "Medtag … igen"; otherwise null). The model (`perplexity/pplx-decider-flash-v1.3:free`, OpenRouter Decisions API) gets only the sentence and a glossary and answers yes/no questions about it; code reads numbers, units, directions, floors, house numbers, vague words, "… end min" and street names (edit distance 1 from 7 letters, 2 from 12), and filters the stored addresses. Limits: per client burst 5, then 1 per 30 s; whole server 16/min and 800/UTC day; pause on OpenRouter 429 (its `Retry-After`) and 10 min on 402/403; 10-minute cache by result + sentence. The searched home is never removed

### Backend files
- `api.go` — HTTP routes, `handleLookup`, `runLookup` orchestration, `handleLocate`. `/download/csv` takes `a=<polyline>` (Google encoded polyline, precision 5) as an alternative to `range=`
- `area.go` — drawn-area search: `validateArea` (rounds to 1e-5°, the link's polyline precision, so lookup, link and CSV search one ring under one cache key; 3–200 vertices, inside Denmark, simple ring, 100 m² to π·1000² m² measured in EPSG:25832), `areaWKT` (numbers re-formatted from the projected floats, never copied from the request, because the WKT is inlined into the GraphQL text), `decodePolyline`. A `DARNearbySearch` with `Area` set searches it instead of the circle and is cache-keyed by a SHA-256 of its WKT, because the key is the cache table's primary key; an area is filed under range key `0`
- `boliga.go` — Boliga.dk scraper with DB caching. Sales are matched by `Address.Short()`, and also by `Short() + ", " + SupplementaryTownName()` because Boliga appends a supplerende bynavn (`Skovmose Alle 10, Hareskov`); the name is read off `DawaID`, as it has no column
- `adressevaelger.go` — Adressevælgeren: free-text address search (phonetic → ASCII re-spelling → `/vask/` for historical designations; dead addresses and interval matches are rejected rather than substituted), `avSuggest` for the page's address list (the same phonetic search, with the ASCII re-spelling on a miss), plus batch enrichment of DAR results with street/postal/municipality
- `datafordeler.go` — Datafordeleren DAR GraphQL radius search + EPSG:25832 projection. DAR caps a page at 1000 nodes and rejects a larger `first`, so all three queries are cursor-paginated via `darPostAll`; reading one page silently under-samples dense areas
- `dawa.go` — the `Address` model plus `dawaCacher` (the URL-keyed, 365-day address query cache shared by `AVFuzzySearch` and `DARNearbySearch`; failed *and* empty results are deliberately not cached). No DAWA client remains — the service shut down 1 Oct 2026 and only the `Dawa*` names are legacy
- `bbr.go` — BBR property types for addresses no Boliga sale has typed: one batched `BBR_Enhed` query by DAR address id, unit usage code (`enh020`) mapped to Boliga's four kinds, stored on the address for a year. `Address.PropertyKind()` prefers Boliga's type, and the comps filter compares that
- `dingeo.go` — Dingeo + FlareSolverr valuation scraper
- `comps.go` — Gaussian-weighted comparable sales estimation. `ComputeCompsBenchmark` is the same estimate as of any date, and `AdjustedPremium` the adjustment for the home itself: `step(today) + OwnGapWeight · (gap at purchase − step(then))` in log price per m², where a condition step is `conditionZ · conditionWeight · the comps' log spread` (held to 0.08–0.25). `OwnGapWeight` (0.3) is measured by `cmd/repeat-sales`, whose report is quoted in the comment; `conditionWeight` (0.5) is an assumption, because no register records condition. The lookup response carries none of this: the page computes it. `soldBeforeBuilt` (build year after the sale year: the row is the old house's price over the new house's area) keeps a sale out of the comps, `SalesStatistics`' yearly means and, on the page, the home's own purchase; the sales table keeps it, marked "Før nybyggeri". `soldAsPlot` (a sale in its build year under `exp(−plotGap)` of that year's mean kr/m²: the plot, not the new house) is kept out of the comps and the own purchase the same way, but not the yearly means it is measured against. `AgePremium` (`ageSteps`, measured by `cmd/new-build`: +0.058 to +0.012 for ages 0–25) counts in place of an unanswered condition question, then or today
- `math.go` — IQR outlier filtering, year-over-year stats
- `models.go` — `Config` and the `Store` address streamer (the `Address` model is in `dawa.go`, `Sale` in `boliga.go`)
- `progress.go` — Async progress tracking struct
- `storedlookup.go` — Finished lookups kept 30 days under a share id (`StoredLookup`, pruned on each save) and `GET /api/result`
- `ratelimit.go` — Per-client token buckets for `/api/suggest` and `/api/locate`, keyed by `clientKey` (`clientip.go`), and the cross-site refusal. The 8-slot cap on calls to Adressevælgeren is in `adressevaelger.go` (`avGet`), as is the suggest cache
- `sessions.go` — Per-lookup sessions keyed by `lookup_id`: each owns a `Progress` and a cancel func, so concurrent users don't cancel each other. Caps active lookups at 8 (429 beyond), evicts finished ones after 15 min
- `interpret.go` — `/api/interpret`: validation, per-client and server-wide budget, pause, cache, the OpenRouter call (own `http.Client`, 10 s, no retries)
- `interpret_parse.go` — the text filter's reading: the questions to the model, the sentence parsed in code (matched in a folded æ→ae/ø→oe/å→aa form, because Go's `\b` is ASCII), `findStreets`, `matchedBy`, and the Danish "Forstået som" summary. `property_kind` on each response address is what it filters types by
- `health.go` — `/api/health` + Prometheus `/metrics`
- `app/main.go` — Entry point: flags, DB init, server start
- `cmd/backtest` — hand-run measurement of the comps estimate: holds out every cached sale, values the home from the sales before it through `FormatLookupResponse`, and reports the error, how often the published range held the price and the ± that would have held 80 %, by confidence. Block sales (the `filterBuildingSales` rule) are not held out
- `cmd/repeat-sales` — hand-run measurement of `OwnGapWeight`: fetches full sale histories from Boliga's per-home record (the street lists hold only each home's latest sale; the record endpoint allows about 6 requests a minute, hence the 9 s pacing and the `-cache` file), replays the comps benchmark as of both sales of every home sold twice, and reports the slope of the later gap on the earlier. `-n 0` analyses the cache without fetching

### Frontend files
- `src/App.tsx` — Root state: search params, progress polling, result
- `src/hooks/useSearch.ts` — POST /api/lookup
- `src/hooks/useProgress.ts` — Poll /api/progress, parse result
- `src/hooks/useStoredResult.ts` — Read/write the `?lookup=&q=&r=` (or `a=`) link, plus the condition answers as `o` (owner, `1`/`0`) and `c0`/`c1` (1–5), which a new search link carries over (`c0` only beside `o=1`; an older link with `c0`/`c1` and no `o=` reads as an owner's), and what the reader has narrowed the result to: `x` (excluded `addr_idx` as runs, `3,5-9`) and `t` (the charts' months, `201406-202401`), read only with the stored result they index into and dropped by a new search; on load, render a stored result, or start the linked search when the result has expired. A failed fetch (network, 5xx) is reported rather than treated as expired: the page offers to try again and fills in, but does not run, the linked search. An expired link with no `q=` says so
- `src/hooks/useFilteredData.ts` — Client-side exclusion filtering: unticked sales leave the comps, but the yearly means (`sqmeters`) stay the server's, so a thin latest year cannot move every comp's market adjustment (`TestExcludedSalesKeepTheMarketIndex` and `useFilteredData.test.ts` assert the same numbers)
- `src/lib/compute.ts` — Client-side comps and `computeAdjustedEstimate` (the port of `AdjustedPremium`; `comps_test.go` and `compute.test.ts` assert the same numbers, and the constants must be changed in both; `soldBeforeBuilt`, which on the page includes the plot rule when given the yearly means, and `agePremium` are mirrored too). Each comp carries its sale (`addrIdx`, `when`, `amount`; the page only), from which `compWeights` gives the sales table its "Vægt" column and `neighbourGaps` the strips' dots their names
- `src/lib/market.ts` — The market chart's data as pure functions: `marketSeries` (the server's yearly means, `sqmeters.global`, the index the estimate itself uses), `monthlySeries` (the last year month by month, averaged on the page from the response's sales by the same rules as `SalesStatistics`, so from `rawData`), the period presets (`lastYearRange`: the twelve months up to the latest sale), `marketSentence` and `monthlySentence` (the lede over the chart) and `ownSalePoints`
- `src/lib/estimates.ts` — `ownSales`, `simpleSqmEstimate`, `publicValuation`: the figures the hero and the methods rows share
- `src/lib/api.ts` — fetch() wrappers
- `src/components/SearchForm.tsx` — The search in steps: pick the address, choose radius or drawn area, optionally say whether the home is the user's own ("Ejer du boligen?") and then what condition it is in today and, for an owner only, was in when bought, search
- `src/components/ConditionPicker.tsx` — One condition question as five pills (Dårlig … Som ny), and `OwnerPicker`, the Ja/Nej ownership question asked before them; pressing the picked answer again clears it. `answerOwner` keeps the at-purchase answer to owners and drops every answer when ownership is taken back
- `src/components/DashboardLayout.tsx` — The result as one narrow column read from the top, each part a `Section` (serif headline, one sentence saying what it shows, and an `InfoButton` by the headline saying how to read it) parted by a `Divider`: `EstimateHero` (one rounded figure, `formatMio`, with its kr/m² (`formatSqm`) and its range: the adjusted estimate when there is one, else comps; the range's ⓘ says it held only about half of the prices when replayed on earlier sales), `EstimateMethods` ("Sådan er tallet lavet": every method as a bar and a mark on one kr axis, its figures under the row and what it is behind an ⓘ by its name), `NeighbourComparison`, `MarketChart` with `PeriodPicker` ("Markedet omkring dig": the one chart, drawn with the shadcn wrapper `ui/chart.tsx`; "1 år · 5 år · 10 år · Alt" reads and writes the link's `t`; a period of a year or less is drawn month by month), and `SalesTable` ("Salgene bag tallet", the only wide part, sorted by the "Vægt" column: how much each sale counts in the estimate)
- `src/components/NeighbourComparison.tsx` — "Din bolig mod naboerne": the home against its comparable neighbours at purchase (for a non-owner, the last sale) and today, each a strip of the neighbours as dots (`neighbourGaps`) with the home as ◆; pointing at a strip, or tapping it, names the neighbour nearest the pointer, with its price, its kr/m² as sold and that kr/m² at the strip's date, which is what places the dot. The home's prices and the typical neighbour's are given per m² as well, because that is what compares between homes. Then the questions again (they change no lookup) in a box that is closed until opened, its summary giving the answers, because they were asked in the search; and how "Justeret for din boligs stand" is made
- `src/components/InfoButton.tsx` — An ⓘ that opens an explanation in a Radix popover on a press (not a hover, so it works on a phone). The result page shows figures and status; how a figure is made, how to read a chart and how far to trust a range wait behind one
- `src/components/ShareButton.tsx` — "Del" by a stored result: shares the address bar's link, which is kept current with the answers, `x` and `t` (share sheet where there is one, else copy)
- `src/components/SentenceFilter.tsx` — The text filter box (beta) in the sales card; what it removes is added to the exclusions, and what "Medtag … igen" names is taken out of them
- `src/components/AddressCombobox.tsx` — The live address list (debounced `/api/suggest`, keyboard and ARIA combobox); a building opens to its units
- `src/components/ui/` — Radix UI primitives (tabs, card, button, etc.)

## Behavioral guidelines

### Think before coding
- State assumptions explicitly. If uncertain, ask before implementing.
- If multiple interpretations exist, present them — don't pick silently.
- If something is unclear, name what's confusing and ask.

### Simplicity first
- No features beyond what was asked. No speculative abstractions.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

### Surgical changes
- Don't improve adjacent code, comments, or formatting that wasn't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it — don't delete it.
- Remove imports/variables/functions that *your* changes made unused, but leave pre-existing dead code alone.

### Goal-driven execution
For multi-step tasks, state a brief plan with verifiable checks before starting:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
```

## Available agents

Specialized sub-agents in `.claude/agents/` can be invoked for specific tasks:

| Agent | Use for |
|-------|---------|
| `api-designer` | REST API design, OpenAPI specs, versioning |
| `backend-developer` | Go server-side features, microservices |
| `data-analyst` | Business data insights, dashboards, reports |
| `data-engineer` | Data pipelines, ETL/ELT, data infrastructure |
| `data-scientist` | Statistical analysis, predictive models |
| `debugger` | Bug diagnosis, root cause analysis |
| `deployment-engineer` | CI/CD pipelines, deployment automation |
| `design-bridge` | Translating design specs into UI code |
| `devops-engineer` | Infrastructure automation, containerization |
| `devops-incident-responder` | Production incidents, postmortems |
| `docker-expert` | Docker images, orchestration, optimization |
| `electron-pro` | Electron desktop apps |
| `error-detective` | Error correlation, root cause across services |
| `frontend-developer` | React/Vue/Angular full frontend features |
| `fullstack-developer` | Features spanning DB + API + frontend |
| `git-workflow-manager` | Git workflows, branching strategies |
| `graphql-architect` | GraphQL schemas, federation, query optimization |
| `javascript-pro` | Modern JS/ES2023+, async patterns, Node.js |
| `microservices-architect` | Distributed system design, service decomposition |
| `ml-engineer` | ML pipelines, model serving, retraining |
| `mobile-developer` | React Native / Flutter cross-platform apps |
| `multi-agent-coordinator` | Coordinating concurrent agents, shared state |
| `penetration-tester` | Authorized security testing, vulnerability validation |
| `performance-engineer` | Bottleneck identification, optimization |
| `postgres-pro` | PostgreSQL query optimization, replication, HA |
| `prompt-engineer` | LLM prompt design and evaluation |
| `react-specialist` | React 18+ advanced patterns, performance |
| `readme-generator` | Maintainer-ready README from codebase scan |
| `security-engineer` | Security controls, compliance, threat modeling |
| `sre-engineer` | SLOs, error budgets, reliability automation |
| `test-automator` | Test frameworks, CI/CD test integration |
| `ui-designer` | Visual interfaces, design systems, components |
| `ux-researcher` | Usability testing, user research, personas |
| `websocket-engineer` | Real-time WebSocket/Socket.IO features |

### Key design decisions
- No WebSocket — async work uses HTTP polling
- CSS is injected into the main bundle (single file output); don't try to import a separate CSS file
- Every built file but `index.html` is named by a hash of its content (`vite.config.ts`), so `/dist/` serves them as immutable and only the page itself as `no-cache`
- The look is set by the tokens in `src/index.css`: white, warm near-black type, warm greys and one accent. The accent (`chart-1`) is the user's own home wherever it is drawn; what it is compared with is grey (`chart-2`). Up and down are not coloured green and red. Light only, no dark theme
- Headlines are set in Newsreader (`font-serif`, from `@fontsource-variable/newsreader`), whose files are emitted to `dist/assets/` and served by the app itself, so no request leaves for a font host; body text is the system font
- Dev proxy: Vite forwards `/api` and `/download` to `:8080`, so frontend and backend can run separately in development
- SQLite is the default; PostgreSQL is opt-in via env vars
- Boliga sales are cached by address (3-day TTL) to avoid re-scraping
