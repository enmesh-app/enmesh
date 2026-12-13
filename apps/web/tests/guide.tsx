import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ProjectGuide } from "../src/components/ProjectGuide";
import "../src/index.css";

const root = createRoot(document.getElementById("root")!);
root.render(
  <QueryClientProvider client={new QueryClient()}>
    <ProjectGuide canWrite id="022ff880-ebec-481c-b0ab-a66255f27862" name="Modular workbench" orgId="workshop" onClose={() => root.unmount()} />
  </QueryClientProvider>,
);
