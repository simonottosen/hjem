import type { DingeoEstimate, LookupResponse, Sale } from "./types";

// The searched home's own sales, newest first.
export function ownSales(data: LookupResponse): Sale[] {
  return (data.sales ?? [])
    .filter((s) => s.addr_idx === data.primary_idx)
    .sort((a, b) => new Date(b.when).getTime() - new Date(a.when).getTime());
}

// The area's kr/m² times the home's size: the projection of the home's latest
// sale where there is one, else the latest yearly mean.
export function simpleSqmEstimate(data: LookupResponse): { value: number; sqmPrice: number } | null {
  const size = data.addresses?.[data.primary_idx]?.building_size;
  if (!size) return null;

  const projections = data.sqmeters.projections;
  const lastProj = projections?.[projections.length - 1];
  if (lastProj) {
    let latestYear = "";
    let latestVal = 0;
    for (const [dateStr, val] of Object.entries(lastProj)) {
      if (dateStr > latestYear) {
        latestYear = dateStr;
        latestVal = val;
      }
    }
    if (latestVal > 0) return { value: Math.round(latestVal * size), sqmPrice: latestVal };
  }

  const latest = Object.entries(data.sqmeters.global).sort(([a], [b]) => (a < b ? 1 : -1))[0];
  return latest ? { value: Math.round(latest[1].mean * size), sqmPrice: latest[1].mean } : null;
}

// The public valuations that were not set aside as outliers, and their mean
// and span.
export function publicValuation(
  data: LookupResponse
): { mean: number; min: number; max: number; evals: DingeoEstimate[] } | null {
  const evals = data.valuation?.includedEvals;
  if (!evals?.length) return null;
  const values = evals.map((e) => e.value);
  return {
    mean: Math.round(values.reduce((sum, v) => sum + v, 0) / values.length),
    min: Math.min(...values),
    max: Math.max(...values),
    evals,
  };
}
