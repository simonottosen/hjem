import { useId } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceDot, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { cn } from "@/lib/utils";
import { lastYearRange, presetRange, type MarketPoint, type OwnSalePoint } from "@/lib/market";

const config = {
  mean: { label: "Gennemsnit", color: "var(--color-chart-3)" },
} satisfies ChartConfig;

// The home as the page marks it everywhere: a diamond in the accent.
function HomeMark({ cx = 0, cy = 0 }: { cx?: number; cy?: number }) {
  return (
    <rect
      x={cx - 5}
      y={cy - 5}
      width={10}
      height={10}
      transform={`rotate(45 ${cx} ${cy})`}
      fill="var(--color-chart-1)"
      stroke="var(--color-background)"
      strokeWidth={1.5}
    />
  );
}

interface MarketChartProps {
  // The years, or months, in view, oldest first.
  points: MarketPoint[];
  // The home's own sales that fall in them.
  own: OwnSalePoint[];
  // The period, when the points are months: the axis then spans it, so a
  // month without sales shows as a gap rather than disappearing.
  months?: [number, number];
}

const monthName = (t: number, style: "short" | "long", withYear: boolean) =>
  new Date(t).toLocaleDateString("da-DK", { month: style, year: withYear ? "numeric" : undefined, timeZone: "UTC" });

