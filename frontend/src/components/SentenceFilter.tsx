import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowUp, LoaderCircle, Sparkles } from "lucide-react";
import { interpretFilter } from "@/lib/api";

interface SentenceFilterProps {
  resultId: string;
  excludedCount: number;
  onExclude: (addrIdxs: number[]) => void;
  onInclude: (addrIdxs: number[]) => void;
  onClear: () => void;
}

// The box grows with the text up to about five lines, then scrolls.
const MAX_HEIGHT_PX = 128;

function removedText(n: number): string {
  if (n === 0) return "Ingen boliger fjernet.";
  return n === 1 ? "1 bolig fjernet." : `${n} boliger fjernet.`;
}

function includedText(n: number): string {
  if (n === 0) return "Ingen boliger medtaget igen.";
  return n === 1 ? "1 bolig medtaget igen." : `${n} boliger medtaget igen.`;
}

// Remove addresses from the comparison by writing what to remove, rather than
// ticking them off one by one. The server reads the sentence (with an AI
// model for the words, and plain code for the numbers) and answers with the
// addresses it removes and how it understood the sentence, which is shown so
// a misreading is seen before the numbers it changes are trusted. What it
// removes is added to what is already excluded, and can be undone like any
// other exclusion; a sentence such as "Medtag Saxogade igen" answers with
// addresses to put back instead.
export function SentenceFilter({ resultId, excludedCount, onExclude, onInclude, onClear }: SentenceFilterProps) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  // The request in flight. The box is keyed by result and goes away when a
  // new search starts, so an answer arriving after that belongs to a result
  // no longer shown: its indices would exclude unrelated addresses from the
  // new one. Aborted on unmount, and checked again after the await.
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => () => inFlight.current?.abort(), []);

  // Grow the box to fit what is written, like a message field on a phone.
  // Measured from "auto" each time so it also shrinks when text is deleted.
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`;
    el.style.overflowY = el.scrollHeight > MAX_HEIGHT_PX ? "auto" : "hidden";
  }, [text]);

  // Enter sends, as it did when this was a one-line field; Shift+Enter breaks
  // the line. Not while an input method is composing a word.
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      e.currentTarget.form?.requestSubmit();
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const sentence = text.trim();
    if (sentence.length < 3 || busy) return;
    setBusy(true);
    setStatus(null);
    const ctrl = new AbortController();
    inFlight.current = ctrl;
    try {
      const reply = await interpretFilter(resultId, sentence, ctrl.signal);
      if (ctrl.signal.aborted) return;
      if (reply.include) {
        onInclude(reply.include);
        setStatus({ ok: true, text: `Forstået som: ${reply.understood}. ${includedText(reply.include.length)}` });
      } else {
        onExclude(reply.exclude);
        setStatus({ ok: true, text: `Forstået som: ${reply.understood}. ${removedText(reply.exclude.length)}` });
      }
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setStatus({ ok: false, text: err instanceof Error ? err.message : "Noget gik galt. Prøv igen." });
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }

  const label = busy ? "Læser…" : "Anvend";

  // One box, chat-style: the send button sits inside it and the Beta tag on
  // its top edge, so on a phone the sentence keeps the width rather than
  // sharing it with a button and a tag beside it. Icon and button stay on the
  // bottom line as the box grows.
  return (
    <div className="mb-4 space-y-2">
      <form
        onSubmit={submit}
        className="relative mt-2 flex items-end rounded-xl border border-input bg-background shadow-xs transition-[border-color,box-shadow] focus-within:border-violet-400 focus-within:ring-[3px] focus-within:ring-violet-400/20"
      >
        <span className="pointer-events-none absolute -top-2 right-12 rounded-full sm:right-28 border border-violet-200 bg-violet-50 px-1.5 text-[10px] font-semibold uppercase leading-4 tracking-wider text-violet-700">
          Beta
        </span>
        <Sparkles aria-hidden="true" className="mb-3.5 ml-3 size-4 shrink-0 text-violet-500" />
        <textarea
          ref={boxRef}
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          maxLength={200}
          placeholder="Fjern fx lejligheder i stuen"
          aria-label="Filtrer salgene med en sætning"
          enterKeyHint="send"
          className="block min-h-11 min-w-0 flex-1 resize-none overflow-hidden bg-transparent px-2.5 py-3 text-base leading-5 outline-none placeholder:text-muted-foreground md:text-sm md:leading-5"
        />
        <button
          type="submit"
          aria-label={label}
          disabled={busy || text.trim().length < 3}
          className="mb-1.5 mr-1.5 inline-flex size-8 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-violet-600 text-sm font-medium text-white transition-colors hover:bg-violet-700 disabled:pointer-events-none disabled:bg-violet-200 sm:w-auto sm:px-3"
        >
          {busy ? <LoaderCircle className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
          <span className="hidden sm:inline">{label}</span>
        </button>
      </form>
      {status && (
        <p role="status" className={`text-xs ${status.ok ? "text-foreground" : "text-destructive"}`}>
          {status.text}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>Teksten tolkes af en AI-tjeneste.</span>
        {excludedCount > 0 && (
          <button type="button" onClick={onClear} className="underline underline-offset-2 hover:text-foreground">
            Medtag alle igen
          </button>
        )}
      </div>
    </div>
  );
}
