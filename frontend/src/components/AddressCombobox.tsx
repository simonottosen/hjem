// The address box: a list of real addresses that follows what is typed, from
// which the search's address has to be picked. Picking rather than typing
// means the lookup starts from an address that exists, instead of finding out
// minutes later that a typo matched nothing — or matched something else.
//
// A building with several units is listed first as the building; picking it
// lists its units, since a valuation is of one home, not a stairwell.

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Building2, ChevronRight, Home, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { suggestAddresses, type AddressSuggestion } from "@/lib/api";
import { Input } from "@/components/ui/input";

// Long enough that a steady typist is not asked about every letter, short
// enough that the list keeps up when they pause.
export const SUGGEST_DELAY_MS = 200;
// The server answers shorter text with nothing, so it is not asked.
const MIN_CHARS = 3;

interface AddressComboboxProps {
  onSelect: (address: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
}

// What the list shows. While newer text is being looked up the last list
// stays up, rather than blinking to "Søger..." at every pause in typing.
type Listing =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "done"; rows: AddressSuggestion[] }
  | { state: "error"; message: string };

export function AddressCombobox({ onSelect, disabled, autoFocus }: AddressComboboxProps) {
  const listId = useId();
  const [text, setText] = useState("");
  const [listing, setListing] = useState<Listing>({ state: "idle" });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const query = text.trim();
    if (query.length < MIN_CHARS) {
      setListing({ state: "idle" });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setListing((l) => (l.state === "done" ? l : { state: "loading" }));
      suggestAddresses(query, controller.signal).then(
        (rows) => {
          if (controller.signal.aborted) return;
          setListing({ state: "done", rows });
          setActive(0);
        },
        (err) => {
          if (controller.signal.aborted) return;
          setListing({ state: "error", message: err instanceof Error ? err.message : String(err) });
        }
      );
    }, SUGGEST_DELAY_MS);
    // Typing on cancels both the wait and a request already sent, so answers
    // cannot arrive out of order.
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text]);

  const rows = listing.state === "done" ? listing.rows : [];
  const showList = open && text.trim().length >= MIN_CHARS && listing.state !== "idle";

  function pick(row: AddressSuggestion) {
    if (row.kind === "husnummer") {
      // Searching for the building's own name lists the units in it.
      setText(row.titel);
      setOpen(true);
      inputRef.current?.focus();
      return;
    }
    setOpen(false);
    onSelect(row.titel);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      if (rows.length) {
        const step = e.key === "ArrowDown" ? 1 : -1;
        setActive((a) => (a + step + rows.length) % rows.length);
      }
    } else if (e.key === "Enter") {
      // Never a form submit: the address has to come from the list.
      e.preventDefault();
      if (showList && rows[active]) pick(rows[active]);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  const optionId = (i: number) => `${listId}-${i}`;

  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-faint" />
      <Input
        ref={inputRef}
        role="combobox"
        aria-label="Adresse"
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={listId}
        aria-activedescendant={showList && rows[active] ? optionId(active) : undefined}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        placeholder="Søg efter adresse..."
        autoComplete="off"
        autoFocus={autoFocus}
        disabled={disabled}
        className="pl-11"
      />
      {showList && (
        <div className="absolute inset-x-0 top-full z-20 mt-2 overflow-hidden rounded-2xl bg-popover text-popover-foreground shadow-[0_0_0_1px_rgb(0_0_0/0.08),0_12px_32px_rgb(0_0_0/0.1)]">
          {rows.length > 0 ? (
            <ul id={listId} role="listbox" aria-label="Adresser" className="max-h-72 overflow-y-auto py-1.5">
              {rows.map((row, i) => (
                <li
                  key={row.titel}
                  id={optionId(i)}
                  role="option"
                  aria-selected={i === active}
                  // Keeps focus in the input, so the list is not closed by its
                  // blur before the click lands.
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(row)}
                  className={cn(
                    "flex cursor-pointer items-center gap-2.5 px-4 py-2 text-sm",
                    i === active && "bg-accent text-accent-foreground"
                  )}
                >
                  {row.kind === "husnummer" ? (
                    <Building2 className="size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <Home className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className="min-w-0 flex-1">{row.titel}</span>
                  {row.kind === "husnummer" && (
                    <span className="flex shrink-0 items-center text-xs text-muted-foreground">
                      {/* On a phone the row needs the width for the address. */}
                      <span className="hidden sm:inline">Vælg bolig</span>
                      <ChevronRight className="size-3.5" />
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p id={listId} role="status" className="px-4 py-3 text-sm text-muted-foreground">
              {listing.state === "loading" && "Søger..."}
              {listing.state === "done" && "Ingen adresser fundet"}
              {listing.state === "error" && <span className="text-destructive">{listing.message}</span>}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
