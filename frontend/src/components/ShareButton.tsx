import { useEffect, useState } from "react";
import { Check, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";

interface ShareButtonProps {
  // The searched address, as the title a share sheet shows with the link.
  title: string;
}

// Shares the page's own link. The address bar is kept current with
// everything that shapes what is shown (the stored result, the condition
// answers, the excluded addresses and the charts' months), so the link is
// the result as it looks now. A phone's share sheet where there is one,
// since that is how a link is sent from a phone; otherwise the link is
// copied. A share sheet the user closes is not an error, and if neither
// works the link is put where it can be copied by hand.
export function ShareButton({ title }: ShareButtonProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  async function share() {
    const url = window.location.href;
    if (navigator.share) {
      try {
        await navigator.share({ title: `Hjem: ${title}`, url });
      } catch (err) {
        if ((err as Error).name !== "AbortError") console.warn("[hjem] Share failed:", err);
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      window.prompt("Kopiér linket", url);
    }
  }

  return (
    <Button variant="outline" size="sm" className="shrink-0" onClick={share}>
      {copied ? <Check /> : <Share2 />}
      {copied ? "Link kopieret" : "Del"}
    </Button>
  );
}
