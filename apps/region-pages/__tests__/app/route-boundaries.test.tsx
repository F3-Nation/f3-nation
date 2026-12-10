import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import RouteError from "@/app/error";
import GlobalError from "@/app/global-error";

const { captureException } = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock("@acme/observability/browser", () => ({ captureException }));

describe("region-pages error boundaries", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("error.tsx retries", () => {
    const retry = vi.fn();
    render(<RouteError error={new Error("boom")} retry={retry} />);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("error.tsx reports client errors but not server errors", () => {
    const clientError = new Error("x");
    render(<RouteError error={clientError} retry={vi.fn()} />);
    expect(captureException).toHaveBeenCalledWith(clientError, {
      boundary: "route",
    });
    cleanup();
    captureException.mockClear();
    render(
      <RouteError
        error={Object.assign(new Error("y"), { digest: "d1" })}
        retry={vi.fn()}
      />,
    );
    expect(captureException).not.toHaveBeenCalled();
  });

  it("error.tsx never shows the message", () => {
    render(
      <RouteError
        error={new Error("SECRET_INTERNAL_DETAIL")}
        retry={vi.fn()}
      />,
    );
    expect(document.body.textContent).not.toContain("SECRET_INTERNAL_DETAIL");
  });

  it("global-error.tsx renders its own document", () => {
    const html = renderToStaticMarkup(
      <GlobalError error={new Error("x")} retry={vi.fn()} />,
    );
    expect(html).toMatch(/^<html lang="en"/);
    expect(html).toContain("Something went wrong");
    expect(html).toContain('href="/"');
  });

  it("global-error.tsx reports every error, server ones with their digest", () => {
    const serverError = Object.assign(new Error("y"), { digest: "d1" });
    render(<GlobalError error={serverError} retry={vi.fn()} />);
    expect(captureException).toHaveBeenCalledWith(serverError, {
      digest: "d1",
      boundary: "global",
    });
    cleanup();
    captureException.mockClear();
    const clientError = new Error("x");
    render(<GlobalError error={clientError} retry={vi.fn()} />);
    expect(captureException).toHaveBeenCalledWith(clientError, {
      digest: undefined,
      boundary: "global",
    });
  });

  it("global-error.tsx retries", () => {
    const retry = vi.fn();
    render(<GlobalError error={new Error("x")} retry={retry} />);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it.each([
    new Error("SECRET_INTERNAL_DETAIL"),
    Object.assign(new Error("SECRET_INTERNAL_DETAIL"), { digest: "d1" }),
  ])("global-error.tsx never shows the message (%o)", (error) => {
    const html = renderToStaticMarkup(
      <GlobalError error={error} retry={vi.fn()} />,
    );
    expect(html).not.toContain("SECRET_INTERNAL_DETAIL");
  });
});
