import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createQueryClient } from "~/orpc/query-client";
import { useProfileEditorOrgs } from "./use-profile-editor-orgs";

vi.mock("~/orpc/client", () => ({
  client: {
    org: { accessible: () => Promise.reject(new Error("Lookup failed")) },
  },
}));

const queryClient = createQueryClient();
const defaults = queryClient.getDefaultOptions();
queryClient.setDefaultOptions({
  ...defaults,
  queries: { ...defaults.queries, retry: false },
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

describe("useProfileEditorOrgs with a failing lookup", () => {
  afterEach(() => {
    cleanup();
    queryClient.clear();
  });

  it("reports the failure instead of replacing the page", async () => {
    const { result } = renderHook(() => useProfileEditorOrgs(), { wrapper });

    await vi.waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.isLoaded).toBe(false);
  });
});
