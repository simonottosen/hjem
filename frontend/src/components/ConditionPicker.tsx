import { cn } from "@/lib/utils";

// The five answers, worst to best. An answer is its place in this list plus
// one, which is what the estimate reads (CONDITION_Z in lib/compute.ts).
export const CONDITIONS = ["Dårlig", "Slidt", "Middel", "God", "Som ny"];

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
      <div role="radiogroup" aria-label={label} className="grid grid-cols-5 gap-1 rounded-md bg-muted p-1">
        {CONDITIONS.map((name, i) => (
          <button
            key={name}
            type="button"
            role="radio"
            aria-checked={value === i + 1}
            disabled={disabled}
            onClick={() => onChange(value === i + 1 ? undefined : i + 1)}
            className={cn(
              "rounded px-0.5 py-1.5 text-xs transition-colors disabled:opacity-50 sm:text-sm",
              value === i + 1
                ? "bg-background font-medium text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}
