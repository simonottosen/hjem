// @vitest-environment jsdom

import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { InfoButton } from "./InfoButton";

afterEach(cleanup);

it("keeps its explanation closed until pressed, and closes it on Escape", () => {
  render(
    <p>
      Bedste estimerede interval <InfoButton label="Om intervallet">Omkring halvdelen lå inden for.</InfoButton>
    </p>
  );
  const button = screen.getByRole("button", { name: "Om intervallet" });
  expect(screen.queryByText(/halvdelen/)).toBeNull();
  expect(button.getAttribute("aria-expanded")).toBe("false");

  fireEvent.click(button);
  expect(screen.getByRole("dialog").textContent).toBe("Omkring halvdelen lå inden for.");
  expect(button.getAttribute("aria-expanded")).toBe("true");

  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(screen.queryByText(/halvdelen/)).toBeNull();
});
