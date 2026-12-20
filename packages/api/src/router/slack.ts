import { ORPCError } from "@orpc/server";
import { z } from "zod";

import { and, eq, schema } from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { Permission } from "@acme/shared/app/permissions";

import { checkHasRoleOnOrg } from "../check-has-role-on-org";
import { logError } from "../logger";
import {
  editorProcedure,
  permissionProcedure,
  protectedProcedure,
} from "../shared";
import type { Context } from "../shared";

type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

interface SlackMessagePayload {
  channel: string;
  text: string;
  blocks?: Record<string, JsonValue>[];
  metadata?: { event_type: string; event_payload: Record<string, JsonValue> };
  username?: string;
  icon_url?: string;
  mrkdwn?: boolean;
  thread_ts?: string;
  ts?: string;
}

interface SlackWebApiSuccess {
  ok: true;
  channel?: string;
  ts?: string;
}

interface NormalizedSlackWebApiSuccess {
  ok: true;
  channel: string;
  ts: string;
}

interface SlackWebApiFailure {
  ok: false;
  error?: string;
}

type SlackWebApiResponse = SlackWebApiSuccess | SlackWebApiFailure;

// Slack message payloads can become large through blocks/metadata. Keep a
// conservative local cap well below common gateway limits and Slack's practical
// message-size constraints; Slack still performs final Block Kit validation.
const MAX_SLACK_PAYLOAD_BYTES = 128 * 1024;

// Admin-supplied blocks/metadata JSON is recursive, so cap nesting depth to
// prevent excessive recursion or stack overflow on pathological input. Slack's
// own Block Kit rarely exceeds a handful of levels; 32 leaves generous headroom.
const MAX_SLACK_JSON_DEPTH = 32;

const slackTimestampSchema = z
  .string()
  .regex(/^\d{10}\.\d{6}$/, "Must be a Slack message timestamp");

// Depth-bounded recursive JSON validator. Each nested array/record decrements
// the remaining depth budget; once exhausted, only primitives are accepted so
// deeper input is rejected without unbounded recursion.
const createSlackJsonValueSchema = (
  remainingDepth: number,
): z.ZodType<JsonValue> =>
  remainingDepth <= 0
    ? z.union([z.string(), z.number(), z.boolean(), z.null()])
    : z.lazy(() =>
        z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.null(),
          z.array(createSlackJsonValueSchema(remainingDepth - 1)),
          z.record(z.string(), createSlackJsonValueSchema(remainingDepth - 1)),
        ]),
      );

const slackJsonValueSchema: z.ZodType<JsonValue> =
  createSlackJsonValueSchema(MAX_SLACK_JSON_DEPTH);

const slackJsonObjectSchema = z.record(z.string(), slackJsonValueSchema);

const slackMetadataSchema = z
  .object({
    event_type: z
      .string()
      .max(256)
      .refine((value) => value.trim().length > 0, "Required"),
    event_payload: slackJsonObjectSchema,
  })
  .strict();

const baseMessageInputSchema = z
  .object({
    regionOrgId: z.coerce
      .number()
      .int()
      .positive()
      .describe("The F3 org ID of the region to which the Slack bot is linked")
      .min(1),
    slackChannelId: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .describe(
        "The Slack channel, user, or group ID where the message will be posted or updated",
      ),
    text: z
      .string()
      .max(4000)
      .refine((value) => value.trim().length > 0, "Required")
      .describe(
        "The text content of the Slack message. This supports Slack's markdown-like formatting",
      ),
    blocks: z
      .array(slackJsonObjectSchema)
      .max(50)
      .optional()
      .describe(
        "An array of Block Kit blocks to include in the Slack message. Each block must be a valid JSON object according to Slack's Block Kit specification",
      ),
    metadata: slackMetadataSchema
      .optional()
      .describe(
        "Optional metadata for the Slack message, which must include an event_type and event_payload keys. The event type must be a non-empty string, and the event_payload must be a valid JSON object",
      ),
  })
  .strict();