// What a square metre has sold for in the area, year by year, with the home's
// own sales set against it. One series and one mark: the question it answers
// is where the market has gone, and where this home was bought in it.
export function MarketChart({ points, own, months }: MarketChartProps) {
  const fill = useId().replace(/:/g, "");
  if (points.length < 2) {
    return (
      <p className="text-sm text-muted-foreground">
        {months
          ? "For få måneder med salg i området til at vise en udvikling."
          : "For få år med salg i området til at vise en udvikling."}
      </p>
    );
  }

  const first = points[0];
  const last = points[points.length - 1];
  // At most six years, or months, named, counted back from the latest, and
  // round steps of kr/m² up from zero: an area is read from its baseline.
  let domain: [number, number];
  const ticks: number[] = [];
  if (months) {
    const from = new Date(months[0]);
    const to = new Date(months[1]);
    const start = from.getUTCFullYear() * 12 + from.getUTCMonth();
    const end = to.getUTCFullYear() * 12 + to.getUTCMonth();
    domain = [Date.UTC(Math.floor(start / 12), start % 12, 1), Date.UTC(Math.floor(end / 12), (end % 12) + 1, 1) - 1];
    const every = Math.ceil((end - start + 1) / 6);
    for (let m = end; m >= start; m -= every) ticks.unshift(Date.UTC(Math.floor(m / 12), m % 12, 15));
  } else {
    domain = [Date.UTC(first.year, 0, 1), Date.UTC(last.year, 11, 31)];
    const every = Math.ceil((last.year - first.year + 1) / 6);
    for (let y = last.year; y >= first.year; y -= every) ticks.unshift(Date.UTC(y, 6, 1));
  }
  const top = Math.max(...points.map((p) => p.mean), ...own.map((o) => o.sqmPrice)) * 1.05;
  const mag = 10 ** Math.floor(Math.log10(top / 4));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= top / 4)!;
  const priceTicks: number[] = [];
  for (let v = 0; v < top + step; v += step) priceTicks.push(v);
  // The home's sales by the point that lies nearest them, which is the one
  // the tooltip opens on when the pointer is at the home's mark.
  const ownAt = (point: MarketPoint) =>
    own.filter((o) => points.reduce((a, p) => (Math.abs(p.t - o.t) < Math.abs(a.t - o.t) ? p : a)) === point);

  return (
    <div className="space-y-3">
      <ChartContainer config={config} className="aspect-auto h-[260px] w-full">
        <AreaChart accessibilityLayer data={points} margin={{ top: 12, right: 12, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="var(--color-mean)" stopOpacity={0.22} />
              <stop offset="95%" stopColor="var(--color-mean)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={domain}
            ticks={ticks}
            // A month is named with its year in January and at the first tick.
            tickFormatter={(t: number) =>
              months
                ? monthName(t, "short", t === ticks[0] || new Date(t).getUTCMonth() === 0)
                : String(new Date(t).getUTCFullYear())
            }
            tickLine={false}
            axisLine={false}
            tickMargin={8}
          />
          <YAxis
            domain={[0, priceTicks[priceTicks.length - 1]]}
            ticks={priceTicks}
            tickFormatter={(v: number) => v.toLocaleString("da-DK")}
            tickLine={false}
            axisLine={false}
            width={52}
          />
          <ChartTooltip
            content={
              <ChartTooltipContent
                labelFormatter={(_: unknown, payload: { payload: MarketPoint }[]) => {
                  const p = payload[0]?.payload;
                  return p && p.month !== undefined ? monthName(p.t, "long", true) : p?.year;
                }}
                formatter={(value: number, _name: unknown, item: { payload: MarketPoint }) => (
                  <div className="space-y-0.5">
                    <p className="tabular-nums text-foreground">{Math.round(value).toLocaleString("da-DK")} kr/m²</p>
                    <p className="text-muted-foreground">{item.payload.n} salg</p>
                    {ownAt(item.payload).map((o) => (
                      <p key={o.when} className="tabular-nums text-foreground">
                        <span className="text-chart-1">◆</span> Din bolig: {Math.round(o.sqmPrice).toLocaleString("da-DK")}{" "}
                        kr/m²
                      </p>
                    ))}
                  </div>
                )}
              />
            }
          />
          <Area
            dataKey="mean"
            // A month rests on a sale or two, so straight lines between the
            // dots: a smoothed curve would draw a dip or a peak between months
            // that no sale shows.
            type={months ? "linear" : "monotone"}
            stroke="var(--color-mean)"
            strokeWidth={2}
            fill={`url(#${fill})`}
            dot={points.length <= 12 ? { r: months ? 3 : 2.5, fill: "var(--color-mean)", strokeWidth: 0 } : false}
            activeDot={{ r: 4 }}
            isAnimationActive={false}
          />
          {own.map((o) => (
            <ReferenceDot key={o.when} x={o.t} y={o.sqmPrice} shape={<HomeMark />} />
          ))}
        </AreaChart>
      </ChartContainer>
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded-full bg-chart-3" />
          Gennemsnitlig kr/m² pr. {months ? "måned" : "år"}
        </span>
        {own.length > 0 && (
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rotate-45 bg-chart-1" />
            Din boligs salg
          </span>
        )}
      </p>
    </div>
  );
}

// The last year is the twelve months up to the latest sale, month by month;
// the others count whole years back from January.
const PRESETS: { label: string; range: (domain: [number, number]) => [number, number] }[] = [
  { label: "1 år", range: lastYearRange },
  { label: "5 år", range: (d) => presetRange(5, d) },
  { label: "10 år", range: (d) => presetRange(10, d) },
  { label: "Alt", range: (d) => presetRange(null, d) },
];

const year = (ms: number) => new Date(ms).getUTCFullYear();

interface PeriodPickerProps {
  domain: [number, number];
  value: [number, number];
  onChange: (value: [number, number]) => void;
}

// How far back the market chart looks. A link may carry a period that is none
// of the choices, from when it could be dragged to any month: it is shown as
// its years, and gives way to whichever choice is picked.
export function PeriodPicker({ domain, value, onChange }: PeriodPickerProps) {
  // A choice that reaches past the first sale is the same as "Alt".
  const choices = PRESETS.map((p) => ({ label: p.label, range: p.range(domain) })).filter(
    (p, i) => i === PRESETS.length - 1 || p.range[0] > domain[0]
  );
  if (choices.length < 2) return null;
  const picked = choices.find((p) => p.range[0] === value[0] && p.range[1] === value[1]);

  return (
    <div role="radiogroup" aria-label="Periode" className="inline-flex gap-1 rounded-full bg-muted p-1">
      {!picked && (
        <span className="rounded-full bg-primary px-3 py-1 text-sm font-medium text-primary-foreground">
          {year(value[0])}–{year(value[1])}
        </span>
      )}
      {choices.map((p) => (
        <button
          key={p.label}
          type="button"
          role="radio"
          aria-checked={p === picked}
          onClick={() => onChange(p.range)}
          className={cn(
            "rounded-full px-3 py-1 text-sm transition-colors",
            p === picked ? "bg-primary font-medium text-primary-foreground" : "text-muted-foreground hover:text-foreground"
          )}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}
