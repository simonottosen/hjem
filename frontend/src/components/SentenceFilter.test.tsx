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
  render(<SentenceFilter resultId="abc" excludedCount={0} onExclude={onExclude} onInclude={vi.fn()} onClear={vi.fn()} />);

  expect(screen.getByText("Beta")).toBeTruthy();
  fireEvent.change(box(), { target: { value: "Fjern alle lejligheder i stuen" } });
  fireEvent.click(screen.getByRole("button", { name: "Anvend" }));

  expect((await screen.findByRole("status")).textContent).toBe(
    "Forstået som: fjern lejligheder, stuen. 2 boliger fjernet.",
  );
  expect(interpret).toHaveBeenCalledWith("abc", "Fjern alle lejligheder i stuen", expect.any(AbortSignal));
  expect(onExclude).toHaveBeenCalledWith([2, 4]);
});

it("puts back what a 'medtag … igen' sentence names", async () => {
  interpret.mockResolvedValue({ exclude: [], include: [3, 7], understood: "medtag igen: boliger, Saxogade" });
  const onExclude = vi.fn();
  const onInclude = vi.fn();
  render(<SentenceFilter resultId="abc" excludedCount={2} onExclude={onExclude} onInclude={onInclude} onClear={vi.fn()} />);

  fireEvent.change(box(), { target: { value: "Medtag Saxogade igen" } });
  fireEvent.submit(box());

  expect((await screen.findByRole("status")).textContent).toBe(
    "Forstået som: medtag igen: boliger, Saxogade. 2 boliger medtaget igen.",
  );
  expect(onInclude).toHaveBeenCalledWith([3, 7]);
  expect(onExclude).not.toHaveBeenCalled();
});

it("shows the server's message and removes nothing when it fails", async () => {
  interpret.mockRejectedValue(new Error("Tekstfilteret er optaget lige nu — prøv igen om lidt"));
  const onExclude = vi.fn();
  render(<SentenceFilter resultId="abc" excludedCount={0} onExclude={onExclude} onInclude={vi.fn()} onClear={vi.fn()} />);

  fireEvent.change(box(), { target: { value: "Fjern stuen" } });
  fireEvent.submit(box());

  expect((await screen.findByRole("status")).textContent).toContain("optaget");
  expect(onExclude).not.toHaveBeenCalled();
});

it("offers to include everything again once something is excluded", () => {
  const onClear = vi.fn();
  const { rerender } = render(
    <SentenceFilter resultId="abc" excludedCount={0} onExclude={vi.fn()} onInclude={vi.fn()} onClear={onClear} />,
  );
  expect(screen.queryByRole("button", { name: "Medtag alle igen" })).toBeNull();

  rerender(<SentenceFilter resultId="abc" excludedCount={3} onExclude={vi.fn()} onInclude={vi.fn()} onClear={onClear} />);
  fireEvent.click(screen.getByRole("button", { name: "Medtag alle igen" }));
  expect(onClear).toHaveBeenCalled();
});

it("does not send a sentence too short to mean anything", () => {
  render(<SentenceFilter resultId="abc" excludedCount={0} onExclude={vi.fn()} onInclude={vi.fn()} onClear={vi.fn()} />);
  fireEvent.change(box(), { target: { value: "hi" } });
  fireEvent.submit(box());
  expect(interpret).not.toHaveBeenCalled();
});

it("sends on Enter and breaks the line on Shift+Enter", async () => {
  interpret.mockResolvedValue({ exclude: [], understood: "fjern boliger, stuen" });
  render(<SentenceFilter resultId="abc" excludedCount={0} onExclude={vi.fn()} onInclude={vi.fn()} onClear={vi.fn()} />);

  fireEvent.change(box(), { target: { value: "Fjern stuen" } });
  fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
  expect(interpret).not.toHaveBeenCalled();

  fireEvent.keyDown(box(), { key: "Enter" });
  expect(await screen.findByRole("status")).toBeTruthy();
  expect(interpret).toHaveBeenCalledWith("abc", "Fjern stuen", expect.any(AbortSignal));
});

it("drops an answer that arrives after the result has gone", async () => {
  let answer!: (reply: { exclude: number[]; understood: string }) => void;
  interpret.mockImplementation(
    (_id, _text, signal) =>
      new Promise((resolve, reject) => {
        answer = resolve;
        signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      }),
  );
  const onExclude = vi.fn();
  const { unmount } = render(
    <SentenceFilter resultId="abc" excludedCount={0} onExclude={onExclude} onInclude={vi.fn()} onClear={vi.fn()} />,
  );
  fireEvent.change(box(), { target: { value: "Fjern stuen" } });
  fireEvent.submit(box());
  expect(interpret.mock.calls[0][2]?.aborted).toBe(false);

  // A new search unmounts the box before the answer comes back.
  unmount();
  expect(interpret.mock.calls[0][2]?.aborted).toBe(true);
  answer({ exclude: [1, 2], understood: "fjern boliger, stuen" });
  await new Promise((r) => setTimeout(r, 0));
  expect(onExclude).not.toHaveBeenCalled();
});
