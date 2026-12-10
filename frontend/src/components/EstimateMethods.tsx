import type { ReactNode } from "react";
import type { LookupResponse } from "@/lib/types";
import type { AdjustedEstimate } from "@/lib/compute";
import { publicValuation, simpleSqmEstimate } from "@/lib/estimates";
import { formatDKK } from "@/lib/formatting";
import { InfoButton } from "./InfoButton";

interface EstimateMethodsProps {
  data: LookupResponse;
  adjusted: AdjustedEstimate | null;
}

interface Method {
  label: string;
  // Absent when the method has no figure this time; `missing` then says why.
  value?: number;
  missing?: string;
  low?: number;
  high?: number;
  // What the method is, behind an ⓘ by its name.
  note?: ReactNode;
  // The figures behind it, or why it has none, under the bar.
  detail?: string;
  children?: ReactNode;
}

const CONFIDENCE = { high: "høj", medium: "middel", low: "lav" } as const;

const kr = (n: number) => Math.round(n).toLocaleString("da-DK");

// Round steps for the axis, four to six of them across the span.
function ticks(lo: number, hi: number): number[] {
  const raw = (hi - lo) / 6;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(v);
  return out;
}

const mio = (n: number) => `${(n / 1_000_000).toLocaleString("da-DK", { maximumFractionDigits: 2 })} mio.`;

// The ways the home has been valued, drawn on one axis of kroner so that how
// far they agree can be seen and not read out of four figures: a bar for the
// span a method believes in and a mark for its figure. The first row is the
// one the page leads with, and has the home's own mark; the rest are grey.
// What each method is waits behind an ⓘ by its name; what it rests on, its
// kr/m² and how many homes, stays under it.
export function EstimateMethods({ data, adjusted }: EstimateMethodsProps) {
  const primary = data.addresses?.[data.primary_idx];
  const comps = data.comps_estimate;
  const sqm = simpleSqmEstimate(data);
  const valuation = publicValuation(data);

  const methods: Method[] = [];
  if (adjusted) {
    methods.push({
      label: "Justeret for din boligs stand",
      value: adjusted.value,
      low: adjusted.low,
      high: adjusted.high,
      note: 'Sammenlignelige salg, justeret for hvad boligen selv blev solgt for i forhold til naboerne dengang og for standen. Se "Din bolig mod naboerne" nedenfor.',
    });
  }
  methods.push(
    comps
      ? {
          label: "Sammenlignelige salg",
          value: comps.value,
          low: comps.low,
          high: comps.high,
          note: "Vægtet ud fra nylige salg i området af boliger med lignende størrelse, antal rum, byggeår og afstand.",
          detail: `${kr(comps.sqm_price)} kr/m² · ${CONFIDENCE[comps.confidence]} tillid · ${comps.num_comps} boliger`,
        }
      : {
          label: "Sammenlignelige salg",
          missing: "Ikke nok data",
          detail: "For få sammenlignelige salg i området til et estimat.",
        }
  );
  if (sqm) {
    methods.push({
      label: "Simpel m²-pris",
      value: sqm.value,
      note: "Områdets gennemsnitlige kvadratmeterpris ganget med boligens størrelse. Tager ikke højde for forskelle i stand, rum eller byggeår.",
      detail: `${kr(sqm.sqmPrice)} kr/m² × ${primary?.building_size} m²`,
    });
  }
  // A fetch that failed and a home with no public valuation both arrive
  // without one. Only the first is said, so that a broken source does not look
  // like an ordinary result with one method fewer.
  if (valuation) {
    methods.push({
      label: "Gns. offentlige vurderinger",
      value: valuation.mean,
      low: valuation.min,
      high: valuation.max,
      note: "Gennemsnit af offentligt tilgængelige vurderinger fra bl.a. Skat, Realkredit, Geomatics AVM og Vertex AI.",
      children: (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer underline decoration-foreground/30 underline-offset-2 hover:text-foreground">
            Vis de {valuation.evals.length} vurderinger
          </summary>
          <dl className="mt-2 space-y-1">
            {valuation.evals.map((e) => (
              <div key={e.link} className="flex justify-between gap-3">
                <dt>{e.name}</dt>
                <dd className="shrink-0 tabular-nums text-foreground">{formatDKK(e.value)}</dd>
              </div>
            ))}
          </dl>
        </details>
      ),
    });
  } else if (data.valuation_unavailable) {
    methods.push({
      label: "Gns. offentlige vurderinger",
      missing: "Ikke tilgængelig",
      detail: "Kunne ikke hentes denne gang.",
      note: "Kilden svarede ikke, så boligen har ikke nødvendigvis ingen offentlig vurdering.",
    });
  }

  const figures = methods.flatMap((m) => [m.value, m.low, m.high]).filter((v): v is number => v !== undefined);
  if (figures.length === 0) return null;
  const min = Math.min(...figures);
  const max = Math.max(...figures);
  const pad = (max - min || max * 0.1) * 0.06;
  const lo = min - pad;
  const hi = max + pad;
  const at = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  const axis = ticks(lo, hi);
  // The first method with a figure is the one the page leads with.
  const lead = methods.findIndex((m) => m.value !== undefined);

  return (
    <div className="space-y-6">
      {methods.map((m, i) => (
        <div key={m.label} className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-3">
            <p className="flex items-center gap-1 font-medium">
              {m.label}
              {m.note && <InfoButton label={`Om ${m.label.toLowerCase()}`}>{m.note}</InfoButton>}
            </p>
            <p className={`shrink-0 tabular-nums ${m.value === undefined ? "text-muted-foreground" : "font-medium"}`}>
              {m.value === undefined ? m.missing : `~${formatDKK(m.value)}`}
            </p>
          </div>
          {m.value !== undefined && (
            <div
              role="img"
              aria-label={
                m.low !== undefined && m.high !== undefined
                  ? `${m.label}: ${formatDKK(m.value)}, interval ${formatDKK(m.low)}–${formatDKK(m.high)}`
                  : `${m.label}: ${formatDKK(m.value)}`
              }
              className="relative h-6 rounded-md bg-muted/60"
            >
              {axis.map((t) => (
                <div key={t} className="absolute inset-y-0 border-l" style={{ left: at(t) }} />
              ))}
              {m.low !== undefined && m.high !== undefined && (
                <div
                  className={`absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full ${i === lead ? "bg-chart-1/30" : "bg-chart-2/60"}`}
                  style={{ left: at(m.low), right: `calc(100% - ${at(m.high)})` }}
                />
              )}
              {i === lead ? (
                <span
                  className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rotate-45 bg-chart-1 ring-2 ring-background"
                  style={{ left: at(m.value) }}
                />
              ) : (
                <span
                  className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-chart-3 ring-2 ring-background"
                  style={{ left: at(m.value) }}
                />
              )}
            </div>
          )}
          {/* The axis is named once, under the first bar; the lines through
              the bars below carry it down. */}
          {i === lead && (
            <div aria-hidden="true" className="relative h-4 text-[10px] tabular-nums text-faint">
              {axis.map((t) => (
                <span key={t} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: at(t) }}>
                  {mio(t)}
                </span>
              ))}
            </div>
          )}
          {m.detail && <p className="text-xs text-muted-foreground">{m.detail}</p>}
          {m.children}
        </div>
      ))}
    </div>
  );
}
