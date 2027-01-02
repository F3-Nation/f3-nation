import type { JWT } from "next-auth/jwt";
import { encode } from "next-auth/jwt";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { OrgRole } from "@acme/shared/app/types";
import type * as Auth from "@acme/auth";
import type * as AdapterModule from "@acme/auth/lib/md-pg-drizzzle-adapter";
import { ProviderId } from "@acme/shared/common/enums";

// The jwt callback re-reads roles through the auth adapter. config.ts imports
// the adapter relatively; vitest resolves both specifiers to the same file, so
// this mock is what the callback sees.
const getUser = vi.fn();
vi.mock("@acme/auth/lib/md-pg-drizzzle-adapter", async (importOriginal) => {
  const actual = await importOriginal<typeof AdapterModule>();
  return {
    ...actual,
    MDPGDrizzleAdapter: (
      ...args: Parameters<typeof actual.MDPGDrizzleAdapter>
    ) => ({
      ...actual.MDPGDrizzleAdapter(...args),
      getUser,
    }),
  };
});

// getSessionFromHeaders looks the account up in the database, which apps/api's
// session tests cover. Here it always exists.
const accountStillExists = vi.fn();
vi.mock("@acme/auth/lib/account-still-exists", () => ({ accountStillExists }));

const EDITOR: OrgRole = { orgId: 42, orgName: "Anytown", roleName: "editor" };
const FORGED_ADMIN: OrgRole = {
  orgId: 1,
  orgName: "F3 Nation",
  roleName: "admin",
};

type JwtCallback = (params: {
  token: JWT;
  user?: unknown;
  account?: { provider: string };
  trigger?: "signIn" | "signUp" | "update";
  session?: unknown;
}) => Promise<JWT | null>;

const loadJwtCallback = async (): Promise<JwtCallback> => {
  vi.resetModules();
  // @acme/env validates the full server env on import; config.ts pulls it in
  // through the db client.
  vi.stubEnv("SKIP_ENV_VALIDATION", "1");
  const { authConfig } = await import("@acme/auth/config");
  return authConfig.callbacks!.jwt as unknown as JwtCallback;
};

const token = (overrides: Partial<JWT> = {}): JWT =>
  ({
    id: 7,
    email: "pax@example.com",
    name: "Pax",
    roles: [EDITOR],
    rolesVersion: 1,
    ...overrides,
  }) as JWT;

afterEach(() => vi.unstubAllEnvs());

describe("jwt callback on trigger=update", () => {
  // The first import transforms the whole auth and db module graph, which can
  // outlast the 5s test timeout on a busy CI runner. resetModules() keeps that
  // transform cache, so warming it here leaves each test's own import fast.
  beforeAll(async () => {
    await loadJwtCallback();
  }, 30_000);

  beforeEach(() => {
    getUser.mockReset();
  });

  it("ignores roles in the client-supplied session payload", async () => {
    getUser.mockResolvedValue({ id: 7, roles: [EDITOR] });
    const jwt = await loadJwtCallback();

    const result = await jwt({
      token: token(),
      trigger: "update",
      session: { roles: [FORGED_ADMIN] },
    });

    expect(result?.roles).toEqual([EDITOR]);
    expect(getUser).toHaveBeenCalledWith(7);
  });

  it("refreshes roles from the database for the token's own user", async () => {
    getUser.mockResolvedValue({ id: 7, roles: [EDITOR, FORGED_ADMIN] });
    const jwt = await loadJwtCallback();

    const result = await jwt({
      token: token({ roles: [] }),
      trigger: "update",
    });

    expect(result?.roles).toEqual([EDITOR, FORGED_ADMIN]);
    expect(getUser).toHaveBeenCalledWith(7);
  });

  it("looks up a string token id as a number", async () => {
    getUser.mockResolvedValue({ id: 7, roles: [EDITOR] });
    const jwt = await loadJwtCallback();

    await jwt({ token: token({ id: "7" }), trigger: "update" });

    expect(getUser).toHaveBeenCalledWith(7);
  });

  it("signs out when the user no longer exists", async () => {
    getUser.mockResolvedValue(null);
    const jwt = await loadJwtCallback();

    const result = await jwt({
      token: token(),
      trigger: "update",
      session: { roles: [FORGED_ADMIN] },
    });

    expect(result).toBeNull();
  });

  it("signs out without a lookup when the token has no usable id", async () => {
    const jwt = await loadJwtCallback();

    const result = await jwt({
      token: token({ id: undefined }),
      trigger: "update",
      session: { roles: [FORGED_ADMIN] },
    });

    expect(result).toBeNull();
    expect(getUser).not.toHaveBeenCalled();
  });

  it.each(["not-a-number", "7.5", ""])(
    "signs out without a lookup when the token id is %j",
    async (id) => {
      const jwt = await loadJwtCallback();

      const result = await jwt({
        token: token({ id }),
        trigger: "update",
        session: { roles: [FORGED_ADMIN] },
      });

      expect(result).toBeNull();
      expect(getUser).not.toHaveBeenCalled();
    },
  );

  // Fail closed: the callback must reject rather than keep the old roles.
  // @auth/core's session action catches the rejection and clears the session
  // cookie (lib/actions/session.js, `sessionStore.clean()`); that part is
  // @auth/core's behavior and is not re-tested here.
  it("rejects, keeping nothing, when the database lookup fails", async () => {
    getUser.mockRejectedValue(new Error("db outage"));
    const jwt = await loadJwtCallback();

    await expect(
      jwt({
        token: token(),
        trigger: "update",
        session: { roles: [FORGED_ADMIN] },
      }),
    ).rejects.toThrow("db outage");
  });

  it("leaves roles alone on a plain session read", async () => {
    const jwt = await loadJwtCallback();

    const result = await jwt({ token: token() });

    expect(result?.roles).toEqual([EDITOR]);
    expect(getUser).not.toHaveBeenCalled();
  });

  it("stamps the roles marker on sign-in", async () => {
    const jwt = await loadJwtCallback();

    const result = await jwt({
      token: token({ rolesVersion: undefined }),
      user: { id: 7, email: "pax@example.com", name: "Pax", roles: [EDITOR] },
      trigger: "signIn",
    });

    expect(result?.rolesVersion).toBe(1);
    expect(result?.roles).toEqual([EDITOR]);
  });
});

