import { cn } from "@/lib/utils";
import type { ConditionAnswers } from "@/lib/compute";

// The five answers, worst to best. An answer is its place in this list plus
// one, which is what the estimate reads (CONDITION_Z in lib/compute.ts).
export const CONDITIONS = ["Dårlig", "Slidt", "Middel", "God", "Som ny"];

// The condition answers together with whether the one answering owns the
// home, which is asked first. Only an owner knows what the home was like when
// it was bought; anyone checking a price knows only what it is like now. So
// `then` is only ever set alongside `owner: true`, which answerOwner keeps
// true. The estimate reads the condition answers alone and never `owner`:
// without `then` it keeps the gap at the last sale as it does for an owner
// who has not said, which is as right for whoever did not buy it.
export interface HomeAnswers extends ConditionAnswers {
  owner?: boolean;
}

// Answers ownership. "Nej" takes the at-purchase answer out with it, and
// taking the ownership answer back takes every answer, since no condition
// question is asked until it is given.
export function answerOwner(answers: HomeAnswers, owner: boolean | undefined): HomeAnswers {
  if (owner === undefined) return {};
  return owner ? { ...answers, owner } : { owner, today: answers.today };
}

function pill(picked: boolean): string {
  return cn(
    "rounded-full px-0.5 py-1.5 text-xs transition-colors disabled:opacity-50 sm:text-sm",
    picked ? "bg-primary font-medium text-primary-foreground" : "text-muted-foreground hover:text-foreground"
  );
}

interface ConditionPickerProps {
  label: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  disabled?: boolean;
}

// One condition question. Answering is optional throughout, so the answer
// picked can be pressed again to take it back.
export function ConditionPicker({ label, value, onChange, disabled }: ConditionPickerProps) {
  return (
    <div className="space-y-1">
      <p className="text-sm">{label}</p>
      <div role="radiogroup" aria-label={label} className="grid grid-cols-5 gap-1 rounded-full bg-muted p-1">
        {CONDITIONS.map((name, i) => (
          <button
            key={name}
            type="button"
            role="radio"
            aria-checked={value === i + 1}
            disabled={disabled}
            onClick={() => onChange(value === i + 1 ? undefined : i + 1)}
            className={pill(value === i + 1)}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}

interface OwnerPickerProps {
  value: boolean | undefined;
  onChange: (value: boolean | undefined) => void;
  disabled?: boolean;
}

const OWNER_LABEL = "Ejer du boligen?";

// The question asked before the condition questions, in their look, and as
// optional: the answer picked can be pressed again to take it back.
export function OwnerPicker({ value, onChange, disabled }: OwnerPickerProps) {
  return (
    <div className="space-y-1">
      <p className="text-sm">{OWNER_LABEL}</p>
      <div role="radiogroup" aria-label={OWNER_LABEL} className="grid max-w-xs grid-cols-2 gap-1 rounded-full bg-muted p-1">
        {[true, false].map((owner) => (
          <button
            key={String(owner)}
            type="button"
            role="radio"
            aria-checked={value === owner}
            disabled={disabled}
            onClick={() => onChange(value === owner ? undefined : owner)}
            className={pill(value === owner)}
          >
            {owner ? "Ja" : "Nej"}
          </button>
        ))}
      </div>
    </div>
  );
}
