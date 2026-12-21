import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { FilamentDto } from "../../lib/api.js";
import { balance, place, StockStation } from "./StockStation.js";

const stock: FilamentDto = { id: crypto.randomUUID(), stockVersion: crypto.randomUUID(), colorName: "Lake",
  kind: "bulk", material: "PETG", brand: "Sample", colorHex: "#123456", remainingGrams: 500, lowStockGrams: 75,
  tareGrams: 190, storage: "Drawer 9" };
const hold = { queueId: crypto.randomUUID(), sourceId: crypto.randomUUID(), plateIndex: 1, grams: 425 };

it("distinguishes a known shortage from an unmeasured reservation", () => {
  expect(place(stock)).toBe("Drawer 9");
  expect(balance({ ...stock, reservations: [hold] })).toEqual({ reserved: 425, free: 75, low: true });
  expect(balance({ ...stock, reservations: [{ ...hold, grams: null }] })).toEqual({ reserved: null, free: null, low: false });
  expect(balance({ ...stock, remainingGrams: 0, reservations: [hold] })).toEqual({ reserved: 425, free: -425, low: true });
});

it("weighs a bulk supply and keeps it out of the printer selector", () => {
  const weigh = vi.fn();
  render(<StockStation spool={stock} spools={[stock]} printers={[]} weigh={weigh} close={vi.fn()} move={vi.fn()} pending={false} />);
  expect(screen.queryByText("Move to")).toBeNull();
  const total = screen.getByLabelText("Total on scale (g)");
  fireEvent.change(total, { target: { value: "189" } });
  expect(screen.getByText("Save weight")).toBeDisabled();
  fireEvent.change(total, { target: { value: "240" } });
  expect(screen.getByText("50 g of material")).toBeVisible();
  fireEvent.click(screen.getByText("Save weight"));
  expect(weigh).toHaveBeenCalledWith({ grossGrams: 240, tareGrams: 190, expectedVersion: stock.stockVersion });
});

it("never offers to weigh a synced spool", () => {
  const remote = { ...stock, kind: "spool" as const, spoolmanId: 5 };
  render(<StockStation spool={remote} spools={[remote]} printers={[]} weigh={vi.fn()} close={vi.fn()} move={vi.fn()} pending={false} />);
  expect(screen.queryByText("Save weight")).toBeNull();
  expect(screen.getByText(/Sync the inventory source/)).toBeVisible();
});
