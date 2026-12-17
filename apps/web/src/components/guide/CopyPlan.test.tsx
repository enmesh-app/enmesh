import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BuildPlanSchema } from "@enmesh/shared";
import { CopyPlan } from "./CopyPlan.js";

it("previews file warnings and lets the maker choose answers and reasons before writing", async () => {
  const user = userEvent.setup();
  const cancel = vi.fn(), save = vi.fn();
  const choice = crypto.randomUUID(), part = crypto.randomUUID();
  const file = { id: crypto.randomUUID(), sha256: "new", filename: "Foot.stl", path: null, format: "stl" };
  const source = { id: crypto.randomUUID(), revision: 4, updatedAt: "", plan: BuildPlanSchema.parse({
    name: "Workshop", baseline: 1, notes: "Private note",
    decisions: [{ id: choice, name: "Size", kind: "one", options: ["Small", "Large"], answers: ["Large"], reason: "Extra room" }],
    requirements: [
      { id: part, kind: "part", name: "Foot", fileId: file.id, digest: "old", reason: "Print flat" },
      { id: crypto.randomUUID(), kind: "part", name: "Lid", fileId: crypto.randomUUID(), digest: "missing" },
    ],
  }) };
  render(<CopyPlan source={source} files={[file]} busy={false} cancel={cancel} save={save} />);
  expect(screen.getByText(/Foot · File changed/)).toBeVisible();
  expect(screen.getByText(/Lid · File missing/)).toBeVisible();
  expect(screen.queryByText("Private note")).toBeNull();
  const create = screen.getByRole("button", { name: "Create copy" });
  expect(create).toBeDisabled();
  expect(screen.getByLabelText("Keep answer for Size")).toBeChecked();
  expect(screen.getByLabelText("Keep reason for Foot")).not.toBeChecked();
  await user.click(screen.getByText("Clear answers"));
  expect(screen.getByLabelText("Keep answer for Size")).not.toBeChecked();
  await user.click(screen.getByText("Keep all answers"));
  await user.click(screen.getByText("Keep all reasons"));
  await user.click(screen.getByLabelText("Keep reason for Size"));
  await user.type(screen.getByLabelText("New build name"), " Spare ");
  expect(save).not.toHaveBeenCalled();
  await user.click(create);
  expect(save.mock.calls[0]![0]).toEqual({ id: expect.any(String), sourceId: source.id, sourceRevision: 4,
    name: "Spare", keepAnswers: [choice], keepReasons: [part] });
  await user.click(create);
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
  await user.click(screen.getByText("Back"));
  expect(cancel).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledTimes(2);
});
