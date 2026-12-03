import { useMemo, useState } from "react";
import type { CompsEstimate, LookupResponse } from "@/lib/types";
import { soldBeforeBuilt, type AdjustedEstimate } from "@/lib/compute";
import { formatDKK, formatDate, formatPct } from "@/lib/formatting";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Home, Landmark, BarChart3, ArrowUpRight, ArrowDownRight, Info, AlertTriangle, ChevronDown } from "lucide-react";

interface MetricsRowProps {
  data: LookupResponse;
  // The estimate adjusted for the home itself, when there is something to
  // adjust by.
  adjusted?: AdjustedEstimate | null;
}

function InfoTip({ text }: { text: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex items-center justify-center size-6 sm:size-3.5 rounded-full bg-muted-foreground/20 text-muted-foreground cursor-help">
          <Info className="size-3.5 sm:size-2.5" />
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-[250px] text-xs font-normal">
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

function PctBadge({ pct }: { pct: number }) {
  const positive = pct >= 0;
  return (
    <span
      className={`inline-flex items-center gap-0.5 text-xs font-medium ${
        positive ? "text-foreground" : "text-muted-foreground"
      }`}
    >
      {positive ? <ArrowUpRight className="size-3" /> : <ArrowDownRight className="size-3" />}
      {formatPct(pct)}
    </span>
  );
}

function CompsConfidence({ comps }: { comps: CompsEstimate }) {
  return (
    <div className="flex items-center gap-1.5 mt-1">
      <Badge
        variant={comps.confidence === "high" ? "default" : comps.confidence === "medium" ? "secondary" : "outline"}
        className="text-[10px]"
      >
        {comps.confidence === "high" ? "Høj" : comps.confidence === "medium" ? "Middel" : "Lav"} tillid
      </Badge>
      <span className="text-xs text-muted-foreground">
        {comps.num_comps} boliger
      </span>
    </div>
  );
}

const COMPS_TIP =
  "Vægtet estimat baseret på nylige salg i området med lignende størrelse, antal rum, byggeår og afstand. Nyere og mere lignende boliger vægtes højere.";

export function MetricsRow({ data, adjusted }: MetricsRowProps) {
  const addrs = data.addresses ?? [];
  const sales = data.sales ?? [];
  const primary = addrs[data.primary_idx];
  const valuation = data.valuation;
  const comps = data.comps_estimate;
  const hasValuation = !!valuation && valuation.includedEvals?.length > 0;
  // A fetch that failed and a property with no public valuation both arrive as
  // an absent `valuation`. Rendering them the same way is what made a broken
  // Dingeo look like an ordinary two-estimate result.
  const valuationUnavailable = !!data.valuation_unavailable;

  // Primary address sales (sorted newest first)
  const primarySales = useMemo(() => {
    return sales
      .filter((s) => s.addr_idx === data.primary_idx)
      .sort((a, b) => new Date(b.when).getTime() - new Date(a.when).getTime());
  }, [sales, data.primary_idx]);

  const lastSale = primarySales[0];
  const prevSale = primarySales[1];
  // A last sale of the house before the one there now is shown, but no
  // estimate is measured against it: "+199 %" over the old house's price says
  // nothing about the new one.
  const lastBeforeBuilt = !!lastSale && !!primary && soldBeforeBuilt(lastSale, primary, data.sqmeters.global);
  const pricedSale = lastBeforeBuilt ? undefined : lastSale;

  const salePctChange = useMemo(() => {
    if (!lastSale || !prevSale || prevSale.amount === 0) return null;
    return ((lastSale.amount - prevSale.amount) / prevSale.amount) * 100;
  }, [lastSale, prevSale]);

  // Latest year aggregation
  const globalEntries = Object.entries(data.sqmeters.global);
  const sorted = globalEntries.sort(
    ([a], [b]) => new Date(b).getTime() - new Date(a).getTime()
  );
  const latest = sorted[0];
  const prevYear = sorted[1];

  const yoyPctChange = useMemo(() => {
    if (!latest || !prevYear || prevYear[1].mean === 0) return null;
    return ((latest[1].mean - prevYear[1].mean) / prevYear[1].mean) * 100;
  }, [latest, prevYear]);

  // Sqm-based projected value
  const sqmProjectedValue = useMemo(() => {
    if (!primary?.building_size) return null;
    if (data.sqmeters.projections?.length) {
      const lastProj =
        data.sqmeters.projections[data.sqmeters.projections.length - 1];
      if (lastProj) {
        let latestYear = "";
        let latestVal = 0;
        for (const [dateStr, val] of Object.entries(lastProj)) {
          if (dateStr > latestYear) {
            latestYear = dateStr;
            latestVal = val;
          }
        }
        if (latestVal > 0) {
          return { value: Math.round(latestVal * primary.building_size), sqmPrice: latestVal };
        }
      }
    }
    if (latest) {
      return { value: Math.round(latest[1].mean * primary.building_size), sqmPrice: latest[1].mean };
    }
    return null;
  }, [data.sqmeters, primary, latest]);

  const [showSecondaryEstimates, setShowSecondaryEstimates] = useState(false);
  const [showAllValuations, setShowAllValuations] = useState(false);

  const compsPctChange = useMemo(() => {
    if (!comps || !pricedSale || pricedSale.amount === 0) return null;
    return ((comps.value - pricedSale.amount) / pricedSale.amount) * 100;
  }, [comps, pricedSale]);

  const adjustedPctChange = useMemo(() => {
    if (!adjusted || !pricedSale || pricedSale.amount === 0) return null;
    return ((adjusted.value - pricedSale.amount) / pricedSale.amount) * 100;
  }, [adjusted, pricedSale]);

  const simplePctChange = useMemo(() => {
    if (!sqmProjectedValue || !pricedSale || pricedSale.amount === 0) return null;
    return ((sqmProjectedValue.value - pricedSale.amount) / pricedSale.amount) * 100;
  }, [sqmProjectedValue, pricedSale]);

  return (
    <TooltipProvider>
    <div className="space-y-3">
      {/* Main row: 4 columns, estimate spans 2 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {/* Card 1: Address + last sale (merged) */}
        <Card className="py-4">
          <CardHeader className="pb-1 px-4">
            <CardTitle className="text-xs text-muted-foreground flex items-center gap-1">
              <Home className="size-3" />
              Bolig
            </CardTitle>
          </CardHeader>
          <CardContent className="px-4 space-y-2">
            <div>
              <p className="text-sm font-semibold truncate">
                {primary?.full_txt ?? "—"}
              </p>
              <div className="flex flex-wrap gap-1 mt-1">
                {primary?.building_size > 0 && (
                  <Badge variant="secondary">{primary.building_size} m²</Badge>
                )}
                {primary?.rooms > 0 && (
                  <Badge variant="outline">{primary.rooms} vær.</Badge>
                )}
                {primary?.built_year > 0 && (
                  <Badge variant="outline">{primary.built_year}</Badge>
                )}
                {primary?.energy_marking && (
                  <Badge variant="outline">
                    {primary.energy_marking.toUpperCase()}
                  </Badge>
                )}
              </div>
            </div>
            {lastSale && (
              <div className="border-t pt-2">
                <div className="flex items-baseline gap-2">
                  <p className="text-lg font-bold">{formatDKK(lastSale.amount)}</p>
                  {salePctChange != null && <PctBadge pct={salePctChange} />}
                </div>
                <p className="text-xs text-muted-foreground">
                  Seneste salg {formatDate(lastSale.when)}
                  {lastBeforeBuilt ? (
                    <span>, før det nuværende hus fra {lastSale.build_year || primary.built_year}</span>
                  ) : primary?.building_size > 0 && (
                    <span>
                      {" "}({Math.round(lastSale.amount / primary.building_size).toLocaleString("da-DK")} kr/m²)
                    </span>
                  )}
                </p>
                {prevSale && (
                  <p className="text-xs text-muted-foreground">
                    Forrige: {formatDKK(prevSale.amount)} ({formatDate(prevSale.when)})
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Card 2: Estimated value — double width */}
        <Card className="py-4 sm:col-span-2">
          <CardHeader className="pb-1 px-4">
            <CardTitle className="text-xs text-muted-foreground flex items-center gap-1">
              <Landmark className="size-3" />
              Estimeret værdi
            </CardTitle>
          </CardHeader>
          <CardContent className="px-4">
            {/* Primary estimate: always visible. Adjusted for the home itself
                when there is something to adjust by, else comparable sales. */}
            {adjusted ? (
              <div className="space-y-1">
                <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium inline-flex items-center gap-1">
                  Justeret for din boligs stand
                  <InfoTip text="Sammenlignelige salg, justeret for hvad boligen selv blev solgt for i forhold til naboerne dengang og for den stand, du har angivet. Se 'Din bolig mod naboerne' nedenfor." />
                </p>
                <div className="flex items-baseline gap-2">
                  <p className="text-2xl font-bold">
                    ~{formatDKK(adjusted.value)}
                  </p>
                  {adjustedPctChange != null && <PctBadge pct={adjustedPctChange} />}
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  Bedste estimerede interval: {formatDKK(adjusted.low)}–{formatDKK(adjusted.high)}
                </p>
              </div>
            ) : (
              <div className="space-y-1">
                <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium inline-flex items-center gap-1">
                  Sammenlignelige salg
                  <InfoTip text={COMPS_TIP} />
                </p>
                {comps ? (
                  <>
                    <div className="flex items-baseline gap-2">
                      <p className="text-2xl font-bold">
                        ~{formatDKK(comps.value)}
                      </p>
                      {compsPctChange != null && <PctBadge pct={compsPctChange} />}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {comps.sqm_price.toLocaleString("da-DK")} kr/m²
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Bedste estimerede interval: {formatDKK(comps.low)}–{formatDKK(comps.high)}
                    </p>
                    <CompsConfidence comps={comps} />
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">Ikke nok data</p>
                )}
              </div>
            )}

            {/* Secondary estimates: collapsible on mobile, always visible on sm+ */}
            {(adjusted || sqmProjectedValue || hasValuation || valuationUnavailable) && (
              <>
                {/* Toggle button — mobile only */}
                <button
                  type="button"
                  className="sm:hidden flex items-center gap-1 text-xs text-muted-foreground mt-3 py-1"
                  onClick={() => setShowSecondaryEstimates((v) => !v)}
                >
                  <ChevronDown className={`size-3.5 transition-transform ${showSecondaryEstimates ? "rotate-180" : ""}`} />
                  {showSecondaryEstimates ? "Skjul andre estimater" : "Vis andre estimater"}
                </button>

                <div className={`mt-3 pt-3 border-t space-y-2.5 ${showSecondaryEstimates ? "" : "hidden"} sm:block`}>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {/* Comparable sales, when the adjusted estimate leads */}
                    {adjusted && (
                      <div>
                        <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium inline-flex items-center gap-1">
                          Sammenlignelige salg
                          <InfoTip text={COMPS_TIP} />
                        </p>
                        {comps ? (
                          <>
                            <div className="flex items-baseline gap-2">
                              <p className="text-base font-semibold">
                                ~{formatDKK(comps.value)}
                              </p>
                              {compsPctChange != null && <PctBadge pct={compsPctChange} />}
                            </div>
                            <p className="text-xs text-muted-foreground">
                              {comps.sqm_price.toLocaleString("da-DK")} kr/m²
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {formatDKK(comps.low)}–{formatDKK(comps.high)}
                            </p>
                            <CompsConfidence comps={comps} />
                          </>
                        ) : (
                          <p className="text-xs text-muted-foreground">Ikke nok data</p>
                        )}
                      </div>
                    )}

                    {/* Simple m² estimate */}
                    {sqmProjectedValue && (
                      <div>
                        <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium inline-flex items-center gap-1">
                          Simpel m²-pris
                          <InfoTip text="Områdets gennemsnitlige kvadratmeterpris ganget med boligens størrelse. Tager ikke højde for forskelle i stand, rum eller byggeår." />
                        </p>
                        <div className="flex items-baseline gap-2">
                          <p className="text-base font-semibold">
                            ~{formatDKK(sqmProjectedValue.value)}
                          </p>
                          {simplePctChange != null && <PctBadge pct={simplePctChange} />}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {sqmProjectedValue.sqmPrice.toLocaleString("da-DK")} kr/m² × {primary?.building_size} m²
                        </p>
                      </div>
                    )}

                    {/* Public valuation could not be fetched */}
                    {valuationUnavailable && (
                      <div>
                        <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium inline-flex items-center gap-1">
                          Gns. offentlige vurderinger
                          <InfoTip text="Gennemsnit af offentligt tilgængelige vurderinger fra bl.a. Skat, Realkredit, Geomatics AVM og Vertex AI. Kilden svarede ikke denne gang — tallet mangler, og boligen har ikke nødvendigvis ingen offentlig vurdering." />
                        </p>
                        <p className="text-base font-semibold text-muted-foreground inline-flex items-center gap-1.5">
                          <AlertTriangle className="size-3.5 text-muted-foreground" />
                          Ikke tilgængelig
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Kunne ikke hentes
                        </p>
                      </div>
                    )}

                    {/* Average of public valuations */}
                    {hasValuation && (() => {
                      const included = valuation.includedEvals;
                      const dingeoMean = Math.round(
                        included.reduce((sum, e) => sum + e.value, 0) / included.length
                      );
                      const dingeoMin = Math.min(...included.map((e) => e.value));
                      const dingeoMax = Math.max(...included.map((e) => e.value));
                      return (
                        <div>
                          <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium inline-flex items-center gap-1">
                            Gns. offentlige vurderinger
                            <InfoTip text="Gennemsnit af offentligt tilgængelige vurderinger fra bl.a. Skat, Realkredit, Geomatics AVM og Vertex AI. De enkelte vurderinger vises nedenfor." />
                          </p>
                          <p className="text-base font-semibold">
                            ~{formatDKK(dingeoMean)}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {formatDKK(dingeoMin)}–{formatDKK(dingeoMax)}
                          </p>
                        </div>
                      );
                    })()}
                  </div>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        {/* Card 3: Data overview */}
        <Card className="py-4">
          <CardHeader className="pb-1 px-4">
            <CardTitle className="text-xs text-muted-foreground flex items-center gap-1">
              <BarChart3 className="size-3" />
              Datagrundlag
            </CardTitle>
          </CardHeader>
          <CardContent className="px-4">
            <p className="text-2xl font-bold">{sales.length}</p>
            <p className="text-xs text-muted-foreground">
              salg fra {addrs.length} adresser
            </p>
            {latest && (
              <div className="flex items-center gap-1.5 mt-1">
                <p className="text-xs text-muted-foreground">
                  m²-pris {new Date(latest[0]).getFullYear()}:
                </p>
                {yoyPctChange != null && <PctBadge pct={yoyPctChange} />}
              </div>
            )}
            {data.warnings && data.warnings.length > 0 && (
              <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1">
                <AlertTriangle className="size-3" />
                Ufuldstændigt datagrundlag
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Dingeo estimates detail row */}
      {hasValuation && (
        <Card className="py-3">
          <CardContent className="px-4">
            {/* Mobile: show first 2, expand for rest */}
            <div className="sm:hidden">
              <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                {valuation.includedEvals.slice(0, 2).map((est) => (
                  <div key={est.link}>
                    <p className="text-xs text-muted-foreground truncate">{est.name}</p>
                    <p className="text-sm font-semibold font-mono">{formatDKK(est.value)}</p>
                  </div>
                ))}
              </div>
              {valuation.includedEvals.length > 2 && (
                <>
                  {showAllValuations && (
                    <div className="grid grid-cols-2 gap-x-4 gap-y-2 mt-2">
                      {valuation.includedEvals.slice(2).map((est) => (
                        <div key={est.link}>
                          <p className="text-xs text-muted-foreground truncate">{est.name}</p>
                          <p className="text-sm font-semibold font-mono">{formatDKK(est.value)}</p>
                        </div>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    className="flex items-center gap-1 text-xs text-muted-foreground mt-2 py-1"
                    onClick={() => setShowAllValuations((v) => !v)}
                  >
                    <ChevronDown className={`size-3.5 transition-transform ${showAllValuations ? "rotate-180" : ""}`} />
                    {showAllValuations
                      ? "Vis færre"
                      : `Vis alle ${valuation.includedEvals.length} vurderinger`}
                  </button>
                </>
              )}
            </div>
            {/* sm+: show all in grid */}
            <div className="hidden sm:grid grid-cols-3 lg:grid-cols-5 gap-x-4 gap-y-2">
              {valuation.includedEvals.map((est) => (
                <div key={est.link}>
                  <p className="text-xs text-muted-foreground truncate">{est.name}</p>
                  <p className="text-sm font-semibold font-mono">{formatDKK(est.value)}</p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
    </TooltipProvider>
  );
}
