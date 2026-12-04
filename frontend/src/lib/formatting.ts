export function formatDKK(amount: number): string {
  return amount.toLocaleString("da-DK") + " kr";
}

// A price per square metre, "58.437 kr/m²": whole kroner, since the öre of
// an average say nothing.
export function formatSqm(sqmPrice: number): string {
  return `${Math.round(sqmPrice).toLocaleString("da-DK")} kr/m²`;
}

// A price as it is said aloud, "12,2 mio. kr": three figures, which is
// already more than an estimate knows. Under a million, the nearest thousand.
export function formatMio(amount: number): string {
  if (amount < 1_000_000) return formatDKK(Math.round(amount / 1000) * 1000);
  const mio = amount / 1_000_000;
  const digits = mio >= 100 ? 0 : mio >= 10 ? 1 : 2;
  return (
    mio.toLocaleString("da-DK", { minimumFractionDigits: digits, maximumFractionDigits: digits }) + " mio. kr"
  );
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString("da-DK", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function formatTime(ms: number): string {
  const secs = Math.floor(ms / 1000);
  if (secs < 60) return secs + "s";
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  return mins + "m " + remSecs + "s";
}

export function formatPct(value: number): string {
  const sign = value >= 0 ? "+" : "";
  return sign + value.toFixed(1) + "%";
}

const errorTranslations: Record<string, string> = {
  "non-unique address":
    "Der findes flere adresser med den beskrivelse, vær mere præcis",
  "no found address": "Kunne ikke finde nogen adresser udfra den søgning",
  "forbindelsen":
    "Forbindelsen til serveren blev afbrudt. Prøv igen — det kan tage op til 5 minutter at hente alle salgsdata.",
  "load failed":
    "Forbindelsen til serveren blev afbrudt. Prøv igen — det kan tage op til 5 minutter at hente alle salgsdata.",
  "network":
    "Netværksfejl. Tjek din forbindelse og prøv igen.",
  "alle":
    "Alle gade-opslag fejlede. Prøv igen om et par minutter.",
  "429":
    "Boliga har midlertidigt blokeret forespørgsler. Prøv igen om et par minutter.",
  "rate limit":
    "Boliga har midlertidigt blokeret forespørgsler. Prøv igen om et par minutter.",
  "status 5":
    "Boliga-serveren har midlertidigt problemer. Prøv igen senere.",
};

export function translateError(error: string): string {
  const lower = error.toLowerCase();
  for (const [key, translation] of Object.entries(errorTranslations)) {
    if (lower.includes(key)) return translation;
  }
  return error;
}
