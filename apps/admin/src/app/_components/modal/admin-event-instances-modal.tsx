"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { z } from "zod";

import { EVENT_CATEGORY_LABEL_MAP, Z_INDEX } from "@acme/shared/app/constants";
import type { DayOfWeek, SeriesException } from "@acme/shared/app/enums";
import { SelectableSeriesException } from "@acme/shared/app/enums";
import {
  convertHHmmToHH_mm,
  getReadableDayOfWeek,
} from "@acme/shared/app/functions";
import { isTruthy, safeParseInt } from "@acme/shared/common/functions";
import { cn } from "@acme/ui";
import { Button } from "@acme/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@acme/ui/dialog";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  useForm,
} from "@acme/ui/form";
import { Input } from "@acme/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@acme/ui/select";
import { Spinner } from "@acme/ui/spinner";
import { Textarea } from "@acme/ui/textarea";
import { toast } from "@acme/ui/toast";

import gte from "lodash/gte";
import {
  invalidateQueries,
  orpc,
  ORPCError,
  useMutation,
  useQuery,
} from "~/orpc/react";
import { client } from "~/orpc/client";
import { useFetchAllPages } from "~/utils/hooks/use-fetch-all-pages";
import type { DataType } from "~/utils/store/modal";
import { toStoredTime } from "~/utils/date";
import {
  closeModal,
  DeleteType,
  ModalType,
  openModal,
} from "~/utils/store/modal";
import { ControlledTimeInput } from "../time-input";
import { VirtualizedCombobox } from "@acme/ui/virtualized-combobox";

const NONE = "__none__";

/**
 * Only the selectable exceptions are offered, plus whatever the row already
 * carries — a legacy `miscellaneous` value must stay visible in the trigger and
 * survive an unrelated edit instead of silently reading as "None".
 */
export function seriesExceptionOptions(
  current: SeriesException | null | undefined,
): readonly SeriesException[] {
  const selectable: readonly SeriesException[] = SelectableSeriesException;
  if (current == null || selectable.includes(current)) {
    return selectable;
  }
  return [...selectable, current];
}

