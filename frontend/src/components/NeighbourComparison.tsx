import { OWN_GAP_WEIGHT, type AdjustedEstimate, type ConditionAnswers } from "@/lib/compute";
import { formatDKK, formatDate } from "@/lib/formatting";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CONDITIONS, ConditionPicker } from "./ConditionPicker";

interface NeighbourComparisonProps {
  // Null while there is nothing to adjust by: no sale of the home and no
  // answer about its condition today.
  estimate: AdjustedEstimate | null;
  // What the comparable neighbours alone say the home is worth today.
  typical: number;
  condition: ConditionAnswers;
  onConditionChange: (value: ConditionAnswers) => void;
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

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 ${strong ? "border-t pt-1 font-medium" : ""}`}>
      <dt className={strong ? "" : "text-muted-foreground"}>{label}</dt>
      <dd className="shrink-0 tabular-nums">{value}</dd>
    </div>
  );
}

// The home held against its comparable neighbours twice: on the day it was
// bought and today. It answers what the estimates above cannot: whether the
// home was bought cheap and has been lifted past its neighbours, or bought
// well and has slipped behind them. The two condition questions from the
// search are here again, because they change no lookup and so can be answered
// or changed with the result showing.
export function NeighbourComparison({ estimate, typical, condition, onConditionChange }: NeighbourComparisonProps) {
  const purchase = estimate?.purchase ?? null;
  const kept = Math.round(OWN_GAP_WEIGHT * 100);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">Din bolig mod naboerne</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            {purchase ? (
              <>
                <div>
                  <p className="text-xs text-muted-foreground">Ved købet · {formatDate(purchase.when)}</p>
                  <p className="text-lg font-bold">{formatDKK(purchase.amount)}</p>
                  <p className="text-xs text-muted-foreground">
                    {against(Math.log(purchase.amount / purchase.typical))} sammenlignelige naboer dengang (~
                    {formatDKK(purchase.typical)}) · dyrere end {share(purchase.shareBelow)} af dem
                  </p>
                </div>
                <ConditionPicker
                  label="Stand ved købet"
                  value={condition.then}
                  onChange={(then) => onConditionChange({ ...condition, then })}
                />
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                Der er ikke et almindeligt salg af boligen at holde op mod naboerne, så estimatet kan kun justeres
                for standen i dag.
              </p>
            )}
          </div>

          <div className="space-y-2">
            <div>
              <p className="text-xs text-muted-foreground">I dag</p>
              <p className="text-lg font-bold">~{formatDKK(estimate ? estimate.value : typical)}</p>
              <p className="text-xs text-muted-foreground">
                {estimate ? (
                  <>
                    {against(estimate.premium)} sammenlignelige naboer (~{formatDKK(estimate.typical)}) · dyrere end{" "}
                    {share(estimate.shareBelow)} af dem
                  </>
                ) : (
                  "Det, sammenlignelige naboer sælges for. Angiv standen for at justere."
                )}
              </p>
            </div>
            <ConditionPicker
              label="Stand i dag, inkl. det du har renoveret"
              value={condition.today}
              onChange={(today) => onConditionChange({ ...condition, today })}
            />
          </div>
        </div>

        {estimate && (
          <div className="space-y-2 border-t pt-3 text-sm">
            <dl className="max-w-md space-y-1">
              {purchase && <Row label="Forskel til naboerne ved købet" value={signed(purchase.gap)} />}
              {purchase && condition.then && (
                <Row
                  label={`Heraf stand ved købet (${CONDITIONS[condition.then - 1]})`}
                  value={signed(estimate.conditionThen)}
                />
              )}
              {purchase && (
                <Row label={`Regnes for varigt (${kept} % af resten)`} value={signed(estimate.kept)} />
              )}
              {condition.today && (
                <Row
                  label={`Stand i dag (${CONDITIONS[condition.today - 1]})`}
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
            <p className="text-xs text-muted-foreground">
              {purchase &&
                `${kept} % af forskellen ved købet regnes for varig: beliggenhed, grund og indretning. Resten er stand og tilfældigheder i den ene handel. `}
              {purchase?.capped && "Forskellen ved købet er usædvanligt stor og tæller kun med op til en grænse. "}
              Standen er sat i forhold til andre boliger i området, og et trin vejer mere, jo mere priserne på de
              sammenlignelige boliger spreder sig. Den er ikke registreret nogen steder, så dens betydning er et skøn.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
