import { expect, it } from "vitest";
import { visibleDay } from "./patreon-review.js";

it("filters visible Patreon dates across month and year boundaries", () => {
  const opened = new Date(2026, 0, 1, 1, 0);
  expect(visibleDay("Yesterday", opened)).toBe("2025-12-31");
  expect(visibleDay("3 hours ago", opened)).toBe("2025-12-31");
  expect(visibleDay("December 11", opened)).toBe("2025-12-11");
  expect(visibleDay("29 November", opened)).toBe("2025-11-29");
  expect(visibleDay("Jan 1, 2024", opened)).toBe("2024-01-01");
  expect(visibleDay("February 30", opened)).toBeUndefined();
  expect(visibleDay("Last week", opened)).toBeUndefined();
});
