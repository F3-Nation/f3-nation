"use client";

import { CircleQuestionMark } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocalReviewToday } from "~/utils/hooks/use-local-review-today";
import { z } from "zod";

import {
  FUTURE_REVIEW_MESSAGE,
  validLocalReviewDate,
} from "@acme/validators/review-date";
import { COUNTRIES, DEFAULT_CENTER, Z_INDEX } from "@acme/shared/app/constants";
import { safeParseFloat, safeParseInt } from "@acme/shared/common/functions";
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
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@acme/ui/tooltip";
import {
  LAST_ANNUAL_REVIEW_REQUIRED_MESSAGE,
  LocationInsertSchema,
} from "@acme/validators";

import gte from "lodash/gte";
import { client } from "~/orpc/client";
import {
  invalidateQueries,
  orpc,
  ORPCError,
  useMutation,
  useQuery,
} from "~/orpc/react";
import { useFetchAllPages } from "~/utils/hooks/use-fetch-all-pages";
import type { DataType } from "~/utils/store/modal";
import {
  closeModal,
  DeleteType,
  ModalType,
  openModal,
} from "~/utils/store/modal";
import { GoogleMapSimple } from "../map/google-map-simple";
import { VirtualizedCombobox } from "@acme/ui/virtualized-combobox";

