import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { SuiteSwitcher } from "./SuiteSwitcher.js";

it("offers a keyboard link to the configured Studio without passing a project or referrer", async () => {
  const user = userEvent.setup();
  render(<SuiteSwitcher studio="https://STUDIO.example.org:443/" />);
  expect(screen.getByRole("navigation", { name: "Enmesh Suite" })).toBeVisible();
  expect(screen.getByText("Hub")).toHaveAttribute("aria-current", "page");
  const link = screen.getByRole("link", { name: "Open Enmesh Studio in a new tab" });
  expect(link).toHaveAttribute("href", "https://studio.example.org");
  expect(link).toHaveAttribute("target", "_blank");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await user.tab();
  expect(link).toHaveFocus();
});

it.each([undefined, "", location.origin + "/", "javascript:alert(1)", "https://token@studio.example.org",
  "https://studio.example.org/?code=123", "http://studio.example.org"])(
  "keeps the standalone Hub header for %s", (studio) => {
    render(<SuiteSwitcher studio={studio} />);
    expect(screen.getByText("Hub")).toBeVisible();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  },
);