interface SeriesOptionSource {
  id: number;
  name: string;
  dayOfWeek?: DayOfWeek | null;
  startTime?: string | null;
  parent?: string | null;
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
 * Series names repeat across days and AOs (two "Depot" series in one region),
 * so every option shows its weekday and start time. When two options still read
 * the same, the AO name is added, then the series ID, so no two options look
 * alike. The option value stays the series ID: options are never merged because
 * their names match.
 */
export function seriesOptions(
  series: readonly SeriesOptionSource[],
): { value: string; label: string }[] {
  const scheduled = series.map((item) => {
    const schedule = [
      getReadableDayOfWeek(item.dayOfWeek ?? null),
      // HHmm, HH:mm and HH:mm:ss all start with the four digits that matter.
      convertHHmmToHH_mm((item.startTime ?? "").replace(/:/g, "").slice(0, 4)),
    ].filter(isTruthy);
    return schedule.length ? `${item.name} (${schedule.join(" ")})` : item.name;
  });

  const sameAfterSchedule = repeatedLabels(scheduled);
  const withAo = series.map((item, index) => {
    const label = scheduled[index] ?? item.name;
    return sameAfterSchedule.has(label) && item.parent
      ? `${label} - ${item.parent}`
      : label;
  });

  const sameAfterAo = repeatedLabels(withAo);
  const withId = series.map((item, index) => {
    const label = withAo[index] ?? item.name;
    return sameAfterAo.has(label) ? `${label} #${item.id}` : label;
  });

  // A label with an ID can equal another series' own name (a series literally
  // called "Depot #1"), so check once more and spell the ID out.
  const sameAfterId = repeatedLabels(withId);
  return series.map((item, index) => {
    const label = withId[index] ?? item.name;
    return {
      value: item.id.toString(),
      label: sameAfterId.has(label) ? `${label} (ID ${item.id})` : label,
    };
  });
}

interface LocationOptionSource {
  id: number;
  locationName: string;
  addressStreet?: string | null;
  addressStreet2?: string | null;
  addressCity?: string | null;
  addressState?: string | null;
  addressZip?: string | null;
  addressCountry?: string | null;
}

function locationOptions(locations: readonly LocationOptionSource[]) {
  const labels = locations.map((location) => {
    const address = [
      location.addressStreet,
      location.addressStreet2,
      location.addressCity,
      location.addressState,
      location.addressZip,
      location.addressCountry,
    ]
      .map((part) => part?.trim())
      .filter(isTruthy)
      .join(", ");
    const name = location.locationName.trim();
    const details = address.length > 0 ? address : `ID ${location.id}`;
    return name ? `${name} · ${details}` : `Location · ${details}`;
  });
  const duplicates = repeatedLabels(labels.map((label) => label.toLowerCase()));
  const reserved = new Set(labels.map((label) => label.toLowerCase()));
  return locations.map((location, index) => {
    let label = labels[index]!;
    if (duplicates.has(label.toLowerCase())) {
      do {
        label = `${label} · ID ${location.id}`;
      } while (reserved.has(label.toLowerCase()));
      reserved.add(label.toLowerCase());
    }
    return {
      value: location.id.toString(),
      label,
    };
  });
}

function seriesExceptionLabel(value: string): string {
  switch (value) {
    case "closed":
      return "Closed";
    case "different-time":
      return "Different time";
    case "miscellaneous":
      return "Miscellaneous";
    default:
      return value;
  }
}

export const EventInstanceFormSchema = z
  .object({
    regionId: z.number().optional(),
    orgId: z.number().refine((n) => n > 0, { error: "Select an organization" }),
    locationId: z.number().nullable().optional(),
    startDate: z.iso.date({
      error: (issue) =>
        issue.input === ""
          ? "Start date is required"
          : "Start date must be a real date with a 4-digit year",
    }),
    endDate: z.iso
      .date({ error: "End date must be a real date with a 4-digit year" })
      .or(z.literal(""))
      .nullable()
      .optional(),
    name: z.string().optional(),
    description: z.string().nullish(),
    startTime: z.string().nullable().optional(),
    endTime: z.string().nullable().optional(),
    eventTypeIds: z.number().array(),
    seriesId: z.number().nullable().optional(),
    seriesException: z
      .enum(["closed", "different-time", "miscellaneous"])
      .nullable()
      .optional(),
    isPrivate: z.boolean(),
    highlight: z.boolean(),
    isActive: z.boolean(),
    keepCanceled: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.startTime &&
      data.endTime &&
      data.startTime.length === 5 &&
      data.endTime.length === 5
    ) {
      if (data.startTime > data.endTime) {
        ctx.addIssue({
          code: "custom",
          message: "End time must be after start time",
          path: ["endTime"],
        });
      }
    }
    if (data.startDate && data.endDate && data.endDate < data.startDate) {
      ctx.addIssue({
        code: "custom",
        message: "End date must be on or after start date",
        path: ["endDate"],
      });
    }
  });

type EventInstanceFormValues = z.infer<typeof EventInstanceFormSchema>;