const postSlackMessageInputSchema = baseMessageInputSchema
  .extend({
    username: z
      .string()
      .max(80)
      .refine((value) => value.trim().length > 0, "Required")
      .optional()
      .describe(
        "The username to display as the sender of the Slack message. This is optional and can be used to override the default bot username.",
      ),
    icon_url: z
      .url()
      .startsWith("https://")
      .optional()
      .describe(
        "The URL of the icon to display as the sender of the Slack message. This is optional and must be a valid HTTPS URL.",
      ),
    mrkdwn: z
      .boolean()
      .optional()
      .default(true)
      .describe(
        "Whether to enable Markdown formatting in the Slack message. This is optional and defaults to true.",
      ),
    thread_ts: slackTimestampSchema
      .optional()
      .describe(
        "The timestamp of the parent message to reply to in a thread. This is optional and allows the message to be posted as a threaded reply.",
      ),
  })
  .strict();

const updateSlackMessageInputSchema = baseMessageInputSchema
  .extend({
    ts: slackTimestampSchema,
  })
  .strict();

// Slack team, enterprise and member IDs are uppercase alphanumeric. Rejecting
// anything else keeps a malformed ID from reaching the query as an ordinary miss.
const slackIdSchema = (what: string) =>
  z
    .string()
    .regex(/^[A-Z0-9]{1,64}$/, `${what} must be an uppercase Slack ID`)
    .describe(what);

const resolveSlackUserInputSchema = z
  .object({
    slackTeamId: slackIdSchema("Slack workspace (team) ID, e.g. T0123ABCD"),
    slackUserId: slackIdSchema("Slack member ID, e.g. U0123ABCD"),
  })
  .strict();

const resolveSlackUserOutputSchema = z.object({
  userId: z
    .number()
    .int()
    .nullable()
    .describe(
      "F3 user ID linked to this Slack member, or null when the member has no linked F3 user",
    ),
});

const slackMessageOutputSchema = z.object({
  ok: z.literal(true),
  action: z.enum(["posted", "updated"]),
  channel: z.string(),
  ts: z.string(),
});

const assertActiveOrgExists = async (db: AppDb, regionOrgId: number) => {
  const [org] = await db
    .select({ id: schema.orgs.id })
    .from(schema.orgs)
    .where(and(eq(schema.orgs.id, regionOrgId), eq(schema.orgs.isActive, true)))
    .limit(1);

  if (!org) {
    throw new ORPCError("NOT_FOUND", {
      message: "Active org not found",
    });
  }
};

const getSlackBotTokenForOrg = async (
  db: AppDb,
  regionOrgId: number,
): Promise<string> => {
  const rows = await db
    .select({
      botToken: schema.slackSpaces.botToken,
    })
    .from(schema.orgsXSlackSpaces)
    .innerJoin(
      schema.slackSpaces,
      eq(schema.orgsXSlackSpaces.slackSpaceId, schema.slackSpaces.id),
    )
    .where(eq(schema.orgsXSlackSpaces.orgId, regionOrgId))
    .limit(2);

  if (rows.length === 0) {
    throw new ORPCError("NOT_FOUND", {
      message:
        "Slack bot is not installed for this region. Follow the instructions at https://slackbotdocs.f3nation.com to install the F3 Nation Slack app for your region!",
    });
  }

  if (rows.length > 1) {
    throw new ORPCError("CONFLICT", {
      message: "Multiple Slack spaces are linked to this region",
    });
  }

  const botToken = rows[0]?.botToken?.trim();
  if (!botToken) {
    // The region is linked to a Slack space with no usable token: bad stored
    // data, not a caller mistake, so it is reported even though it's a 404.
    logError("api.slack.integration_fault", {
      slackError: "bot_token_missing",
      regionOrgId,
    });
    throw new ORPCError("NOT_FOUND", {
      message:
        "Slack bot token not found for this region. Please contact the F3 tech team.",
    });
  }

  return botToken;
};