// Tokens minted before the fix carry no marker and may hold forged roles.
describe("jwt callback on a pre-marker token", () => {
  beforeEach(() => {
    getUser.mockReset();
  });

  it("replaces embedded roles with the database's on a plain read", async () => {
    getUser.mockResolvedValue({ id: 7, roles: [EDITOR] });
    const jwt = await loadJwtCallback();

    const result = await jwt({
      token: token({ roles: [FORGED_ADMIN], rolesVersion: undefined }),
    });

    expect(getUser).toHaveBeenCalledWith(7);
    expect(result?.roles).toEqual([EDITOR]);
    expect(result?.rolesVersion).toBe(1);
  });

  it("signs out on a plain read when the user no longer exists", async () => {
    getUser.mockResolvedValue(null);
    const jwt = await loadJwtCallback();

    const result = await jwt({
      token: token({ roles: [FORGED_ADMIN], rolesVersion: undefined }),
    });

    expect(result).toBeNull();
  });
});

describe("development identity provenance", () => {
  beforeEach(() => getUser.mockReset());

  it.each([
    [ProviderId.DEV_MODE, false, true],
    [ProviderId.EMAIL, true, false],
    [ProviderId.OTP, true, false],
  ])(
    "derives the marker from the trusted %s sign-in provider",
    async (provider, previous, expected) => {
      const jwt = await loadJwtCallback();
      const result = await jwt({
        token: token({ devMode: previous }),
        user: { id: "1", email: "pax@example.com", roles: [EDITOR] },
        account: { provider },
        trigger: "signIn",
      });
      expect(result?.devMode).toBe(expected);
      expect(result?.id).toBe("1");
    },
  );

  it.each([true, false])(
    "preserves signed provenance %s on reads and ignores client updates",
    async (devMode) => {
      getUser.mockResolvedValue({ id: 7, roles: [EDITOR] });
      const jwt = await loadJwtCallback();
      const current = token({ devMode });
      expect((await jwt({ token: current }))?.devMode).toBe(devMode);
      expect(
        (
          await jwt({
            token: current,
            trigger: "update",
            session: { devMode: !devMode },
          })
        )?.devMode,
      ).toBe(devMode);
    },
  );

  it.each([true, false, undefined])(
    "preserves marker %s through real encrypted-cookie resolution",
    async (devMode) => {
      await loadJwtCallback();
      accountStillExists.mockReset().mockResolvedValue(true);
      const { authConfig } = await import("@acme/auth/config");
      const secret = "synthetic-cookie-provenance-test-secret";
      authConfig.secret = secret;
      authConfig.trustHost = true;
      const { getSessionFromHeaders } =
        await vi.importActual<typeof Auth>("@acme/auth");
      const cookieName = authConfig.cookies!.sessionToken!.name!;
      const encoded = await encode({
        secret,
        salt: cookieName,
        token: token({ id: "1", devMode }),
      });
      const session = await getSessionFromHeaders(
        new Headers({
          host: "localhost:3000",
          "x-forwarded-proto": "http",
          cookie: `${cookieName}=${encoded}`,
        }),
      );
      expect(session?.id).toBe("1");
      expect(session?.devMode).toBe(devMode);
      expect(getUser).not.toHaveBeenCalled();
    },
  );
});
