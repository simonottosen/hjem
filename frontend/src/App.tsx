import { useState, useCallback, useEffect } from "react";
import { ExternalLink, Pencil } from "lucide-react";
import { useSearch } from "@/hooks/useSearch";
import { useProgress } from "@/hooks/useProgress";
import { useFilteredData } from "@/hooks/useFilteredData";
import {
  readConditionAnswers,
  readExclusions,
  useStoredResult,
  writeConditionAnswers,
  writeExclusions,
  writeSearchLink,
  type FullSearchLink,
  type LinkProblem,
} from "@/hooks/useStoredResult";
import type { HomeAnswers } from "@/components/ConditionPicker";
import { SearchForm, type AreaMode } from "@/components/SearchForm";
import { areaM2, formatKm2, type LonLat } from "@/lib/area";
import { Button } from "@/components/ui/button";
import { ProgressBar } from "@/components/ProgressBar";
import { ProgressMap } from "@/components/ProgressMap";
import { ErrorAlert } from "@/components/ErrorAlert";
import { DashboardLayout } from "@/components/DashboardLayout";
import { StoredResultBanner } from "@/components/StoredResultBanner";
import { ShareButton } from "@/components/ShareButton";
import { Divider } from "@/components/Divider";

function Footer() {
  return (
    <footer className="pt-16 pb-8 text-center text-xs text-faint">
      <p>
        Lavet af Simon Ottosen, baseret på det oprindelige arbejde af Thomas Panum
      </p>
      <a
        href="https://github.com/simonottosen/hjem"
        target="_blank"
        rel="noopener noreferrer"
        className="mt-1 inline-flex items-center gap-1 transition-colors hover:text-foreground"
      >
        <ExternalLink className="size-3" />
        github.com/simonottosen/hjem
      </a>
    </footer>
  );
}

// Shown on the landing page when the link it was opened with could not be
// shown. In the style of the no-sales notice: nothing is broken on the page,
// the link just did not lead anywhere this time.
function LinkProblemNotice({
  problem,
  addressFilled,
  onRetry,
  retrying,
}: {
  problem: LinkProblem;
  addressFilled: boolean;
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <div role="alert" className="space-y-2 rounded-2xl bg-secondary px-4 py-3 text-sm text-body">
      {problem === "failed" ? (
        <>
          <p>
            Det gemte resultat fra linket kunne ikke hentes lige nu.
            {addressFilled && " Adressen er udfyldt herunder, hvis du hellere vil søge igen."}
          </p>
          <Button size="sm" variant="outline" onClick={onRetry} disabled={retrying}>
            Prøv igen
          </Button>
        </>
      ) : (
        <p>
          Resultatet fra linket gemmes ikke længere — resultater gemmes i 30 dage. Find adressen
          herunder for at søge igen.
        </p>
      )}
    </div>
  );
}

