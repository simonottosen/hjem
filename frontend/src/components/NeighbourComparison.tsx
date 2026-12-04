import { useEffect, useRef, useState, type PointerEvent } from "react";
import { ChevronDown } from "lucide-react";
import { OWN_GAP_WEIGHT, type AdjustedEstimate, type Neighbour } from "@/lib/compute";
import type { Address } from "@/lib/types";
import { formatDKK, formatDate, formatSqm } from "@/lib/formatting";
import { answerOwner, CONDITIONS, ConditionPicker, OwnerPicker, type HomeAnswers } from "./ConditionPicker";

interface NeighbourComparisonProps {
  // Null while there is nothing to adjust by: no sale of the home, no answer
  // about its condition today, and no house young enough for its age to count.
  estimate: AdjustedEstimate | null;
  // The home's latest sale when it was of the house that stood before the one
  // there now, built in builtYear. Its price is not held against anything.
  replacedSale?: { when: string; amount: number; builtYear: number } | null;
  // Today's comparable neighbours, drawn as the dots of the lower strip.
  neighbours?: Neighbour[] | null;
  // The lookup's addresses, by which a dot names the neighbour it is.
  addresses?: Address[] | null;
  // What the comparable neighbours alone say the home is worth today, in all
  // and per m².
  typical: number;
  typicalSqm: number;
  condition: HomeAnswers;
  onConditionChange: (value: HomeAnswers) => void;
}

// "18 % under", for a difference in log price.
function against(log: number): string {
  const pct = Math.round(Math.abs(Math.exp(log) - 1) * 100);
  if (pct === 0) return "på niveau med";
  return `${pct} % ${log < 0 ? "under" : "over"}`;
}

function signed(log: number): string {
  const pct = (Math.exp(log) - 1) * 100;
  return `${pct < 0 ? "−" : "+"}${Math.abs(pct).toFixed(1).replace(".", ",")} %`;
}

function share(value: number): string {
  return `${Math.round(value * 100)} %`;
}

