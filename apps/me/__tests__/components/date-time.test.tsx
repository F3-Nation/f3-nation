import { act, cleanup } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { DateTime } from "@/components/account-merge/date-time";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

it("replaces the server's UTC time with the reader's own", async () => {
  vi.stubEnv("TZ", "America/Los_Angeles");
  const page = <DateTime value="2027-01-15T00:51:00Z" />;
  const container = document.createElement("div");
  container.innerHTML = renderToString(page);
  expect(container.textContent).toMatch(/Jan 15, 2027, 12:51.AM UTC/);

  const mismatch = vi.fn();
  await act(() =>
    hydrateRoot(container, page, { onRecoverableError: mismatch }),
  );

  expect(container.textContent).toMatch(/Jan 14, 2027, 4:51.PM$/);
  expect(mismatch).not.toHaveBeenCalled();
});
