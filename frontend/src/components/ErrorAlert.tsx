import { translateError } from "@/lib/formatting";

interface ErrorAlertProps {
  error: string;
}

export function ErrorAlert({ error }: ErrorAlertProps) {
  return (
    <div className="rounded-2xl bg-secondary px-4 py-3 text-sm text-destructive">
      {translateError(error)}
    </div>
  );
}
