import { describe, expect, it } from "vitest";
import { oauthProvider } from "@better-auth/oauth-provider";
import { schemaCheckFor } from "@better-auth/core/db/internal";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { emailOTP } from "better-auth/plugins/email-otp";
import { jwt } from "better-auth/plugins/jwt";
import { getTableColumns, getTableName } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";

import { betterAuthSchema } from "@acme/db";

// The provider's tables against the Better Auth options ADR 0009 calls for:
// `users` as the user table, serial ids, and the emailOTP, jwt and
// oauthProvider plugins. The schema check reads the table objects, not the
// database, so a mock Drizzle client is enough; toSQL() shows the params the
// driver would receive.
const db = drizzle.mock();

function providerOptions(database: ReturnType<typeof drizzleAdapter>) {
  return {
    baseURL: "http://localhost:3004",
    secret: "test-only-not-a-real-secret-0123456789",
    database,
    advanced: { database: { generateId: "serial" as const } },
    user: {
      modelName: "users",
      fields: {
        name: "f3Name",
        image: "avatarUrl",
        emailVerified: "isEmailVerified",
        createdAt: "created",
        updatedAt: "updated",
      },
      additionalFields: {
        status: { type: "string" as const, input: false },
      },
    },
    rateLimit: { storage: "database" as const },
    plugins: [
      emailOTP({ sendVerificationOTP: () => Promise.resolve() }),
      jwt({ jwks: { keyPairConfig: { alg: "RS256" } } }),
      oauthProvider({
        loginPage: "/sign-in",
        consentPage: "/consent",
        signup: { page: "/onboarding", shouldRedirect: () => false },
        resources: ["http://localhost:3001"],
        clientPrivileges: () => false,
      }),
    ],
  };
}

describe("the provider's tables in @acme/db", () => {
  it("pass Better Auth's own schema check", async () => {
    const factory = drizzleAdapter(db, {
      provider: "pg",
      schema: betterAuthSchema,
    });
    const options = providerOptions(factory);
    const check = schemaCheckFor(factory(options));

    expect(check).toBeDefined();
    await expect(check?.()).resolves.toBeUndefined();
  });

  // Better Auth writes Date objects. In Drizzle's "string" mode the Date
  // reaches postgres-js unconverted and the insert throws. users.email_verified
  // is not Better Auth's (it maps emailVerified to is_email_verified) and stays
  // a string until the timestamp column is dropped.
  const timestampColumns = Object.values<PgTable>(betterAuthSchema).flatMap(
    (table) =>
      Object.entries(getTableColumns(table))
        .filter(([, column]) => column.getSQLType().startsWith("timestamp"))
        .filter(
          ([, column]) =>
            !(
              getTableName(table) === "users" &&
              column.name === "email_verified"
            ),
        )
        .map(([key, column]) => ({
          label: `${getTableName(table)}.${column.name}`,
          table,
          key,
        })),
  );

  it("has timestamp columns to check", () => {
    expect(timestampColumns.length).toBeGreaterThan(0);
  });

  it.each(timestampColumns)(
    "serializes a Date written to $label",
    ({ table, key }) => {
      const { params } = db
        .insert(table)
        .values({ [key]: new Date() } as never)
        .toSQL();

      expect(params.some((param) => param instanceof Date)).toBe(false);
    },
  );
});
