// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SentenceFilter } from "./SentenceFilter";
import { interpretFilter } from "@/lib/api";

vi.mock("@/lib/api", () => ({ interpretFilter: vi.fn() }));
const interpret = vi.mocked(interpretFilter);

beforeEach(() => {
  interpret.mockReset();
});
afterEach(cleanup);

const box = () => screen.getByRole("textbox", { name: "Filtrer salgene med en sætning" });

it("removes what the sentence names and says how it was read", async () => {
  interpret.mockResolvedValue({ exclude: [2, 4], understood: "fjern lejligheder, stuen" });
  const onExclude = vi.fn();
  render(<SentenceFilter resultId="abc" excludedCount={0} onExclude={onExclude} onClear={vi.fn()} />);

  expect(screen.getByText("Beta")).toBeTruthy();
  fireEvent.change(box(), { target: { value: "Fjern alle lejligheder i stuen" } });
  fireEvent.click(screen.getByRole("button", { name: "Anvend" }));

  expect((await screen.findByRole("status")).textContent).toBe(
    "Forstået som: fjern lejligheder, stuen. 2 boliger fjernet.",
  );
  expect(interpret).toHaveBeenCalledWith("abc", "Fjern alle lejligheder i stuen");
  expect(onExclude).toHaveBeenCalledWith([2, 4]);
});

it("shows the server's message and removes nothing when it fails", async () => {
  interpret.mockRejectedValue(new Error("Tekstfilteret er optaget lige nu — prøv igen om lidt"));
  const onExclude = vi.fn();
  render(<SentenceFilter resultId="abc" excludedCount={0} onExclude={onExclude} onClear={vi.fn()} />);

  fireEvent.change(box(), { target: { value: "Fjern stuen" } });
  fireEvent.submit(box());

  expect((await screen.findByRole("status")).textContent).toContain("optaget");
  expect(onExclude).not.toHaveBeenCalled();
});

it("offers to include everything again once something is excluded", () => {
  const onClear = vi.fn();
  const { rerender } = render(
    <SentenceFilter resultId="abc" excludedCount={0} onExclude={vi.fn()} onClear={onClear} />,
  );
  expect(screen.queryByRole("button", { name: "Medtag alle igen" })).toBeNull();

  rerender(<SentenceFilter resultId="abc" excludedCount={3} onExclude={vi.fn()} onClear={onClear} />);
  fireEvent.click(screen.getByRole("button", { name: "Medtag alle igen" }));
  expect(onClear).toHaveBeenCalled();
});

it("does not send a sentence too short to mean anything", () => {
  render(<SentenceFilter resultId="abc" excludedCount={0} onExclude={vi.fn()} onClear={vi.fn()} />);
  fireEvent.change(box(), { target: { value: "hi" } });
  fireEvent.submit(box());
  expect(interpret).not.toHaveBeenCalled();
});

it("sends on Enter and breaks the line on Shift+Enter", async () => {
  interpret.mockResolvedValue({ exclude: [], understood: "fjern boliger, stuen" });
  render(<SentenceFilter resultId="abc" excludedCount={0} onExclude={vi.fn()} onClear={vi.fn()} />);

  fireEvent.change(box(), { target: { value: "Fjern stuen" } });
  fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
  expect(interpret).not.toHaveBeenCalled();

  fireEvent.keyDown(box(), { key: "Enter" });
  expect(await screen.findByRole("status")).toBeTruthy();
  expect(interpret).toHaveBeenCalledWith("abc", "Fjern stuen");
});
