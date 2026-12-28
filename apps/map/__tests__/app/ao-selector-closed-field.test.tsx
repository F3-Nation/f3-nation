import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { FormProvider, useForm } from "react-hook-form";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { AOSelector } from "~/app/_components/forms/form-inputs/ao-selector";

const { getAOsInRegion } = vi.hoisted(() => ({ getAOsInRegion: vi.fn() }));

// Keep the real oRPC query options, TanStack Query and the real combobox.
vi.mock("~/orpc/client", () => ({
  client: { map: { location: { getAOsInRegion } } },
}));

function PickedAoForm() {
  const form = useForm<{ newRegionId: number; newAoId: number }>({
    defaultValues: { newRegionId: 42, newAoId: 4522 },
  });
  return (
    <FormProvider {...form}>
      <AOSelector label="To AO:" />
    </FormProvider>
  );
}

// See ao-selector.test.tsx: lets `act` settle the fetch.
beforeAll(() => notifyManager.setScheduler(queueMicrotask));
afterAll(() => notifyManager.setScheduler((cb) => setTimeout(cb, 0)));

it("shows which same-named AO is picked in the closed field", async () => {
  getAOsInRegion.mockResolvedValue({
    aos: [
      { id: 4521, name: "Hornet", workouts: ["Hornet"], address: null },
      {
        id: 4522,
        name: "Hornet",
        workouts: ["Hornet"],
        address: "123 Main St, Wichita",
      },
    ],
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <PickedAoForm />
    </QueryClientProvider>,
  );
  await act(() => Promise.resolve());

  expect(screen.getByRole("combobox", { name: "Select AO" })).toHaveTextContent(
    "Hornet · 123 Main St, Wichita",
  );

  unmount();
  queryClient.clear();
});