const prepareSlackMessageRequest = async (
  ctx: Pick<Context, "db"> & {
    assertPermissionsOnOrg: (orgId: number) => Promise<void>;
  },
  regionOrgId: number,
): Promise<{ botToken: string }> => {
  await ctx.assertPermissionsOnOrg(regionOrgId);
  const [, botToken] = await Promise.all([
    assertActiveOrgExists(ctx.db, regionOrgId),
    getSlackBotTokenForOrg(ctx.db, regionOrgId),
  ]);

  return { botToken };
};

// Slack errors that mean our integration or stored data is wrong rather than
// the caller: they map to 4xx for the client but are reported where detected.
const SLACK_INTEGRATION_FAULTS = new Set([
  "channel_not_found",
  "not_in_channel",
  "cant_update_message",
  "invalid_blocks",
]);

const reportSlackError = (slackError: string) => {
  if (slackError === "ratelimited") {
    logError("api.slack.upstream_ratelimited", {});
  } else if (SLACK_INTEGRATION_FAULTS.has(slackError)) {
    logError("api.slack.integration_fault", { slackError });
  }
};

export const mapSlackError = (slackError: string) => {
  if (
    ["channel_not_found", "user_not_found", "not_in_channel"].includes(
      slackError,
    )
  ) {
    return new ORPCError("NOT_FOUND", {
      message: `Slack channel/user not found or bot lacks access (${slackError})`,
    });
  }

  if (slackError === "message_not_found") {
    return new ORPCError("NOT_FOUND", {
      message: `Slack message to update was not found (${slackError})`,
    });
  }

  if (slackError === "cant_update_message") {
    return new ORPCError("FORBIDDEN", {
      message: `Slack message cannot be updated by this bot (${slackError})`,
    });
  }

  if (
    [
      "invalid_blocks",
      "invalid_metadata_format",
      "metadata_too_large",
      "msg_too_long",
      "no_text",
    ].includes(slackError)
  ) {
    return new ORPCError("BAD_REQUEST", {
      message: `Invalid Slack message payload (${slackError})`,
    });
  }

  if (["invalid_auth", "not_authed", "missing_scope"].includes(slackError)) {
    return new ORPCError("BAD_GATEWAY", {
      message: `Slack integration is not configured correctly (${slackError})`,
    });
  }

  if (slackError === "ratelimited") {
    return new ORPCError("TOO_MANY_REQUESTS", {
      message: `Slack rate limit exceeded (${slackError})`,
    });
  }

  return new ORPCError("INTERNAL_SERVER_ERROR", {
    message: `Slack API returned an error (${slackError})`,
  });
};