export default function App() {
  const { data, isLoading, error, search, setResult, setSearchError } = useSearch();
  const { progress, map, startPolling, reset } = useProgress();

  // Form state lifted here so it survives layout changes
  // The address picked from the list (or given by a link): never free text.
  const [query, setQuery] = useState("");
  const [range, setRange] = useState("250");
  // The radius stays remembered while an area is drawn, so switching back
  // finds it as it was left — and the other way round.
  const [mode, setMode] = useState<AreaMode>("radius");
  const [area, setArea] = useState<LonLat[] | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  // When the result on screen was made, if it came from a link rather than a
  // search run just now.
  const [storedAt, setStoredAt] = useState<string | null>(null);
  // The search behind the result on screen, which the form stops describing
  // as soon as the user touches it. One click on the area toggle would
  // otherwise turn the CSV link into a download of a different search.
  const [searched, setSearched] = useState<FullSearchLink | null>(null);
  // Why the link the page was opened with could not be shown, if it could not.
  const [linkProblem, setLinkProblem] = useState<LinkProblem | null>(null);
  // Above results the form folds into a line saying what was searched, and
  // opens again on request.
  const [formOpen, setFormOpen] = useState(false);

  // The condition of the home: whether the user owns it, and as they rate it,
  // what it was like when bought (asked of an owner only) and today. Not part
  // of the search. It changes how the result is read for this one home, on
  // the page, and so can be answered or changed with a result already
  // showing. Kept in the link so that it shows the same figures to whoever
  // opens it.
  const [condition, setCondition] = useState<HomeAnswers>(() =>
    readConditionAnswers(window.location.search)
  );
  const changeCondition = useCallback((answers: HomeAnswers) => {
    setCondition(answers);
    writeConditionAnswers(answers);
  }, []);
  // The answers are about one home, so another address starts without them.
  const changeQuery = useCallback(
    (address: string) => {
      setQuery(address);
      changeCondition({});
    },
    [changeCondition]
  );

  // Address exclusion state
  const [excludedAddrs, setExcludedAddrs] = useState<Set<number>>(new Set());

  const toggleExcluded = useCallback((addrIdx: number) => {
    setExcludedAddrs((prev) => {
      const next = new Set(prev);
      if (next.has(addrIdx)) {
        next.delete(addrIdx);
      } else {
        next.add(addrIdx);
      }
      return next;
    });
  }, []);

  // What the text filter removes is added to what is already excluded. Never
  // the searched home: the server leaves it out too, and the page would have
  // nothing to compare against.
  const excludeMany = useCallback(
    (addrIdxs: number[]) => {
      setExcludedAddrs((prev) => {
        const next = new Set(prev);
        for (const i of addrIdxs) {
          if (i !== data?.primary_idx) next.add(i);
        }
        return next;
      });
    },
    [data?.primary_idx],
  );
  // "Medtag … igen" in the text filter puts addresses back.
  const includeMany = useCallback((addrIdxs: number[]) => {
    setExcludedAddrs((prev) => {
      const next = new Set(prev);
      for (const i of addrIdxs) next.delete(i);
      return next;
    });
  }, []);
  const clearExcluded = useCallback(() => setExcludedAddrs(new Set()), []);

  // Kept in the link once there is a result for them to refer to. Before that
  // the link may hold the exclusions of the result about to be loaded, which
  // writing the still empty set would wipe.
  useEffect(() => {
    if (data) writeExclusions(excludedAddrs);
  }, [data, excludedAddrs]);

  // Filtered + recomputed data
  const filteredData = useFilteredData(data, excludedAddrs);

  // The searched address is always present in `addresses` — it is what
  // primary_idx points at, whether or not it has ever been sold — so the
  // address count no longer tells us whether the lookup found anything.
  // Sales do. Judged on the unfiltered response so that excluding every
  // neighbour narrows the dashboard rather than replacing it with a
  // "nothing found" message.
  const foundNoSales = !!data && (data.sales?.length ?? 0) === 0;
  const hasResults = !isLoading && !error && !!filteredData && !foundNoSales;

  // Takes the search as arguments rather than reading the form state, which a
  // link has only just asked React to set.
  const runSearch = useCallback(
    (link: FullSearchLink) => {
      setHasSearched(true);
      setExcludedAddrs(new Set());
      setStoredAt(null);
      setSearched(link);
      // The progress map takes over from here, and two maps on one page is
      // one too many on a phone.
      setFormOpen(false);
      reset();
      // The address goes into the URL now, so a reload mid-lookup searches
      // again; the stored id joins it once there is one.
      writeSearchLink(link);
      search(
        link.query,
        Number(link.range),
        (session) => {
          startPolling(
            session,
            (result) => {
              setResult(result);
              writeSearchLink(link, result.result_id);
            },
            setSearchError
          );
        },
        link.area
      );
    },
    [search, reset, startPolling, setResult, setSearchError]
  );

  const handleSearch = useCallback(() => {
    if (!query.trim()) return;
    if (mode === "area") {
      if (!area) return;
      runSearch({ query, range, area });
    } else {
      runSearch({ query, range });
    }
  }, [query, range, mode, area, runSearch]);

  const { pending: linkPending, retry: retryLink } = useStoredResult(
    (stored) => {
      setLinkProblem(null);
      const full = {
        query: stored.query,
        range: String(stored.ranges[0] ?? range),
        area: stored.area?.length ? stored.area : undefined,
      };
      setQuery(full.query);
      setRange(full.range);
      if (full.area) {
        setMode("area");
        setArea(full.area);
      }
      setHasSearched(true);
      setStoredAt(stored.created_at);
      setSearched(full);
      setExcludedAddrs(
        readExclusions(window.location.search, stored.result.addresses?.length ?? 0, stored.result.primary_idx)
      );
      setResult(stored.result);
    },
    (link) => {
      setLinkProblem(null);
      const full = {
        query: link.query,
        range: link.range ?? range,
        area: link.area,
      };
      setQuery(full.query);
      setRange(full.range);
      if (full.area) {
        setMode("area");
        setArea(full.area);
      }
      runSearch(full);
    },
    (problem, link) => {
      setLinkProblem(problem);
      // Filled in, not searched: see useStoredResult.
      if (link) {
        setQuery(link.query);
        setRange(link.range ?? range);
        if (link.area) {
          setMode("area");
          setArea(link.area);
        }
      }
    }
  );

  const searchFormProps = {
    query,
    range,
    mode,
    area,
    condition,
    onQueryChange: changeQuery,
    onRangeChange: setRange,
    onModeChange: setMode,
    onAreaChange: setArea,
    onConditionChange: changeCondition,
    onSearch: handleSearch,
    isLoading: isLoading || linkPending,
  };

  // Before first search ever: centered landing page
  if (!hasSearched) {
    return (
      // Near the top on a phone, where a centred box would sit under the
      // keyboard together with the address list that opens below it.
      <div className="min-h-screen bg-background flex items-start sm:items-center justify-center px-4">
        <div className="w-full max-w-[540px] space-y-10 py-10 sm:py-16">
          <div className="space-y-6 text-center">
            <Divider />
            <h1 className="font-serif text-[50px] leading-none tracking-[-0.025em]">Hjem</h1>
            <div className="mx-auto max-w-[400px] space-y-3">
              <p className="text-lg leading-[26px] text-muted-foreground">
                Prisanalyse af danske boliger baseret på historiske salgsdata fra Boliga
                og vurderinger fra Dingeo.
              </p>
              <p className="text-sm text-faint">
                Find boligen, vælg området omkring den, og se salgspriser,
                kvadratmeterpriser og estimeret værdi.
              </p>
            </div>
          </div>
          {linkProblem && (
            <LinkProblemNotice
              problem={linkProblem}
              addressFilled={!!query}
              onRetry={retryLink}
              retrying={linkPending}
            />
          )}
          <SearchForm {...searchFormProps} />
          {linkPending && (
            <p className="text-center text-sm text-muted-foreground">Henter gemt resultat...</p>
          )}
          <Footer />
        </div>
      </div>
    );
  }

  // After search: compact header with results/loading/error
  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-5xl px-4 py-4 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
          <h1 className="shrink-0 font-serif text-2xl leading-none tracking-[-0.02em]">Hjem</h1>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <p className="min-w-0 flex-1 truncate text-sm">
              {searched && (
                <>
                  <span className="font-medium">{searched.query}</span>
                  <span className="text-muted-foreground">
                    {" · "}
                    {searched.area
                      ? `Tegnet område ${formatKm2(areaM2(searched.area))}`
                      : `Radius ${searched.range} m`}
                  </span>
                </>
              )}
            </p>
            {/* Only a stored result can be shared: the link to anything else
                would start a new search. */}
            {hasResults && data?.result_id && searched && <ShareButton title={searched.query} />}
            {formOpen ? (
              <Button variant="ghost" size="sm" className="shrink-0" onClick={() => setFormOpen(false)}>
                Luk
              </Button>
            ) : (
              <Button variant="outline" size="sm" className="shrink-0" onClick={() => setFormOpen(true)}>
                <Pencil />
                Ændr søgning
              </Button>
            )}
          </div>
        </div>

        {formOpen && (
          <div className="mx-auto max-w-[540px] rounded-2xl p-5 shadow-field">
            <SearchForm {...searchFormProps} />
          </div>
        )}

        {isLoading && (
          // The map sits above the bar rather than behind it: its attribution
          // control lives in its own bottom-right corner and would land on top
          // of the ETA.
          <div className="mx-auto max-w-2xl space-y-2 pt-8">
            <ProgressMap map={map} />
            <ProgressBar progress={progress} />
          </div>
        )}

        {!isLoading && error && (
          <div className="mx-auto max-w-[540px]">
            <ErrorAlert error={error} />
          </div>
        )}

        {/* Not gated on sales: a linked lookup that found none is just as
            old, and "nothing sold here" can stop being true within a month. */}
        {!isLoading && !error && data && storedAt && (
          <div className="mx-auto max-w-[540px]">
            <StoredResultBanner createdAt={storedAt} />
          </div>
        )}

        {!isLoading && !error && foundNoSales && (
          <div className="mx-auto max-w-[540px] rounded-2xl bg-secondary px-4 py-3 text-sm text-body">
            Ingen sammenlignelige salg fundet i området.{" "}
            {searched?.area ? "Prøv at tegne et større område." : "Prøv at søge med en større radius."}
          </div>
        )}

        {hasResults && (
          <DashboardLayout
            data={filteredData!}
            rawData={data!}
            query={searched?.query ?? query}
            range={Number(searched?.range ?? range)}
            area={searched?.area ?? null}
            excludedAddrs={excludedAddrs}
            condition={condition}
            onConditionChange={changeCondition}
            onToggleExcluded={toggleExcluded}
            onExcludeMany={excludeMany}
            onIncludeMany={includeMany}
            onClearExcluded={clearExcluded}
          />
        )}

        <Footer />
      </div>
    </div>
  );
}
