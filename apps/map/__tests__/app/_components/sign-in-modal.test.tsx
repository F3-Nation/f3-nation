import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import SignInModal from "@acme/ui/sign-in-modal";

it("shows the message above the app's sign-in content", () => {
  render(
    <SignInModal closeModal={vi.fn()} message="Sign in to edit">
      <p>Email form</p>
    </SignInModal>,
  );

  const message = screen.getByText("Sign in to edit");
  const content = screen.getByText("Email form");
  expect(
    message.compareDocumentPosition(content) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("calls closeModal when the dialog is dismissed", () => {
  const closeModal = vi.fn();
  render(
    <SignInModal closeModal={closeModal}>
      <p>Email form</p>
    </SignInModal>,
  );

  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(closeModal).toHaveBeenCalledTimes(1);
});
