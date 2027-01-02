import type { Metadata } from "next";

import { eq } from "@acme/db";
import { providerOauthClient } from "@acme/db/schema/schema";

import { db } from "~/lib/db";
import { ConsentForm } from "./consent-form";

export const metadata: Metadata = { title: "Allow access | F3 Nation" };
export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

/**
 * The provider sends the browser here with the signed authorization query.
 * The client's registered name is read on the server; the client-side form
 * posts the answer with that query attached.
 */
export default async function ConsentPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const clientId = first(params.client_id);
  const scopes = (first(params.scope) ?? "").split(" ").filter(Boolean);
  let clientName: string | null = null;
  if (clientId) {
    const [row] = await db
      .select({ name: providerOauthClient.name })
      .from(providerOauthClient)
      .where(eq(providerOauthClient.clientId, clientId));
    clientName = row?.name ?? null;
  }
  return <ConsentForm clientName={clientName} scopes={scopes} />;
}
