import { afterAll, beforeAll, describe, it } from "vitest";

import {
  generateForeignKey,
  signFixtureIdToken,
  signFixtureJwt,
  signFixtureProviderToken,
} from "../fixtures/jwt";
import { createFixtureUser } from "../fixtures/users";
import { req, target } from "../transport";
import { expectAuthorized, expectUnauthorized } from "./verdict";

/**
 * Access tokens from the OpenID Connect provider, through the real app: the
 * API reads the provider's discovery document for its keys and accepts a
 * token whose `iss` is AUTH_ISSUER and whose `aud` includes F3_API_AUDIENCE.
 * `/v1/api-key` is adminProcedure, and the fixture user carries an admin DB
 * role, so a pass also proves the roles came from the database.
 */

const IP = (n: number) => `10.67.0.${n}`;

function bearerReq(ip: number, token: string): Request {
  return req("/v1/api-key", {
    headers: {
      "x-forwarded-for": IP(ip),
      authorization: `Bearer ${token}`,
      client: "characterization",
    },
  });
}

describe.runIf(target.inProcess)("provider access tokens", () => {
  let admin: Awaited<ReturnType<typeof createFixtureUser>>;
  let member: Awaited<ReturnType<typeof createFixtureUser>>;

  beforeAll(async () => {
    admin = await createFixtureUser({ roles: [{ roleName: "admin" }] });
    member = await createFixtureUser();
  });

  afterAll(async () => {
    await admin.cleanup();
    await member.cleanup();
  });

  it("authorizes a valid token and takes roles from the database", async () => {
    const token = await signFixtureProviderToken({ sub: admin.userId });
    await expectAuthorized(await target.invoke(bearerReq(1, token)));
  });

  it("refuses a valid token for a user without the role", async () => {
    const token = await signFixtureProviderToken({ sub: member.userId });
    await expectUnauthorized(await target.invoke(bearerReq(2, token)));
  });

  it("rejects a token for another audience", async () => {
    const token = await signFixtureProviderToken({
      sub: admin.userId,
      audience: "https://elsewhere.example.com",
    });
    await expectUnauthorized(await target.invoke(bearerReq(3, token)));
  });

  it("rejects an id_token, whose audience is a client id", async () => {
    const token = await signFixtureProviderToken({
      sub: admin.userId,
      audience: "characterization-provider-client",
    });
    await expectUnauthorized(await target.invoke(bearerReq(4, token)));
  });

  it("rejects an unknown issuer", async () => {
    const token = await signFixtureProviderToken({
      sub: admin.userId,
      issuer: "https://evil.example.com/api/auth",
    });
    await expectUnauthorized(await target.invoke(bearerReq(5, token)));
  });

  it("rejects an expired token", async () => {
    const token = await signFixtureProviderToken({
      sub: admin.userId,
      expiresInSeconds: -120,
    });
    await expectUnauthorized(await target.invoke(bearerReq(6, token)));
  });

  it("rejects a token signed by an unknown key", async () => {
    const token = await signFixtureProviderToken({
      sub: admin.userId,
      key: await generateForeignKey(),
    });
    await expectUnauthorized(await target.invoke(bearerReq(7, token)));
  });

  it("rejects a token for a user who doesn't exist", async () => {
    const token = await signFixtureProviderToken({ sub: 2_000_000_000 });
    await expectUnauthorized(await target.invoke(bearerReq(8, token)));
  });

  it("still accepts an earlier server's token on its own path", async () => {
    await expectAuthorized(
      await target.invoke(
        bearerReq(9, await signFixtureJwt({ sub: admin.userId })),
      ),
    );
    await expectUnauthorized(
      await target.invoke(
        bearerReq(10, await signFixtureIdToken({ sub: admin.userId })),
      ),
    );
  });
});