// The answers as one line, for the closed box of questions.
function answered(a: HomeAnswers): string {
  if (a.owner === undefined) return "Ikke besvaret. Fold ud for at justere estimatet for boligens stand.";
  return [
    a.owner ? "Ejer boligen" : "Ejer ikke boligen",
    a.owner && a.then && `${CONDITIONS[a.then - 1]} ved købet`,
    a.today ? `${CONDITIONS[a.today - 1]} i dag` : "stand i dag ikke angivet",
  ]
    .filter(Boolean)
    .join(" · ");
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 ${strong ? "border-t pt-1 font-medium" : ""}`}>
      <dt className={strong ? "" : "text-muted-foreground"}>{label}</dt>
      <dd className="shrink-0 tabular-nums">{value}</dd>
    </div>
  );
}

// The strips share one axis: the gap to the typical comparable neighbour, in
// log price so that 20 % under sits as far from the middle as 25 % over. It
// spans the gaps the estimate believes (MAX_OWN_GAP is 0.5) and a little
// more; a neighbour further out is drawn at the edge.
const AXIS_LO = Math.log(0.55);
const AXIS_HI = Math.log(1.6);
const TICKS = [-0.4, -0.2, 0, 0.2, 0.5];

function fraction(gap: number): number {
  return Math.min(1, Math.max(0, (gap - AXIS_LO) / (AXIS_HI - AXIS_LO)));
}

function position(gap: number): string {
  return `${fraction(gap) * 100}%`;
}

interface StripProps {
  neighbours: Neighbour[];
  home: number | null;
  label: string;
  addresses?: Address[] | null;
  // The day the strip compares on, as the note says it: "i dag", "ved købet".
  at: string;
}

// One day's comparable neighbours as dots, sized by how much each counts, and
// the home as the diamond the page marks it with everywhere. Pointing at the
// strip, or tapping it on a phone, names the neighbour nearest the pointer:
// which home it is, what it sold for in all and per m² and when, and what
// that per m² comes to on the strip's day, which is what the dot is placed by. The nearest and not the one under the pointer,
// because a dot is a few pixels wide and they lie on top of each other, which
// no finger can pick between.
function Strip({ neighbours, home, label, addresses, at }: StripProps) {
  const [active, setActive] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);

  // A tapped dot stays named until the next tap, on the strip or off it.
  useEffect(() => {
    if (active === null) return;
    const away = (e: globalThis.PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setActive(null);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [active]);

  const nearest = (e: PointerEvent<HTMLDivElement>): number | null => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left) / box.width;
    let best: number | null = null;
    let dist = Infinity;
    neighbours.forEach((n, i) => {
      const d = Math.abs(fraction(n.gap) - x);
      if (d < dist) {
        dist = d;
        best = i;
      }
    });
    return best;
  };

  const shown = active !== null ? neighbours[active] : undefined;

  return (
    <div
      ref={root}
      className="relative"
      onPointerMove={(e) => e.pointerType === "mouse" && setActive(nearest(e))}
      onPointerLeave={(e) => e.pointerType === "mouse" && setActive(null)}
      onPointerDown={(e) => {
        if (e.pointerType === "mouse") return;
        const i = nearest(e);
        setActive((was) => (was === i ? null : i));
      }}
    >
      <div role="img" aria-label={label} className="relative h-8 rounded-md bg-muted/50">
        <div className="absolute inset-y-1 border-l border-dashed border-muted-foreground/40" style={{ left: position(0) }} />
        {neighbours.map((n, i) => {
          const size = 4 + 6 * n.weight;
          return (
            <span
              key={i}
              className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full ${
                i === active ? "z-10 bg-foreground ring-2 ring-background" : "bg-chart-2/50"
              }`}
              style={{ left: position(n.gap), width: size, height: size }}
            />
          );
        })}
        {home !== null && (
          <span
            className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rotate-45 border border-background bg-chart-1 shadow-sm"
            style={{ left: position(home) }}
          />
        )}
      </div>
      {shown && (
        // Kept inside the strip's width at either end: a note at 0 % hangs
        // from its left edge, at 100 % from its right.
        <div
          role="status"
          className="pointer-events-none absolute bottom-full z-20 mb-1.5 w-max max-w-[260px] rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl"
          style={{ left: position(shown.gap), transform: `translateX(-${fraction(shown.gap) * 100}%)` }}
        >
          <p className="font-medium">{addresses?.[shown.addrIdx]?.full_txt ?? "Sammenlignelig nabo"}</p>
          <p className="tabular-nums text-muted-foreground">
            {formatDKK(shown.amount)} · {formatSqm(shown.sqmPrice)} · {formatDate(shown.when)}
          </p>
          <p className="tabular-nums text-muted-foreground">
            Svarer til {formatSqm(shown.adjustedSqmPrice)} {at}, {signed(shown.gap)} mod den typiske nabo
          </p>
        </div>
      )}
    </div>
  );
}

function Axis() {
  return (
    <div className="relative h-4 text-[10px] text-muted-foreground">
      {TICKS.map((t) => (
        <span
          key={t}
          className="absolute -translate-x-1/2 whitespace-nowrap tabular-nums"
          style={{ left: position(Math.log(1 + t)) }}
        >
          {t === 0 ? (
            <>
              <span className="sm:hidden">0</span>
              <span className="hidden sm:inline">Typisk nabo</span>
            </>
          ) : (
            `${t > 0 ? "+" : "−"}${Math.abs(t) * 100} %`
          )}
        </span>
      ))}
    </div>
  );
}

