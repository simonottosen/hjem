import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { readTimeRange, writeTimeRange } from "@/hooks/useStoredResult";
import type { LookupResponse } from "@/lib/types";
import type { LonLat } from "@/lib/area";
import {
  computeAdjustedEstimate,
  computeCompsBenchmark,
  latestOwnSale,
  neighbourGaps,
  soldBeforeBuilt,
} from "@/lib/compute";
import { MetricsRow } from "./MetricsRow";
import { NeighbourComparison } from "./NeighbourComparison";
import type { HomeAnswers } from "./ConditionPicker";
import { PriceScatterChart } from "./PriceScatterChart";
import { SqMeterLineChart } from "./SqMeterLineChart";
import { SalesTable } from "./SalesTable";
import { SalesFreshness } from "./SalesFreshness";
import { SentenceFilter } from "./SentenceFilter";
import { CsvDownloadButton } from "./CsvDownloadButton";
import { WarningBanner } from "./WarningBanner";
import { TimeRangeSlider } from "./TimeRangeSlider";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

const DAY = 24 * 60 * 60 * 1000;

/** Full time domain spanned by sales, yearly stats and projections. */
function computeDomain(data: LookupResponse): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  const consider = (ms: number) => {
    if (ms < min) min = ms;
    if (ms > max) max = ms;
  };

  for (const s of data.sales ?? []) consider(new Date(s.when).getTime());
  for (const key of Object.keys(data.sqmeters?.global ?? {})) {
    consider(new Date(key).getTime());
  }
  for (const proj of data.sqmeters?.projections ?? []) {
    for (const key of Object.keys(proj)) consider(new Date(key).getTime());
  }

  if (!isFinite(min) || !isFinite(max)) {
    const now = Date.now();
    return [now - 365 * DAY, now];
  }
  // Pad a degenerate (single-point) domain so handles have room to move.
  if (min === max) return [min - 30 * DAY, max + 30 * DAY];
  return [min, max];
}

interface DashboardLayoutProps {
  data: LookupResponse;
  rawData: LookupResponse;
  query: string;
  range: number;
  area: LonLat[] | null;
  excludedAddrs: Set<number>;
  condition: HomeAnswers;
  onConditionChange: (value: HomeAnswers) => void;
  onToggleExcluded: (addrIdx: number) => void;
  onExcludeMany: (addrIdxs: number[]) => void;
  onIncludeMany: (addrIdxs: number[]) => void;
  onClearExcluded: () => void;
}

export function DashboardLayout({
  data,
  rawData,
  query,
  range,
  area,
  excludedAddrs,
  condition,
  onConditionChange,
  onToggleExcluded,
  onExcludeMany,
  onIncludeMany,
  onClearExcluded,
}: DashboardLayoutProps) {
  const [domainMin, domainMax] = useMemo(() => computeDomain(data), [data]);
  // Opened from a link, the charts start where its sender left them.
  const [timeRange, setTimeRange] = useState<[number, number]>(
    () => readTimeRange(window.location.search, domainMin, domainMax) ?? [domainMin, domainMax]
  );

  // Reset the zoom window whenever the underlying time domain changes
  // (new search, or an exclusion that shifts the earliest/latest date). Not on
  // the first render, which would throw away the window a link opened with.
  const shownDomain = useRef<[number, number]>([domainMin, domainMax]);
  useEffect(() => {
    const [min, max] = shownDomain.current;
    if (min === domainMin && max === domainMax) return;
    shownDomain.current = [domainMin, domainMax];
    setTimeRange([domainMin, domainMax]);
  }, [domainMin, domainMax]);

  useEffect(() => {
    writeTimeRange(timeRange, domainMin, domainMax);
  }, [timeRange, domainMin, domainMax]);

  // The slider reads `timeRange` so its handles track the cursor instantly,
  // while the heavy chart redraw runs against a deferred value at lower
  // priority — so dragging never waits on the charts to re-render.
  const chartRange = useDeferredValue(timeRange);

  // The estimate adjusted for the home itself. Computed here and not by the
  // server, because it turns on answers that live on the page, and from
  // `data`, so that it follows the exclusions as the comps estimate does.
  const adjusted = useMemo(() => {
    const primary = data.addresses?.[data.primary_idx];
    if (!primary || !data.addresses || !data.sales) return null;
    return computeAdjustedEstimate(primary, data.addresses, data.sales, data.sqmeters.global, condition);
  }, [data, condition]);

  // Today's comparable neighbours for the card's strip, which shows them
  // whether or not there is anything to adjust by.
  const neighbours = useMemo(() => {
    const primary = data.addresses?.[data.primary_idx];
    if (!primary || !data.addresses || !data.sales) return null;
    const today = computeCompsBenchmark(primary, data.addresses, data.sales, data.sqmeters.global, Date.now());
    return today ? neighbourGaps(today) : null;
  }, [data]);

  // The home's latest sale when it was of the house before the one there now,
  // which the estimate leaves out and the card says why.
  const replacedSale = useMemo(() => {
    const primary = data.addresses?.[data.primary_idx];
    const own = data.sales ? latestOwnSale(data.sales) : null;
    if (!primary || !own || !soldBeforeBuilt(own, primary, data.sqmeters.global)) return null;
    return { when: own.when, amount: own.amount, builtYear: own.build_year > 0 ? own.build_year : primary.built_year };
  }, [data]);

  return (
    <div className="space-y-4">
      {data.warnings && data.warnings.length > 0 && (
        <WarningBanner warnings={data.warnings} />
      )}
      <MetricsRow data={data} adjusted={adjusted} />

      {data.comps_estimate && (
        <NeighbourComparison
          estimate={adjusted}
          replacedSale={replacedSale}
          neighbours={neighbours}
          typical={data.comps_estimate.value}
          condition={condition}
          onConditionChange={onConditionChange}
        />
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Tidsperiode</CardTitle>
        </CardHeader>
        <CardContent>
          <TimeRangeSlider
            min={domainMin}
            max={domainMax}
            value={timeRange}
            onChange={setTimeRange}
          />
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Salgspriser over tid</CardTitle>
          </CardHeader>
          <CardContent>
            <PriceScatterChart data={data} range={chartRange} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">
              Kvadratmeterpris over tid
            </CardTitle>
          </CardHeader>
          <CardContent>
            <SqMeterLineChart data={data} range={chartRange} />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="text-sm">
            Salgsdata
            {excludedAddrs.size > 0 && (
              <span className="text-xs font-normal text-muted-foreground ml-2">
                ({excludedAddrs.size} adresser ekskluderet)
              </span>
            )}
          </CardTitle>
          <CsvDownloadButton query={query} range={range} area={area} />
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {rawData.text_filter && rawData.result_id && (
            <SentenceFilter
              key={rawData.result_id}
              resultId={rawData.result_id}
              excludedCount={excludedAddrs.size}
              onExclude={onExcludeMany}
              onInclude={onIncludeMany}
              onClear={onClearExcluded}
            />
          )}
          <SalesFreshness fetchedAt={rawData.sales_fetched_at} />
          <SalesTable
            data={rawData}
            excludedAddrs={excludedAddrs}
            onToggleExcluded={onToggleExcluded}
          />
        </CardContent>
      </Card>
    </div>
  );
}
