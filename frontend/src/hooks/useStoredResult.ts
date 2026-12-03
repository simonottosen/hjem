import { useCallback, useEffect, useRef, useState } from "react";
import type { StoredLookup } from "@/lib/types";
import { fetchStoredResult } from "@/lib/api";
import { checkArea, decodePolyline, encodePolyline, type LonLat } from "@/lib/area";
import { answerOwner, type HomeAnswers } from "@/components/ConditionPicker";

// A search as a link carries it. The radius is optional: a link typed or
// pasted by hand with only an address still works, on the form's default. An
// area, when there is one, is the search's instead of the radius. Older links
// also carry f=, the outlier filter the page once let the user choose; it is
// now fixed (see OUTLIER_FILTER_SIGMA), so f= is read past rather than obeyed.
export interface SearchLink {
  query: string;
  range?: string;
  area?: LonLat[];
}

// A search ready to run: every option settled, and an area only if drawn.
export type FullSearchLink = Required<Omit<SearchLink, "area">> & Pick<SearchLink, "area">;

// The radii SearchForm offers. A link is text anyone can edit, and a value
// outside these would select no button and send the server a radius nobody
// could have picked, so anything else counts as absent.
export const RANGES = ["250", "500", "750", "1000"];

function option(value: string | null, allowed: string[]): string | undefined {
  return value !== null && allowed.includes(value) ? value : undefined;
}

// Held to what the server would accept, for the same reason as the options
// above: a link with an area it refuses would only ever end in an error, where
// dropping it still shows the address on the radius.
function drawnArea(value: string | null): LonLat[] | undefined {
  const ring = value ? decodePolyline(value) : null;
  return ring && checkArea(ring) === null ? ring : undefined;
}

// The condition answers ride along in the link as o (whether the one answering
// owns the home, 1 or 0), c0 (when bought) and c1 (today), each 1 to 5, so
// that a link shows the figures its sender saw. They are not part of the
// search: they change no lookup, and can be changed on a result without a new
// one.
function conditionAnswer(value: string | null): number | undefined {
  return value !== null && /^[1-5]$/.test(value) ? Number(value) : undefined;
}

// c0 is read only beside o=1, as the page only asks an owner for it. A link
// from before the ownership question has c0 or c1 and no o=. Both questions
// were put to the owner then, so such a link is read as an owner's: it keeps
// showing the figures it was sent with, and its at-purchase answer still
// counts. With no answers at all, or an o= the page never writes, the
// question is unanswered, and as on the page, nothing else is: an answer
// there is no question on screen for would move the estimate unseen.
export function readConditionAnswers(search: string): HomeAnswers {
  const params = new URLSearchParams(search);
  const then = conditionAnswer(params.get("c0"));
  const today = conditionAnswer(params.get("c1"));
  const o = params.get("o");
  const owner = o === "1" ? true : o === "0" ? false : o === null && (then || today) ? true : undefined;
  return answerOwner({ then, today }, owner);
}

function setConditionAnswers(params: URLSearchParams, answers: HomeAnswers) {
  if (answers.owner !== undefined) params.set("o", answers.owner ? "1" : "0");
  if (answers.owner && answers.then) params.set("c0", String(answers.then));
  if (answers.today) params.set("c1", String(answers.today));
}

export function writeConditionAnswers(answers: HomeAnswers) {
  const params = new URLSearchParams(window.location.search);
  params.delete("o");
  params.delete("c0");
  params.delete("c1");
  setConditionAnswers(params, answers);
  window.history.replaceState(null, "", `?${params}`);
}

// What the reader has narrowed the result to also rides in the link, so that
// a shared link shows what its sender saw: x, the excluded addresses (ticked
// off by hand or removed by the text filter), and t, the months the charts
// are zoomed to. Both describe one stored result: x holds indices into its
// addresses, and t months within its sales. So they are read only when that
// result is shown, and writeSearchLink, which every new search goes through,
// leaves them out. The text filter's sentence is not carried, only what it
// removed, so that opening a link asks nothing of the model.

function setParam(name: string, value: string | null) {
  const params = new URLSearchParams(window.location.search);
  if (value === null) params.delete(name);
  else params.set(name, value);
  window.history.replaceState(null, "", `?${params}`);
}

// As runs, "3,5-9,12": a filter that removes a street takes a run of
// neighbouring indices, which keeps the link short.
export function encodeIndices(indices: Iterable<number>): string {
  const sorted = [...indices].sort((a, b) => a - b);
  const runs: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    runs.push(i === j ? `${sorted[i]}` : `${sorted[i]}-${sorted[j]}`);
    i = j + 1;
  }
  return runs.join(",");
}

// Held to the result it is read against, as a link is text anyone can edit:
// only indices of its addresses, and never the searched home, which the page
// does not let anyone exclude.
export function readExclusions(search: string, addressCount: number, primaryIdx: number): Set<number> {
  const out = new Set<number>();
  const value = new URLSearchParams(search).get("x");
  if (!value) return out;
  for (const run of value.split(",")) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(run);
    if (!m) continue;
    const from = Number(m[1]);
    const to = Math.min(Number(m[2] ?? m[1]), addressCount - 1);
    for (let i = from; i <= to; i++) if (i !== primaryIdx) out.add(i);
  }
  return out;
}

