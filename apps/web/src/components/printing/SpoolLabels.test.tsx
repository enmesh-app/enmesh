import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { FilamentDto } from "../../lib/api.js";
import { findSpool, SpoolLabel, SpoolScanner } from "./SpoolLabels.js";

const spool: FilamentDto = { id: "c145e8aa-3bc5-4da7-a818-4eef43cf2466", brand: "Maker", material: "PLA", colorName: "Blue",
  colorHex: "#123456", remainingGrams: 425 };

it("matches only complete local spool IDs from labels or typed input", () => {
  expect(findSpool([spool], `enmesh:spool:${spool.id}`)?.id).toBe(spool.id);
  expect(findSpool([spool], spool.id)?.id).toBe(spool.id);
  expect(findSpool([spool], spool.id.slice(0, 8))).toBeNull();
  expect(findSpool([spool], "enmesh:spool:foreign")).toBeNull();
  const decimal = BigInt(`0x${spool.id.replaceAll("-", "")}`).toString(10);
  expect(findSpool([spool], `S${decimal}`)?.id).toBe(spool.id);
});

it("finds a spool from a keyboard wedge or pasted label", async () => {
  const onMatch = vi.fn();
  render(<SpoolScanner spools={[spool]} onMatch={onMatch} />);
  fireEvent.click(screen.getByRole("button", { name: "Scan a spool" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Spool code" }), { target: { value: "foreign" } });
  fireEvent.click(screen.getByRole("button", { name: "Find spool" }));
  expect(screen.getByRole("status").textContent).toMatch(/No matching spool/);
  fireEvent.change(screen.getByRole("textbox", { name: "Spool code" }), { target: { value: `enmesh:spool:${spool.id}` } });
  fireEvent.click(screen.getByRole("button", { name: "Find spool" }));
  await waitFor(() => expect(onMatch).toHaveBeenCalledWith(spool.id));
});

it("renders a local QR and Code 128 label for a spool", async () => {
  render(<SpoolLabel spool={spool} canWrite={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Label" }));
  expect(screen.getByText(`enmesh:spool:${spool.id}`)).toBeInTheDocument();
  await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(2));
  expect(screen.queryByRole("button", { name: "Write NFC tag" })).toBeNull();
});

it("aborts NFC scanning when the dialog closes and ignores late reads", async () => {
  let read: ((event: { message: { records: { data: DataView; recordType: string }[] } }) => void) | null = null;
  let signal: AbortSignal | undefined;
  class Reader {
    set onreading(value: typeof read) { read = value; }
    async scan(options: { signal: AbortSignal }) { signal = options.signal; }
  }
  vi.stubGlobal("NDEFReader", Reader);
  const onMatch = vi.fn();
  render(<SpoolScanner spools={[spool]} onMatch={onMatch} />);
  fireEvent.click(screen.getByRole("button", { name: "Scan a spool" }));
  fireEvent.click(screen.getByRole("button", { name: "Read NFC tag" }));
  await waitFor(() => expect(signal).toBeDefined());
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(signal?.aborted).toBe(true));
  const bytes = new TextEncoder().encode(`enmesh:spool:${spool.id}`);
  const deliver = read as ((event: { message: { records: { data: DataView; recordType: string }[] } }) => void) | null;
  deliver?.({ message: { records: [{ data: new DataView(bytes.buffer), recordType: "text" }] } });
  expect(onMatch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

it("stops a camera stream that arrives after closing the dialog", async () => {
  let grant: ((stream: MediaStream) => void) | undefined;
  const getUserMedia = vi.fn(() => new Promise<MediaStream>(resolve => { grant = resolve; }));
  vi.stubGlobal("BarcodeDetector", class { async detect() { return []; } });
  vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia } });
  const stop = vi.fn();
  render(<SpoolScanner spools={[spool]} onMatch={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Scan a spool" }));
  fireEvent.click(screen.getByRole("button", { name: "Scan with camera" }));
  await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
  fireEvent.keyDown(document, { key: "Escape" });
  grant?.({ getTracks: () => [{ stop }] } as unknown as MediaStream);
  await waitFor(() => expect(stop).toHaveBeenCalledOnce());
  vi.unstubAllGlobals();
});
