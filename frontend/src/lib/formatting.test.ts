import { expect, it } from "vitest";
import { formatMio } from "./formatting";

it("rounds a price to three figures, as it is said aloud", () => {
  expect(formatMio(12_233_631)).toBe("12,2 mio. kr");
  expect(formatMio(6_971_360)).toBe("6,97 mio. kr");
  expect(formatMio(4_000_000)).toBe("4,00 mio. kr");
  expect(formatMio(123_456_789)).toBe("123 mio. kr");
  expect(formatMio(849_600)).toBe("850.000 kr");
});