export const callSlackWebApi = async ({
  url,
  botToken,
  payload,
  reloadBotToken,
}: {
  url: string;
  botToken: string;
  payload: SlackMessagePayload;
  /**
   * Re-reads the stored token. The Slackbot rotates tokens, and a refresh
   * revokes the token this request was sent with, so on `token_revoked` the
   * request is repeated once if the stored token has changed.
   */
  reloadBotToken?: () => Promise<string>;
}): Promise<NormalizedSlackWebApiSuccess> => {
  let response: Response;
  let body: string;

  try {
    body = JSON.stringify(payload);
  } catch {
    throw new ORPCError("BAD_REQUEST", {
      message: "Slack message payload is not JSON serializable",
    });
  }

  if (new TextEncoder().encode(body).byteLength > MAX_SLACK_PAYLOAD_BYTES) {
    throw new ORPCError("BAD_REQUEST", {
      message: `Slack message payload is limited to ${MAX_SLACK_PAYLOAD_BYTES / 1024} KB in size.`,
    });
  }

  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${botToken}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new ORPCError("BAD_GATEWAY", {
      message: "Unable to reach Slack API",
    });
  }

  // Checked before the body is parsed or `ok` inspected, so a throttled
  // response is always reported as one, whatever its body says. The client
  // keeps 429 semantics; the upstream throttle is reported here instead.
  if (response.status === 429) {
    logError("api.slack.upstream_ratelimited", {});
    throw new ORPCError("TOO_MANY_REQUESTS", {
      message: "Slack rate limit exceeded",
    });
  }

  let data: SlackWebApiResponse;
  try {
    data = (await response.json()) as SlackWebApiResponse;
  } catch {
    if (!response.ok && response.status >= 500) {
      throw new ORPCError("BAD_GATEWAY", {
        message: "Slack API returned a server error",
      });
    }

    throw new ORPCError("BAD_GATEWAY", {
      message:
        "An unexpected error occurred while processing the Slack API response",
    });
  }

  if (!data.ok) {
    const slackError = data.error ?? "unknown_error";
    if (slackError === "token_revoked" && reloadBotToken) {
      let reloaded: string | undefined;
      try {
        reloaded = await reloadBotToken();
      } catch (err) {
        // Fall through to report the original Slack error.
        logError("api.slack.token_reload_failed", {}, err);
      }
      if (reloaded && reloaded !== botToken) {
        return callSlackWebApi({ url, botToken: reloaded, payload });
      }
    }
    reportSlackError(slackError);
    throw mapSlackError(slackError);
  }

  if (!response.ok && response.status >= 500) {
    throw new ORPCError("BAD_GATEWAY", {
      message: "Slack API returned a server error",
    });
  }

  if (!response.ok) {
    throw new ORPCError("BAD_GATEWAY", {
      message: "Slack API request failed",
    });
  }

  const channel = data.channel;
  const ts = data.ts;
  if (!channel || !ts) {
    throw new ORPCError("BAD_GATEWAY", {
      message: "Slack API response is missing message identifiers",
    });
  }

  return {
    ok: true,
    channel,
    ts,
  };
};

