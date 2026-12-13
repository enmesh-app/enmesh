import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BuildPlanSchema } from "@enmesh/shared";
import { FeatureComparison } from "./FeatureComparison.js";
import type { Editor } from "./fields.js";

it("keeps both measurements until Hub accepts the draft", async () => {
  const user = userEvent.setup();
  const save = vi.fn<Editor["save"]>();
  render(<FeatureComparison editor={{ plan: BuildPlanSchema.parse({ name: "Test", baseline: 0 }),
    data: { records: [], files: [] }, disabled: false, save }} />);
  await user.click(screen.getByText("Compare two features"));
  await user.type(screen.getByLabelText("First feature"), "Shaft");
  await user.type(screen.getByLabelText("Second feature"), "Bore");
  await user.type(screen.getByLabelText("First feature (mm) · manual"), "10");
  await user.type(screen.getByLabelText("Second feature (mm) · manual"), "11");
  await user.click(screen.getByText("Save comparison"));
  expect(screen.getByLabelText("First feature (mm) · manual")).toHaveValue(10);
  expect(screen.getByLabelText("Second feature (mm) · manual")).toHaveValue(11);
  save.mockImplementationOnce((_, saved) => saved?.());
  await user.click(screen.getByText("Save comparison"));
  expect(screen.getByText("Compare two features")).toBeVisible();
});
