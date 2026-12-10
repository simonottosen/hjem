import { useEffect, useMemo, useRef, useState } from "react";
import { readTimeRange, writeTimeRange } from "@/hooks/useStoredResult";
import type { LookupResponse } from "@/lib/types";
import type { LonLat } from "@/lib/area";
import {
  compWeights,
  computeAdjustedEstimate,
  computeCompsBenchmark,
  latestOwnSale,
  neighbourGaps,
  soldBeforeBuilt,
} from "@/lib/compute";
import { inRange, marketSentence, marketSeries, monthlySentence, monthlySeries, ownSalePoints } from "@/lib/market";
import { EstimateHero } from "./EstimateHero";
import { EstimateMethods } from "./EstimateMethods";
import { NeighbourComparison } from "./NeighbourComparison";
import type { HomeAnswers } from "./ConditionPicker";
import { MarketChart, PeriodPicker } from "./MarketChart";
import { SalesTable } from "./SalesTable";
import { SalesFreshness } from "./SalesFreshness";
import { SentenceFilter } from "./SentenceFilter";
import { CsvDownloadButton } from "./CsvDownloadButton";
import { WarningBanner } from "./WarningBanner";
import { Section } from "./Section";
import { Divider } from "./Divider";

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

// The result as one column read from the top: the answer, how it was made,
// the home against its neighbours, the market around it, and last the sales
// all of it rests on. Each part opens by saying what it shows, and draws one
// thing.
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
  // Opened from a link, the market chart starts where its sender left it.
  const [timeRange, setTimeRange] = useState<[number, number]>(
    () => readTimeRange(window.location.search, domainMin, domainMax) ?? [domainMin, domainMax]
  );

  // Show the whole period again whenever the underlying time domain changes
  // (new search, or an exclusion that shifts the earliest/latest date). Not on
  // the first render, which would throw away the period a link opened with.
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

  // The estimate adjusted for the home itself. Computed here and not by the
  // server, because it turns on answers that live on the page, and from
  // `data`, so that it follows the exclusions as the comps estimate does.
  const adjusted = useMemo(() => {
    const primary = data.addresses?.[data.primary_idx];
    if (!primary || !data.addresses || !data.sales) return null;
    return computeAdjustedEstimate(primary, data.addresses, data.sales, data.sqmeters.global, condition);
  }, [data, condition]);

  // Today's comparable neighbours: the dots of the strip, which shows them
  // whether or not there is anything to adjust by, and how much each of their
  // sales counts, for the sales table.
  const today = useMemo(() => {
    const primary = data.addresses?.[data.primary_idx];
    if (!primary || !data.addresses || !data.sales) return null;
    return computeCompsBenchmark(primary, data.addresses, data.sales, data.sqmeters.global, Date.now());
  }, [data]);
  const neighbours = useMemo(() => (today ? neighbourGaps(today) : null), [today]);
  const weights = useMemo(() => (today ? compWeights(today) : new Map<string, number>()), [today]);

  // The home's latest sale when it was of the house before the one there now,
  // which the estimate leaves out and the card says why.
  const replacedSale = useMemo(() => {
    const primary = data.addresses?.[data.primary_idx];
    const own = data.sales ? latestOwnSale(data.sales) : null;
    if (!primary || !own || !soldBeforeBuilt(own, primary, data.sqmeters.global)) return null;
    return { when: own.when, amount: own.amount, builtYear: own.build_year > 0 ? own.build_year : primary.built_year };
  }, [data]);

  // A year or less is shown month by month, from the sales themselves; longer
  // periods year by year, from the server's means. The months are counted from
  // `rawData`, as the server's means are, so an exclusion moves neither.
  const monthly = timeRange[1] - timeRange[0] <= 366 * DAY;
  const market = useMemo(
    () => (monthly ? monthlySeries(rawData, timeRange) : inRange(marketSeries(data.sqmeters.global), timeRange)),
    [monthly, data, rawData, timeRange]
  );
  const ownSales = useMemo(
    () =>
      monthly
        ? ownSalePoints(data).filter((o) => o.t >= timeRange[0] && o.t <= timeRange[1])
        : inRange(ownSalePoints(data), timeRange),
    [monthly, data, timeRange]
  );

  const nSales = rawData.sales?.length ?? 0;
  const nAddresses = rawData.addresses?.length ?? 0;

  return (
    <div className="space-y-16 pt-8 sm:pt-12">
      {data.warnings && data.warnings.length > 0 && (
        <div className="mx-auto max-w-[540px]">
          <WarningBanner warnings={data.warnings} />
        </div>
      )}

      <EstimateHero data={data} adjusted={adjusted} />

      <Divider />
      <Section
        title="Sådan er tallet lavet"
        lede="Boligen er regnet på flere måder, vist på samme akse, så du kan se, hvor enige de er."
        info={
          <>
            <p>En bjælke er det interval, en måde tror på, og mærket er dens tal.</p>
            <p>
              Intervallerne er ikke sikre grænser: da vi prøvede beregningen på tidligere salg, lå omkring halvdelen af
              de faktiske priser inden for.
            </p>
          </>
        }
      >
        <EstimateMethods data={data} adjusted={adjusted} />
      </Section>

      {data.comps_estimate && (
        <>
          <Divider />
          <Section
            title="Din bolig mod naboerne"
            lede="Hvor boligen ligger blandt de sammenlignelige naboer: da den sidst blev solgt, og i dag."
            info={
              <p>
                Hver prik er en sammenlignelig nabo, sat efter hvad den solgte for pr. m² mod den typiske nabo. Jo
                større prik, jo mere tæller den. Din bolig er ◆. Peg på en prik, eller tryk på den, for at se naboen.
              </p>
            }
          >
            <NeighbourComparison
              estimate={adjusted}
              replacedSale={replacedSale}
              neighbours={neighbours}
              addresses={data.addresses}
              typical={data.comps_estimate.value}
              typicalSqm={data.comps_estimate.sqm_price}
              condition={condition}
              onConditionChange={onConditionChange}
            />
          </Section>
        </>
      )}

      <Divider />
      <Section
        title="Markedet omkring dig"
        lede={
          (monthly ? monthlySentence(market) : marketSentence(market)) ??
          "Hvad en kvadratmeter er blevet solgt for i området, år for år."
        }
      >
        <PeriodPicker domain={[domainMin, domainMax]} value={timeRange} onChange={setTimeRange} />
        <MarketChart points={market} own={ownSales} months={monthly ? timeRange : undefined} />
      </Section>

      <Divider />
      <Section
        wide
        title="Salgene bag tallet"
        lede={
          <>
            {nSales} salg fra {nAddresses} adresser.
            {excludedAddrs.size > 0 && ` ${excludedAddrs.size} adresser er holdt ude.`}
          </>
        }
        info={
          <>
            {weights.size > 0 && (
              <p>
                De {weights.size}, der ligner din bolig mest, tæller med i estimatet: jo længere bjælke under
                "Vægt", jo mere.
              </p>
            )}
            <p>Fjern et flueben for at holde en adresse ude.</p>
          </>
        }
      >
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
        <SalesTable data={rawData} weights={weights} excludedAddrs={excludedAddrs} onToggleExcluded={onToggleExcluded} />
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="max-w-[540px]">
            <SalesFreshness fetchedAt={rawData.sales_fetched_at} />
          </div>
          <CsvDownloadButton query={query} range={range} area={area} />
        </div>
      </Section>
    </div>
  );
}
