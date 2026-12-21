import { z } from "zod";
import type { PrinterStatus } from "@enmesh/shared";
import { readLan } from "./lan.js";
import type { PrinterAdapter } from "./printers.js";

const finite = z.number().finite().nonnegative();
const job = z.object({
  state: z.string().max(100),
  job: z.object({ file: z.object({ name: z.string().max(1024).nullish() }).nullish() }).nullish(),
  progress: z.object({ completion: finite.max(100).nullish(), printTimeLeft: finite.nullish() }).nullish(),
});

export const octoprint: PrinterAdapter = {
  async status({ orgId, origin, apiKey }) {
    const reply = await readLan(orgId, origin, "/api/job", apiKey ? { "X-Api-Key": apiKey } : {},
      false, AbortSignal.timeout(6000));
    if (!reply.ok) return { state: reply.state };
    const parsed = job.safeParse(reply.body);
    if (!parsed.success) return { state: "unavailable" };
    const data = parsed.data;
    const raw = data.state.toLowerCase();
    const state: PrinterStatus["state"] = raw === "printing" ? "printing" : raw === "paused" ? "paused"
      : raw === "operational" ? "idle" : raw === "offline" || raw === "closed" ? "offline"
        : raw.startsWith("error") ? "error" : raw === "cancelling" ? "busy"
          : raw === "finishing" ? "busy" : "attention";
    const name = data.job?.file?.name;
    return { state,
      ...(name && (!apiKey || !name.includes(apiKey)) ? { filename: name.split(/[\\/]/).pop()!.slice(0, 160) } : {}),
      ...(data.progress?.completion != null ? { progress: data.progress.completion / 100 } : {}),
      ...(data.progress?.printTimeLeft != null ? { remainingSeconds: data.progress.printTimeLeft } : {}),
    };
  },
};
