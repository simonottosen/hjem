// Loads the drawing map only when the user asks for it, for the same reason
// and in the same way as ProgressMap: maplibre-gl is most of the bundle, and a
// plain dynamic import keeps a failed chunk from blanking the page.
//
// Unlike the progress map this one was asked for, so a failure says so rather
// than leaving the user pressing a button that does nothing.

import { useEffect, useState, type ComponentType } from "react";
import type { AreaPickerProps } from "./AreaPickerCanvas";

// The built files are named by their content, so a page left open across a
// deploy asks for a map chunk the server no longer has. Loading the page again
// fetches the names of the new build. The mark keeps it to one try: a map that
// fails for any other reason (no network, a blocked file) would otherwise
// reload the page for ever. The address picked is lost with the reload, which
// is the price of a once-per-deploy failure.
const RELOADED = "hjem:map-reloaded";

function reloadOnce(): boolean {
  try {
    if (sessionStorage.getItem(RELOADED)) return false;
    sessionStorage.setItem(RELOADED, "1");
  } catch {
    // Without storage there is no telling a first try from a loop.
    return false;
  }
  window.location.reload();
  return true;
}

export function AreaPicker(props: AreaPickerProps) {
  const [Canvas, setCanvas] = useState<ComponentType<AreaPickerProps> | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    import("./AreaPickerCanvas")
      // Wrapped in a function: a bare component is itself callable, and
      // setState would run it as an updater instead of storing it.
      .then((m) => {
        // Loaded, so the next deploy may reload once again.
        try {
          sessionStorage.removeItem(RELOADED);
        } catch {
          // Nothing was stored either.
        }
        if (live) setCanvas(() => m.AreaPickerCanvas);
      })
      .catch((err) => {
        console.warn("[hjem] Area map unavailable:", err);
        if (live && !reloadOnce()) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);

  if (failed) {
    return <p className="text-sm text-destructive">Kortet kunne ikke indlæses. Søg med radius i stedet.</p>;
  }
  if (!Canvas) return <p className="text-sm text-muted-foreground">Indlæser kort...</p>;
  return <Canvas {...props} />;
}