export const slackRouter = {
  savePreblast: editorProcedure
    .input(
      z.object({
        eventInstanceId: z
          .number()
          .int()
          .positive()
          .describe("Event the message belongs to"),
        channelId: z
          .string()
          .regex(/^[CGD][A-Z0-9_]+$/)
          .describe("Channel where Slack posted the message"),
        ts: slackTimestampSchema.describe("Timestamp returned by Slack"),
        expected: z
          .object({
            ts: slackTimestampSchema,
            channel: z.string().nullable(),
          })
          .optional()
          .describe("Only replace the post whose redraw failed"),
      }),
    )
    .output(
      z.object({
        previousTs: z
          .number()
          .nullable()
          .describe(
            "Timestamp of the superseded post, or null for a first post",
          ),
        previousChannel: z
          .string()
          .nullable()
          .describe("Channel of the superseded post, if recorded"),
      }),
    )
    .route({
      method: "POST",
      path: "/preblast",
      tags: ["slack"],
      summary: "Record a posted preblast and return its predecessor",
    })
    .handler(async ({ context: ctx, input }) =>
      ctx.db.transaction(async (tx) => {
        // Overlapping reposts must retire consecutive messages, not the same original.
        const [event] = await tx
          .select({
            orgId: schema.eventInstances.orgId,
            preblastTs: schema.eventInstances.preblastTs,
            meta: schema.eventInstances.meta,
          })
          .from(schema.eventInstances)
          .where(eq(schema.eventInstances.id, input.eventInstanceId))
          .for("update");
        if (!event)
          throw new ORPCError("NOT_FOUND", {
            message: "Event instance not found",
          });
        const auth = await checkHasRoleOnOrg({
          orgId: event.orgId,
          session: ctx.session,
          db: tx,
          roleName: "editor",
        });
        if (!auth.success)
          throw new ORPCError("UNAUTHORIZED", {
            message: "You are not authorized to update this event instance",
          });
        const meta =
          z.record(z.string(), z.unknown()).safeParse(event.meta).data ?? {};
        const previousChannel = meta.preblast_post_channel_id;
        if (
          input.expected &&
          (Number(input.expected.ts) !== event.preblastTs ||
            input.expected.channel !== (previousChannel ?? null))
        ) {
          throw new ORPCError("CONFLICT", {
            message: "The posted preblast changed",
          });
        }
        await tx
          .update(schema.eventInstances)
          .set({
            preblastTs: Number(input.ts),
            meta: { ...meta, preblast_post_channel_id: input.channelId },
          })
          .where(eq(schema.eventInstances.id, input.eventInstanceId));
        return {
          previousTs: event.preblastTs,
          previousChannel:
            typeof previousChannel === "string" ? previousChannel : null,
        };
      }),
    ),

  // Open to every authenticated caller, with no per-org check: the mapping is
  // not personal information, and a caller must already know the workspace and
  // member IDs. An API key with no role grants resolves to no session, so it is
  // rejected here as on every protected endpoint.
  // See docs/specs/slack-user-resolution.md.
  resolveUser: protectedProcedure
    .input(resolveSlackUserInputSchema)
    .route({
      method: "GET",
      path: "/user/{slackTeamId}/{slackUserId}",
      tags: ["slack"],
      summary: "Resolve a Slack member to an F3 user",
      description:
        "Return the F3 user ID linked to a Slack member in a workspace. Returns 404 when the workspace has no stored member with that ID.",
    })
    .output(resolveSlackUserOutputSchema)
    .handler(async ({ context: ctx, input }) => {
      const [row] = await ctx.db
        .select({ userId: schema.slackUsers.userId })
        .from(schema.slackUsers)
        .where(
          and(
            eq(schema.slackUsers.slackTeamId, input.slackTeamId),
            eq(schema.slackUsers.slackId, input.slackUserId),
          ),
        )
        .limit(1);

      if (!row) {
        throw new ORPCError("NOT_FOUND", {
          message: "No Slack member with that ID in that workspace",
        });
      }

      return { userId: row.userId };
    }),

  postMessage: permissionProcedure(Permission.MessagesSend)
    .input(postSlackMessageInputSchema)
    .route({
      method: "POST",
      path: "/message",
      tags: ["slack"],
      summary: "Post a Slack message",
      description:
        "Post a Slack message to a channel, user, or group. Requires an active F3 Nation Slack app installation.",
    })
    .output(slackMessageOutputSchema)
    .handler(async ({ context: ctx, input }) => {
      const { botToken } = await prepareSlackMessageRequest(
        ctx,
        input.regionOrgId,
      );
      const response = await callSlackWebApi({
        url: "https://slack.com/api/chat.postMessage",
        botToken,
        reloadBotToken: () => getSlackBotTokenForOrg(ctx.db, input.regionOrgId),
        payload: {
          channel: input.slackChannelId,
          text: input.text,
          blocks: input.blocks,
          username: input.username,
          icon_url: input.icon_url,
          metadata: input.metadata,
          mrkdwn: input.mrkdwn,
          thread_ts: input.thread_ts,
        },
      });

      return {
        ok: true,
        action: "posted",
        channel: response.channel,
        ts: response.ts,
      };
    }),

  updateMessage: permissionProcedure(Permission.MessagesSend)
    .input(updateSlackMessageInputSchema)
    .route({
      method: "PATCH",
      path: "/message/{ts}",
      tags: ["slack"],
      summary: "Update a Slack message",
      description:
        "Update a Slack message in a channel, user, or group. Requires an active F3 Nation Slack app installation.",
    })
    .output(slackMessageOutputSchema)
    .handler(async ({ context: ctx, input }) => {
      const { botToken } = await prepareSlackMessageRequest(
        ctx,
        input.regionOrgId,
      );
      const response = await callSlackWebApi({
        url: "https://slack.com/api/chat.update",
        botToken,
        reloadBotToken: () => getSlackBotTokenForOrg(ctx.db, input.regionOrgId),
        payload: {
          channel: input.slackChannelId,
          ts: input.ts,
          text: input.text,
          blocks: input.blocks,
          metadata: input.metadata,
        },
      });

      return {
        ok: true,
        action: "updated",
        channel: response.channel,
        ts: response.ts,
      };
    }),
};
