import type { Metadata } from "next";
import Image from "next/image";
import { redirect } from "next/navigation";
import { isApiUnavailableError } from "@acme/shared/common/api-availability";
import { ApiUnavailable } from "@acme/ui/api-unavailable";
import { AccountMerge } from "@/components/account-merge/account-merge";
import { getMyMergeRequest, isUnauthorizedApiError } from "@/lib/api/client";
import { requireAuth } from "@/lib/auth/server";
import { logWarn } from "@/lib/logging";

export const metadata: Metadata = { title: "Merge your F3 accounts — F3 Me" };

export default async function AccountMergePage() {
  const session = await requireAuth();
  let request: Awaited<ReturnType<typeof getMyMergeRequest>>;
  try {
    request = await getMyMergeRequest();
  } catch (err) {
    if (isUnauthorizedApiError(err)) {
      logWarn("me.account_merge.session_refused", {
        sessionUserId: session.userId,
      });
      redirect("/?error=user_not_found");
    }
    if (!isApiUnavailableError(err)) throw err;
    logWarn("me.account_merge.api_unavailable", {
      sessionUserId: session.userId,
      err,
    });
    return (
      <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center p-4">
        <ApiUnavailable
          title="F3 Me is temporarily unavailable"
          message="The F3 Nation API is not responding, so your account merge cannot load right now."
          logo={
            <Image
              src="/f3_logo.png"
              alt="F3 Nation"
              width={80}
              height={80}
              className="rounded-xl"
            />
          }
        />
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-2xl space-y-6 p-4 pb-12">
      <AccountMerge email={session.email} initialRequest={request} />
    </div>
  );
}
