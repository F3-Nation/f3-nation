import { VirtualizedCombobox } from "@acme/ui/virtualized-combobox";
import { Controller, useFormContext } from "react-hook-form";

import { orpc, useQuery } from "~/orpc/react";
import { SelectorLoadError } from "./selector-load-error";

interface AOSelectorProps {
  label?: string;
  fieldName?: "originalAoId" | "newAoId";
  regionFieldName?: "originalRegionId" | "newRegionId";
}

interface AOSelectorFormValues {
  originalRegionId?: number | null;
  newRegionId?: number | null;
  originalAoId?: number | null;
  newAoId?: number | null;
  originalEventId?: number | null;
}

interface AOOptionSource {
  id: number;
  name: string;
  address?: string | null;
}

const repeatedLabels = (labels: readonly string[]) => {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const label of labels) {
    if (seen.has(label)) repeated.add(label);
    seen.add(label);
  }
  return repeated;
};

/**
 * AO names repeat inside a region (two "Hornet" AOs), and the closed field
 * shows only the option's label. A name used once stays plain. A repeated name
 * (ignoring case) gets the AO's address, and if two labels still read the same
 * it gets the AO ID, so no two options look alike. Returns one label per AO, in
 * the order given. Options are never merged because their names match.
 */
export function aoOptionLabels(aos: readonly AOOptionSource[]): string[] {
  const key = (label: string) => label.trim().toLowerCase();

  const sameName = repeatedLabels(aos.map((ao) => key(ao.name)));
  const withAddress = aos.map((ao) => {
    const address = ao.address?.trim();
    return sameName.has(key(ao.name)) && address
      ? `${ao.name} · ${address}`
      : ao.name;
  });

  const sameAfterAddress = repeatedLabels(withAddress.map(key));
  const taken = new Set(withAddress.map(key));
  return aos.map((ao, index) => {
    let label = withAddress[index] ?? ao.name;
    if (!sameAfterAddress.has(key(label))) return label;
    label = `${label} #${ao.id}`;
    // A label with an ID can equal another AO's own name (an AO literally
    // called "Hornet #4521"), so spell the ID out until the label is free.
    while (taken.has(key(label))) label = `${label} (ID ${ao.id})`;
    taken.add(key(label));
    return label;
  });
}

/**
 * AO selector component - handles AO selection based on selected region
 * Single Responsibility: Display and manage AO selection
 * Depends on region being selected first
 * Side Effects: Clears dependent Event field when AO changes
 */
// _T lets callers assert their form type includes these fields (`<X<FormType> />`).
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
export function AOSelector<_T extends AOSelectorFormValues>({
  label = "From AO (optional):",
  fieldName = "newAoId",
  regionFieldName = "newRegionId",
}: AOSelectorProps) {
  const form = useFormContext<AOSelectorFormValues>();
  const regionId = form.watch(regionFieldName);

  const {
    data: results,
    isError,
    refetch,
  } = useQuery({
    ...orpc.map.location.getAOsInRegion.queryOptions({
      input: { regionId: regionId ?? -1 },
      enabled: regionId != null,
    }),
    throwOnError: false,
  });

  const aoLabels = aoOptionLabels(results?.aos ?? []);
  const aoOptions =
    results?.aos
      .map((ao, index) => ({
        label: aoLabels[index] ?? ao.name,
        value: ao.id.toString(),
        labelComponent: (
          <div className="flex flex-col">
            <div>{aoLabels[index] ?? ao.name}</div>
            {ao.workouts.length > 0 && (
              <div className="text-[10px] text-muted-foreground">
                {ao.workouts.join(", ")}
              </div>
            )}
          </div>
        ),
      }))
      .sort((a, b) => a.label.localeCompare(b.label)) ?? [];

  // The event field to clear when the AO changes. Selecting a destination AO
  // ("newAoId") has no dependent event field: no request type picks an event
  // under a destination AO
  const eventField = fieldName === "originalAoId" ? "originalEventId" : null;

  return (
    <div className="max-w-full flex-1 space-y-2">
      <div className="text-sm font-medium text-muted-foreground">{label}</div>
      <Controller
        control={form.control}
        name={fieldName}
        render={({ field, fieldState }) => (
          <>
            <VirtualizedCombobox
              key={regionId?.toString()}
              options={aoOptions}
              value={field.value?.toString()}
              onSelect={(item) => {
                const ao = results?.aos.find((ao) => ao.id.toString() === item);
                const newValue = ao?.id ?? null;

                // Set the AO
                field.onChange(newValue);

                // Clear dependent event field when AO changes
                if (field.value !== newValue && eventField) {
                  form.setValue(eventField, null);
                }
              }}
              searchPlaceholder="Select AO"
              // The address or ID that tells same-named AOs apart comes last,
              // so wrap a long label instead of cutting it off.
              className="h-auto min-h-9 whitespace-normal [&>div]:min-w-0 [&>div]:leading-5 [&>div]:break-words"
            />
            {isError ? (
              <SelectorLoadError onRetry={() => void refetch()} />
            ) : (
              <p className="text-xs text-destructive">
                {fieldState.error?.message?.toString()}
              </p>
            )}
          </>
        )}
      />
    </div>
  );
}
