"use server";

import { headers } from "next/headers";

import type { ClientContext } from "~/lib/oauth-clients";
import { auth } from "~/lib/auth";
import { db } from "~/lib/db";
import {
  createClient,
  deleteClient,
  listClients,
  rotateClientSecret,
  updateClient,
} from "~/lib/oauth-clients";
import { env } from "~/env";

/**
 * The OAuth Clients page's server actions. Each runs with the caller's own
 * cookies, so the provider's nation-admin check decides it, not the page.
 */
async function context(): Promise<ClientContext> {
  return {
    api: auth.api,
    db,
    headers: await headers(),
    apiAudience: env.F3_API_AUDIENCE,
    allowLocalhostRedirects: env.NODE_ENV !== "production",
  };
}

export async function listClientsAction() {
  return listClients(await context());
}

export async function createClientAction(input: unknown) {
  return createClient(await context(), input);
}

export async function updateClientAction(input: unknown) {
  return updateClient(await context(), input);
}

export async function rotateClientSecretAction(clientId: unknown) {
  return rotateClientSecret(await context(), clientId);
}

export async function deleteClientAction(clientId: unknown) {
  return deleteClient(await context(), clientId);
}
