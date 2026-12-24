"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { z } from "zod";

import { Z_INDEX } from "@acme/shared/app/constants";
import { OrgType } from "@acme/shared/app/enums";
import { orgTypeDisplay } from "@acme/shared/app/org-hierarchy";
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
import { PositionInsertSchema } from "@acme/validators";

import gte from "lodash/gte";
import { client } from "~/orpc/client";
import {
  invalidateQueries,
  orpc,
  ORPCError,
  useMutation,
  useQuery,
} from "~/orpc/react";
import { useAuth } from "~/utils/hooks/use-auth";
import { useFetchAllPages } from "~/utils/hooks/use-fetch-all-pages";
import type { DataType } from "~/utils/store/modal";
import {
  closeModal,
  DeleteType,
  ModalType,
  openModal,
} from "~/utils/store/modal";
import { VirtualizedCombobox } from "@acme/ui/virtualized-combobox";

const ORG_TYPE_OPTIONS = OrgType.map((value) => ({
  label: orgTypeDisplay[value].label,
  value,
}));

const NATIONAL_ORG_VALUE = "__national__";

type PositionInsertFormType = z.infer<typeof PositionInsertSchema>;

export default function AdminPositionsModal({
  data,
}: {
  data: DataType[ModalType.ADMIN_POSITIONS];
}) {
  const { isNationAdmin } = useAuth();
  const { data: positionResponse } = useQuery(
    orpc.position.byId.queryOptions({
      input: { id: data.id ?? -1 },
      enabled: gte(data.id, 0),
    }),
  );
  const position = positionResponse?.position;
  const router = useRouter();

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [selectedOrgOption, setSelectedOrgOption] = useState<{
    value: string;
    label: string;
  } | null>(null);

  const form = useForm({
    schema: PositionInsertSchema,
  });

  const clearedSelectionRef = useRef<{
    orgType: PositionInsertFormType["orgType"];
    orgId: PositionInsertFormType["orgId"];
  } | null>(null);

  useEffect(() => {
    // A different position starts a clean draft; a reload of the same one keeps edits.
    const isSameRecord = !!position && form.getValues("id") === position.id;
    if (!isSameRecord) clearedSelectionRef.current = null;
    // Org Level and Organization are one choice: a reload keeps both or neither.
    const keepOrgPair =
      isSameRecord &&
      (form.getFieldState("orgType").isDirty ||
        form.getFieldState("orgId").isDirty);
    const draftOrgType = form.getValues("orgType");
    const draftOrgId = form.getValues("orgId");
    // A loaded position's unset org fields are null: the update skips undefined
    // columns, so an "All" level saved as undefined would keep the server's level.
    const defaultOrgId = position
      ? (position.orgId ?? null)
      : data.defaultOrgId === null
        ? undefined
        : data.defaultOrgId;

    form.reset(
      {
        id: position?.id,
        name: position?.name ?? "",
        description: position?.description ?? "",
        orgId: defaultOrgId,
        orgType: position ? (position.orgType ?? null) : undefined,
        isActive: position?.isActive ?? true,
      },
      { keepDirtyValues: isSameRecord },
    );
    if (keepOrgPair) {
      form.setValue("orgType", draftOrgType, { shouldDirty: true });
      form.setValue("orgId", draftOrgId, { shouldDirty: true });
    }
  }, [form, position, data.defaultOrgId]);

  const isEditing = !!position?.id;

  const selectedOrgType = form.watch("orgType");
  const selectedOrgId = form.watch("orgId");
  const formPositionId = form.watch("id");

  // This dropdown needs every editable org, not one page of them — org.all
  // is capped server-side (see pagination.ts), so page through it instead
  // of relying on an unbounded "omit both params" request.
  const { data: editableOrgs } = useFetchAllPages({
    path: ["org", "all"],
    queryKey: ["org.all.everyEditable", selectedOrgType],
    enabled: data.id == null || formPositionId === data.id,
    fetchPage: async ({ pageIndex, pageSize }) => {
      const { orgs, total } = await client.org.all({
        orgTypes: selectedOrgType ? [selectedOrgType] : [...OrgType],
        onlyMine: true,
        pageIndex,
        pageSize,
      });
      return { items: orgs, total };
    },
  });

  const showNationalOption =
    isNationAdmin &&
    (selectedOrgType === "nation" ||
      (selectedOrgType == null &&
        isEditing &&
        // A kept draft without an organization saves as national, even if a reload moved the position.
        (position.orgId == null || selectedOrgId === null)));

  const orgOptions = useMemo(() => {
    const orgs = editableOrgs ?? [];
    const options: { value: string; label: string }[] = orgs.map((org) => ({
      value: org.id.toString(),
      label: org.name,
    }));

    if (showNationalOption) {
      options.unshift({
        value: NATIONAL_ORG_VALUE,
        label: "National (no org)",
      });
    }

    if (
      position?.orgId != null &&
      position.orgName &&
      (!selectedOrgType || position.orgType === selectedOrgType) &&
      !options.some((o) => o.value === position.orgId!.toString())
    ) {
      options.push({
        value: position.orgId.toString(),
        label: position.orgName,
      });
    }

    if (
      selectedOrgOption &&
      selectedOrgOption.value === selectedOrgId?.toString() &&
      !options.some((option) => option.value === selectedOrgOption.value)
    ) {
      options.push(selectedOrgOption);
    }

    return options;
  }, [
    editableOrgs,
    showNationalOption,
    selectedOrgType,
    position,
    selectedOrgId,
    selectedOrgOption,
  ]);

  const actionText = isEditing ? "update" : "add";
  const actionTextPast = isEditing ? "updated" : "added";
  const showDeactivateButton = isEditing && position.isActive !== false;

  const crupdatePosition = useMutation(
    orpc.position.crupdate.mutationOptions({
      onSuccess: async () => {
        await invalidateQueries("position");
        closeModal();
        toast.success(`Successfully ${actionTextPast} position`);
        router.refresh();
      },
      onError: (err) => {
        toast.error(
          err instanceof ORPCError && err.code === "UNAUTHORIZED"
            ? `You are not authorized to ${actionText} this position`
            : `Failed to ${actionText} position`,
        );
      },
    }),
  );

  const onSubmit = async (values: PositionInsertFormType) => {
    if (values.orgId == null && !isNationAdmin) {
      toast.error(
        "Only F3 Nation admins can create national positions. Pick an organization.",
      );
      return;
    }

    // An untouched scope is left out, so a save can't undo another admin's move.
    const scopeEdited =
      !isEditing ||
      form.getFieldState("orgType").isDirty ||
      form.getFieldState("orgId").isDirty;

    setIsSubmitting(true);
    try {
      await crupdatePosition.mutateAsync(
        scopeEdited
          ? values
          : { ...values, orgType: undefined, orgId: undefined },
      );
    } catch (error) {
      console.error("crupdatePosition", { error });
    } finally {
      setIsSubmitting(false);
    }
  };

  const title = isEditing ? "Edit Position" : "Add Position";

  return (
    <Dialog open={true} onOpenChange={() => closeModal()}>
      <DialogContent
        style={{ zIndex: Z_INDEX.HOW_TO_JOIN_MODAL }}
        className={cn(
          `max-h-[90vh] max-w-[95%] overflow-y-auto rounded-lg sm:max-w-[90%] lg:max-w-[600px]`,
        )}
      >
        <DialogHeader>
          <DialogTitle className="text-center">{title}</DialogTitle>
        </DialogHeader>

        <Form {...form}>
          <div className="flex flex-wrap">
            <div className="mb-3 w-full px-2 md:w-1/2">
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
            <div className="mb-3 w-full px-2 md:w-1/2">
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Name</FormLabel>
                    <FormControl>
                      <Input
                        placeholder="Position name"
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
            <div className="mb-3 w-full px-2 md:w-1/2">
              <ControlledSelect
                control={form.control}
                label="Org Level"
                name="orgType"
                placeholder="All"
                onValueChange={(value) => {
                  if (value && value !== selectedOrgType) {
                    const clearedSelection = clearedSelectionRef.current;
                    const isRestoringClearedLevel =
                      selectedOrgType == null &&
                      value === clearedSelection?.orgType &&
                      selectedOrgId === clearedSelection.orgId;
                    const selectedOrg = editableOrgs?.find(
                      (org) => org.id === selectedOrgId,
                    );
                    if (
                      selectedOrgType == null &&
                      selectedOrgId != null &&
                      !isRestoringClearedLevel &&
                      !selectedOrg
                    ) {
                      toast.error(
                        "Select an available organization before setting Org Level.",
                      );
                      return;
                    }
                    const selectedOrgMatchesLevel =
                      selectedOrgType == null && selectedOrg?.orgType === value;
                    if (selectedOrgMatchesLevel) {
                      setSelectedOrgOption({
                        value: selectedOrg.id.toString(),
                        label: selectedOrg.name,
                      });
                    }
                    form.setValue(
                      "orgType",
                      value as (typeof OrgType)[number],
                      { shouldDirty: true },
                    );
                    if (!isRestoringClearedLevel && !selectedOrgMatchesLevel) {
                      form.setValue("orgId", null, { shouldDirty: true });
                    }
                    clearedSelectionRef.current = null;
                  }
                }}
                options={
                  isNationAdmin
                    ? [...ORG_TYPE_OPTIONS]
                    : ORG_TYPE_OPTIONS.filter((o) => o.value !== "nation")
                }
              />
              {selectedOrgType && (
                <Button
                  type="button"
                  variant="ghost"
                  aria-label="Clear Org Level"
                  onClick={() => {
                    clearedSelectionRef.current = {
                      orgType: selectedOrgType,
                      orgId: selectedOrgId,
                    };
                    setSelectedOrgOption(
                      orgOptions.find(
                        (option) => option.value === selectedOrgId?.toString(),
                      ) ?? null,
                    );
                    form.setValue("orgType", null, { shouldDirty: true });
                  }}
                >
                  Clear Org Level
                </Button>
              )}
            </div>
            <div className="mb-3 w-full px-2 md:w-1/2">
              <FormField
                control={form.control}
                name="orgId"
                render={({ field }) => {
                  const selectedValue =
                    field.value == null
                      ? showNationalOption
                        ? NATIONAL_ORG_VALUE
                        : undefined
                      : field.value.toString();

                  const placeholder = !selectedOrgType
                    ? "Select an organization"
                    : `Select a ${selectedOrgType}`;

                  return (
                    <FormItem
                      key={`org-${selectedOrgType ?? "none"}-${String(
                        field.value ?? "new",
                      )}`}
                    >
                      <FormLabel>Organization</FormLabel>
                      <VirtualizedCombobox
                        value={selectedValue}
                        options={orgOptions}
                        searchPlaceholder={placeholder}
                        hideClearButton={!isNationAdmin}
                        onSelect={(value) => {
                          const next = Array.isArray(value) ? value[0] : value;
                          if (
                            next == null ||
                            next === NATIONAL_ORG_VALUE ||
                            next === ""
                          ) {
                            setSelectedOrgOption(null);
                            field.onChange(null);
                            return;
                          }
                          const orgId = safeParseInt(next);
                          if (orgId == null) {
                            toast.error("Invalid organization");
                            return;
                          }
                          setSelectedOrgOption(
                            orgOptions.find(
                              (option) => option.value === next,
                            ) ?? null,
                          );
                          field.onChange(orgId);
                        }}
                        isMulti={false}
                      />
                      <FormMessage />
                    </FormItem>
                  );
                }}
              />
            </div>
            <div className="mb-3 w-full px-2">
              <FormField
                control={form.control}
                name="description"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Description</FormLabel>
                    <Textarea {...field} value={field.value ?? ""} rows={3} />
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <div className="mb-3 w-full px-2">
              <div className="mb-3 flex flex-col space-y-2 pt-3 sm:flex-row sm:space-y-0 sm:space-x-4">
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
                      toast.error(`Failed to ${actionText} position`);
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
              {showDeactivateButton && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    closeModal();
                    openModal(ModalType.ADMIN_DELETE_CONFIRMATION, {
                      id: position.id,
                      type: DeleteType.POSITION,
                    });
                  }}
                  className="w-full"
                >
                  Deactivate Position
                </Button>
              )}
            </div>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