export default function AdminEventInstancesModal({
  data,
}: {
  data: DataType[ModalType.ADMIN_EVENT_INSTANCES];
}) {
  const router = useRouter();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [conflict, setConflict] = useState<{
    id: number;
    date: string;
    seriesId: number;
    orgId: number;
  } | null>(null);

  // These dropdowns need every matching region/AO/location, not one page of
  // them -- org.all and location.all are capped server-side (see
  // pagination.ts), so page through them instead of relying on an unbounded
  // "omit both params" request.
  const { data: fetchedRegions } = useFetchAllPages({
    path: ["org", "all"],
    queryKey: ["org.all.everyRegion"],
    fetchPage: async ({ pageIndex, pageSize }) => {
      const { orgs, total } = await client.org.all({
        orgTypes: ["region"],
        pageIndex,
        pageSize,
      });
      return { items: orgs, total };
    },
  });
  const regions = useMemo(
    () => (fetchedRegions ? { orgs: fetchedRegions } : undefined),
    [fetchedRegions],
  );
  const { data: fetchedAos } = useFetchAllPages({
    path: ["org", "all"],
    queryKey: ["org.all.everyAo"],
    fetchPage: async ({ pageIndex, pageSize }) => {
      const { orgs, total } = await client.org.all({
        orgTypes: ["ao"],
        pageIndex,
        pageSize,
      });
      return { items: orgs, total };
    },
  });
  const aos = useMemo(
    () => (fetchedAos ? { orgs: fetchedAos } : undefined),
    [fetchedAos],
  );
  const { data: fetchedLocations } = useFetchAllPages({
    path: ["location", "all"],
    queryKey: ["location.all.everyActive"],
    fetchPage: async ({ pageIndex, pageSize }) => {
      const { locations: items, totalCount } = await client.location.all({
        statuses: ["active"],
        pageIndex,
        pageSize,
      });
      return { items, total: totalCount };
    },
  });
  const locations = useMemo(
    () => (fetchedLocations ? { locations: fetchedLocations } : undefined),
    [fetchedLocations],
  );

  const editingId = data.id != null && gte(data.id, 0) ? data.id : null;
  const isEditMode = editingId != null;

  const { data: instanceResponse, isLoading: isLoadingInstance } = useQuery(
    orpc.eventInstance.byId.queryOptions({
      input: { id: editingId ?? -1 },
      enabled: isEditMode,
    }),
  );

  const instance = instanceResponse ?? undefined;
  const isLoading = isEditMode && isLoadingInstance;
  const instanceLoadFailed = isEditMode && !isLoadingInstance && !instance;
  const showDeactivateButton = !!instance && instance.isActive !== false;

  const form = useForm({
    schema: EventInstanceFormSchema,
  });

  const formRegionId = form.watch("regionId");

  // eventType.all and event.all are capped server-side at MAX_PAGE_SIZE
  // (see pagination.ts) -- pageSize: 200/500 now exceeds that cap and would
  // fail validation, so page through both instead.
  const { data: fetchedEventTypes } = useFetchAllPages({
    path: ["eventType", "all"],
    // "byName" discriminates this from admin-workouts-modal.tsx's
    // eventType.all.everyMatching fetch, which uses the API's default order
    // instead of this explicit name sort -- same key otherwise, and they'd
    // share (and silently reorder) each other's cached result.
    queryKey: ["eventType.all.everyMatching", "byName", formRegionId],
    fetchPage: async ({ pageIndex, pageSize }) => {
      const { eventTypes: items, totalCount } = await client.eventType.all({
        orgIds: formRegionId ? [formRegionId] : undefined,
        sorting: [{ id: "name", desc: false }],
        pageIndex,
        pageSize,
      });
      return { items, total: totalCount };
    },
  });

  const { data: fetchedEvents } = useFetchAllPages({
    path: ["event", "all"],
    // See the eventType.all fetch above -- discriminate by sort order so a
    // future default-order event.all.everyMatching fetch can't collide with
    // this explicitly name-sorted one.
    queryKey: ["event.all.everyMatching", "byName", formRegionId],
    fetchPage: async ({ pageIndex, pageSize }) => {
      const { events: items, totalCount } = await client.event.all({
        regionIds: formRegionId ? [formRegionId] : undefined,
        sorting: [{ id: "name", desc: false }],
        pageIndex,
        pageSize,
      });
      return { items, total: totalCount };
    },
  });

  const sortedEventTypes = fetchedEventTypes ?? [];
  const events = fetchedEvents ?? [];

  useEffect(() => {
    form.reset({
      regionId: instance?.org?.parentId ?? undefined,
      orgId: instance?.orgId ?? 0,
      locationId: instance?.locationId ?? null,
      startDate: instance?.startDate ?? "",
      endDate: instance?.endDate ?? null,
      name: instance?.name ?? "",
      description: instance?.description ?? "",
      startTime:
        instance?.startTime?.length === 4
          ? convertHHmmToHH_mm(instance.startTime)
          : null,
      endTime:
        instance?.endTime?.length === 4
          ? convertHHmmToHH_mm(instance.endTime)
          : null,
      eventTypeIds: instance?.eventTypes.map((et) => et.eventTypeId) ?? [],
      seriesId: instance?.seriesId ?? null,
      seriesException: instance?.seriesException ?? null,
      isPrivate: instance?.isPrivate ?? false,
      highlight: instance?.highlight ?? false,
      isActive: instance?.isActive ?? true,
      keepCanceled: false,
    });
  }, [form, instance]);

  const crupdateEventInstance = useMutation(
    orpc.eventInstance.crupdate.mutationOptions({
      onSuccess: async () => {
        await invalidateQueries("eventInstance");
        await invalidateQueries("map");
        closeModal();
        toast.success(
          isEditMode
            ? "Successfully updated event instance"
            : "Successfully created event instance",
        );
        router.refresh();
      },
      onError: (err, input) => {
        if (err instanceof ORPCError && err.code === "UNAUTHORIZED") {
          // Surface the server's message verbatim: it distinguishes "you can't
          // edit this instance" from "you can't move it to that organization",
          // which are different problems with different fixes for the user.
          toast.error(err.message);
          return;
        }
        if (
          err instanceof ORPCError &&
          (err.code === "NOT_FOUND" || err.code === "BAD_REQUEST")
        ) {
          toast.error(err.message);
          return;
        }
        if (err instanceof ORPCError && err.code === "CONFLICT") {
          const match = z
            .object({ inactiveWorkoutId: z.number().int().positive() })
            .safeParse(err.data);
          if (
            match.success &&
            typeof input.orgId === "number" &&
            typeof input.seriesId === "number"
          ) {
            setConflict({
              id: match.data.inactiveWorkoutId,
              date: input.startDate,
              seriesId: input.seriesId,
              orgId: input.orgId,
            });
            return;
          }
          toast.error(err.message);
          return;
        }
        toast.error("Failed to save event instance");
      },
    }),
  );

  const onSubmit = async (formData: EventInstanceFormValues) => {
    setConflict(null);
    setIsSubmitting(true);
    try {
      // Blank maps to null so clearing a time actually removes it; the form is
      // always seeded from the instance, so there is no untouched case to
      // preserve for these two fields. See `toStoredTime`.
      const startTime = toStoredTime(formData.startTime);
      const endTime = toStoredTime(formData.endTime);

      const trimmedName = formData.name?.trim();
      const descTrim = formData.description?.trim();
      const endDateTrim = formData.endDate?.trim();
      await crupdateEventInstance.mutateAsync({
        ...(editingId != null ? { id: editingId } : {}),
        orgId: formData.orgId,
        startDate: formData.startDate,
        endDate: endDateTrim == null || endDateTrim === "" ? null : endDateTrim,
        locationId: formData.locationId ?? null,
        name: trimmedName ?? undefined,
        description: descTrim == null || descTrim === "" ? null : descTrim,
        startTime,
        endTime,
        eventTypeIds: formData.eventTypeIds,
        seriesId: formData.seriesId ?? null,
        seriesException: formData.seriesException ?? null,
        isPrivate: formData.isPrivate,
        highlight: formData.highlight,
        ...(formData.keepCanceled && !formData.isActive
          ? { keepCanceled: true }
          : {}),
        ...(instance?.isActive === formData.isActive && !formData.keepCanceled
          ? {}
          : { isActive: formData.isActive }),
      });
    } catch {
      // handled in onError
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={true} onOpenChange={() => closeModal()}>
      <DialogContent
        style={{ zIndex: Z_INDEX.HOW_TO_JOIN_MODAL }}
        className={cn(
          "max-h-[90vh] max-w-[95%] overflow-y-auto rounded-lg sm:max-w-[90%] lg:max-w-[600px]",
        )}
      >
        <DialogHeader>
          <DialogTitle className="text-center">
            {isEditMode ? "Edit" : "Add"} Event Instance
          </DialogTitle>
        </DialogHeader>

        {isLoading ? (
          <div className="flex items-center justify-center py-12">
            <Spinner className="size-8" />
          </div>
        ) : instanceLoadFailed ? (
          <div className="flex flex-col gap-4 px-2 py-6">
            <p className="text-center text-sm text-destructive">
              Could not load this event instance. It may have been deleted, or
              the request failed. Close this dialog and try again.
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={() => closeModal()}
              className="w-full"
            >
              Cancel
            </Button>
          </div>
        ) : (
          <Form {...form}>
            <form
              onSubmit={form.handleSubmit(onSubmit)}
              className="flex flex-col gap-4 px-2"
            >
              <FormField
                control={form.control}
                name="regionId"
                render={({ field }) => (
                  <FormItem key={`region-${String(field.value ?? "new")}`}>
                    <FormLabel>Region</FormLabel>
                    <FormControl>
                      <VirtualizedCombobox
                        value={field.value?.toString()}
                        options={
                          regions?.orgs.map((region) => ({
                            value: region.id.toString(),
                            label: region.name,
                          })) ?? []
                        }
                        searchPlaceholder="Select a region"
                        onSelect={(value) => {
                          const orgId = safeParseInt(value);
                          if (orgId == null) {
                            toast.error("Invalid region");
                            return;
                          }
                          field.onChange(orgId);
                          form.setValue("orgId", 0);
                          form.setValue("locationId", null);
                          form.setValue("eventTypeIds", []);
                          form.setValue("seriesId", null);
                        }}
                        isMulti={false}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="orgId"
                render={({ field }) => {
                  const filteredAOs = aos?.orgs
                    .filter((ao) => ao.parentId === form.watch("regionId"))
                    .slice()
                    .sort((a, b) => a.name.localeCompare(b.name));
                  return (
                    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- react-hook-form values are undefined until reset() fills them
                    <FormItem key={`ao-${String(field.value ?? "new")}`}>
                      <FormLabel>AO</FormLabel>
                      <FormControl>
                        <VirtualizedCombobox
                          value={
                            field.value > 0 ? field.value.toString() : undefined
                          }
                          options={
                            filteredAOs?.map((ao) => ({
                              value: ao.id.toString(),
                              label: ao.name,
                            })) ?? []
                          }
                          searchPlaceholder="Select an AO"
                          onSelect={(value) => {
                            const aoId = safeParseInt(value);
                            field.onChange(aoId ?? 0);

                            const selectedAO = aos?.orgs.find(
                              (ao) => ao.id === aoId,
                            );
                            if (selectedAO?.parentId != null) {
                              form.setValue("regionId", selectedAO.parentId);
                            }

                            const regionId = form.getValues("regionId");
                            const regionLocations = locations?.locations.filter(
                              (l) => l.regionId === regionId,
                            );
                            const locationId = form.getValues("locationId");
                            if (
                              locationId != null &&
                              !regionLocations?.find((l) => l.id === locationId)
                            ) {
                              form.setValue(
                                "locationId",
                                regionLocations?.[0]?.id ?? null,
                              );
                            }
                          }}
                          isMulti={false}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  );
                }}
              />
              <FormField
                control={form.control}
                name="startDate"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Start date</FormLabel>
                    <FormControl>
                      <Input
                        placeholder="Start Date"
                        type="date"
                        {...field}
                        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- react-hook-form values are undefined until reset() fills them
                        value={field.value ?? ""}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="endDate"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>End date (optional)</FormLabel>
                    <FormControl>
                      <Input
                        placeholder="End Date"
                        type="date"
                        {...field}
                        value={field.value ?? ""}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <ControlledTimeInput
                  control={form.control}
                  name="startTime"
                  label="Start time (optional)"
                />
                <ControlledTimeInput
                  control={form.control}
                  name="endTime"
                  label="End time (optional)"
                />
              </div>
              <FormField
                control={form.control}
                name="locationId"
                render={({ field }) => {
                  const filteredLocations = locations?.locations
                    .filter((location) => location.regionId === formRegionId)
                    .slice()
                    .sort((a, b) =>
                      a.locationName.localeCompare(b.locationName),
                    );
                  return (
                    <FormItem key={`location-${String(field.value ?? "none")}`}>
                      <FormLabel>Location (optional)</FormLabel>
                      <FormControl>
                        <VirtualizedCombobox
                          value={
                            field.value != null
                              ? field.value.toString()
                              : undefined
                          }
                          options={locationOptions(filteredLocations ?? [])}
                          className="h-auto min-h-9 whitespace-normal [&>div]:min-w-0 [&>div]:leading-5 [&>div]:break-words"
                          searchPlaceholder="Select a location"
                          onSelect={(value) => {
                            if (
                              value === "" ||
                              (Array.isArray(value) && value.length === 0)
                            ) {
                              field.onChange(null);
                              return;
                            }
                            const id = safeParseInt(value);
                            field.onChange(id ?? null);
                            const selectedLocation = locations?.locations.find(
                              (location) => location.id === id,
                            );
                            if (selectedLocation?.regionId != null) {
                              form.setValue(
                                "regionId",
                                selectedLocation.regionId,
                              );
                            }
                          }}
                          isMulti={false}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  );
                }}
              />
              <FormField
                control={form.control}
                name="eventTypeIds"
                render={({ field }) => (
                  <FormItem key="eventTypeIds">
                    <FormLabel>Event types (optional)</FormLabel>
                    <VirtualizedCombobox
                      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- react-hook-form values are undefined until reset() fills them
                      value={field.value?.map(String)}
                      options={sortedEventTypes.map((et) => ({
                        value: et.id.toString(),
                        label: `${et.name} (${EVENT_CATEGORY_LABEL_MAP[et.eventCategory] ?? et.eventCategory})`,
                      }))}
                      searchPlaceholder={
                        formRegionId
                          ? "Select event types"
                          : "Select a region first"
                      }
                      disabled={!formRegionId}
                      onSelect={(value) => {
                        if (!Array.isArray(value)) {
                          toast.error("Invalid event type");
                          return;
                        }
                        field.onChange(
                          value.map(safeParseInt).filter(isTruthy),
                        );
                      }}
                      isMulti={true}
                    />
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="seriesId"
                render={({ field }) => (
                  <FormItem key={`series-${String(field.value ?? "none")}`}>
                    <FormLabel>Series (optional)</FormLabel>
                    <FormControl>
                      <VirtualizedCombobox
                        value={
                          field.value != null
                            ? field.value.toString()
                            : undefined
                        }
                        options={seriesOptions(events)}
                        searchPlaceholder="Select a series"
                        onSelect={(value) => {
                          if (
                            value === "" ||
                            (Array.isArray(value) && value.length === 0)
                          ) {
                            field.onChange(null);
                            return;
                          }
                          const seriesId = safeParseInt(value) ?? null;
                          field.onChange(seriesId);
                          const selectedSeries = events.find(
                            (event) => event.id === seriesId,
                          );
                          if (selectedSeries) {
                            form.setValue(
                              "highlight",
                              selectedSeries.highlight,
                            );
                          }
                        }}
                        isMulti={false}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="seriesException"
                render={({ field }) => (
                  <FormItem
                    key={`seriesException-${String(field.value ?? "none")}`}
                  >
                    <FormLabel>Series exception (optional)</FormLabel>
                    <Select
                      value={field.value != null ? String(field.value) : NONE}
                      onValueChange={(value) => {
                        field.onChange(
                          value === NONE ? null : (value as SeriesException),
                        );
                      }}
                    >
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="None" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value={NONE}>None</SelectItem>
                        {seriesExceptionOptions(field.value).map((ex) => (
                          <SelectItem key={ex} value={ex}>
                            {seriesExceptionLabel(ex)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="isPrivate"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Visibility</FormLabel>
                    <Select
                      value={field.value === true ? "true" : "false"}
                      onValueChange={(value) =>
                        value && field.onChange(value === "true")
                      }
                    >
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Select visibility" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="false">Public</SelectItem>
                        <SelectItem value="true">Private</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="isActive"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Status</FormLabel>
                    <Select
                      value={field.value === true ? "true" : "false"}
                      onValueChange={(value) =>
                        value && field.onChange(value === "true")
                      }
                    >
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Select a status" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="true">Active</SelectItem>
                        <SelectItem value="false">Inactive</SelectItem>
                      </SelectContent>
                    </Select>
                    {instance?.isActive === false &&
                      instance.seriesId != null &&
                      !field.value && (
                        <label className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            {...form.register("keepCanceled")}
                          />
                          Keep canceled if the series is extended
                        </label>
                      )}
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="highlight"
                render={({ field }) => {
                  const seriesId = form.watch("seriesId");
                  const isStandalone = seriesId == null;
                  return (
                    <FormItem>
                      <FormLabel>Highlight</FormLabel>
                      <Select
                        value={field.value ? "true" : "false"}
                        disabled={!isStandalone}
                        onValueChange={(value) =>
                          value && field.onChange(value === "true")
                        }
                      >
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder="Select highlight" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="false">No</SelectItem>
                          <SelectItem value="true">Yes</SelectItem>
                        </SelectContent>
                      </Select>
                      {isStandalone ? null : (
                        <FormDescription>
                          Managed by the series. Edit the series to update all
                          dates, or clear the series to edit only this one.
                        </FormDescription>
                      )}
                      <FormMessage />
                    </FormItem>
                  );
                }}
              />
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Name (optional)</FormLabel>
                    <FormControl>
                      <Input
                        placeholder="Defaults from AO and event type if empty"
                        {...field}
                        value={field.value ?? ""}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="description"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Description (optional)</FormLabel>
                    <FormControl>
                      <Textarea {...field} value={field.value ?? ""} rows={3} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              {conflict?.id &&
                conflict.date === form.watch("startDate") &&
                conflict.seriesId === form.watch("seriesId") &&
                conflict.orgId === form.watch("orgId") && (
                  <div
                    role="alert"
                    className="space-y-2 rounded-md border p-3 text-sm"
                  >
                    <p className="font-medium">
                      An inactive workout already exists for{" "}
                      {new Date(
                        conflict.date + "T00:00:00Z",
                      ).toLocaleDateString("en-US", {
                        dateStyle: "long",
                        timeZone: "UTC",
                      })}
                      .
                    </p>
                    <p>
                      To use that workout, open it, change Status to Active and
                      save. Opening it discards your unsaved changes here.
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={isSubmitting}
                      onClick={() => {
                        setConflict(null);
                        void invalidateQueries({
                          queryKey: orpc.eventInstance.byId.queryOptions({
                            input: { id: conflict.id },
                          }).queryKey,
                          exact: true,
                        });
                        openModal(ModalType.ADMIN_EVENT_INSTANCES, {
                          id: conflict.id,
                        });
                      }}
                    >
                      Edit existing workout
                    </Button>
                  </div>
                )}
              <div className="flex flex-col gap-2 sm:flex-row sm:gap-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => closeModal()}
                  className="w-full"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  className="w-full"
                  disabled={isSubmitting}
                >
                  {isSubmitting ? (
                    <span className="inline-flex items-center gap-2">
                      Saving… <Spinner className="size-4" />
                    </span>
                  ) : (
                    "Save"
                  )}
                </Button>
              </div>
              {showDeactivateButton ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    closeModal();
                    openModal(ModalType.ADMIN_DELETE_CONFIRMATION, {
                      id: data.id ?? -1,
                      type: DeleteType.EVENT_INSTANCE,
                    });
                  }}
                  className="w-full"
                >
                  Deactivate Event Instance
                </Button>
              ) : null}
            </form>
          </Form>
        )}
      </DialogContent>
    </Dialog>
  );
}
