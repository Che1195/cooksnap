import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GroupPicker } from "./group-picker";
import { TagPicker } from "./tag-picker";
import { CreateGroupDialog } from "./create-group-dialog";

afterEach(() => {
  cleanup();
});

describe("Accessible input labels (CS-23)", () => {
  it("provides accessible names for GroupPicker and TagPicker inputs", () => {
    render(
      <>
        <GroupPicker
          recipeId="rec-1"
          groups={[]}
          groupMembers={{}}
          onToggle={vi.fn()}
          onCreateGroup={vi.fn()}
        />
        <TagPicker selected={[]} onChange={vi.fn()} />
      </>,
    );

    expect(screen.getByRole("textbox", { name: "New group name" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Custom tag" })).toBeTruthy();
  });

  it("provides an accessible name for the CreateGroupDialog input", () => {
    render(<CreateGroupDialog open onOpenChange={vi.fn()} onCreate={vi.fn()} />);
    expect(screen.getByRole("textbox", { name: "Group name" })).toBeTruthy();
  });
});
