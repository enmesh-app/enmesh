import { expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BuildPlanSchema, type Build } from "@enmesh/shared";
import { PlanReview } from "./PlanReview.js";

const file = { filename: "Foot.stl", format: "stl", sha256: "original", path: null, id: "09a3d834-fd20-406e-a038-1016c4cba3d2" };
const data = { records: [], files: [file] };

it("reviews a local file before the first write, requires a count and applies only selected edits", async () => {
  const user = userEvent.setup();
  const save = vi.fn();
  render(<PlanReview target={{ name: "", data }} busy={false} cancel={vi.fn()} save={save} />);
  await user.type(screen.getByLabelText("Build name"), "Bench");
  await user.click(screen.getByLabelText("Include Foot"));
  expect(screen.getByText(/Apply selected/)).toBeDisabled();
  await user.type(screen.getByLabelText("Quantity"), "3");
  await user.type(screen.getByLabelText("Name"), " pad");
  await user.click(screen.getByText("Dismiss"));
  expect(screen.getByText(/Apply selected/)).toBeDisabled();
  await user.click(screen.getByText(/Restore dismissed/));
  await user.click(screen.getByLabelText("Include Foot pad"));
  expect(save).not.toHaveBeenCalled();
  await user.click(screen.getByText(/Apply selected/));
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0]![0]).toMatchObject({ revision: 0, plan: { name: "Bench", baseline: 0,
    requirements: [{ quantity: 3, name: "Foot pad", fileId: file.id, digest: "original" }] } });
});

it("keeps the active revision, edits alternatives and preserves selection across pages and searches", async () => {
  const build: Build = { id: file.id, revision: 7, updatedAt: "", plan: BuildPlanSchema.parse({ name: "Bench", baseline: 0 }) };
  const user = userEvent.setup();
  const save = vi.fn();
  const files = Array.from({ length: 60 }, (_, i) => ({ ...file, filename: "Grip_" + i + "mm.stl",
    id: "09a3d834-fd20-406e-a038-" + String(i).padStart(12, "0") }));
  render(<PlanReview target={{ name: "Bench", data: { ...data, files }, build, pending: 2 }} busy={false} cancel={vi.fn()} save={save} />);
  expect(screen.getByText(/excludes 2 pending/)).toBeVisible();
  const choice = within(screen.getAllByRole("article")[0]!);
  await user.click(choice.getByRole("checkbox"));
  const options = choice.getByLabelText(/Alternatives/);
  await user.clear(options);
  await user.type(options, "Slim{Enter}Wide");
  await user.click(screen.getByText("Next"));
  await user.type(screen.getByLabelText("Search suggestions"), "Grip_59");
  await user.click(screen.getByText(/Parts ·/));
  await user.click(screen.getByLabelText("Include Grip 59mm"));
  await user.type(screen.getByLabelText("Quantity"), "2");
  await user.click(screen.getByText(/Apply selected/));
  expect(save.mock.calls[0]![0]).toMatchObject({ id: file.id, revision: 7, plan: {
    requirements: [{ fileId: files[59]!.id, quantity: 2 }], decisions: [{ options: ["Slim", "Wide"], answers: [] }],
  } });
});
