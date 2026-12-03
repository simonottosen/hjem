// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ShareButton } from "./ShareButton";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("opens the share sheet with the page's link where there is one", async () => {
  window.history.replaceState(null, "", "/?lookup=abc&q=Glimvej%2012&x=3");
  const share = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { share });

  render(<ShareButton title="Glimvej 12, 2650 Hvidovre" />);
  fireEvent.click(screen.getByRole("button", { name: "Del" }));

  await waitFor(() => expect(share).toHaveBeenCalled());
  expect(share.mock.calls[0][0]).toEqual({
    title: "Hjem: Glimvej 12, 2650 Hvidovre",
    url: `${window.location.origin}/?lookup=abc&q=Glimvej%2012&x=3`,
  });
});

it("copies the link and says so where there is no share sheet", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });

  render(<ShareButton title="Glimvej 12" />);
  fireEvent.click(screen.getByRole("button", { name: "Del" }));

  await screen.findByRole("button", { name: "Link kopieret" });
  expect(writeText).toHaveBeenCalledWith(window.location.href);
});

it("takes a closed share sheet quietly", async () => {
  const share = vi.fn().mockRejectedValue(Object.assign(new Error("closed"), { name: "AbortError" }));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("navigator", { share });

  render(<ShareButton title="Glimvej 12" />);
  fireEvent.click(screen.getByRole("button", { name: "Del" }));

  await waitFor(() => expect(share).toHaveBeenCalled());
  expect(warn).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Del" })).toBeTruthy();
});
