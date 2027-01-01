"use client";

import type { ReactNode } from "react";
import { useRef, useState } from "react";

import { Button } from "@acme/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@acme/ui/dialog";
import { Label } from "@acme/ui/label";
import { Textarea } from "@acme/ui/textarea";

/** Asks why before an admin action, and stays open when it is refused. */
export const ReasonDialog = ({
  title,
  description,
  confirmText,
  onConfirm,
  onClose,
}: {
  title: string;
  description: ReactNode;
  confirmText: string;
  onConfirm: (reason: string) => Promise<unknown>;
  onClose: () => void;
}) => {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  // Radix returns the focus only to a dialog's own trigger, and this has none.
  const opener = useRef<Element | null>(null);

  const confirm = async () => {
    setPending(true);
    setError(undefined);
    try {
      await onConfirm(reason.trim());
      onClose();
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : "That didn't work. Try again.",
      );
      setPending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        onOpenAutoFocus={() => {
          opener.current = document.activeElement;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (opener.current instanceof HTMLElement) opener.current.focus();
        }}
      >
        <DialogHeader>
          {/* Room for the close button, which lies over the corner. */}
          <DialogTitle className="pr-8 text-left leading-snug">
            {title}
          </DialogTitle>
          <DialogDescription asChild>
            <div className="flex flex-col gap-2 text-left break-words">
              {description}
            </div>
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void confirm();
          }}
        >
          <div className="flex flex-col gap-2">
            <Label htmlFor="merge-reason">Reason</Label>
            <Textarea
              id="merge-reason"
              required
              maxLength={1000}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
            <p className="text-sm text-muted-foreground">
              Saved with your name and the time.
            </p>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !reason.trim()}>
              {pending ? "Saving…" : confirmText}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
