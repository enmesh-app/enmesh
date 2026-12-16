import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BuildPlanSchema, StudioReviewSchema } from "@enmesh/shared";
import { StudioReviews } from "./StudioReviews.js";
import type { Editor } from "./fields.js";

const review = StudioReviewSchema.parse({
  format: "enmesh.studio.review.v1", project: "a".repeat(32), revision: "b".repeat(32),
  job: "c".repeat(32), sha256: "1".repeat(64), gcode: "2".repeat(64),
  variant: "Standard", name: "Case", profile: "Example", decision: "reviewed", findings: 1,
});
const plan = BuildPlanSchema.parse({
  name: "Bench", baseline: 0, notes: "Top shelf",
  requirements: [{ id: crypto.randomUUID(), name: "Case", kind: "part", have: 1, status: "done" }],
  studioReviews: [{ part: "Lower case", review }],
});
const upload = (data: unknown) => {
  const body = JSON.stringify(data);
  const file = new File([body], "review.json", { type: "application/json" });
  Object.defineProperty(file, "text", { value: async () => body });
  return file;
};

it("keeps the previous review and all progress until the user accepts a changed revision", async () => {
  const user = userEvent.setup();
  const save = vi.fn<Editor["save"]>();
  render(<StudioReviews editor={{ plan, save, data: { records: [], files: [] }, disabled: false }} />);
  await user.click(screen.getByText("Studio reviews · 1"));
  const input = screen.getByLabelText("Import review for Bench");
  await user.upload(input, upload({ ...review, gcode: "bad" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Studio review JSON");
  await user.upload(input, upload(review));
  expect(await screen.findByText("Already linked")).toBeDisabled();
  const changed = { ...review, revision: "f".repeat(32), variant: "Wide", decision: "revise" };
  await user.upload(input, upload(changed));
  expect(await screen.findByLabelText("Part in this build")).toHaveValue("Lower case");
  expect(save).not.toHaveBeenCalled();
  await user.click(await screen.findByText("Accept changed review"));
  expect(save).toHaveBeenCalledWith({ ...plan, studioReviews: [...plan.studioReviews!, { part: "Lower case", review: changed }] });
  expect(BuildPlanSchema.safeParse(save.mock.calls[0]![0]).success).toBe(true);
});

it("keeps a newer direct review when an old review file is imported again", async () => {
  const user = userEvent.setup();
  const save = vi.fn<Editor["save"]>();
  const updated = { ...plan, requirements: [{ ...plan.requirements[0]!, name: "Lower case" }], studioReviews: [
    ...plan.studioReviews!,
    { part: "Lower case", partId: plan.requirements[0]!.id, review: { ...review, job: "d".repeat(32), revision: "f".repeat(32) } },
  ] };
  render(<StudioReviews editor={{ plan: updated, save, data: { records: [], files: [] }, disabled: false }} />);
  await user.click(screen.getByText("Studio reviews · 2"));
  await user.upload(screen.getByLabelText("Import review for Bench"), upload(review));
  expect(await screen.findByRole("alert")).toHaveTextContent("Keep the newer review");
  expect(screen.getByText("Accept changed review")).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
});

it("disables file selection for read-only builds", () => {
  render(<StudioReviews editor={{ plan, save: vi.fn(), data: { records: [], files: [] }, disabled: true }} />);
  expect(screen.getByLabelText("Import review for Bench")).toBeDisabled();
});
