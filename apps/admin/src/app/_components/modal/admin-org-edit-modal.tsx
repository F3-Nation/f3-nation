"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { Z_INDEX } from "@acme/shared/app/constants";
import { IsActiveStatus } from "@acme/shared/app/enums";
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
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@acme/ui/select";
import { Spinner } from "@acme/ui/spinner";
import { Textarea } from "@acme/ui/textarea";
import { toast } from "@acme/ui/toast";

import { Controller } from "react-hook-form";
import { VirtualizedCombobox } from "@acme/ui/virtualized-combobox";
import { safeParseInt } from "@acme/shared/common/functions";
import { uploadLogo } from "~/utils/image/upload-logo";
import { DebouncedImage } from "../debounced-image";
import gte from "lodash/gte";
import { orgTypeDisplay } from "@acme/shared/app/org-hierarchy";
import { orgEditorConfig, orgEditorSchema } from "./org-editor-config";
import { PasswordVaultField } from "./password-vault-field";
import { AnnualReviewField } from "./annual-review-field";
import { todayLocalIsoDate } from "~/utils/event-dates";
import type { EditableOrgType } from "./org-editor-config";
import {
  invalidateQueries,
  orpc,
  ORPCError,
  useMutation,
  useQuery,
} from "~/orpc/react";
import { client } from "~/orpc/client";
import { useFetchAllPages } from "~/utils/hooks/use-fetch-all-pages";
import {
  closeModal,
  DeleteType,
  ModalType,
  openModal,
} from "~/utils/store/modal";

interface AoDefaultLocationOption {
  id: number;
  locationName: string;
  regionId?: number | null;
  isActive?: boolean;
  addressStreet?: string | null;
  addressStreet2?: string | null;
  addressCity?: string | null;
  addressState?: string | null;
  addressZip?: string | null;
  addressCountry?: string | null;
}

function defaultLocationLabel(location: AoDefaultLocationOption): string {
  const address = [
    location.addressStreet,
    location.addressStreet2,
    location.addressCity,
    location.addressState,
    location.addressZip,
    location.addressCountry,
  ]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(", ");
  const details = address.length > 0 ? address : `ID ${location.id}`;
  const name = location.locationName.trim();
  return name ? `${name} · ${details}` : `Location · ${details}`;
}

interface AdminOrgEditModalProps {
  orgType: EditableOrgType;
  id?: number | null;
  isProd?: boolean;
}

export default function AdminOrgEditModal(props: AdminOrgEditModalProps) {
  return (
    <OrgEditForm key={`${props.orgType}:${props.id ?? "new"}`} {...props} />
  );
}

