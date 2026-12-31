import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";

import { AuthCard, primaryButtonClass } from "~/app/components/auth-card";
import { auth } from "~/lib/auth";
import { isNationAdmin } from "~/lib/client-access";
import { db } from "~/lib/db";
import { listClientsAction } from "./actions";
import { ClientsManager } from "./clients-manager";

export const metadata: Metadata = { title: "OAuth Clients | F3 Nation" };
export const dynamic = "force-dynamic";

/**
 * Where nation admins register the apps that sign people in. The check here
 * only picks what to show; every action is checked again by the provider.
 */
export default async function ClientsPage() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) {
    return (
      <AuthCard
        title="Sign in first"
        subtitle="Sign in, then come back to this page."
      >
        <Link
          href="/sign-in"
          className={`${primaryButtonClass} block text-center`}
        >
          Sign in
        </Link>
      </AuthCard>
    );
  }
  if (!(await isNationAdmin(db, session.user.id))) {
    return (
      <AuthCard
        title="Not allowed"
        subtitle="Only F3 Nation admins can manage the apps that sign people in."
      >
        <Link href="/" className={`${primaryButtonClass} block text-center`}>
          Back
        </Link>
      </AuthCard>
    );
  }
  const clients = await listClientsAction();
  return (
    <ClientsManager
      initial={clients.ok ? clients.value : []}
      loadError={clients.ok ? "" : clients.error}
    />
  );
}
