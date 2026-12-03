import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface SectionProps {
  title: string;
  // One or two sentences saying what the section shows, before it shows it.
  lede?: ReactNode;
  // For the sales table, which needs more room than the reading column.
  wide?: boolean;
  children: ReactNode;
}

// One part of the result, in the page's single column: a serif headline, what
// the part answers, and then the thing itself.
export function Section({ title, lede, wide, children }: SectionProps) {
  return (
    <section className={cn("mx-auto w-full space-y-6", wide ? "max-w-5xl" : "max-w-[540px]")}>
      <div className="space-y-2">
        <h2 className="font-serif text-[28px] leading-[30px] tracking-[-0.01em]">{title}</h2>
        {lede && <p className="max-w-[540px] text-body">{lede}</p>}
      </div>
      {children}
    </section>
  );
}
