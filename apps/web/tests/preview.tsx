import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ThreeViewer } from "../src/components/ThreeViewer";
import { LayerPreview } from "../src/components/LayerPreview";
import type { FileEntryDto } from "../src/lib/api";
import "../src/index.css";

const sample = new URL(location.href).searchParams.get("file") ?? "gear.stl";
const file = { id: "test", sha256: "test", extractedMetaJson: { gcode: { sha256: "test" } } } as FileEntryDto;
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient()}>
    {sample === "layers" ? (
      <LayerPreview file={file} />
    ) : (
      <ThreeViewer
        url={`/fixtures/${encodeURIComponent(sample)}`}
        format={sample.split(".").pop()!}
        thumbnailUrl="/fixtures/thumbnail.png"
        measurementUnit="mm"
        className="h-[440px]"
      />
    )}
  </QueryClientProvider>,
);
