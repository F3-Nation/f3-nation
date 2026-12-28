import { Z_INDEX } from "@acme/shared/app/constants";
import { cn } from ".";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./dialog";

import { ImageWithFallback } from "./image-with-fallback";

export const FullImageModal = ({
  data,
  closeModal,
}: {
  closeModal: () => void;
  data: { title: string; src: string; fallbackSrc: string; alt: string };
}) => {
  return (
    <Dialog open={true} onOpenChange={() => closeModal()}>
      <DialogContent
        style={{ zIndex: Z_INDEX.HOW_TO_JOIN_MODAL }}
        className={cn(`max-w-[90%] rounded-lg lg:max-w-[600px]`)}
      >
        <DialogHeader>
          <DialogTitle className="px-8 text-center">{data.title}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col items-center">
          <ImageWithFallback
            src={data.src}
            fallbackSrc={data.fallbackSrc}
            alt={data.alt}
            className="max-h-[70vh] w-auto rounded-lg"
          />
        </div>
      </DialogContent>
    </Dialog>
  );
};
