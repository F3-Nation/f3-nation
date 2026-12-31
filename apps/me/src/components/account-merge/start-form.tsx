"use client";

import { useState } from "react";
import { Button } from "@acme/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@acme/ui/card";
import { Input } from "@acme/ui/input";
import { Label } from "@acme/ui/label";
import { MAX_OLD_EMAILS } from "@/lib/merge-request";

interface StartFormProps {
  email: string;
  busy: boolean;
  onStart: (oldEmails: string[]) => void;
}

/** Asks which accounts to merge into the signed-in one. */
export function StartForm({ email, busy, onStart }: StartFormProps) {
  const [oldEmails, setOldEmails] = useState([""]);
  const filled = oldEmails.map((value) => value.trim()).filter(Boolean);
  const change = (index: number, value: string) =>
    setOldEmails(oldEmails.map((old, i) => (i === index ? value : old)));

  return (
    <Card>
      <CardHeader>
        <CardTitle>Merge your F3 accounts</CardTitle>
        <CardDescription className="[overflow-wrap:anywhere]">
          Do you have F3 accounts under other emails? Move their workouts, roles
          and achievements to this one. You are signed in as{" "}
          <strong>{email}</strong>, and that is the account you keep. If you
          want to keep another one, sign out and sign in with its email first.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            onStart(filled);
          }}
        >
          {oldEmails.map((value, index) => (
            <div key={index} className="space-y-2">
              <Label htmlFor={`old-email-${index}`}>
                {index === 0 ? "Old email" : `Old email ${index + 1}`}
              </Label>
              <div className="flex gap-2">
                <Input
                  id={`old-email-${index}`}
                  type="email"
                  autoComplete="off"
                  value={value}
                  onChange={(event) => change(index, event.target.value)}
                />
                {oldEmails.length > 1 && (
                  <Button
                    type="button"
                    variant="outline"
                    aria-label={`Remove old email ${index + 1}`}
                    onClick={() =>
                      setOldEmails(oldEmails.filter((_, i) => i !== index))
                    }
                  >
                    Remove
                  </Button>
                )}
              </div>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            {oldEmails.length < MAX_OLD_EMAILS && (
              <Button
                type="button"
                variant="outline"
                onClick={() => setOldEmails([...oldEmails, ""])}
              >
                Add another email
              </Button>
            )}
            <Button type="submit" disabled={busy || filled.length === 0}>
              {busy ? "One moment…" : "Continue"}
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">
            Nothing changes yet. Next, you prove that each old email is yours
            with a code we send to it, and you see what will move before you
            merge.
          </p>
        </form>
      </CardContent>
    </Card>
  );
}
