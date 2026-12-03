import type { Address, LookupResponse } from "./types";
import { soldBeforeBuilt } from "./compute";

// One year of the area's market: what a square metre sold for on average, and
// how many sales that average rests on.
export interface MarketPoint {
  year: number;
  // Mid-year, so that a year's mean sits in the middle of the sales it is the
  // mean of when the home's own sales are drawn beside it.
  t: number;
  mean: number;
  n: number;
}

// The server's yearly means, oldest first. They are what the comps are
// adjusted to today's level with, so the chart shows the index the estimate
// uses, and excluding sales in the table does not move it.
export function marketSeries(global: LookupResponse["sqmeters"]["global"]): MarketPoint[] {
  return Object.entries(global)
    .map(([key, agg]) => {
      const year = new Date(key).getUTCFullYear();
      return { year, t: Date.UTC(year, 6, 1), mean: agg.mean, n: agg.n };
    })
    .filter((p) => p.mean > 0)
    .sort((a, b) => a.year - b.year);
}

export function inRange<T extends { t: number }>(points: T[], range: [number, number]): T[] {
  const from = Date.UTC(new Date(range[0]).getUTCFullYear(), 0, 1);
  const to = Date.UTC(new Date(range[1]).getUTCFullYear() + 1, 0, 1);
  return points.filter((p) => p.t >= from && p.t < to);
}

// The last `years` years of the domain, from the first of January, or all of
// it for null.
export function presetRange(years: number | null, domain: [number, number]): [number, number] {
  if (years === null) return domain;
  const start = Date.UTC(new Date(domain[1]).getUTCFullYear() - years, 0, 1);
  return [Math.max(domain[0], start), domain[1]];
}

const whole = (n: number) => Math.round(n).toLocaleString("da-DK");
const pct = (n: number) => Math.abs(n).toLocaleString("da-DK", { maximumFractionDigits: n < 10 && n > -10 ? 1 : 0 });

// What the chart shows, in a sentence: the change over the years in view, and
// over the last of them.
export function marketSentence(points: MarketPoint[]): string | null {
  if (points.length < 2) return null;
  const first = points[0];
  const last = points[points.length - 1];
  const prev = points[points.length - 2];
  const total = (last.mean / first.mean - 1) * 100;
  const years = last.year - first.year;
  let text =
    `Kvadratmeterprisen i området er ${total >= 0 ? "steget" : "faldet"} ${pct(total)} % på ${years} år, ` +
    `fra ${whole(first.mean)} til ${whole(last.mean)} kr/m².`;
  if (years > 1) {
    const latest = (last.mean / prev.mean - 1) * 100;
    text += ` Fra ${prev.year} til ${last.year}: ${latest >= 0 ? "+" : "−"}${pct(latest)} %.`;
  }
  return text;
}

export interface OwnSalePoint {
  t: number;
  sqmPrice: number;
  amount: number;
  when: string;
}

// The home's own sales as points on the market chart. A sale of the house
// before the one there now, or of the plot, is left out: its price per m² of
// today's house says nothing.
export function ownSalePoints(data: LookupResponse): OwnSalePoint[] {
  const primary: Address | undefined = data.addresses?.[data.primary_idx];
  if (!primary) return [];
  const points: OwnSalePoint[] = [];
  for (const s of data.sales ?? []) {
    if (s.addr_idx !== data.primary_idx) continue;
    const size = s.sq_meters > 0 ? s.sq_meters : primary.building_size;
    if (!size || soldBeforeBuilt(s, primary, data.sqmeters.global)) continue;
    points.push({ t: new Date(s.when).getTime(), sqmPrice: s.amount / size, amount: s.amount, when: s.when });
  }
  return points;
}
