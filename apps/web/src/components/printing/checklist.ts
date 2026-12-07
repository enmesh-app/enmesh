import type { QueueItemDto } from "../../lib/api.js";

export const QUEUE_STATUS_LABELS = {
  queued: "Queued", printing: "Printing", done: "Done", failed: "Failed",
} as const;

export function queueItemName(item: QueueItemDto) {
  return item.modelName ?? item.filename ?? "Deleted model";
}
