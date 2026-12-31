import { describe, expect, it, vi } from "vitest";

const { getUserRoles } = vi.hoisted(() => ({ getUserRoles: vi.fn() }));
vi.mock("@acme/db", () => ({ getUserRoles }));

const { clientPrivileges, isNationAdmin, resourcePrivileges } =
  await import("~/lib/client-access");

const db = {} as Parameters<typeof isNationAdmin>[0];
const nationAdmin = [{ orgId: 1, orgName: "F3 Nation", roleName: "admin" }];

describe("isNationAdmin", () => {
  it("is false for an id that isn't a number, without a lookup", async () => {
    getUserRoles.mockClear();
    expect(await isNationAdmin(db, "abc")).toBe(false);
    expect(getUserRoles).not.toHaveBeenCalled();
  });

  it("reads the user's roles", async () => {
    getUserRoles.mockResolvedValueOnce(nationAdmin);
    expect(await isNationAdmin(db, "5")).toBe(true);
    expect(getUserRoles).toHaveBeenLastCalledWith(db, 5);
  });
});

describe("privileges for a nation admin", () => {
  it.each(["create", "read", "list", "update", "rotate", "delete"])(
    "allow the client action %s",
    async (action) => {
      getUserRoles.mockResolvedValueOnce(nationAdmin);
      expect(await clientPrivileges(db)({ action, user: { id: 1 } })).toBe(
        true,
      );
    },
  );

  it("refuse configuring client_credentials scopes", async () => {
    getUserRoles.mockResolvedValue(nationAdmin);
    expect(
      await clientPrivileges(db)({
        action: "configure-client-credentials-scopes",
        user: { id: 1 },
      }),
    ).toBe(false);
  });

  it.each(["read", "list", "link", "unlink"])(
    "allow the resource action %s",
    async (action) => {
      getUserRoles.mockResolvedValueOnce(nationAdmin);
      expect(await resourcePrivileges(db)({ action, user: { id: 1 } })).toBe(
        true,
      );
    },
  );

  it.each(["create", "update", "delete"])(
    "refuse the resource action %s",
    async (action) => {
      getUserRoles.mockResolvedValue(nationAdmin);
      expect(await resourcePrivileges(db)({ action, user: { id: 1 } })).toBe(
        false,
      );
    },
  );

  it("refuse a caller with no user", async () => {
    expect(await clientPrivileges(db)({ action: "list" })).toBe(false);
    expect(await resourcePrivileges(db)({ action: "list" })).toBe(false);
  });

  it("refuse a region admin", async () => {
    getUserRoles.mockResolvedValue([
      { orgId: 9, orgName: "Region", roleName: "admin" },
    ]);
    expect(
      await resourcePrivileges(db)({ action: "link", user: { id: 2 } }),
    ).toBe(false);
  });
});
