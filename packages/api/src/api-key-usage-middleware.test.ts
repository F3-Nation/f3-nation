/**
 * The API-key usage line as the session middleware writes it: which input
 * names reach the log, and that a failing procedure is recorded and its
 * error passed on unchanged.
 */

import { vi } from "vitest";

import type * as ApiLogger from "./logger";

const mockLimit = vi.hoisted(() => vi.fn());
const mockLogInfo = vi.hoisted(() => vi.fn());

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));
vi.mock("./logger", async (importOriginal) => ({
  ...(await importOriginal<typeof ApiLogger>()),
  logInfo: mockLogInfo,
}));

import type { Session } from "@acme/auth";
import { Client, Header } from "@acme/shared/common/enums";
import { createRouterClient, onError, ORPCError } from "@orpc/server";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { mockAuthWithSession } from "./__tests__/test-utils";
import { API_KEY_SESSION_USER_ID, publicReadProcedure } from "./shared";

const API_KEY_ID = 4242;

const apiKeySession: Session = {
  id: API_KEY_SESSION_USER_ID,
  email: undefined,
  roles: [],
  expires: new Date(Date.now() + 60_000).toISOString(),
  apiKey: {
    id: API_KEY_ID,
    key: "abcd...wxyz",
    ownerId: 1,
    revokedAt: null,
    expiresAt: null,
    orgIds: [],
  },
};

const userSession: Session = {
  id: 6262,
  email: "usage@example.com",
  user: { id: "6262", email: "usage@example.com", name: "U", roles: [] },
  roles: [],
  expires: new Date(Date.now() + 60_000).toISOString(),
};

const fault = new Error("driver fault");

const seen: unknown[] = [];

const client = () =>
  createRouterClient(
    {
      event: {
        list: publicReadProcedure
          .input(
            z.object({ orgId: z.number(), pageSize: z.number().optional() }),
          )
          .handler(() => "ran"),
        missing: publicReadProcedure
          .input(z.object({ id: z.number() }))
          .handler(() => {
            throw new ORPCError("NOT_FOUND");
          }),
        broken: publicReadProcedure
          .input(z.object({ id: z.number() }))
          .handler(() => {
            throw fault;
          }),
      },
    },
    {
      context: () => ({
        reqHeaders: new Headers({ [Header.Client]: Client.ORPC }),
      }),
      interceptors: [onError((error) => void seen.push(error))],
    },
  );

const usageLines = () =>
  mockLogInfo.mock.calls.filter(
    (call: unknown[]) => call[0] === "api.auth.api_key_usage",
  );

describe("API-key usage line from the session middleware", () => {
  beforeEach(() => {
    mockLogInfo.mockReset();
    seen.length = 0;
    mockLimit.mockResolvedValue({
      success: true,
      limit: 10,
      remaining: 9,
      reset: Date.now() + 60_000,
    });
  });

  it("names only the fields the route declares", async () => {
    await mockAuthWithSession(apiKeySession);
    const input = { orgId: 7, "person@example.invalid": 1 };

    await expect(client().event.list(input)).resolves.toBe("ran");

    expect(usageLines()).toEqual([
      [
        "api.auth.api_key_usage",
        {
          apiKeyId: API_KEY_ID,
          procedure: "event.list",
          parameterNames: ["orgId"],
          parameterCount: 2,
          status: 200,
        },
      ],
    ]);
  });

  it("records input the route rejects without naming its keys", async () => {
    await mockAuthWithSession(apiKeySession);
    const input = { "person@example.invalid": 1 } as unknown as {
      orgId: number;
    };

    await expect(client().event.list(input)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });

    expect(usageLines()).toEqual([
      [
        "api.auth.api_key_usage",
        {
          apiKeyId: API_KEY_ID,
          procedure: "event.list",
          parameterNames: [],
          parameterCount: 1,
          status: 400,
        },
      ],
    ]);
  });

  it("records a typed error's status and passes the error on", async () => {
    await mockAuthWithSession(apiKeySession);

    await expect(client().event.missing({ id: 9 })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    expect(usageLines()).toHaveLength(1);
    expect(usageLines()[0]?.[1]).toMatchObject({
      procedure: "event.missing",
      parameterNames: ["id"],
      status: 404,
    });
  });

  it("records an untyped fault as 500 and passes the original on", async () => {
    await mockAuthWithSession(apiKeySession);

    await expect(client().event.broken({ id: 9 })).rejects.toBeDefined();

    expect(usageLines()).toHaveLength(1);
    expect(usageLines()[0]?.[1]).toMatchObject({
      procedure: "event.broken",
      status: 500,
    });
    // The error reporter sees the fault itself, not a wrapper around it.
    expect(seen).toEqual([fault]);
    expect(seen[0]).toBe(fault);
  });

  it("writes no usage line for a user session", async () => {
    await mockAuthWithSession(userSession);

    await expect(client().event.list({ orgId: 7 })).resolves.toBe("ran");

    expect(usageLines()).toEqual([]);
  });
});
