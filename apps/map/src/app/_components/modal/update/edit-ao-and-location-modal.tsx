import type { EditAOAndLocationType } from "@acme/validators/request-schemas";
import { Form, useForm } from "@acme/ui/form";
import { EditAOAndLocationSchema } from "@acme/validators/request-schemas";

import type { DataType, ModalType } from "~/utils/store/modal";
import { FormDebugData } from "~/app/_components/forms/dev-debug-component";
import { ContactDetailsForm } from "~/app/_components/forms/form-inputs/contact-details-form";
import { BaseModal } from "~/app/_components/modal/base-modal";
import { isProduction } from "@acme/shared/common/constants";
import { mapStore } from "~/utils/store/map";
import { applyMarkerPosition } from "~/utils/marker-positions";
import { client } from "~/orpc/client";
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
    const {
      originalLocationId: id,
      locationLat: lat,
      locationLng: lng,
    } = values;
    if (lat == null || lng == null) return result;

    const drafts = mapStore.get("modifiedLocationMarkers");
    const current = drafts[id];
    if (
      result.status === "pending" &&
      markerDraft &&
      (!current || current.dragId === markerDraft.dragId)
    ) {
      mapStore.setState({
        modifiedLocationMarkers: {
          ...drafts,
          [id]: { ...markerDraft, requestId: result.updateRequest.id },
        },
      });
    } else if (result.status === "approved") {
      applyMarkerPosition(id, { lat, lng }, markerDraft);
    }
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
