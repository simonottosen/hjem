import type { LookupResponse } from "@/lib/types";
import { soldBeforeBuilt, type AdjustedEstimate } from "@/lib/compute";
import { ownSales } from "@/lib/estimates";
import { formatDKK, formatDate, formatMio, formatSqm } from "@/lib/formatting";
import { InfoButton } from "./InfoButton";

interface EstimateHeroProps {
  data: LookupResponse;
  // The estimate adjusted for the home itself, when there is something to
  // adjust by.
  adjusted: AdjustedEstimate | null;
}

const CONFIDENCE = { high: "Høj", medium: "Middel", low: "Lav" } as const;

// The span the estimate is believed to lie in, with the estimate marked on it,
// in kroner and, where the home's size is known, per m². It is the comps'
// spread, and a reader would take it for where the price will land, which it
// is about half the time: replayed on earlier sales (cmd/backtest, block sales
// left out), 57 % of the prices since 2021 fell inside the comps range, and
// 52 % inside the range adjusted for a young house's age. The ⓘ says so.
function RangeBar({ low, high, value, size }: { low: number; high: number; value: number; size: number }) {
  const at = high > low ? Math.min(1, Math.max(0, (value - low) / (high - low))) : 0.5;
  return (
    <div className="mx-auto max-w-sm">
      <div
        role="img"
        aria-label={`Bedste estimerede interval: ${formatDKK(low)}–${formatDKK(high)}`}
        className="relative h-3"
      >
        <div className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-chart-4" />
        <span
          className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rotate-45 bg-chart-1 ring-2 ring-background"
          style={{ left: `${at * 100}%` }}
        />
      </div>
      <div className="mt-2 flex justify-between text-sm tabular-nums text-muted-foreground">
        <span>{formatMio(low)}</span>
        <span>{formatMio(high)}</span>
      </div>
      {size > 0 && (
        <div className="flex justify-between text-xs tabular-nums text-faint">
          <span>{formatSqm(low / size)}</span>
          <span>{formatSqm(high / size)}</span>
        </div>
      )}
      <p className="mt-1 flex items-center justify-center gap-1 text-xs text-faint">
        Bedste estimerede interval
        <InfoButton label="Om intervallet">
          <p>
            Intervallet viser, hvor meget priserne på de sammenlignelige boliger spreder sig omkring estimatet.
          </p>
          <p>
            Det er ikke et interval, prisen med sikkerhed lander i. Da vi prøvede beregningen på tidligere salg, lå
            omkring halvdelen af de faktiske priser inden for intervallet, og resten både over og under.
          </p>
        </InfoButton>
      </p>
    </div>
  );
}

// The answer, before anything that explains it: one figure for what the home
// is worth today, the span it is believed to lie in, and which estimate it
// is. The figure is the one adjusted for the home itself when there is
// something to adjust by, else what comparable sales say. It is rounded,
// because the exact kroner would claim a precision no estimate has; the rows
// under "Sådan er tallet lavet" give it in full.
export function EstimateHero({ data, adjusted }: EstimateHeroProps) {
  const primary = data.addresses?.[data.primary_idx];
  const comps = data.comps_estimate;
  const lead = adjusted ?? comps ?? null;
  const size = primary?.building_size ?? 0;
  // Per m² is what compares between homes, so it stands under the figure.
  const leadSqm = adjusted ? adjusted.sqmPrice : comps?.sqm_price;
  // What a sale of the home came to per m², over the area it was sold with.
  const perSqm = (s: { amount: number; sq_meters: number }) => {
    const area = s.sq_meters > 0 ? s.sq_meters : size;
    return area > 0 ? ` (${formatSqm(s.amount / area)})` : "";
  };

  const [lastSale, prevSale] = ownSales(data);
  // A last sale of the house before the one there now is shown, but the
  // estimate is not measured against it: "199 % over" the old house's price
  // says nothing about the new one.
  const lastBeforeBuilt = !!lastSale && !!primary && soldBeforeBuilt(lastSale, primary, data.sqmeters.global);
  const since =
    lead && lastSale && !lastBeforeBuilt && lastSale.amount > 0
      ? Math.round((lead.value / lastSale.amount - 1) * 100)
      : null;

  const facts = primary
    ? [
        primary.building_size > 0 && `${primary.building_size} m²`,
        primary.rooms > 0 && `${primary.rooms} vær.`,
        primary.built_year > 0 && `fra ${primary.built_year}`,
        primary.energy_marking && `energimærke ${primary.energy_marking.toUpperCase()}`,
      ].filter(Boolean)
    : [];

  return (
    <header className="mx-auto max-w-[540px] space-y-8 text-center">
      <div className="space-y-1">
        <p className="font-medium">{primary?.full_txt ?? "—"}</p>
        {facts.length > 0 && <p className="text-sm text-muted-foreground">{facts.join(" · ")}</p>}
      </div>

      <div className="space-y-3">
        <p className="font-serif text-[50px] leading-none tracking-[-0.025em] sm:text-[64px]">
          {lead ? `~${formatMio(lead.value)}` : "Ikke nok data"}
        </p>
        {leadSqm !== undefined && size > 0 && (
          <p className="text-xl tabular-nums">
            {formatSqm(leadSqm)} <span className="text-muted-foreground">× {size} m²</span>
          </p>
        )}
        <p className="text-lg leading-[26px] text-muted-foreground">
          {!lead
            ? "For få sammenlignelige salg i området til et estimat."
            : adjusted
              ? "Estimeret værdi i dag, justeret for din boligs stand"
              : "Estimeret værdi i dag, ud fra sammenlignelige salg"}
        </p>
      </div>

      {lead && <RangeBar low={lead.low} high={lead.high} value={lead.value} size={size} />}

      <div className="space-y-1 text-sm text-muted-foreground">
        {comps && (
          <p>
            {CONFIDENCE[comps.confidence]} tillid · {comps.num_comps} sammenlignelige boliger
          </p>
        )}
        {lastSale && (
          <p>
            Seneste salg: {formatDKK(lastSale.amount)}
            {/* The old house's price over today's area is no kr/m². */}
            {!lastBeforeBuilt && perSqm(lastSale)}, {formatDate(lastSale.when)}
            {lastBeforeBuilt
              ? `, før det nuværende hus fra ${lastSale.build_year || primary!.built_year}.`
              : since !== null
                ? `. Estimatet ligger ${Math.abs(since)} % ${since >= 0 ? "over" : "under"}.`
                : "."}
          </p>
        )}
        {prevSale && (
          <p className="text-faint">
            Forrige: {formatDKK(prevSale.amount)}
            {!soldBeforeBuilt(prevSale, primary!, data.sqmeters.global) && perSqm(prevSale)}, {formatDate(prevSale.when)}
          </p>
        )}
      </div>
    </header>
  );
}
