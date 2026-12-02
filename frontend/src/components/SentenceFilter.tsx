import { useState, type FormEvent } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { interpretFilter } from "@/lib/api";

interface SentenceFilterProps {
  resultId: string;
  excludedCount: number;
  onExclude: (addrIdxs: number[]) => void;
  onClear: () => void;
}

function removedText(n: number): string {
  if (n === 0) return "Ingen boliger fjernet.";
  return n === 1 ? "1 bolig fjernet." : `${n} boliger fjernet.`;
}

// Remove addresses from the comparison by writing what to remove, rather than
// ticking them off one by one. The server reads the sentence (with an AI
// model for the words, and plain code for the numbers) and answers with the
// addresses it removes and how it understood the sentence, which is shown so
// a misreading is seen before the numbers it changes are trusted. What it
// removes is added to what is already excluded, and can be undone like any
// other exclusion.
export function SentenceFilter({ resultId, excludedCount, onExclude, onClear }: SentenceFilterProps) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const sentence = text.trim();
    if (sentence.length < 3 || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const reply = await interpretFilter(resultId, sentence);
      onExclude(reply.exclude);
      setStatus({ ok: true, text: `Forstået som: ${reply.understood}. ${removedText(reply.exclude.length)}` });
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : "Noget gik galt. Prøv igen." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mb-4 space-y-1.5">
      <form onSubmit={submit} className="flex gap-2">
        <div className="relative flex-1">
          <Sparkles
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-violet-500"
          />
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={200}
            placeholder="Fx: Fjern alle lejligheder i stuen"
            aria-label="Filtrer salgene med en sætning"
            className="h-9 w-full min-w-0 rounded-md border border-input bg-transparent py-1 pl-8 pr-14 text-base shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm"
          />
          <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded-full border border-violet-200 bg-violet-50 px-1.5 py-px text-[10px] font-medium uppercase tracking-wide text-violet-700">
            Beta
          </span>
        </div>
        <Button type="submit" variant="outline" disabled={busy || text.trim().length < 3}>
          {busy ? "Læser…" : "Anvend"}
        </Button>
      </form>
      {status && (
        <p role="status" className={`text-xs ${status.ok ? "text-foreground" : "text-destructive"}`}>
          {status.text}
        </p>
      )}
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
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
