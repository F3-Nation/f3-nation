"use client";

import { useState } from "react";

import { Button } from "@acme/ui/button";
import { Card, CardContent } from "@acme/ui/card";
import { toast } from "@acme/ui/toast";

import { invalidateQueries, orpc, useMutation, useQuery } from "~/orpc/react";
import { ActionNote, DateTime, ListShell, PAGE_SIZE } from "./list-shell";
import { ReasonDialog } from "./reason-dialog";

export const RetiredEmails = ({ search }: { search: string }) => {
  const [pageIndex, setPageIndex] = useState(0);
  const [lifting, setLifting] = useState<string>();
  const query = useQuery(
    orpc.accountMerge.adminRetiredEmails.queryOptions({
      input: { search, pageIndex, pageSize: PAGE_SIZE },
      // The list shows its own error, with a way to try again.
      throwOnError: false,
    }),
  );
  const lift = useMutation(
    orpc.accountMerge.adminLiftRetiredEmail.mutationOptions({
      onSuccess: async () => {
        toast.success("Saved");
        await invalidateQueries("accountMerge");
      },
    }),
  );

  return (
    <ListShell
      query={query}
      empty={
        search
          ? "No merged-away emails match."
          : "No emails have been merged away."
      }
      page={pageIndex}
      onPage={setPageIndex}
    >
      <Card>
        <CardContent className="pt-3 pb-3">
          <ul className="flex flex-col divide-y">
            {query.data?.retiredEmails.map((retired) => (
              <li
                key={retired.email}
                className="flex flex-col gap-3 py-3 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="font-medium break-words">{retired.email}</p>
                  <p className="text-sm break-words text-muted-foreground">
                    Merged into {retired.mergedIntoEmail ?? "a deleted account"}
                    , <DateTime value={retired.retiredAt} />
                  </p>
                  {retired.lifted && (
                    <ActionNote what="Allowed again" action={retired.lifted} />
                  )}
                </div>
                {!retired.lifted && (
                  <Button
                    variant="outline"
                    aria-label={`Allow ${retired.email} again`}
                    onClick={() => setLifting(retired.email)}
                  >
                    Allow again
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
      {lifting && (
        <ReasonDialog
          title="Allow this email again?"
          description={
            <p>
              A new account can then be made with {lifting}. The merge
              isn&apos;t undone, so that account starts empty.
            </p>
          }
          confirmText="Allow again"
          onConfirm={(reason) => lift.mutateAsync({ email: lifting, reason })}
          onClose={() => setLifting(undefined)}
        />
      )}
    </ListShell>
  );
};
