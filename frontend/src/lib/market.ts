import type { Address, LookupResponse } from "./types";
import { soldBeforeBuilt } from "./compute";

// One year, or one month, of the area's market: what a square metre sold for
// on average, and how many sales that average rests on.
export interface MarketPoint {
  year: number;
  // 0–11 for a month's point; absent for a year's.
  month?: number;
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

// The months of the last year, with the sales they hold: the yearly index
// month by month, by the server's rules for it (SalesStatistics): the sales
// after its outlier filter, each price over the home's registered area, and
// none of a house that has since been replaced. A month without a sale has no
// point. Few sales fall in one month in one neighbourhood, so a point is only
// as good as its n, which the chart's tooltip gives.
export function monthlySeries(data: LookupResponse, range: [number, number]): MarketPoint[] {
  const months = new Map<number, { year: number; month: number; sum: number; n: number }>();
  for (const s of data.sales ?? []) {
    const when = new Date(s.when);
    const t = when.getTime();
    if (t < range[0] || t > range[1]) continue;
    const addr = data.addresses?.[s.addr_idx];
    if (!addr || addr.building_size <= 0 || soldBeforeBuilt(s, addr)) continue;
    const key = when.getUTCFullYear() * 12 + when.getUTCMonth();
    const m = months.get(key) ?? { year: when.getUTCFullYear(), month: when.getUTCMonth(), sum: 0, n: 0 };
    m.sum += s.amount / addr.building_size;
    m.n += 1;
    months.set(key, m);
  }
  return [...months.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, m]) => ({ year: m.year, month: m.month, t: Date.UTC(m.year, m.month, 15), mean: m.sum / m.n, n: m.n }));
}

// The last twelve months of the domain, from the first of the month eleven
// before the latest.
export function lastYearRange(domain: [number, number]): [number, number] {
  const end = new Date(domain[1]);
  const start = Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 11, 1);
  return [Math.max(domain[0], start), domain[1]];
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

// The month view in a sentence: how many sales the year holds and their
// average. Not a change from first month to last, which with a handful of
// sales a month would be mostly which homes happened to sell.
export function monthlySentence(points: MarketPoint[]): string | null {
  const n = points.reduce((sum, p) => sum + p.n, 0);
  if (n === 0) return null;
  const mean = points.reduce((sum, p) => sum + p.mean * p.n, 0) / n;
  return (
    `Det seneste år er der solgt ${n} ${n === 1 ? "bolig" : "boliger"} i området, til i gennemsnit ${whole(mean)} kr/m². ` +
    "Hver prik er en måneds gennemsnit."
  );
}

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
