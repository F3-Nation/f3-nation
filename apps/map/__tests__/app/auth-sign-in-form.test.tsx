import { act, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

const signInMock = vi.hoisted(() => vi.fn());

vi.mock("next-auth/react", () => ({ signIn: signInMock }));

const renderSignInForm = async (rememberedEmail?: string) => {
  if (rememberedEmail !== undefined) {
    localStorage.setItem(
      "auth-store",
      JSON.stringify({ state: { email: rememberedEmail }, version: 1 }),
    );
  }
  // The form's store reads local storage once, when its module is first loaded.
  const { AuthContent } = await import("~/app/auth/components/auth-components");
  render(<AuthContent />);
  // Form validation resolves asynchronously.
  await act(() => Promise.resolve());

  return {
    input: screen.getByLabelText("Email"),
    linkButton: screen.getByRole("button", {
      name: "Sign in with email link",
    }),
    codeButton: screen.getByRole("button", { name: "Sign in with code" }),
  };
};

const ERROR_MESSAGE = "Invalid email address";

describe("sign-in form email validation", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    signInMock.mockReset();
    signInMock.mockReturnValue(new Promise(() => undefined));
  });

  it("shows no error on load without a remembered email, with both buttons disabled", async () => {
    const { linkButton, codeButton } = await renderSignInForm();

    expect(screen.queryByText(ERROR_MESSAGE)).not.toBeInTheDocument();
    expect(linkButton).toBeDisabled();
    expect(codeButton).toBeDisabled();
  });

  it("enables both buttons on load for a remembered email", async () => {
    const { input, linkButton, codeButton } =
      await renderSignInForm("pax@example.com");

    expect(input).toHaveValue("pax@example.com");
    expect(screen.queryByText(ERROR_MESSAGE)).not.toBeInTheDocument();
    expect(linkButton).toBeEnabled();
    expect(codeButton).toBeEnabled();
  });

  it("enables both buttons for a remembered email on a server-rendered page", async () => {
    // The server has no local storage, so it renders the form with no email.
    const server = await import("~/app/auth/components/auth-components");
    const container = document.createElement("div");
    container.innerHTML = renderToString(createElement(server.AuthContent));
    document.body.appendChild(container);
    onTestFinished(() => container.remove());

    vi.resetModules();
    localStorage.setItem(
      "auth-store",
      JSON.stringify({ state: { email: "pax@example.com" }, version: 1 }),
    );
    const client = await import("~/app/auth/components/auth-components");
    const root = await act(async () =>
      hydrateRoot(container, createElement(client.AuthContent)),
    );
    onTestFinished(() => act(() => root.unmount()));

    expect(screen.getByLabelText("Email")).toHaveValue("pax@example.com");
    expect(screen.queryByText(ERROR_MESSAGE)).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Sign in with email link" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Sign in with code" }),
    ).toBeEnabled();
  });

  it("keeps an invalid remembered email quiet, with both buttons disabled", async () => {
    const { input, linkButton, codeButton } =
      await renderSignInForm("not-an-email");

    expect(input).toHaveValue("not-an-email");
    expect(screen.queryByText(ERROR_MESSAGE)).not.toBeInTheDocument();
    expect(linkButton).toBeDisabled();
    expect(codeButton).toBeDisabled();
  });

  it("shows the error while the typed email is invalid and clears it once valid", async () => {
    const { input, linkButton, codeButton } = await renderSignInForm();

    await act(async () => {
      fireEvent.change(input, { target: { value: "pax@" } });
    });

    expect(screen.getByText(ERROR_MESSAGE)).toBeInTheDocument();
    expect(linkButton).toBeDisabled();
    expect(codeButton).toBeDisabled();

    await act(async () => {
      fireEvent.change(input, { target: { value: "pax@example.com" } });
    });

    expect(screen.queryByText(ERROR_MESSAGE)).not.toBeInTheDocument();
    expect(linkButton).toBeEnabled();
    expect(codeButton).toBeEnabled();
  });

  it("shows the error and sends nothing when Enter is pressed on an empty field", async () => {
    const { input } = await renderSignInForm();

    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });

    expect(screen.getByText(ERROR_MESSAGE)).toBeInTheDocument();
    expect(signInMock).not.toHaveBeenCalled();
  });

  it("requests a sign-in code when Enter is pressed on a valid email", async () => {
    const { input } = await renderSignInForm("pax@example.com");

    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });

    expect(signInMock).toHaveBeenCalledExactlyOnceWith("otp", {
      email: "pax@example.com",
      redirect: false,
    });
  });
});