export default function AdminLocationsModal({
  data,
  googleApiKey,
  isProd,
}: {
  data: DataType[ModalType.ADMIN_LOCATIONS];
  googleApiKey: string;
  isProd: boolean;
}) {
  const reviewToday = useLocalReviewToday();
  const { data: locationResponse } = useQuery(
    orpc.location.byId.queryOptions({
      input: { id: data.id ?? -1 },
      enabled: gte(data.id, 0),
    }),
  );
  const location = locationResponse?.location;
  const { data: regions } = useFetchAllPages({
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
  const router = useRouter();
  const [isSubmitting, setIsSubmitting] = useState(false);

  const form = useForm({
    schema: LocationInsertSchema.omit({ orgId: true }).extend({
      lastAnnualReview: LocationInsertSchema.shape.lastAnnualReview.refine(
        (value) =>
          value === (location?.lastAnnualReview ?? undefined) ||
          validLocalReviewDate(value),
        { error: FUTURE_REVIEW_MESSAGE },
      ),
      regionId: z.number(),
      longitude: z.string(),
      latitude: z.string(),
    }),
  });
  const formLatitude = form.watch("latitude");
  const formLongitude = form.watch("longitude");

  // A dragged pin is one edit: lat and lng stay together across refetches, even
  // when the drag only changed one of them. The drag owns both axes until the
  // admin types into one; that axis is then set to null and left to the form's
  // own dirty tracking, whatever value it holds.
  const draggedPin = useRef<{
    locationId: number | undefined;
    latitude: string | null;
    longitude: string | null;
  } | null>(null);
  const moveMarker = (center: { lat: number; lng: number }) => {
    const latitude = center.lat.toString();
    const longitude = center.lng.toString();
    draggedPin.current = { locationId: location?.id, latitude, longitude };
    form.setValue("latitude", latitude, { shouldDirty: true });
    form.setValue("longitude", longitude, { shouldDirty: true });
  };
  const typeCoordinate = (axis: "latitude" | "longitude") => {
    if (draggedPin.current) draggedPin.current[axis] = null;
  };

  // A background refetch hands back a new `location`; keep fields the admin
  // has edited and refresh only the untouched ones.
  useEffect(() => {
    // Honor the pin only while the drag still owns both axes; once the admin
    // types into a coordinate, that edit wins and clean fields refresh as usual.
    const dragged = draggedPin.current;
    let pin: { latitude: string; longitude: string } | null = null;
    if (dragged) {
      const { latitude, longitude } = dragged;
      if (
        dragged.locationId === location?.id &&
        latitude !== null &&
        longitude !== null
      ) {
        pin = { latitude, longitude };
      } else {
        // Drop the drag as a whole: an axis it still owns goes back to the
        // server's, while a typed axis stays as the admin left it.
        if (latitude !== null) form.resetField("latitude");
        if (longitude !== null) form.resetField("longitude");
      }
    }
    draggedPin.current = pin && { locationId: location?.id, ...pin };
    form.reset(
      {
        id: location?.id ?? undefined,
        name: location?.locationName ?? "",
        email: location?.email ?? "",
        description: location?.description ?? "",
        isActive: location?.isActive ?? true,
        regionId: location?.regionId ?? undefined,
        latitude: location?.latitude
          ? location.latitude.toString()
          : DEFAULT_CENTER[0].toString(),
        longitude: location?.longitude
          ? location.longitude.toString()
          : DEFAULT_CENTER[1].toString(),
        addressStreet: location?.addressStreet ?? null,
        addressStreet2: location?.addressStreet2 ?? null,
        addressCity: location?.addressCity ?? null,
        addressState: location?.addressState ?? null,
        addressZip: location?.addressZip ?? null,
        addressCountry: location?.addressCountry ?? null,
        lastAnnualReview: location?.lastAnnualReview ?? undefined,
        // meta: location?.meta ?? null,
      },
      { keepDirtyValues: true },
    );
    // Reapply the pin on top of the server's coordinates instead of making it
    // the defaults, so typing the saved position back counts as clean again.
    if (pin) {
      form.setValue("latitude", pin.latitude, { shouldDirty: true });
      form.setValue("longitude", pin.longitude, { shouldDirty: true });
    }
  }, [form, location]);

  const isEditing = !!location?.id;
  const actionText = isEditing ? "update" : "add";
  const actionTextPast = isEditing ? "updated" : "added";
  const showDeleteButton = isEditing && location.isActive !== false;

  const crupdateLocation = useMutation(
    orpc.location.crupdate.mutationOptions({
      onSuccess: async () => {
        await invalidateQueries("location");
        closeModal();
        toast.success(`Successfully ${actionTextPast} location`);
        router.refresh();
        setIsSubmitting(false);
      },
      onError: (err) => {
        if (
          err instanceof ORPCError &&
          err.code === "BAD_REQUEST" &&
          err.message === FUTURE_REVIEW_MESSAGE
        ) {
          form.setError("lastAnnualReview", {
            type: "server",
            message: FUTURE_REVIEW_MESSAGE,
          });
        } else {
          toast.error(
            err instanceof ORPCError && err.code === "UNAUTHORIZED"
              ? `You are not authorized to ${actionText} this location`
              : `Failed to ${actionText} location`,
          );
        }

        setIsSubmitting(false);
      },
    }),
  );

  const sortedCountries = useMemo(() => {
    return [...COUNTRIES].sort((a, b) => a.name.localeCompare(b.name));
  }, []);

  return (
    <Dialog open={true} onOpenChange={() => closeModal()}>
      <DialogContent
        style={{ zIndex: Z_INDEX.HOW_TO_JOIN_MODAL }}
        className={cn(
          `max-h-[90vh] max-w-[95%] overflow-y-auto rounded-lg sm:max-w-[90%] lg:max-w-[1024px]`,
        )}
      >
        <DialogHeader>
          <DialogTitle className="text-center">
            {location?.id ? "Edit" : "Add"} Location
          </DialogTitle>
        </DialogHeader>

        <div className="flex flex-col md:flex-row md:flex-wrap">
          Locations are the the placements of workouts. They are grouped by
          regions.
          <div className="w-full md:w-1/2">
            <Form {...form}>
              <form
                onSubmit={form.handleSubmit(async (data) => {
                  setIsSubmitting(true);
                  if (!data.regionId) {
                    toast.error("Region not found");
                    setIsSubmitting(false);
                    return;
                  }
                  if (location?.lastAnnualReview && !data.lastAnnualReview) {
                    form.setError("lastAnnualReview", {
                      message: LAST_ANNUAL_REVIEW_REQUIRED_MESSAGE,
                    });
                    toast.error(LAST_ANNUAL_REVIEW_REQUIRED_MESSAGE);
                    setIsSubmitting(false);
                    return;
                  }
                  const { lastAnnualReview, ...locationFields } = data;
                  await crupdateLocation
                    .mutateAsync({
                      ...locationFields,
                      // Sent only when edited, so saving other fields never
                      // writes back a review date someone else has since moved.
                      ...(lastAnnualReview !==
                        (location?.lastAnnualReview ?? undefined) && {
                        lastAnnualReview,
                        reviewUtcOffsetMinutes: -new Date().getTimezoneOffset(),
                      }),
                      orgId: data.regionId,
                      latitude: safeParseFloat(data.latitude),
                      longitude: safeParseFloat(data.longitude),
                    })
                    .catch(() => {
                      // Mutation errors are handled by onError.
                    });
                })}
                className="space-y-4"
              >
                <div className="flex flex-wrap">
                  <div className="mb-4 w-full px-2 sm:w-1/2">
                    <FormField
                      control={form.control}
                      name="id"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>ID</FormLabel>
                          <FormControl>
                            <Input
                              placeholder="ID"
                              disabled
                              {...field}
                              value={field.value ?? ""}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <div className="mb-4 w-full px-2 sm:w-1/2">
                    <FormField
                      control={form.control}
                      name="name"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Name</FormLabel>
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger type="button">
                                <CircleQuestionMark
                                  size={14}
                                  className="ml-2"
                                />
                              </TooltipTrigger>
                              <TooltipContent>
                                The name of the location (not the AO)
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                          <FormControl>
                            <Input
                              placeholder="Name"
                              {...field}
                              // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- react-hook-form values are undefined until reset() fills them
                              value={field.value ?? ""}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <div className="mb-4 w-full px-2 sm:w-1/2">
                    <FormField
                      control={form.control}
                      name="regionId"
                      render={({ field }) => (
                        <FormItem
                          // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- react-hook-form values are undefined until reset() fills them
                          key={`region-${String(field.value ?? "new")}`}
                        >
                          <FormLabel>Region</FormLabel>
                          <VirtualizedCombobox
                            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- react-hook-form values are undefined until reset() fills them
                            value={field.value?.toString()}
                            options={
                              regions?.map((region) => ({
                                value: region.id.toString(),
                                label: region.name,
                              })) ?? []
                            }
                            searchPlaceholder="Select a region"
                            onSelect={(value) => {
                              const orgId = safeParseInt(value);
                              if (orgId == null) {
                                toast.error("Invalid orgId");
                                return;
                              }
                              field.onChange(orgId);
                            }}
                            isMulti={false}
                          />
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>

                  <div className="mb-4 w-full px-2 sm:w-1/2">
                    <FormField
                      control={form.control}
                      name="email"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Email</FormLabel>
                          <FormControl>
                            <Input
                              placeholder="Email"
                              type="email"
                              {...field}
                              value={field.value ?? ""}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <div className="mb-4 w-full px-2 sm:w-1/2">
                    <FormField
                      control={form.control}
                      name="latitude"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Latitude</FormLabel>
                          <FormControl>
                            <Input
                              placeholder="Latitude"
                              {...field}
                              onChange={(e) => {
                                typeCoordinate("latitude");
                                field.onChange(e);
                              }}
                              // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- react-hook-form values are undefined until reset() fills them
                              value={field.value ?? ""}
                              type="number"
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <div className="mb-4 w-full px-2 sm:w-1/2">
                    <FormField
                      control={form.control}
                      name="longitude"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Longitude</FormLabel>
                          <FormControl>
                            <Input
                              placeholder="Longitude"
                              {...field}
                              onChange={(e) => {
                                typeCoordinate("longitude");
                                field.onChange(e);
                              }}
                              // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- react-hook-form values are undefined until reset() fills them
                              value={field.value ?? ""}
                              type="number"
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  {/* Map shown inline on mobile, right after lat/lng fields */}
                  <div className="mb-4 h-[250px] w-full px-2 md:hidden">
                    <GoogleMapSimple
                      apiKey={googleApiKey}
                      onCenterChanged={moveMarker}
                      latitude={safeParseFloat(formLatitude)}
                      longitude={safeParseFloat(formLongitude)}
                    />
                  </div>
                  <div className="mb-4 w-full px-2 sm:w-1/2">
                    <FormField
                      control={form.control}
                      name="addressStreet"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Street</FormLabel>
                          <FormControl>
                            <Input
                              placeholder="Street"
                              {...field}
                              value={field.value ?? ""}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <div className="mb-4 w-full px-2 sm:w-1/2">
                    <FormField
                      control={form.control}
                      name="addressStreet2"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Street 2</FormLabel>
                          <FormControl>
                            <Input
                              placeholder="Street 2"
                              {...field}
                              value={field.value ?? ""}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <div className="mb-4 w-full px-2 sm:w-1/2">
                    <FormField
                      control={form.control}
                      name="addressCity"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>City</FormLabel>
                          <FormControl>
                            <Input
                              placeholder="City"
                              {...field}
                              value={field.value ?? ""}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <div className="mb-4 w-full px-2 sm:w-1/2">
                    <FormField
                      control={form.control}
                      name="addressState"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>State</FormLabel>
                          <FormControl>
                            <Input
                              placeholder="State"
                              {...field}
                              value={field.value ?? ""}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <div className="mb-4 w-full px-2 sm:w-1/2">
                    <FormField
                      control={form.control}
                      name="addressZip"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Zip</FormLabel>
                          <FormControl>
                            <Input
                              placeholder="Zip"
                              {...field}
                              value={field.value ?? ""}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <div className="mb-4 w-full px-2 sm:w-1/2">
                    <FormField
                      control={form.control}
                      name="addressCountry"
                      render={({ field }) => {
                        return (
                          <FormItem
                            key={`country-${String(field.value ?? "new")}`}
                          >
                            <FormLabel>Country</FormLabel>
                            <VirtualizedCombobox
                              value={field.value?.toString()}
                              options={sortedCountries.map((country) => ({
                                value: country.code,
                                label: country.name,
                              }))}
                              searchPlaceholder="Select a country"
                              onSelect={(value) => {
                                // Clearing a single-select combobox reports [].
                                field.onChange(
                                  typeof value === "string" ? value : "",
                                );
                              }}
                              isMulti={false}
                            />
                            <FormMessage />
                          </FormItem>
                        );
                      }}
                    />
                  </div>

                  <div className="mb-4 w-full px-2 sm:w-1/2">
                    <FormField
                      control={form.control}
                      name="isActive"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Status</FormLabel>
                          <Select
                            onValueChange={(value) =>
                              value &&
                              field.onChange(value === "true" ? true : false)
                            }
                            value={field.value === true ? "true" : "false"}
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
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>

                  <div className="mb-4 w-full px-2 sm:w-1/2">
                    <FormField
                      control={form.control}
                      name="lastAnnualReview"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Last Annual Review</FormLabel>
                          <FormControl>
                            <Input
                              placeholder="Last Annual Review"
                              type="date"
                              max={
                                field.value === location?.lastAnnualReview &&
                                !validLocalReviewDate(field.value)
                                  ? undefined
                                  : reviewToday
                              }
                              onInvalid={(event) => {
                                if (
                                  event.currentTarget.validity.rangeOverflow
                                ) {
                                  form.setError("lastAnnualReview", {
                                    type: "validate",
                                    message: FUTURE_REVIEW_MESSAGE,
                                  });
                                }
                              }}
                              {...field}
                              value={field.value ?? ""}
                              onChange={(event) => {
                                field.onChange(event.target.value || undefined);

                                if (
                                  form.getFieldState("lastAnnualReview").error
                                    ?.message === FUTURE_REVIEW_MESSAGE
                                ) {
                                  void form.trigger("lastAnnualReview");
                                }
                              }}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>

                  <div className="mb-4 w-full px-2">
                    <FormField
                      control={form.control}
                      name="description"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Description</FormLabel>
                          <FormControl>
                            <Textarea
                              {...field}
                              value={field.value ?? ""}
                              rows={5}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <div className="w-full px-2">
                    <div className="flex flex-col space-y-2 pt-4 sm:flex-row sm:space-y-0 sm:space-x-4">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => closeModal()}
                        className="w-full"
                      >
                        Cancel
                      </Button>
                      <Button type="submit" className="w-full">
                        {isSubmitting ? (
                          <div className="flex items-center gap-2">
                            Saving... <Spinner className="size-4" />
                          </div>
                        ) : (
                          "Save Changes"
                        )}
                      </Button>
                    </div>
                  </div>
                  {showDeleteButton && (
                    <div className="w-full px-2">
                      <div className="flex space-x-4 pt-4">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => {
                            closeModal();
                            openModal(ModalType.ADMIN_DELETE_CONFIRMATION, {
                              id: location.id,
                              type: DeleteType.LOCATION,
                            });
                          }}
                          className="w-full"
                        >
                          Deactivate Location
                        </Button>
                      </div>
                    </div>
                  )}
                  {!isProd && (
                    <div className="w-full px-2">
                      <div className="flex space-x-4 pt-4">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => {
                            form.setValue("name", "Fake Location");
                            form.setValue(
                              "regionId",
                              regions?.find((r) => r.name === "Boone")?.id ?? 1,
                            );
                            form.setValue("email", "fake@example.com");
                            form.setValue("latitude", "37.7749");
                            form.setValue("longitude", "-122.4194");
                          }}
                          className="w-full"
                        >
                          (DEV) Fake data
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </form>
            </Form>
          </div>
          {/* Map shown as right column on desktop */}
          <div className="hidden md:block md:w-1/2">
            <GoogleMapSimple
              apiKey={googleApiKey}
              onCenterChanged={moveMarker}
              latitude={safeParseFloat(formLatitude)}
              longitude={safeParseFloat(formLongitude)}
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