// The home held against its comparable neighbours twice: on the day it was
// bought and today, each as a strip of the neighbours with the home among
// them. It answers what the estimates above cannot: whether the home was
// bought cheap and has been lifted past its neighbours, or bought well and has
// slipped behind them. The questions from the search are here again, below
// the strips, because they change no lookup and so can be answered or changed
// with the result showing, and in the same order: whether the home is the
// user's own first. Only its owner bought it, so for anyone else the sale is
// just the last one on record, and there is no condition at purchase to ask
// about.
export function NeighbourComparison({
  estimate,
  replacedSale,
  neighbours,
  addresses,
  typical,
  typicalSqm,
  condition,
  onConditionChange,
}: NeighbourComparisonProps) {
  const purchase = estimate?.purchase ?? null;
  const kept = Math.round(OWN_GAP_WEIGHT * 100);
  const owner = condition.owner;
  const atSale = owner ? "ved købet" : "ved seneste salg";
  const sold = purchase ?? replacedSale ?? null;

  return (
    <div className="space-y-6">
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">
            Hver prik er en sammenlignelig nabo, sat efter hvad den solgte for pr. m² mod den typiske nabo. Jo større
            prik, jo mere tæller den. Din bolig er ◆. Peg på en prik, eller tryk på den, for at se naboen.
          </p>

          <div className="space-y-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <p className="text-xs text-muted-foreground">
                {sold ? `${owner ? "Ved købet" : "Seneste salg"} · ${formatDate(sold.when)}` : "Ved købet"}
              </p>
              {sold && (
                <p className="text-sm tabular-nums">
                  <span className="font-semibold">{formatDKK(sold.amount)}</span>
                  {/* Per m² only for a sale of the house there now: the price
                      of the one before over today's area is no kr/m² at all. */}
                  {purchase && <span className="text-muted-foreground"> · {formatSqm(purchase.sqmPrice)}</span>}
                </p>
              )}
            </div>
            {purchase ? (
              <>
                <Strip
                  neighbours={purchase.neighbours}
                  addresses={addresses}
                  at={atSale}
                  home={purchase.gap}
                  label={`Ved salget ${against(purchase.gap)} de sammenlignelige naboer`}
                />
                <p className="text-xs text-muted-foreground">
                  {against(Math.log(purchase.amount / purchase.typical))} sammenlignelige naboer dengang (~
                  {formatDKK(purchase.typical)}, {formatSqm(purchase.typicalSqm)}) · dyrere end{" "}
                  {share(purchase.shareBelow)} af dem
                </p>
              </>
            ) : replacedSale ? (
              <p className="text-xs text-muted-foreground">
                Solgt som grund eller før det nuværende hus fra {replacedSale.builtYear} stod færdigt. Prisen
                siger ikke noget om huset i dag, så den bruges ikke, og estimatet justeres kun for standen i dag.
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                Der er ikke et almindeligt salg af boligen at holde op mod naboerne, så estimatet kan kun justeres
                for standen i dag.
              </p>
            )}
          </div>

          <div className="space-y-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <p className="text-xs text-muted-foreground">I dag</p>
              <p className="text-sm tabular-nums">
                <span className="font-semibold">~{formatDKK(estimate ? estimate.value : typical)}</span>
                <span className="text-muted-foreground"> · {formatSqm(estimate ? estimate.sqmPrice : typicalSqm)}</span>
              </p>
            </div>
            {neighbours && neighbours.length > 0 && (
              <>
                <Strip
                  neighbours={neighbours}
                  addresses={addresses}
                  at="i dag"
                  home={estimate ? estimate.premium : 0}
                  label={`I dag ${against(estimate ? estimate.premium : 0)} de sammenlignelige naboer`}
                />
                <Axis />
              </>
            )}
            <p className="text-xs text-muted-foreground">
              {estimate ? (
                <>
                  {against(estimate.premium)} sammenlignelige naboer (~{formatDKK(estimate.typical)},{" "}
                  {formatSqm(estimate.typicalSqm)}) · dyrere end{" "}
                  {share(estimate.shareBelow)} af dem
                </>
              ) : owner === undefined ? (
                "Det, sammenlignelige naboer sælges for. Svar nedenfor for at justere for standen."
              ) : (
                "Det, sammenlignelige naboer sælges for. Angiv standen for at justere."
              )}
            </p>
          </div>
        </div>

        {/* Closed until asked for: the questions were put in the search, so
            here they are mostly a record of what was answered, which the
            line under the title says, and a way to change it. */}
        <details className="group rounded-2xl shadow-field">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm [&::-webkit-details-marker]:hidden">
            <span>
              <span className="block font-medium">Dine svar om boligen</span>
              <span className="block text-muted-foreground">{answered(condition)}</span>
            </span>
            <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
          </summary>
          <div className="space-y-3 px-4 pb-4">
          <OwnerPicker value={owner} onChange={(o) => onConditionChange(answerOwner(condition, o))} />
          {owner !== undefined && (
            <div className="grid max-w-3xl grid-cols-1 gap-3 sm:grid-cols-2">
              {owner && sold && (
                <div className="space-y-1">
                  <ConditionPicker
                    label="Stand ved købet"
                    value={purchase ? condition.then : undefined}
                    onChange={(then) => onConditionChange({ ...condition, then })}
                    disabled={!purchase}
                  />
                  {!purchase && (
                    <p className="text-xs text-muted-foreground">
                      Ikke relevant: købet var af grunden eller af huset, der stod før det nuværende.
                    </p>
                  )}
                </div>
              )}
              <div className="space-y-1">
                <ConditionPicker
                  label={owner ? "Stand i dag, inkl. det du har renoveret" : "Standen i dag"}
                  value={condition.today}
                  onChange={(today) => onConditionChange({ ...condition, today })}
                />
                {!condition.today && estimate?.ageFrom && estimate.conditionToday !== 0 && (
                  <p className="text-xs text-muted-foreground">
                    Ikke besvaret: regnet som et nyere hus fra {estimate.ageFrom}.
                  </p>
                )}
              </div>
            </div>
          )}
          </div>
        </details>

        {estimate && (
          <div className="space-y-2 border-t pt-3 text-sm">
            <dl className="max-w-md space-y-1">
              {purchase && <Row label={`Forskel til naboerne ${atSale}`} value={signed(purchase.gap)} />}
              {purchase && (condition.then || estimate.conditionThen !== 0) && (
                <Row
                  label={
                    condition.then
                      ? `Heraf stand ved købet (${CONDITIONS[condition.then - 1]})`
                      : `Heraf nyere hus ved købet (fra ${estimate.ageFrom})`
                  }
                  value={signed(estimate.conditionThen)}
                />
              )}
              {purchase && (
                <Row
                  label={`Regnes for varigt (${kept} % af ${
                    condition.then || estimate.conditionThen !== 0 ? "resten" : "forskellen"
                  })`}
                  value={signed(estimate.kept)}
                />
              )}
              {(condition.today || estimate.conditionToday !== 0) && (
                <Row
                  label={
                    condition.today
                      ? `Stand i dag (${CONDITIONS[condition.today - 1]})`
                      : `Nyere hus (fra ${estimate.ageFrom})`
                  }
                  value={signed(estimate.conditionToday)}
                />
              )}
              <Row label="I dag i forhold til naboerne" value={signed(estimate.premium)} strong />
            </dl>
            {purchase && condition.then && condition.today && condition.then !== condition.today && (
              <p>
                Ændringen i stand siden købet svarer til{" "}
                <span className="font-medium">
                  {formatDKK(
                    Math.round(estimate.value * (1 - Math.exp(estimate.conditionThen - estimate.conditionToday)))
                  )}
                </span>
                .
              </p>
            )}
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer underline decoration-foreground/30 underline-offset-2 hover:text-foreground">
                Sådan regner vi
              </summary>
              <p className="mt-2">
              {purchase &&
                `${kept} % af forskellen ${atSale} regnes for varig: beliggenhed, grund og indretning. Resten er stand og tilfældigheder i den ene handel. `}
              {purchase?.capped && `Forskellen ${atSale} er usædvanligt stor og tæller kun med op til en grænse. `}
              Standen er sat i forhold til andre boliger i området, og et trin vejer mere, jo mere priserne på de
              sammenlignelige boliger spreder sig. Den er ikke registreret nogen steder, så dens betydning er et skøn.
              {estimate.ageFrom &&
                " Uden svar regnes et hus på højst 25 år for lidt bedre end naboerne: et nyt hus er i salg på ca. 6 % over sine sammenlignelige, faldende til ca. 1 % ved 16–25 år. Et svar om standen træder i stedet."}
              </p>
            </details>
          </div>
        )}
    </div>
  );
}
