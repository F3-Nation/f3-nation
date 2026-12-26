import type { EditAOAndLocationType } from "@acme/validators/request-schemas";
import { Form, useForm } from "@acme/ui/form";
import { EditAOAndLocationSchema } from "@acme/validators/request-schemas";

import type { DataType, ModalType } from "~/utils/store/modal";
import { FormDebugData } from "~/app/_components/forms/dev-debug-component";
import { ContactDetailsForm } from "~/app/_components/forms/form-inputs/contact-details-form";
import { BaseModal } from "~/app/_components/modal/base-modal";
import { isProduction } from "@acme/shared/common/constants";
import { toast } from "@acme/ui/toast";
import { mapStore, markerDraftToastId } from "~/utils/store/map";
import { client } from "~/orpc/client";
import { getQueryClient, orpc } from "~/orpc/react";
import { AODetailsForm } from "../../forms/form-inputs/ao-details-form";
import { LocationDetailsForm } from "../../forms/form-inputs/location-details-form";
import { SubmitSection } from "../../forms/submit-section";

export const EditAoAndLocationModal = ({
  data,
}: {
  data: DataType[ModalType.EDIT_AO_AND_LOCATION];
}) => {
  const { markerDraft, ...defaultValues } = data;
  const form = useForm({
    schema: EditAOAndLocationSchema,
    defaultValues,
    mode: "onBlur",
  });

  const handleSubmission = async (values: EditAOAndLocationType) => {
    const result = await client.request.submitEditAOAndLocationRequest(values);
    if (result.status !== "approved") return result;

    const {
      originalLocationId: id,
      locationLat: lat,
      locationLng: lng,
    } = values;
    if (lat == null || lng == null) return result;
    const saved = mapStore.get("savedLocationMarkers");
    if (!markerDraft && !saved[id]) return result;

    // Each drag creates a new object, even when it lands at the same point.
    // A correction in the form still belongs to the original draft.
    const drafts = mapStore.get("modifiedLocationMarkers");
    if (markerDraft && drafts[id] !== markerDraft) return result;

    // The editor reads location details separately from the map dataset.
    const queryClient = getQueryClient();
    const queryKey = orpc.map.location.locationWorkout.queryKey({
      input: { locationId: id },
    });
    void queryClient.cancelQueries({ queryKey, exact: true });
    queryClient.setQueryData(queryKey, (data) =>
      data?.location
        ? { ...data, location: { ...data.location, lat, lon: lng } }
        : data,
    );

    const remaining = { ...drafts };
    if (markerDraft) delete remaining[id];
    mapStore.setState({
      modifiedLocationMarkers: remaining,
      savedLocationMarkers: { ...saved, [id]: { lat, lng } },
    });
    if (markerDraft) toast.dismiss(markerDraftToastId(id));
    return result;
  };

  return (
    <BaseModal title="Edit AO Details">
      <Form {...form}>
        <form className="w-[inherit] overflow-x-hidden p-0.5">
          {!isProduction && <FormDebugData />}
          <AODetailsForm<EditAOAndLocationType> />
          <LocationDetailsForm<EditAOAndLocationType> />
          <ContactDetailsForm<EditAOAndLocationType> />
          <SubmitSection<EditAOAndLocationType>
            mutationFn={handleSubmission}
            text="Update AO and Location"
          />
        </form>
      </Form>
    </BaseModal>
  );
};
