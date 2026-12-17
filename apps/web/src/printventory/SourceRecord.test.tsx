import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { SourceRecord } from "./SourceRecord.js";

it("shows imported rights as distinct unverified claims", () => {
  render(<SourceRecord record={{
    sourceFile: { format: "csv", path: "a.stl", revision: "V3", licenseSpdx: "MIT",
      rightsHolder: "Sample", usageRights: "licensed" },
    license: "Demo terms", tags: [], collections: [], printEvents: [],
  }} />);
  for (const line of ["CSV · Imported history", "V3", "Reported rights (unverified)", "Rights holder · Sample",
    "Usage rights · licensed", "SPDX · MIT", "Reported license · Demo terms (unverified)"]) {
    expect(screen.getByText(line)).toBeInTheDocument();
  }
});

it("distinguishes outcomes from copies and keeps unknown dates and quantities intact", () => {
  const timestamp = "2026-12-10T18:00:00.000Z";
  const { container } = render(<SourceRecord record={{
    print_count: 2, print_status: "printed", last_printed_at: timestamp,
    tags: [], collections: ["Bench builds"], license: "MIT", printEvents: [
      { printed_at: timestamp, quantity: 2, outcome: "printed", notes: "Fits" },
      { printed_at: "2026-12-09", outcome: "failed", notes: "Lifted edge" },
    ],
  }} />);
  expect(screen.getByText("Print attempts · 2")).toBeInTheDocument();
  expect(screen.getByText("Quantity unknown")).toBeInTheDocument();
  expect(screen.getByText("2026-12-09")).toBeInTheDocument();
  expect(screen.getByText("Reported license · MIT (unverified)")).toBeInTheDocument();
  expect(container.textContent).not.toContain(timestamp);
  expect(container.textContent).not.toContain("printed · 2 printed");
});
