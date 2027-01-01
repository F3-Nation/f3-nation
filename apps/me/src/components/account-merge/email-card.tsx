"use client";

import { useState } from "react";
import { Badge } from "@acme/ui/badge";
import { Button } from "@acme/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@acme/ui/card";
import { Input } from "@acme/ui/input";
import { Label } from "@acme/ui/label";
import type { MergeEmail } from "@/lib/merge-request";
import { isEmailProven } from "@/lib/merge-request";
import { DateTime } from "./date-time";

interface EmailCardProps {
  row: MergeEmail;
  busy: boolean;
  onSendCode: () => void;
  onVerify: (code: string) => void;
}

type SlackProfile = NonNullable<MergeEmail["slack"]>[number];

function SlackStatus({
  profile,
  email,
}: {
  profile: SlackProfile;
  email: string;
}) {
  const workspace = profile.workspace ?? "a Slack workspace";
  const messages: Record<SlackProfile["status"], string> = {
    clear: `Slack: ${workspace} is ready.`,
    holds_email: `Slack: in ${workspace}, your profile “${profile.userName}” still uses ${email}. Open that workspace and change the email in your Slack account settings, or deactivate that Slack account. Then press “Check Slack again”.`,
    could_not_check: `Slack: we can't read ${workspace}, so we couldn't check “${profile.userName}”. This doesn't stop the merge. If that profile uses ${email}, change it.`,
    check_failed: `Slack: ${workspace} didn't answer. Press “Check Slack again” in a minute.`,
  };
  return (
    <li
      className={
        profile.status === "holds_email" || profile.status === "check_failed"
          ? "rounded-md border border-destructive/50 p-3"
          : "text-muted-foreground"
      }
    >
      {messages[profile.status]}
    </li>
  );
}

/** One old email: how far proving it has got, and what to do next. */
export function EmailCard({ row, busy, onSendCode, onVerify }: EmailCardProps) {
  const [code, setCode] = useState("");
  const proven = isEmailProven(row);
  const onHold = row.status === "override_hold" && !proven;
  const id = `code-${row.email}`;

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <CardTitle className="text-base [overflow-wrap:anywhere]">
          {row.email}
        </CardTitle>
        <Badge variant={proven ? "secondary" : "outline"}>
          {proven ? "Proven" : onHold ? "On hold" : "Not proven yet"}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {onHold && row.holdUntil && (
          <p>
            F3 Nation confirmed this email for you. You can merge after{" "}
            <DateTime value={row.holdUntil} />.
          </p>
        )}
        {!proven && !onHold && !row.codeExpiresAt && (
          <>
            <p>We&apos;ll email a 6-digit code to this address.</p>
            <Button disabled={busy} onClick={onSendCode}>
              Send code
            </Button>
          </>
        )}
        {!proven && !onHold && row.codeExpiresAt && (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              onVerify(code.trim());
              setCode("");
            }}
          >
            <p>
              We sent a code to this address. It works until{" "}
              <DateTime value={row.codeExpiresAt} timeOnly />.
            </p>
            <div className="space-y-2">
              <Label htmlFor={id}>6-digit code</Label>
              <Input
                id={id}
                className="max-w-40"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                disabled={busy || !/^\d{6}$/.test(code.trim())}
              >
                Enter code
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={onSendCode}
              >
                Send a new code
              </Button>
            </div>
          </form>
        )}
        {proven && !row.slack?.length && (
          <p className="text-muted-foreground">
            This email is yours. There is nothing left to do for it.
          </p>
        )}
        {row.slack && row.slack.length > 0 && (
          <ul className="space-y-2 [overflow-wrap:anywhere]">
            {row.slack.map((profile, index) => (
              <SlackStatus key={index} profile={profile} email={row.email} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
