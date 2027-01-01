import { FormSkeleton } from "@acme/ui/page-skeleton";

export default function Loading() {
  return (
    <div className="mx-auto max-w-2xl p-4 pb-12">
      <FormSkeleton fields={3} />
    </div>
  );
}
