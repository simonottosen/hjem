import { useState, type FormEvent, type ReactNode } from "react";
import { CircleDot, MapPin, PenLine, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { areaM2, formatKm2, type LonLat } from "@/lib/area";
import { RANGES } from "@/hooks/useStoredResult";
import { AddressCombobox } from "./AddressCombobox";
import { AreaPicker } from "./AreaPicker";
import { answerOwner, ConditionPicker, OwnerPicker, type HomeAnswers } from "./ConditionPicker";
import { Button } from "@/components/ui/button";

// How the area around the address is chosen: a circle of the radius picked
// below, or a shape drawn on a map.
export type AreaMode = "radius" | "area";

interface SearchFormProps {
  // The address picked from the list, or "" before one is.
  query: string;
  range: string;
  mode: AreaMode;
  area: LonLat[] | null;
  condition: HomeAnswers;
  onQueryChange: (value: string) => void;
  onRangeChange: (value: string) => void;
  onModeChange: (value: AreaMode) => void;
  onAreaChange: (value: LonLat[] | null) => void;
  onConditionChange: (value: HomeAnswers) => void;
  onSearch: () => void;
  isLoading: boolean;
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="flex items-center gap-2 font-semibold">
        <span className="flex size-6 items-center justify-center rounded-full bg-secondary text-xs font-medium text-secondary-foreground">
          {n}
        </span>
        {title}
      </h2>
      {children}
    </section>
  );
}

const MODES: { mode: AreaMode; title: string; text: string; icon: ReactNode }[] = [
  {
    mode: "radius",
    title: "Radius",
    text: "Sammenlign med salg inden for en afstand",
    icon: <CircleDot className="size-4" />,
  },
  {
    mode: "area",
    title: "Tegn på kortet",
    text: "Tegn præcis det område, du vil sammenligne med",
    icon: <PenLine className="size-4" />,
  },
];

// The search in steps, each shown once the one before is done: pick the
// address from the list, choose the area around it, say what condition the
// home is in, search. The condition questions are never waited for: they
// change no part of the lookup, only how the result is read for this one
// home. They start with whether the home is the user's own, because only its
// owner can say what it was like when bought; anyone else checking a price
// is asked only how it is today.
export function SearchForm({
  query,
  range,
  mode,
  area,
  condition,
  onQueryChange,
  onRangeChange,
  onModeChange,
  onAreaChange,
  onConditionChange,
  onSearch,
  isLoading,
}: SearchFormProps) {
  // Picking another address reopens the list; the one already picked stays
  // the search's until a new one is.
  const [changing, setChanging] = useState(false);
  const picked = !!query && !changing;
  const canSearch = picked && (mode === "radius" || area !== null);

  // An area is drawn around one address. Searching it for another would
  // report that address's value from some other neighbourhood's sales, so a
  // different address means drawing again, on a map of the new one.
  function handleSelect(address: string) {
    setChanging(false);
    if (address !== query) {
      if (area) onAreaChange(null);
      onQueryChange(address);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (canSearch) onSearch();
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-8">
      <Step n={1} title="Find boligen">
        {picked ? (
          <div className="flex items-center gap-2 rounded-full bg-secondary py-1.5 pl-4 pr-1.5">
            <MapPin className="size-4 shrink-0 text-chart-1" />
            <span className="min-w-0 flex-1 text-sm font-medium">{query}</span>
            <Button type="button" variant="ghost" size="sm" disabled={isLoading} onClick={() => setChanging(true)}>
              Skift
            </Button>
          </div>
        ) : (
          <div className="flex gap-2">
            <div className="flex-1">
              {/* Focused when the user asked to change the address, not on the
                  landing page, where it would open a phone's keyboard over the
                  introduction before it is read. */}
              <AddressCombobox onSelect={handleSelect} disabled={isLoading} autoFocus={changing} />
            </div>
            {changing && (
              <Button type="button" variant="ghost" onClick={() => setChanging(false)}>
                Annuller
              </Button>
            )}
          </div>
        )}
      </Step>

      {picked && (
        <Step n={2} title="Vælg område">
          <div role="radiogroup" aria-label="Område" className="grid gap-2 sm:grid-cols-2">
            {MODES.map((m) => (
              <button
                key={m.mode}
                type="button"
                role="radio"
                aria-checked={mode === m.mode}
                disabled={isLoading}
                onClick={() => onModeChange(m.mode)}
                className={cn(
                  "flex flex-col items-start gap-1 rounded-2xl p-4 text-left transition-[background-color,box-shadow] disabled:opacity-50",
                  mode === m.mode ? "bg-secondary ring-[1.5px] ring-foreground" : "shadow-field hover:bg-secondary/60"
                )}
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  {m.icon}
                  {m.title}
                </span>
                <span className="text-xs text-muted-foreground">{m.text}</span>
              </button>
            ))}
          </div>

          {mode === "radius" ? (
            <div role="radiogroup" aria-label="Søgeradius" className="grid grid-cols-4 gap-1 rounded-full bg-muted p-1">
              {RANGES.map((r) => (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  aria-checked={range === r}
                  disabled={isLoading}
                  onClick={() => onRangeChange(r)}
                  className={cn(
                    "rounded-full px-2 py-1.5 text-sm transition-colors disabled:opacity-50",
                    range === r
                      ? "bg-primary font-medium text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {r} m
                </button>
              ))}
            </div>
          ) : (
            <div className="space-y-1">
              {/* Keyed on the address, so a new one opens a fresh map on it.
                  Untrimmed, as the lookup sends it: the server caches the
                  address under exactly this text, and the lookup finds it
                  there. */}
              <AreaPicker key={query} query={query} area={area} onAreaChange={onAreaChange} />
              <p className="text-sm text-muted-foreground">
                {area ? `Område: ${formatKm2(areaM2(area))}` : "Tryk på Tegn, og tegn rundt om området"}
              </p>
            </div>
          )}
        </Step>
      )}

      {picked && (
        <Step n={3} title="Boligens stand (valgfrit)">
          <p className="text-sm text-muted-foreground">
            Estimatet kan justeres for boligens stand, sammenlignet med andre boliger i området.
          </p>
          <OwnerPicker
            value={condition.owner}
            onChange={(owner) => onConditionChange(answerOwner(condition, owner))}
            disabled={isLoading}
          />
          {condition.owner === true && (
            <ConditionPicker
              label="Da du købte den"
              value={condition.then}
              onChange={(then) => onConditionChange({ ...condition, then })}
              disabled={isLoading}
            />
          )}
          {condition.owner !== undefined && (
            <ConditionPicker
              label={condition.owner ? "I dag, inkl. det du har renoveret" : "Standen i dag"}
              value={condition.today}
              onChange={(today) => onConditionChange({ ...condition, today })}
              disabled={isLoading}
            />
          )}
        </Step>
      )}

      {picked && (
        <Button type="submit" size="lg" className="w-full" disabled={isLoading || !canSearch}>
          <Search />
          Søg
        </Button>
      )}
    </form>
  );
}
