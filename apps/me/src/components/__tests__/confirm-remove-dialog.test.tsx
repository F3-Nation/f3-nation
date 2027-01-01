import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, it, expect, vi } from "vitest";
import { ConfirmRemoveDialog } from "../confirm-remove-dialog";

describe("ConfirmRemoveDialog", () => {
  it("renders with title and description when open", () => {
    render(
      <ConfirmRemoveDialog
        open={true}
        title="Test Title"
        description="Test Description"
        actionText="Confirm"
        onOpenChange={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByText("Test Title")).toBeInTheDocument();
    expect(screen.getByText("Test Description")).toBeInTheDocument();
  });

  it("calls onConfirm when action button is clicked", async () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmRemoveDialog
        open={true}
        title="Test"
        description="Test"
        actionText="Confirm"
        onOpenChange={vi.fn()}
        onConfirm={onConfirm}
      />,
    );

    const confirmButton = screen.getByRole("button", { name: "Confirm" });
    await userEvent.click(confirmButton);

    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("gives the focus back to the button that opened it", async () => {
    function Page() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Remove</button>
          <ConfirmRemoveDialog
            open={open}
            title="Test"
            description="Test"
            actionText="Confirm"
            onOpenChange={setOpen}
            onConfirm={vi.fn()}
          />
        </>
      );
    }
    render(<Page />);
    const opener = screen.getByRole("button", { name: "Remove" });
    opener.focus();

    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(opener).toHaveFocus());
  });
});
