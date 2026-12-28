/**
 * These tests require TEST_DATABASE_URL to point at the seeded test database.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createEditorSession,
  createNationAdminSession,
  createOrgTree,
  createTestClient,
  mockAuthWithSession,
} from "../../__tests__/test-utils";
import { triggerMapAppRevalidation } from "../../lib/revalidate-map";

describe("map.revalidate without the super-admin key", () => {
  const tree = createOrgTree();

  beforeEach(() => {
    vi.mocked(triggerMapAppRevalidation).mockClear();
  });
  afterEach(async () => {
    await tree.cleanup();
  });

  it("refuses a signed-out caller", async () => {
    await mockAuthWithSession(null);

    await expect(createTestClient().map.revalidate()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(triggerMapAppRevalidation).not.toHaveBeenCalled();
  });

  it("refuses a region editor", async () => {
    const region = await tree.create({ orgType: "region" });
    await mockAuthWithSession(
      createEditorSession({ orgId: region.id, orgName: region.name }),
    );

    await expect(createTestClient().map.revalidate()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(triggerMapAppRevalidation).not.toHaveBeenCalled();
  });

  it("refreshes the map for a nation admin", async () => {
    await mockAuthWithSession(await createNationAdminSession());

    await expect(createTestClient().map.revalidate()).resolves.toEqual({
      success: true,
    });
    expect(triggerMapAppRevalidation).toHaveBeenCalledOnce();
  });
});