export function writeExclusions(excluded: Set<number>) {
  setParam("x", excluded.size > 0 ? encodeIndices(excluded) : null);
}

// To the month, "201406-202611": finer than anyone reads off the charts, and
// short.
function month(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// From the first of the first month to the end of the last, held to the
// result's own span. Null when absent, malformed or empty after holding, so
// the charts show everything.
export function readTimeRange(search: string, min: number, max: number): [number, number] | null {
  const m = /^(\d{4})(\d{2})-(\d{4})(\d{2})$/.exec(new URLSearchParams(search).get("t") ?? "");
  if (!m) return null;
  const from = Math.max(min, Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
  const to = Math.min(max, Date.UTC(Number(m[3]), Number(m[4]), 1) - 1);
  return from < to ? [from, to] : null;
}

// Nothing is written while the charts show the whole span.
export function writeTimeRange(range: [number, number], min: number, max: number) {
  const whole = range[0] <= min && range[1] >= max;
  setParam("t", whole ? null : `${month(range[0])}-${month(range[1])}`);
}

export function readSearchLink(search: string): {
  lookupId: string | null;
  link: SearchLink | null;
} {
  const params = new URLSearchParams(search);
  const query = params.get("q")?.trim();
  return {
    lookupId: params.get("lookup") || null,
    link: query
      ? {
          query,
          range: option(params.get("r"), RANGES),
          area: drawnArea(params.get("a")),
        }
      : null,
  };
}

// Replaced, not pushed: each search would otherwise leave a history entry
// that Back returns to without the page changing, since nothing here listens
// for navigation.
export function writeSearchLink(link: FullSearchLink, resultId?: string) {
  const params = new URLSearchParams();
  if (resultId) params.set("lookup", resultId);
  params.set("q", link.query);
  if (link.area) params.set("a", encodePolyline(link.area));
  else params.set("r", link.range);
  // Kept from the address bar, which writeConditionAnswers keeps current.
  setConditionAnswers(params, readConditionAnswers(window.location.search));
  window.history.replaceState(null, "", `?${params}`);
}

// Why a linked result could not be shown: the server could not be reached or
// answered with an error ("failed"), or it no longer keeps the result and the
// link names no address to search instead ("expired").
export type LinkProblem = "failed" | "expired";

// Acts on the link the page was opened with, once. A stored result is handed
// to onStored. One the server no longer has falls back to the address in the
// link, handed to onLink to search afresh, since whoever sent the link wanted
// that area looked at either way. Anything else goes to onUnavailable, with
// the link's address when it has one:
//
//   - A failed fetch is not taken as an expired result. The result may well
//     still be there, and searching afresh costs minutes and one of the
//     client's few lookups, to show something other than what was sent
//     without saying so. retry asks again.
//   - An expired result with no address in the link has nothing to fall back
//     on, and without a word the page would look as if no link had been
//     opened at all.
//
// pending is true while a stored result is being fetched, so the page can
// hold off a search of the user's own that the arriving result would
// overwrite.
export function useStoredResult(
  onStored: (stored: StoredLookup) => void,
  onLink: (link: SearchLink) => void,
  onUnavailable: (problem: LinkProblem, link: SearchLink | null) => void
): { pending: boolean; retry: () => void } {
  const [pending, setPending] = useState(
    () => readSearchLink(window.location.search).lookupId !== null
  );

  // The handlers close over App state, so the latest ones are read at the
  // moment of calling rather than those from the first render.
  const handlers = useRef({ onStored, onLink, onUnavailable });
  useEffect(() => {
    handlers.current = { onStored, onLink, onUnavailable };
  });

  const load = useCallback((lookupId: string, link: SearchLink | null) => {
    setPending(true);
    fetchStoredResult(lookupId).then(
      (stored) => {
        setPending(false);
        if (stored) handlers.current.onStored(stored);
        else if (link) handlers.current.onLink(link);
        else handlers.current.onUnavailable("expired", null);
      },
      (err) => {
        console.warn("[hjem] Stored result fetch failed:", err);
        setPending(false);
        handlers.current.onUnavailable("failed", link);
      }
    );
  }, []);

  // A ref rather than effect cleanup: StrictMode runs this effect twice, and
  // without the guard a bare-address link would start two lookups. Cleanup
  // cannot stand in for it, since cancelling the first run's fetch and letting
  // the second redo it would still start the lookup twice in the other case.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const { lookupId, link } = readSearchLink(window.location.search);
    if (!lookupId) {
      if (link) handlers.current.onLink(link);
      return;
    }
    load(lookupId, link);
  }, [load]);

  const retry = useCallback(() => {
    const { lookupId, link } = readSearchLink(window.location.search);
    if (lookupId) load(lookupId, link);
  }, [load]);

  return { pending, retry };
}
