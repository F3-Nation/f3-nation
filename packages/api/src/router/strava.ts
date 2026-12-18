import { ORPCError } from "@orpc/server";
import { z } from "zod";

import { F3_NATION_ORG_ID } from "@acme/shared/app/constants";
import { Permission } from "@acme/shared/app/permissions";

import { actingUserNotAllowed } from "../acting-user";
import * as stravaCredentials from "../lib/strava-credentials";
import * as logger from "../logger";
import { permissionProcedure } from "../shared";

const userIdSchema = z.coerce
  .number()
  .int()
  .min(1)
  .max(2_147_483_647)
  .describe("F3 user id");

/**
 * The bot calls these as itself. A signed-in member and a call that names an
 * acting user are refused, even if that person holds the role.
 */
const stravaKeyProcedure = permissionProcedure(
  Permission.StravaCredentials,
).use(({ context, next }) => {
  if (context.session?.delegation) {
    throw actingUserNotAllowed(
      "Strava connection endpoints don't accept calls made on behalf of a user",
    );
  }
  if (!context.session?.apiKey) {
    throw new ORPCError("UNAUTHORIZED", {
      message: "An API key stores and refreshes Strava connections",
    });
  }
  return next({ context });
});

const rethrowOrWrap = (userId: number, error: unknown): never => {
  if (error instanceof ORPCError) throw error;
  logger.logError("api.strava.unexpected", {
    userId,
    errorClass: error instanceof Error ? error.name : "unknown",
  });
  throw new ORPCError("INTERNAL_SERVER_ERROR", {
    message: "Strava credential storage failed",
  });
};

export const stravaRouter = {
  saveConnection: stravaKeyProcedure
    .input(
      z.object({
        userId: userIdSchema,
        code: z
          .string()
          .min(1)
          .max(512)
          .describe("Strava authorization code from the OAuth redirect"),
      }),
    )
    .route({
      method: "POST",
      path: "/connection",
      tags: ["strava"],
      summary: "Store a Strava connection",
      description:
        "Exchange one Strava authorization code and store the connection for one F3 user. One connection per user. An athlete already linked to another F3 user is refused with strava_ownership_conflict and neither connection changes. The response has no tokens. Calls are the app's own.",
    })
    .output(
      z.object({
        userId: z.number().describe("F3 user the connection was stored for"),
      }),
    )
    .handler(async ({ context, input }) => {
      await context.assertPermissionsOnOrg(F3_NATION_ORG_ID);
      try {
        const config = stravaCredentials.readStravaConfig();
        await stravaCredentials.saveStravaConnectionFromCode({
          db: context.db,
          userId: input.userId,
          code: input.code,
          exchange: (code) =>
            stravaCredentials.exchangeStravaCode(code, config),
        });
        return { userId: input.userId };
      } catch (error) {
        return rethrowOrWrap(input.userId, error);
      }
    }),
  accessToken: stravaKeyProcedure
    .input(
      z.object({
        userId: userIdSchema,
      }),
    )
    .route({
      method: "GET",
      path: "/access-token/{userId}",
      tags: ["strava"],
      summary: "Get a usable Strava access token",
      description:
        "Return a Strava access token for one F3 user, refreshing the stored connection first when it has expired. The refresh is saved only if the stored refresh token is still the one it read (a compare-and-swap), so an older refresh cannot overwrite a newer bundle or a reconnect. No connection is strava_not_connected. The response's accessToken is the only token this endpoint returns. Calls are the app's own.",
    })
    .output(
      z.object({
        accessToken: z
          .string()
          .describe("Strava access token the caller asked for"),
      }),
    )
    .handler(async ({ context, input }) => {
      await context.assertPermissionsOnOrg(F3_NATION_ORG_ID);
      try {
        const config = stravaCredentials.readStravaConfig();
        const accessToken = await stravaCredentials.getStravaAccessToken({
          db: context.db,
          userId: input.userId,
          now: Math.floor(Date.now() / 1000),
          refresh: (refreshToken) =>
            stravaCredentials.refreshStravaToken(refreshToken, config),
        });
        return { accessToken };
      } catch (error) {
        return rethrowOrWrap(input.userId, error);
      }
    }),
};
