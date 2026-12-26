import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ModalSwitcher } from "~/app/_components/modal/modal-switcher";
import { closeModal, ModalType, openModal } from "~/utils/store/modal";

vi.mock("~/app/auth/components/auth-components", () => ({
  AuthContent: (props: { callbackUrl?: string }) => (
    <p>Return to {props.callbackUrl}</p>
  ),
}));

afterEach(() => {
  act(() => closeModal(undefined, "all"));
});

it("shows the sign-in message and content, and closes on dismiss", () => {
  openModal(ModalType.SIGN_IN, {
    message: "Sign in to edit",
    callbackUrl: "/after",
  });
  render(<ModalSwitcher />);

  expect(screen.getByText("Sign in to edit")).toBeTruthy();
  expect(screen.getByText("Return to /after")).toBeTruthy();

  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
});
