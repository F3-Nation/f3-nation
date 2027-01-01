// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SignInForm } from "~/app/sign-in/sign-in-form";

const { sendVerificationOtp, emailOtp } = vi.hoisted(() => ({
  sendVerificationOtp: vi.fn(),
  emailOtp: vi.fn(),
}));
vi.mock("~/lib/auth-client", () => ({
  authClient: {
    emailOtp: { sendVerificationOtp },
    signIn: { emailOtp },
  },
}));

const assign = vi.fn();

beforeEach(() => {
  sendVerificationOtp.mockReset().mockResolvedValue({ error: null });
  emailOtp.mockReset();
  assign.mockReset();
  vi.stubGlobal("location", { ...window.location, assign });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function typeEmail(value: string) {
  fireEvent.change(screen.getByLabelText("Email address"), {
    target: { value },
  });
  fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
}

async function reachCodeStep(email = " pax@example.com ") {
  render(<SignInForm />);
  typeEmail(email);
  await screen.findByLabelText("Code");
}

function submitCode(value: string) {
  fireEvent.change(screen.getByLabelText("Code"), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

describe("sign-in form", () => {
  it("refuses an invalid email without sending", () => {
    render(<SignInForm />);
    typeEmail("not-an-email");
    expect(screen.getByRole("alert").textContent).toBe(
      "Enter a valid email address.",
    );
    expect(sendVerificationOtp).not.toHaveBeenCalled();
  });

  it("sends a sign-in code to the trimmed address", async () => {
    await reachCodeStep();
    expect(sendVerificationOtp).toHaveBeenCalledWith({
      email: "pax@example.com",
      type: "sign-in",
    });
    expect(screen.getByText("pax@example.com")).toBeTruthy();
  });

  it.each([
    [{ error: { message: "Too many codes sent" } }, "Too many codes sent"],
    [{ error: {} }, "We couldn't send a code. Try again."],
  ])("shows the send error %o", async (result, message) => {
    sendVerificationOtp.mockResolvedValueOnce(result);
    render(<SignInForm />);
    typeEmail("pax@example.com");
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(screen.queryByLabelText("Code")).toBeNull();
  });

  it("shows a generic error when sending throws", async () => {
    sendVerificationOtp.mockRejectedValueOnce(new Error("network"));
    render(<SignInForm />);
    typeEmail("pax@example.com");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Something went wrong. Try again.",
    );
  });

  it("refuses a code that isn't 6 digits", async () => {
    await reachCodeStep();
    submitCode("12345");
    expect(screen.getByRole("alert").textContent).toBe(
      "Enter the 6-digit code from the email.",
    );
    expect(emailOtp).not.toHaveBeenCalled();
  });

  it("goes home after signing in outside an authorization request", async () => {
    emailOtp.mockResolvedValue({ data: { token: "t" }, error: null });
    await reachCodeStep();
    submitCode(" 123456 ");
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
    expect(emailOtp).toHaveBeenCalledWith({
      email: "pax@example.com",
      otp: "123456",
    });
  });

  it("lets the client follow the provider's redirect", async () => {
    emailOtp.mockResolvedValue({
      data: { redirect: true, url: "https://app.example/cb" },
      error: null,
    });
    await reachCodeStep();
    submitCode("123456");
    await vi.waitFor(() => expect(emailOtp).toHaveBeenCalled());
    await vi.waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: /Signing in/ })
          .disabled,
      ).toBe(true),
    );
    expect(assign).not.toHaveBeenCalled();
  });

  it.each([
    [{ data: null, error: { message: "Invalid OTP" } }, "Invalid OTP"],
    [{ data: null, error: {} }, "That code didn't work."],
  ])(
    "shows the sign-in error %o and allows a retry",
    async (result, message) => {
      emailOtp.mockResolvedValueOnce(result);
      await reachCodeStep();
      submitCode("123456");
      expect((await screen.findByRole("alert")).textContent).toBe(message);
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Sign in" })
          .disabled,
      ).toBe(false);
    },
  );

  it("shows a generic error when sign-in throws", async () => {
    emailOtp.mockRejectedValueOnce(new Error("network"));
    await reachCodeStep();
    submitCode("123456");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Something went wrong. Try again.",
    );
  });

  it("goes back to the email step", async () => {
    await reachCodeStep();
    fireEvent.click(
      screen.getByRole("button", { name: "Use a different email" }),
    );
    expect(screen.getByLabelText("Email address")).toBeTruthy();
  });
});
