/**
 * Provider tests run the real Better Auth configuration against their own
 * database, `<TEST_DATABASE_URL's database>_auth_test`, so they never race the
 * API package's suite, which resets TEST_DATABASE_URL while it runs.
 */
export function authTestDatabaseUrl(): string {
  const base = process.env.TEST_DATABASE_URL;
  if (!base) throw new Error("TEST_DATABASE_URL is not set");
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/(_test)?\/?$/, "")}_auth_test`;
  return url.toString();
}
