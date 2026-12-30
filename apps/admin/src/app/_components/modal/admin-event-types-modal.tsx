"use client";
"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import type { z } from "zod";

import { EVENT_CATEGORY_LABEL_MAP, Z_INDEX } from "@acme/shared/app/constants";
import { safeParseInt } from "@acme/shared/common/functions";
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
import { ControlledSelect } from "@acme/ui/select";
import { Spinner } from "@acme/ui/spinner";
import { Textarea } from "@acme/ui/textarea";
import { toast } from "@acme/ui/toast";
import { EventTypeInsertSchema } from "@acme/validators";

import gte from "lodash/gte";
import { client } from "~/orpc/client";
import {
  invalidateQueries,
  orpc,
  ORPCError,
  useMutation,
  useQuery,
} from "~/orpc/react";
import type { DataType } from "~/utils/store/modal";
import {
  closeModal,
  DeleteType,
  ModalType,
  openModal,
} from "~/utils/store/modal";
import { useFetchAllPages } from "~/utils/hooks/use-fetch-all-pages";
import { VirtualizedCombobox } from "@acme/ui/virtualized-combobox";

const EVENT_CATEGORY_OPTIONS = Object.entries(EVENT_CATEGORY_LABEL_MAP).map(
  ([value, label]) => ({ value, label }),
);

type EventTypeInsertFormType = z.infer<typeof EventTypeInsertSchema>;

export default function AdminEventTypesModal({
  data,
}: {
  data: DataType[ModalType.ADMIN_EVENT_TYPES];
}) {
  const { data: eventTypeResponse } = useQuery(
    orpc.eventType.byId.queryOptions({
      input: { id: data.id ?? -1 },
      enabled: gte(data.id, 0),
    }),
  );
  const eventType = eventTypeResponse?.eventType;
  const { data: regionOrgs } = useFetchAllPages({
    path: ["org", "accessible"],
    queryKey: ["org.accessible.adminEventTypesModal"],
    fetchPage: async ({ pageIndex, pageSize }) => {
      const { orgs, total } = await client.org.accessible({
        orgTypes: ["region"],
        pageIndex,
        pageSize,
      });
      return { items: orgs, total };
    },
  });
  const sortedRegions = useMemo(() => {
    return regionOrgs
      ? [...regionOrgs].sort((a, b) => {
          return (
            a.orgType.localeCompare(b.orgType) || a.name.localeCompare(b.name)
          );
        })
      : undefined;
  }, [regionOrgs]);
  const router = useRouter();

  const [isSubmitting, setIsSubmitting] = useState(false);

  const form = useForm({
    schema: EventTypeInsertSchema,
  });

  useEffect(() => {
    form.reset({
      id: eventType?.id,
      name: eventType?.name ?? "",
      description: eventType?.description ?? "",
      specificOrgId: eventType?.specificOrgId ?? undefined,
      eventCategory: eventType?.eventCategory ?? undefined,
    });
  }, [form, eventType]);

  const isEditing = !!eventType?.id;
  const actionText = isEditing ? "update" : "add";
  const actionTextPast = isEditing ? "updated" : "added";

  const crupdateEventType = useMutation(
    orpc.eventType.crupdate.mutationOptions({
      onSuccess: async () => {
        await invalidateQueries("eventType");
        closeModal();
        toast.success(`Successfully ${actionTextPast} event type`);
        router.refresh();
      },
      onError: (err) => {
        toast.error(
          err instanceof ORPCError && err.code === "UNAUTHORIZED"
            ? `You are not authorized to ${actionText} this event type`
            : `Failed to ${actionText} event type`,
        );
      },
    }),
  );

  const onSubmit = async (data: EventTypeInsertFormType) => {
    // // Validate event type
    // if (!data.eventTypeId) {
    //   form.setError("eventTypeId", { message: "Event type is required" });
    //   toast.error("Event type is required");
    //   return;
    // }

    setIsSubmitting(true);
    try {
      await crupdateEventType.mutateAsync({
        // Need to pass null for specificOrgId if it's not set
        ...data,
      });
    } catch (error) {
      // Error is already handled by mutation's onError callback
      console.error(error);
    } finally {
      setIsSubmitting(false);
    }
  };

  const showDeleteButton = isEditing && eventType.isActive !== false;

  return (
    <Dialog open={true} onOpenChange={() => closeModal()}>
      <DialogContent
        style={{ zIndex: Z_INDEX.HOW_TO_JOIN_MODAL }}
        className={cn(
          `max-h-[90vh] max-w-[95%] overflow-y-auto rounded-lg sm:max-w-[90%] lg:max-w-[600px]`,
        )}
      >
        <DialogHeader>
          <DialogTitle className="text-center">
            {eventType?.id ? "Edit" : "Add"} Event Type
          </DialogTitle>
        </DialogHeader>

        <Form {...form}>
          <div className="flex flex-wrap">
            <div className="mb-4 w-full px-2 md:w-1/2">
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
                        value={field.value?.toString() ?? ""}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <div className="mb-4 w-full px-2 md:w-1/2">
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Name</FormLabel>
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
            <div className="mb-4 w-full px-2 md:w-1/2">
              <ControlledSelect
                control={form.control}
                label="Event Category"
                name="eventCategory"
                options={[...EVENT_CATEGORY_OPTIONS]}
              />
            </div>
            <div className="mb-4 w-full px-2 md:w-1/2">
              <FormField
                control={form.control}
                name="specificOrgId"
                render={({ field }) => (
                  <FormItem
                    key={`region-${(field.value as number | null) ?? "new"}`}
                  >
                    <FormLabel>Specific Org</FormLabel>
                    <VirtualizedCombobox
                      value={field.value?.toString()}
                      options={
                        sortedRegions?.map((org) => ({
                          value: org.id.toString(),
                          label:
                            org.orgType !== "region"
                              ? `${org.name} (${org.orgType})`
                              : org.name,
                        })) ?? []
                      }
                      searchPlaceholder="Select a region"
                      onSelect={(value) => {
                        if (typeof value === "string") {
                          const numberValue = safeParseInt(value);
                          if (numberValue === field.value) {
                            field.onChange(null);
                          } else {
                            field.onChange(safeParseInt(value));
                          }
                        } else {
                          field.onChange(null);
                        }
                      }}
                      isMulti={false}
                      hideClearButton
                    />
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
                    <Textarea {...field} value={field.value ?? ""} rows={5} />
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <div className="mb-4 w-full px-2">
              <div className="mb-4 flex flex-col space-y-2 pt-4 sm:flex-row sm:space-y-0 sm:space-x-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => closeModal()}
                  className="w-full"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  className="w-full"
                  onClick={() => {
                    void form.handleSubmit(onSubmit, (errors) => {
                      console.log(errors);
                      toast.error(`Failed to ${actionText} event type`);
                    })();
                  }}
                >
                  {isSubmitting ? (
                    <div className="flex items-center gap-2">
                      Saving... <Spinner className="size-4" />
                    </div>
                  ) : (
                    "Save Changes"
                  )}
                </Button>
              </div>
              {showDeleteButton ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    closeModal();
                    openModal(ModalType.ADMIN_DELETE_CONFIRMATION, {
                      id: eventType.id,
                      type: DeleteType.EVENT_TYPE,
                    });
                  }}
                  className="w-full"
                >
                  Deactivate Event Type
                </Button>
              ) : null}
            </div>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