function OrgEditForm({ orgType, id, isProd = true }: AdminOrgEditModalProps) {
  const config = orgEditorConfig[orgType];
  const label = orgTypeDisplay[orgType].label;
  const { parentTypes } = config;
  const hasParent = parentTypes.length > 0;
  const isRegionEditor = orgType === "region";
  const isEditingExisting = id != null && id >= 0;
  const isEditingRegion = isRegionEditor && isEditingExisting;
  const parentLabel = parentTypes
    .map((parentType) => orgTypeDisplay[parentType].label)
    .join(" or ");
  const schema = useMemo(() => orgEditorSchema(config), [config]);
  const fieldClass = config.compactLayout
    ? "mb-4 w-1/2 px-2"
    : "mb-4 w-full px-2 sm:w-1/2";
  const {
    data: orgResponse,
    isPending: orgPending,
    isError: orgError,
  } = useQuery({
    ...orpc.org.byId.queryOptions({
      input: { id: id ?? -1, orgType },
      enabled: gte(id, 0),
    }),
    // A failed load stays in the editor, which blocks saving until it recovers.
    throwOnError: false,
  });
  const loadedOrg = orgResponse?.org;
  // A record for another ID is never used, so it cannot reach the form,
  // heading or Deactivate action.
  const recordMismatch = loadedOrg != null && loadedOrg.id !== id;
  const org = recordMismatch ? undefined : loadedOrg;
  const {
    data: sourceAccess,
    isPending: sourceAccessPending,
    isError: sourceAccessError,
  } = useQuery({
    ...orpc.request.canEditRegions.queryOptions({
      input: { orgIds: id != null ? [id] : [] },
      enabled: isEditingRegion,
    }),
    throwOnError: false,
  });
  const recordUnavailable = isEditingExisting && !org;
  const sourceAccessDenied =
    isEditingRegion && sourceAccess?.results[0]?.success === false;
  const canChangeRegionParent =
    !isEditingRegion ||
    (!recordUnavailable &&
      !sourceAccessPending &&
      !sourceAccessError &&
      sourceAccess.results[0]?.success === true);
  const { data: currentParentResponse, isPending: currentParentPending } =
    useQuery({
      ...orpc.org.byId.queryOptions({
        input: { id: org?.parentId ?? -1 },
        enabled: isRegionEditor && org?.parentId != null,
      }),
      throwOnError: false,
    });
  const {
    data: parents,
    isPending: parentsPending,
    isError: parentsError,
  } = useFetchAllPages({
    path: ["org", "all"],
    queryKey: ["org.all.everyParent", parentTypes, isRegionEditor],
    fetchPage: async ({ pageIndex, pageSize }) => {
      const { orgs, total } = await client.org.all({
        orgTypes: parentTypes,
        statuses: IsActiveStatus,
        ...(isRegionEditor ? { onlyMine: true } : {}),
        pageIndex,
        pageSize,
      });
      return { items: orgs, total };
    },
    enabled: hasParent,
  });
  const router = useRouter();
  const currentParent = currentParentResponse?.org;
  const parentOptions = (parents ?? [])
    .filter((parent) => parent.isActive || parent.id === org?.parentId)
    .map(({ id, name, orgType, isActive }) => ({
      id,
      name,
      orgType,
      isActive,
    }));
  if (
    isRegionEditor &&
    currentParent &&
    parentTypes.includes(currentParent.orgType) &&
    !parentOptions.some((parent) => parent.id === currentParent.id)
  ) {
    // Keeping the existing parent requires source access only, even when that
    // parent is inactive or outside the caller's editable destination scope.
    parentOptions.push(currentParent);
  }
  if (config.parentControl !== "combobox") {
    parentOptions.sort((a, b) => a.name.localeCompare(b.name));
  }
  const hasAlternativeParent = parents?.some(
    (parent) => parent.isActive && parent.id !== org?.parentId,
  );
  const parentChangeDisabled =
    isRegionEditor &&
    (!canChangeRegionParent ||
      parentsPending ||
      parentsError ||
      !hasAlternativeParent);
  const recordMessage =
    recordMismatch || org
      ? `${label} details are not ready. Reload before saving.`
      : orgError
        ? `Unable to load this ${label}. Try again before saving.`
        : orgPending
          ? `Loading ${label} details. Wait before saving.`
          : `This ${label} could not be found. Reload before saving.`;
  let parentHelp: string | undefined;
  if (isRegionEditor) {
    if (recordUnavailable) {
      parentHelp = recordMessage;
    } else if (sourceAccessDenied) {
      parentHelp =
        "You need editor or admin access to this Region to change its parent.";
    } else if (isEditingRegion && sourceAccessError) {
      parentHelp =
        "Unable to verify Region access. You can save other changes with the current parent; parent changes are unavailable.";
    } else if (isEditingRegion && sourceAccessPending) {
      parentHelp =
        "Checking Region access. You can save other changes with the current parent; parent changes are unavailable.";
    } else if (parentsError) {
      parentHelp =
        "Unable to load editable parent choices. Try again before changing the parent.";
    } else if (parentsPending) {
      parentHelp = "Loading editable parent choices...";
    } else if (!hasAlternativeParent) {
      parentHelp = isEditingRegion
        ? "No other editable Area or Territory is available. The current parent is retained, and you can save other Region details."
        : "No active editable Area or Territory is available.";
    } else {
      parentHelp =
        "You can change the parent to an Area or Territory where you have editor or admin access.";
    }
  }
  const renderParentItem = (parent: (typeof parentOptions)[number]) => (
    <SelectItem
      key={`${parent.orgType}-${parent.id}`}
      value={parent.id.toString()}
    >
      {parent.name}
      {!parent.isActive && " (inactive)"}
    </SelectItem>
  );

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [reviewConfirmed, setReviewConfirmed] = useState(false);
  const [saveCompleted, setSaveCompleted] = useState(false);
  const submittingRef = useRef(false);
  const createdOrgId = useRef<number | "unknown" | null>(null);
  const [saveRecovery, setSaveRecovery] = useState<
    | { step: "upload" | "update"; detail: string; orgId: number }
    | "missing-id"
    | "saved"
    | null
  >(null);
  // Matching reloads can mark the field pristine; retain confirmed intent
  // independently of RHF dirtyFields.
  const vaultDraft = useRef<boolean | undefined>(undefined);
  const [isUploadingLogo, setIsUploadingLogo] = useState(false);
  const [selectedLogoFile, setSelectedLogoFile] = useState<File | null>(null);
  const [logoPreviewUrl, setLogoPreviewUrl] = useState<string | null>(null);
  const form = useForm({
    schema,
    defaultValues: {
      id: org?.id ?? undefined,
      name: org?.name ?? config.defaultName,
      ...(hasParent ? { parentId: org?.parentId ?? -1 } : {}),
      defaultLocationId: org?.defaultLocationId ?? null,
      isActive: org?.isActive ?? true,
      description: org?.description ?? "",
      ...(config.retainLogo ? { logoUrl: org?.logoUrl ?? null } : {}),
      website: org?.website ?? null,
      email: org?.email ?? null,
      phone: org?.phone ?? null,
      twitter: org?.twitter ?? null,
      facebook: org?.facebook ?? null,
      instagram: org?.instagram ?? null,
      meta:
        org?.meta ?? (isRegionEditor ? {} : config.defaultMetaNull ? null : {}),
      ...(config.logoPosition ? { badImage: false } : {}),
    },
  });

  useEffect(() => {
    if (id != null && id >= 0 && org?.id !== id) return;
    // Wait for the requested record rather than loading create-form defaults.
    // Keep edited fields while refreshing untouched values so saving a draft
    // does not undo concurrent changes, such as another admin disabling a vault.
    // Region metadata stays an object so dirty tracking remains per key.
    // badImage is omitted here; logo schemas default it to false on submit.
    // Reset clears errors; revalidate submitted drafts against merged values.
    const wasSubmitted = form.formState.isSubmitted;
    form.reset(
      {
        ...(config.retainLoadedFields ? org : {}),
        id: org?.id ?? undefined,
        name: org?.name ?? config.defaultName,
        ...(config.parentTypes.length > 0
          ? { parentId: org?.parentId ?? -1 }
          : {}),
        defaultLocationId: org?.defaultLocationId ?? null,
        isActive: org?.isActive ?? true,
        description: org?.description ?? "",
        ...(config.retainLogo ? { logoUrl: org?.logoUrl ?? null } : {}),
        website: org?.website ?? null,
        email: org?.email ?? null,
        phone: org?.phone ?? null,
        twitter: org?.twitter ?? null,
        facebook: org?.facebook ?? null,
        instagram: org?.instagram ?? null,
        meta: org?.meta ?? (isRegionEditor ? {} : null),
      },
      { keepDirtyValues: true, keepIsSubmitted: true },
    );
    if (vaultDraft.current !== undefined) {
      form.setValue("meta.password_vault_enabled", vaultDraft.current, {
        shouldDirty: true,
      });
    }
    if (wasSubmitted) void form.trigger();
  }, [form, org, config, id, isRegionEditor]);

  useEffect(
    () => () => {
      if (logoPreviewUrl) URL.revokeObjectURL(logoPreviewUrl);
    },
    [logoPreviewUrl],
  );

  const isEditing = !!org?.id;
  const selectedParentId = form.watch("parentId");
  const draftDefaultLocationId = form.watch("defaultLocationId");
  const defaultLocationRegionId =
    config.defaultLocation &&
    org?.id != null &&
    typeof selectedParentId === "number" &&
    selectedParentId > 0
      ? selectedParentId
      : null;
  const {
    data: regionLocations,
    isError: locationListError,
    refetch: refetchLocationList,
  } = useFetchAllPages<AoDefaultLocationOption>({
    path: ["location", "all"],
    queryKey: ["location.all.aoDefault", defaultLocationRegionId],
    enabled: defaultLocationRegionId != null,
    fetchPage: async ({ pageIndex, pageSize }) => {
      const { locations: items, totalCount } = await client.location.all({
        regionIds: [defaultLocationRegionId!],
        statuses: ["active"],
        pageIndex,
        pageSize,
      });
      return { items, total: totalCount };
    },
  });
  const storedDefaultLocationId = org?.defaultLocationId ?? null;
  const activeRegionLocations = (regionLocations ?? [])
    .filter(
      (location) =>
        location.isActive !== false &&
        (location.regionId == null ||
          location.regionId === defaultLocationRegionId),
    )
    .sort(
      (left, right) =>
        left.locationName.localeCompare(right.locationName) ||
        left.id - right.id,
    );
  const savedDefaultInList =
    storedDefaultLocationId != null &&
    activeRegionLocations.some(
      (location) => location.id === storedDefaultLocationId,
    );
  const unavailableDraftLocationId =
    draftDefaultLocationId != null &&
    draftDefaultLocationId !== storedDefaultLocationId &&
    !activeRegionLocations.some(
      (location) => location.id === draftDefaultLocationId,
    )
      ? draftDefaultLocationId
      : null;
  const previousDefaultLocationRegionId = useRef(defaultLocationRegionId);
  useEffect(() => {
    if (previousDefaultLocationRegionId.current === defaultLocationRegionId) {
      return;
    }
    previousDefaultLocationRegionId.current = defaultLocationRegionId;
    const current = form.getValues("defaultLocationId");
    if (current != null && current !== storedDefaultLocationId) {
      form.setValue("defaultLocationId", null, {
        shouldDirty: true,
        shouldValidate: true,
      });
    }
  }, [defaultLocationRegionId, form, storedDefaultLocationId]);
  const actionText = isEditing ? "update" : "add";
  const actionTextPast = isEditing ? "updated" : "added";
  const showDeactivateButton =
    config.deactivate === "active"
      ? org?.id != null && org.isActive
      : config.deactivate === "existing" && isEditing && org.isActive !== false;

  const onSuccess = async () => {
    const invalidation = invalidateQueries("org");
    if (!config.logoPosition || config.awaitInvalidation) await invalidation;
    closeModal();
    toast.success(
      `Successfully ${config.fixedUpdateSuccess ? "updated" : actionTextPast} ${orgType}`,
    );
    router.refresh();
  };
  const errorDetail = (error: unknown, action = actionText) =>
    config.rawErrorMessage
      ? error instanceof Error
        ? error.message
        : `Failed to update ${orgType}`
      : error instanceof ORPCError && error.code === "UNAUTHORIZED"
        ? `You are not authorized to ${action} this ${orgType}`
        : `Failed to ${action} ${orgType}`;
  const onError = (error: unknown) => toast.error(errorDetail(error));
  const partialSaveMessage = (step: "upload" | "update") =>
    `This ${label} was created, but ${step === "upload" ? "uploading its logo" : "saving its remaining changes"} failed.`;
  const savedRecoveryMessage = `This ${label} was saved, but the screen could not finish updating. Close this form, reload the page, and check the organization list before making more changes.`;
  const retryMessage =
    saveRecovery && typeof saveRecovery === "object"
      ? `${partialSaveMessage(saveRecovery.step)} ${saveRecovery.detail} ` +
        `Your entries are kept. Save Changes will retry the same ${label} (ID ${saveRecovery.orgId}).`
      : null;
  const crupdateOrg = useMutation(
    orpc.org.crupdate.mutationOptions(
      config.logoPosition ? {} : { onSuccess, onError },
    ),
  );

  const logoField = (
    <div className={fieldClass}>
      <div className="mb-3 text-sm font-medium text-black">Logo</div>
      <Controller
        control={form.control}
        name="logoUrl"
        render={({ field: { value } }) => {
          return (
            <div className="flex flex-col items-center gap-2">
              <Input
                type="file"
                accept="image/*"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;

                  const previewUrl = URL.createObjectURL(file);
                  setSelectedLogoFile(file);
                  setLogoPreviewUrl(previewUrl);
                }}
                disabled={isUploadingLogo}
              />
              {isUploadingLogo ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Spinner className="size-4" /> Uploading...
                </div>
              ) : (
                (logoPreviewUrl ?? value) && (
                  <DebouncedImage
                    src={logoPreviewUrl ?? value ?? ""}
                    alt={`${label} Logo`}
                    onImageFail={() => form.setValue("badImage", true)}
                    onImageSuccess={() => form.setValue("badImage", false)}
                  />
                )
              )}
            </div>
          );
        }}
      />
      <p className="text-xs text-destructive">
        {/* {form.formState.errors.aoLogo?.message} */}
      </p>
    </div>
  );

  return (
    <Dialog open={true} onOpenChange={() => closeModal()}>
      <DialogContent
        style={{ zIndex: Z_INDEX.HOW_TO_JOIN_MODAL }}
        className={cn(
          config.compactLayout
            ? "max-w-[90%] rounded-lg lg:max-w-[600px]"
            : "max-h-[90vh] max-w-[95%] overflow-y-auto rounded-lg sm:max-w-[90%] lg:max-w-[600px]",
        )}
      >
        <DialogHeader>
          <DialogTitle className="text-center">
            {org?.id || isEditingExisting ? "Edit" : "Add"} {label}
          </DialogTitle>
        </DialogHeader>

        <Form {...form}>
          <form
            onSubmit={(event) =>
              form.handleSubmit(
                async (data) => {
                  if (
                    submittingRef.current ||
                    createdOrgId.current === "unknown"
                  )
                    return;
                  // The API creates an organization when no ID is sent, so an
                  // edit waits for its record and the form to carry its ID.
                  if (
                    recordUnavailable ||
                    (isEditingExisting && data.id !== org?.id)
                  ) {
                    toast.error(recordMessage);
                    return;
                  }
                  if (isRegionEditor) {
                    if (sourceAccessDenied) {
                      toast.error(
                        "You are not authorized to update this region",
                      );
                      return;
                    }
                    // Let the API check unchanged-parent updates if the advisory
                    // source lookup is unavailable. Moves need verified access.
                    if (!isEditingRegion || data.parentId !== org?.parentId) {
                      if (!canChangeRegionParent) {
                        toast.error(
                          "Region access must be verified before changing the parent",
                        );
                        return;
                      }
                      if (parentsError || parentsPending) {
                        toast.error(
                          "Unable to load editable parent choices. Try again before changing the parent.",
                        );
                        return;
                      }
                      if (
                        !parents.some(
                          (parent) =>
                            parent.id === data.parentId && parent.isActive,
                        )
                      ) {
                        toast.error(
                          "You need editor or admin access to the selected Area or Territory",
                        );
                        return;
                      }
                    }
                  }
                  submittingRef.current = true;
                  setIsSubmitting(true);
                  let saved = false;
                  let step: "upload" | "update" = "update";
                  try {
                    // The stored review date is never sent back, so saving
                    // other fields can't undo a review recorded since.
                    const { lastAnnualReview: _, ...fields } = data;
                    const payload = {
                      ...fields,
                      ...(reviewConfirmed && {
                        lastAnnualReview: todayLocalIsoDate(),
                      }),
                      // Empty metadata is sent as null without saved Region metadata,
                      // including on create.
                      ...(isRegionEditor &&
                      org?.meta == null &&
                      data.meta &&
                      Object.keys(data.meta).length === 0
                        ? { meta: null }
                        : {}),
                      ...(!hasParent ? { parentId: undefined } : {}),
                      orgType,
                    };
                    if (config.logoPosition) {
                      let orgId = createdOrgId.current ?? data.id;
                      if (!orgId) {
                        const result = await crupdateOrg.mutateAsync(payload);
                        orgId = result.org?.id;
                        if (
                          typeof orgId !== "number" ||
                          !Number.isSafeInteger(orgId) ||
                          orgId <= 0
                        ) {
                          createdOrgId.current = "unknown";
                          setSaveRecovery("missing-id");
                          return;
                        }
                        createdOrgId.current = orgId;
                        form.setValue("id", orgId);
                      }
                      let logoUrl: string | undefined;
                      if (selectedLogoFile && orgId) {
                        step = "upload";
                        setIsUploadingLogo(true);
                        logoUrl = await uploadLogo({
                          file: selectedLogoFile,
                          orgId,
                        });
                      }
                      step = "update";
                      await crupdateOrg.mutateAsync({
                        ...payload,
                        id: orgId,
                        ...(logoUrl ? { logoUrl } : {}),
                      });
                      saved = true;
                      setSaveCompleted(true);
                      setSaveRecovery(null);
                      await onSuccess();
                    } else {
                      await crupdateOrg.mutateAsync(payload);
                    }
                  } catch (error) {
                    if (config.logoPosition) {
                      if (saved) {
                        setSaveRecovery("saved");
                        toast.error(savedRecoveryMessage);
                      } else if (typeof createdOrgId.current === "number") {
                        const detail = errorDetail(error, "update");
                        toast.error(`${partialSaveMessage(step)} ${detail}`);
                        setSaveRecovery({
                          step,
                          detail,
                          orgId: createdOrgId.current,
                        });
                      } else onError(error);
                    }
                    if (config.submitErrorToast)
                      toast.error(`Failed to update ${orgType}`);
                  } finally {
                    setIsUploadingLogo(false);
                    setIsSubmitting(false);
                    if (!saved) submittingRef.current = false;
                  }
                },
                () => {
                  if (config.validationToast)
                    toast.error(`Failed to update ${orgType}`);
                  setIsSubmitting(false);
                },
              )(event)
            }
            className="space-y-4"
          >
            <div className="flex flex-wrap">
              <div className={fieldClass}>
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
              <div className={fieldClass}>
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

              {hasParent && (
                <div className={fieldClass}>
                  <FormField
                    control={form.control}
                    name="parentId"
                    render={({ field }) => (
                      <FormItem
                        key={`${parentTypes.join("-")}-${String(field.value ?? "new")}`}
                      >
                        <FormLabel>{parentLabel}</FormLabel>
                        {config.parentControl === "combobox" ? (
                          <VirtualizedCombobox
                            value={field.value?.toString()}
                            options={parentOptions
                              .filter((org) =>
                                parentTypes.includes(org.orgType),
                              )
                              .map((region) => ({
                                value: region.id.toString(),
                                label: `${region.name}${region.isActive ? "" : " (inactive)"}`,
                              }))}
                            searchPlaceholder={config.parentPlaceholder}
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
                        ) : (
                          <Select
                            value={field.value?.toString()}
                            onValueChange={(value) =>
                              field.onChange(Number(value))
                            }
                            defaultValue={field.value?.toString()}
                            data-testid={config.parentTestId}
                            disabled={parentChangeDisabled}
                          >
                            <SelectTrigger>
                              <SelectValue
                                placeholder={config.parentPlaceholder}
                              />
                            </SelectTrigger>
                            <SelectContent>
                              {isEditingRegion &&
                                org?.parentId != null &&
                                !parentOptions.some(
                                  (parent) => parent.id === org.parentId,
                                ) && (
                                  <SelectItem value={org.parentId.toString()}>
                                    {currentParentPending
                                      ? "Loading current parent…"
                                      : "Current parent"}
                                  </SelectItem>
                                )}
                              {parentTypes.length > 1
                                ? parentTypes.map((parentType) => {
                                    const group = parentOptions.filter(
                                      (parent) => parent.orgType === parentType,
                                    );
                                    if (group.length === 0) return null;
                                    return (
                                      <SelectGroup key={parentType}>
                                        <SelectLabel>
                                          {
                                            orgTypeDisplay[parentType]
                                              .pluralLabel
                                          }
                                        </SelectLabel>
                                        {group.map(renderParentItem)}
                                      </SelectGroup>
                                    );
                                  })
                                : parentOptions.map(renderParentItem)}
                            </SelectContent>
                          </Select>
                        )}
                        {isRegionEditor && (
                          <p className="text-sm text-muted-foreground">
                            {parentHelp}
                          </p>
                        )}
                        {isEditingRegion &&
                          !recordUnavailable &&
                          !sourceAccessDenied &&
                          org?.parentId != null &&
                          field.value !== org.parentId && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isSubmitting}
                              onClick={() => field.onChange(org.parentId)}
                            >
                              Keep current parent
                            </Button>
                          )}
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              )}
              {config.logoPosition === "afterParent" && logoField}
              <div className={fieldClass}>
                <FormField
                  control={form.control}
                  name="website"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Website</FormLabel>
                      <FormControl>
                        <Input
                          placeholder="Website"
                          {...field}
                          value={field.value ?? ""}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <div className={fieldClass}>
                <FormField
                  control={form.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Email</FormLabel>
                      <FormControl>
                        <Input
                          placeholder="Email"
                          {...field}
                          value={field.value ?? ""}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <div className={fieldClass}>
                <FormField
                  control={form.control}
                  name="phone"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Phone</FormLabel>
                      <FormControl>
                        <Input
                          placeholder="Phone"
                          type="tel"
                          {...field}
                          value={field.value ?? ""}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <div className={fieldClass}>
                <FormField
                  control={form.control}
                  name="twitter"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Twitter</FormLabel>
                      <FormControl>
                        <Input
                          placeholder="Twitter"
                          {...field}
                          value={field.value ?? ""}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <div className={fieldClass}>
                <FormField
                  control={form.control}
                  name="facebook"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Facebook</FormLabel>
                      <FormControl>
                        <Input
                          placeholder="Facebook"
                          {...field}
                          value={field.value ?? ""}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <div className={fieldClass}>
                <FormField
                  control={form.control}
                  name="instagram"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Instagram</FormLabel>
                      <FormControl>
                        <Input
                          placeholder="Instagram"
                          {...field}
                          value={field.value ?? ""}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              {config.defaultLocation && isEditing && (
                <div className={fieldClass}>
                  <FormField
                    control={form.control}
                    name="defaultLocationId"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Default Location</FormLabel>
                        <Select
                          value={
                            field.value == null ? "none" : String(field.value)
                          }
                          onValueChange={(value) =>
                            field.onChange(
                              value === "none" ? null : Number(value),
                            )
                          }
                        >
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue placeholder="No default" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent className="max-w-[calc(100vw-2rem)]">
                            <SelectItem value="none">No default</SelectItem>
                            {storedDefaultLocationId != null &&
                              !savedDefaultInList && (
                                <SelectItem
                                  value={String(storedDefaultLocationId)}
                                >
                                  {`Current default (#${storedDefaultLocationId})`}
                                </SelectItem>
                              )}
                            {unavailableDraftLocationId != null && (
                              <SelectItem
                                value={String(unavailableDraftLocationId)}
                              >
                                {`Unavailable selection (#${unavailableDraftLocationId})`}
                              </SelectItem>
                            )}
                            {activeRegionLocations.map((location) => (
                              <SelectItem
                                key={location.id}
                                value={String(location.id)}
                              >
                                {defaultLocationLabel(location)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {locationListError && (
                          <p
                            role="alert"
                            className="flex items-center gap-1 text-xs text-destructive"
                          >
                            Could not load locations.
                            <button
                              type="button"
                              className="underline"
                              onClick={() => void refetchLocationList()}
                            >
                              Retry
                            </button>
                          </p>
                        )}
                        <p className="text-xs text-muted-foreground">
                          Slack suggests this location for new unscheduled
                          events and new event series. Changing it won’t move
                          existing events or event series.
                        </p>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              )}
              {config.locationDescription && (
                <div className={fieldClass}>
                  <FormField
                    control={form.control}
                    name="meta.region_location_short_description"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Short Location Description</FormLabel>
                        <FormControl>
                          <Input
                            placeholder="e.g. Denver, CO"
                            {...field}
                            value={field.value ?? ""}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              )}
              {config.passwordVault && (
                <div className="mb-4 w-full px-2">
                  <FormField
                    control={form.control}
                    name="meta.password_vault_enabled"
                    render={({ field }) => (
                      <FormItem>
                        <PasswordVaultField
                          checked={field.value === true}
                          savedEnabled={
                            org?.meta?.password_vault_enabled === true
                          }
                          onChange={(value, confirmed) => {
                            vaultDraft.current = confirmed ? value : undefined;
                            field.onChange(value);
                            if (!confirmed) {
                              form.resetField("meta.password_vault_enabled", {
                                defaultValue: value,
                              });
                            }
                          }}
                        />
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              )}
              <div className={fieldClass}>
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
              {config.logoPosition === "afterStatus" && logoField}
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
              {isEditing && (
                <div className="mb-4 w-full px-2">
                  <AnnualReviewField
                    checked={reviewConfirmed}
                    onCheckedChange={setReviewConfirmed}
                    lastAnnualReview={org.lastAnnualReview}
                  />
                </div>
              )}
              <div
                className={
                  config.devFakeData
                    ? "mb-4 flex w-full flex-col px-2"
                    : "mb-4 w-full px-2"
                }
              >
                {!isRegionEditor && recordUnavailable && (
                  <p role="status" className="mb-4 text-sm">
                    {recordMessage}
                  </p>
                )}
                {saveRecovery && (
                  <p role="status" className="mb-4 text-sm">
                    {saveRecovery === "missing-id"
                      ? `This ${label} may have been created, but its ID was not returned. Close this form, reload the page, and check the organization list before trying again. Saving is disabled to avoid creating a duplicate.`
                      : saveRecovery === "saved"
                        ? savedRecoveryMessage
                        : retryMessage}
                  </p>
                )}
                <div
                  className={
                    config.compactLayout
                      ? "flex space-x-4 pt-4"
                      : "flex flex-col space-y-2 pt-4 sm:flex-row sm:space-y-0 sm:space-x-4"
                  }
                >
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
                    disabled={
                      isSubmitting ||
                      saveCompleted ||
                      saveRecovery === "missing-id" ||
                      saveRecovery === "saved" ||
                      recordUnavailable ||
                      sourceAccessDenied
                    }
                  >
                    {isSubmitting ? (
                      <div className="flex items-center gap-2">
                        Saving... <Spinner className="size-4" />
                      </div>
                    ) : (
                      "Save Changes"
                    )}
                  </Button>
                  {config.devFakeData && !isProd ? (
                    <Button
                      type="button"
                      className="w-full bg-black hover:bg-black/80"
                      onClick={() => {
                        const activeParents = parentOptions.filter(
                          (parent) => parent.isActive,
                        );
                        form.setValue("name", `Fake ${label}`);
                        form.setValue(
                          "parentId",
                          activeParents[
                            Math.floor(Math.random() * activeParents.length)
                          ]?.id ?? -1,
                        );
                        form.setValue("website", `https://fake${orgType}.com`);
                        form.setValue("email", `fake${orgType}@example.com`);
                        form.setValue("twitter", `@fake${orgType}`);
                        form.setValue(
                          "facebook",
                          `https://facebook.com/fake${orgType}`,
                        );
                        form.setValue(
                          "instagram",
                          `https://instagram.com/fake${orgType}`,
                        );
                        form.setValue("isActive", true);
                        form.setValue(
                          "description",
                          `Fake ${label} description`,
                        );
                      }}
                    >
                      (DEV) Fake data
                    </Button>
                  ) : null}
                </div>
                {showDeactivateButton && (
                  <div className="flex space-x-4 pt-4">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        closeModal();
                        openModal(ModalType.ADMIN_DELETE_CONFIRMATION, {
                          id: org?.id ?? -1,
                          type: DeleteType.ORG,
                          orgType,
                        });
                      }}
                      className="w-full"
                    >
                      Deactivate {label}
                    </Button>
                  </div>
                )}
              </div>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
