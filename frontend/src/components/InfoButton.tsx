import type { ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Info } from "lucide-react";

interface InfoButtonProps {
  // What the explanation is about, for a screen reader: the button shows only ⓘ.
  label: string;
  children: ReactNode;
}

// An explanation kept one press away: an ⓘ that opens it beside the thing it
// explains. The page shows figures and what they are; how they are made, how
// to read a chart and how sure a number is wait here. A press rather than a
// hover, so it opens the same way on a phone, and stays open to be read until
// a press elsewhere or Escape closes it.
export function InfoButton({ label, children }: InfoButtonProps) {
  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={label}
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full align-[-0.2em] text-faint transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:text-foreground"
      >
        <Info className="size-3.5" aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          sideOffset={6}
          collisionPadding={12}
          className="z-50 w-[min(20rem,calc(100vw-24px))] space-y-2 rounded-2xl bg-background p-4 text-left text-sm leading-[22px] font-normal text-body shadow-[0_0_0_1px_rgb(0_0_0/0.08),0_8px_24px_rgb(0_0_0/0.08)] outline-none"
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
