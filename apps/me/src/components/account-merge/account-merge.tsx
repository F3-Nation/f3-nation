"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@acme/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@acme/ui/card";
import { ConfirmRemoveDialog } from "@/components/confirm-remove-dialog";
import type {
  MergeAction,
  MergeActionResult,
  MergeRequest,
  MergeSummary,
} from "@/lib/merge-request";
import { isEmailProven, isSlackBlocking } from "@/lib/merge-request";
import { DateTime } from "./date-time";
import { EmailCard } from "./email-card";
import { movedLines, Preview } from "./preview";
import { StartForm } from "./start-form";

interface AccountMergeProps {
  email: string;
  initialRequest: MergeRequest | null;
}

const ask = async (body: MergeAction): Promise<MergeActionResult> => {
  try {
    const response = await fetch("/api/account-merge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await response.json()) as MergeActionResult;
  } catch {
    return { error: "unavailable" };
  }
};

const describeError = (
  result: Extract<MergeActionResult, { error: string }>,
) => {
  if (result.error === "refused" && result.message)
    return result.emails?.length
      ? `${result.message} (${result.emails.join(", ")})`
      : result.message;
  if (result.error === "unauthorized")
    return "You are signed out. Reload the page to sign in again.";
  if (result.error === "invalid")
    return "Check what you entered and try again.";
  return "We couldn't reach F3 Nation. Try again in a moment.";
};

const CLOSED: Record<Exclude<MergeRequest["status"], "open">, string> = {
  completed:
    "Your last merge is done, and the old accounts are deleted. Never use their emails to sign in to F3 or Slack again.",
  cancelled: "You cancelled your last request. No account was changed.",
  declined:
    "Someone who reads one of the old emails declined your last request, so no account was changed. You can't list that email again until F3 Nation clears it. If it is your email, contact F3 Nation support.",
  expired:
    "Your last request expired after 14 days. No account was changed. You can start a new one.",
};

function Done({ email, summary }: { email: string; summary: MergeSummary }) {
  const moved = movedLines(summary);
  const old = summary.oldAccounts.map((account) => account.email);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Your accounts are merged</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm [overflow-wrap:anywhere]">
        {moved.length > 0 && (
          <>
            <p>This moved to your account:</p>
            <ul className="list-disc space-y-1 pl-5">
              {moved.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </>
        )}
        <p className="rounded-md border border-destructive/50 p-3">
          <strong>
            Never use {old.join(", ")} to sign in to F3 or Slack again.
          </strong>{" "}
          Use {email} everywhere.
        </p>
        <Button asChild>
          <Link href="/profile">Go to your profile</Link>
        </Button>
      </CardContent>
    </Card>
  );
}

/** Takes the signed-in user from listing old emails to the finished merge. */
export function AccountMerge({ email, initialRequest }: AccountMergeProps) {
  const [request, setRequest] = useState(initialRequest);
  const [done, setDone] = useState<MergeSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<"merge" | "cancel" | null>(null);

  // A hold ends with nothing happening on the page, and the API then adds the
  // email to the summary, so the request is read again at that moment.
  useEffect(() => {
    if (request?.status !== "open") return;
    const ends = request.emails
      .filter((row) => row.status === "override_hold" && row.holdUntil)
      .map((row) => Date.parse(row.holdUntil ?? ""))
      .filter((end) => end > Date.now());
    if (ends.length === 0) return;
    const timer = setTimeout(
      () =>
        void ask({ action: "read" }).then((result) =>
          // Without an answer, drawing again still shows the hold has ended.
          setRequest((current) =>
            "error" in result ? current && { ...current } : result.request,
          ),
        ),
      Math.min(...ends) - Date.now() + 1000,
    );
    return () => clearTimeout(timer);
  }, [request]);

  const act = async (body: MergeAction) => {
    setBusy(true);
    setError(null);
    const result = await ask(body);
    if ("error" in result) {
      setError(describeError(result));
      // The refusal can come from a change made elsewhere, and a call without an
      // answer can still have gone through. The request itself says which.
      const now = await ask({ action: "read" });
      if (!("error" in now)) {
        setRequest(now.request);
        if (body.action === "merge") {
          // A request started in another tab since says nothing about this one.
          if (now.request?.id !== body.requestId)
            setError(
              "We couldn't confirm your merge. We email you when one finishes.",
            );
          else if (now.request.status === "completed") setError(null);
        }
      }
    } else {
      setRequest(result.request);
      if (result.summary) setDone(result.summary);
    }
    setBusy(false);
  };

  const alert = error && (
    <p
      role="alert"
      className="rounded-md border border-destructive p-3 text-sm [overflow-wrap:anywhere]"
    >
      {error}
    </p>
  );

  if (done) return <Done email={email} summary={done} />;

  if (request?.status !== "open")
    return (
      <>
        {request && (
          <p role="status" className="rounded-md border p-3 text-sm">
            {CLOSED[request.status]}
          </p>
        )}
        {alert}
        <StartForm
          email={email}
          busy={busy}
          onStart={(oldEmails) => void act({ action: "create", oldEmails })}
        />
      </>
    );

  const requestId = request.id;
  const slack = request.emails.flatMap((row) => row.slack ?? []);
  const allProven = request.emails.every((row) => isEmailProven(row));
  const onlyWaiting = request.emails.every(
    (row) => isEmailProven(row) || row.status === "override_hold",
  );
  const slackBlocks = slack.some(isSlackBlocking);

  return (
    <>
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          Merge your F3 accounts
        </h1>
        <p className="text-sm [overflow-wrap:anywhere] text-muted-foreground">
          You keep <strong>{email}</strong>. Prove each old email below, then
          merge. This request expires on <DateTime value={request.expiresAt} />.
        </p>
      </div>
      {alert}
      {request.emails.map((row) => (
        <EmailCard
          key={row.email}
          row={row}
          busy={busy}
          onSendCode={() =>
            void act({ action: "sendCode", requestId, email: row.email })
          }
          onVerify={(code) =>
            void act({
              action: "verifyCode",
              requestId,
              email: row.email,
              code,
            })
          }
        />
      ))}
      {slackBlocks && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void act({ action: "refreshSlack", requestId })}
        >
          Check Slack again
        </Button>
      )}
      {request.summary && (
        <Preview summary={request.summary} partial={!allProven} />
      )}
      <div className="space-y-3">
        {(!allProven || slackBlocks) && (
          <p id="merge-blocked" className="text-sm text-muted-foreground">
            {allProven
              ? "You can merge once no Slack profile uses an old email."
              : onlyWaiting
                ? "You can merge once the hold on every old email has ended."
                : "You can merge once every old email is proven."}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="destructive"
            disabled={busy || !allProven || slackBlocks}
            aria-describedby={
              !allProven || slackBlocks ? "merge-blocked" : undefined
            }
            onClick={() => setConfirming("merge")}
          >
            {busy ? "One moment…" : "Merge accounts"}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => setConfirming("cancel")}
          >
            Cancel request
          </Button>
        </div>
      </div>
      <ConfirmRemoveDialog
        open={confirming === "merge"}
        title="Merge these accounts?"
        description={`This deletes ${request.emails.map((row) => row.email).join(", ")} and moves everything listed to ${email}. It can't be undone.`}
        actionText="Merge accounts"
        onOpenChange={(open) => !open && setConfirming(null)}
        onConfirm={() => void act({ action: "merge", requestId })}
      />
      <ConfirmRemoveDialog
        open={confirming === "cancel"}
        title="Cancel this request?"
        description="No account is changed. Codes we sent stop working, and you can start again later."
        cancelText="Keep it"
        actionText="Cancel request"
        onOpenChange={(open) => !open && setConfirming(null)}
        onConfirm={() => void act({ action: "cancel", requestId })}
      />
    </>
  );
}
