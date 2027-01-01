"use client";

import { useState } from "react";

import { Badge } from "@acme/ui/badge";
import { Button } from "@acme/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@acme/ui/card";
import { toast } from "@acme/ui/toast";

import { invalidateQueries, orpc, useMutation, useQuery } from "~/orpc/react";
import type { RouterOutputs } from "~/orpc/types";
import { ActionNote, DateTime, ListShell, PAGE_SIZE } from "./list-shell";
import { ReasonDialog } from "./reason-dialog";

type MergeRequest =
  RouterOutputs["accountMerge"]["adminList"]["requests"][number];
type MergeEmail = MergeRequest["emails"][number];

const emailStatus = ({ status, holdUntil }: MergeEmail) => {
  if (status === "awaiting_code") return "Waiting for its code";
  if (status === "verified") return "Proven";
  if (status === "declined") return "Declined";
  return holdUntil && new Date(holdUntil) > new Date()
    ? "On hold after an override"
    : "Overridden, hold over";
};

export const MergeRequests = ({
  status,
  search,
}: {
  status: "open" | "declined" | "expired";
  search: string;
}) => {
  const [pageIndex, setPageIndex] = useState(0);
  const [asking, setAsking] = useState<{
    action: "override" | "clear";
    request: MergeRequest;
    email: MergeEmail;
  }>();
  const query = useQuery(
    orpc.accountMerge.adminList.queryOptions({
      input: { status, search, pageIndex, pageSize: PAGE_SIZE },
      // The list shows its own error, with a way to try again.
      throwOnError: false,
    }),
  );
  const onSuccess = async () => {
    toast.success("Saved");
    await invalidateQueries("accountMerge");
  };
  const override = useMutation(
    orpc.accountMerge.adminOverrideEmail.mutationOptions({ onSuccess }),
  );
  const clear = useMutation(
    orpc.accountMerge.adminClearDecline.mutationOptions({ onSuccess }),
  );

  return (
    <ListShell
      query={query}
      empty={`No ${status} merge requests${search ? " match this email" : ""}.`}
      page={pageIndex}
      onPage={setPageIndex}
    >
      <ul className="flex flex-col gap-4">
        {query.data?.requests.map((request) => (
          <li key={request.id}>
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base break-words">
                  Request {request.id}: keep {request.keptEmail}
                  {request.keptF3Name && ` (${request.keptF3Name})`}
                </CardTitle>
                <p className="text-sm text-muted-foreground">
                  Made <DateTime value={request.created} />.{" "}
                  {status === "expired" ? "Expired" : "Expires"}{" "}
                  <DateTime value={request.expiresAt} />.
                </p>
              </CardHeader>
              <CardContent>
                <ul className="flex flex-col divide-y">
                  {request.emails.map((email) => (
                    <li
                      key={email.id}
                      className="flex flex-col gap-3 py-3 sm:flex-row sm:items-start sm:justify-between"
                    >
                      <div className="flex min-w-0 flex-col items-start gap-1">
                        <p className="max-w-full font-medium break-words">
                          {email.email}
                        </p>
                        <Badge variant="outline">{emailStatus(email)}</Badge>
                        <p className="text-sm text-muted-foreground">
                          Codes sent: {email.codesSent}
                        </p>
                        {!email.accountExists && (
                          <p className="text-sm text-muted-foreground">
                            This account no longer exists.
                          </p>
                        )}
                        {email.declinedAt && (
                          <p className="text-sm text-muted-foreground">
                            Declined <DateTime value={email.declinedAt} />
                          </p>
                        )}
                        {email.override && (
                          <ActionNote
                            what="Overridden"
                            action={email.override}
                          />
                        )}
                        {email.status === "override_hold" &&
                          email.holdUntil && (
                            <p className="text-sm text-muted-foreground">
                              Hold ends <DateTime value={email.holdUntil} />
                            </p>
                          )}
                        {email.declineCleared && (
                          <ActionNote
                            what="Decline cleared"
                            action={email.declineCleared}
                          />
                        )}
                      </div>
                      {request.status === "open" &&
                        email.status === "awaiting_code" &&
                        email.accountExists && (
                          <Button
                            variant="outline"
                            aria-label={`Override ${email.email}`}
                            onClick={() =>
                              setAsking({ action: "override", request, email })
                            }
                          >
                            Override
                          </Button>
                        )}
                      {email.declinedAt && !email.declineCleared && (
                        <Button
                          variant="outline"
                          aria-label={`Clear decline of ${email.email}`}
                          onClick={() =>
                            setAsking({ action: "clear", request, email })
                          }
                        >
                          Clear decline
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
      {asking?.action === "override" && (
        <ReasonDialog
          title="Accept this email without its code?"
          description={
            <>
              <p>
                In 72 hours, {asking.request.keptEmail} can merge the account
                for {asking.email.email} into theirs and delete it. That
                can&apos;t be undone.
              </p>
              <p>
                First make sure that both accounts belong to the same person.
                Both emails are told now, and whoever reads {asking.email.email}{" "}
                can stop it.
              </p>
            </>
          }
          confirmText="Start the 72-hour hold"
          onConfirm={(reason) =>
            override.mutateAsync({ emailId: asking.email.id, reason })
          }
          onClose={() => setAsking(undefined)}
        />
      )}
      {asking?.action === "clear" && (
        <ReasonDialog
          title="Clear this decline?"
          description={
            <p>
              Someone who reads {asking.email.email} said that the merge
              wasn&apos;t theirs. Clearing lets {asking.request.keptEmail} ask
              again in a new request.
            </p>
          }
          confirmText="Clear decline"
          onConfirm={(reason) =>
            clear.mutateAsync({ emailId: asking.email.id, reason })
          }
          onClose={() => setAsking(undefined)}
        />
      )}
    </ListShell>
  );
};
