import type { ComponentProps } from "react";

import { cn } from "@acme/ui";
import { Input } from "@acme/ui/input";

/** An input that looks greyed out when `locked`, and still allows copying. */
export function ProfileInput({
  locked,
  className,
  ...props
}: ComponentProps<typeof Input> & { locked: boolean }) {
  return (
    <Input
      {...props}
      readOnly={locked}
      className={cn(
        locked && "cursor-text bg-muted text-muted-foreground",
        className,
      )}
    />
  );
}
