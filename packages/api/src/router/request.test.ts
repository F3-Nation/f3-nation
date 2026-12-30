/**
 * Tests for Request Router endpoints
 *
 * These tests require:
 * - TEST_DATABASE_URL environment variable to be set
 * - Test database to be seeded with test data
 *
 * Note: The request router handles update/delete requests for the map.
 * It has complex permission logic and integrates with locations, events, AOs, etc.
 */

import { vi } from "vitest";
import type { checkHasRolesOnOrgs } from "../check-has-role-on-org";
import * as requestHandlers from "../lib/update-request-handlers";
import { waitForRegionNotificationTasks } from "./request";

// Use vi.hoisted to ensure mockLimit is available when vi.mock runs (mocks are hoisted)
const mockLimit = vi.hoisted(() => vi.fn());
const mockNotifyMapDataChange = vi.hoisted(() => vi.fn());
const mockNotifyMapChangeRequest = vi.hoisted(() => vi.fn());
const mockMaybeNotifyRegionInABox = vi.hoisted(() => vi.fn());
const mockPermissionOrgId = vi.hoisted(() => ({
  value: null as number | null,
}));

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: mockLimit };
  }),
}));

vi.mock("../lib/webhook-events", () => ({
  notifyMapDataChange: mockNotifyMapDataChange,
}));

vi.mock("../services/map-request-notification", () => ({
  notifyMapChangeRequest: mockNotifyMapChangeRequest,
}));

vi.mock("../lib/first-event-service", () => ({
  maybeNotifyRegionInABox: mockMaybeNotifyRegionInABox,
}));

vi.mock("../check-has-role-on-org", async (importOriginal) => {
  const original = await importOriginal<{
    checkHasRolesOnOrgs: typeof checkHasRolesOnOrgs;
  }>();
  return {
    ...original,
    // checkUpdatePermissions (used by validateSubmissionByAdmin) resolves its
    // orgs through the batched check, so the forced-success override lives here.
    checkHasRolesOnOrgs: async (
      params: Parameters<typeof original.checkHasRolesOnOrgs>[0],
    ) => {
      const results = await original.checkHasRolesOnOrgs(params);
      return results.map((result, i) =>
        params.checks[i]?.orgId === mockPermissionOrgId.value
          ? { ...result, success: true }
          : result,
      );
    },
  };
});

import { eq, schema, sql } from "@acme/db";
import {
  afterAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import {
  cleanup,
  createAdminSession,
  createEditorSession,
  createTestClient,
  createUserSession,
  db,
  getOrCreateF3NationOrg,
  getOrCreateRoles,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";

describe("Request Router", () => {
  // Track created entities for cleanup
  const createdRequestIds: string[] = [];
  const createdEventIds: number[] = [];
  const createdEventTypeIds: number[] = [];
  const createdLocationIds: number[] = [];
  const createdOrgIds: number[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    mockPermissionOrgId.value = null;
    // Reset rate limiter to allow requests
    mockLimit.mockResolvedValue({
      success: true,
      limit: 10,
      remaining: 9,
      reset: Date.now() + 60000,
    });
    mockNotifyMapChangeRequest.mockResolvedValue(undefined);
    mockMaybeNotifyRegionInABox.mockResolvedValue(undefined);
  });

  afterAll(async () => {
    // Clean up in reverse order
    for (const requestId of createdRequestIds.reverse()) {
      try {
        await cleanup.updateRequest(requestId);
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const eventId of createdEventIds.reverse()) {
      try {
        await cleanup.event(eventId);
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const eventTypeId of createdEventTypeIds.reverse()) {
      try {
        await cleanup.eventType(eventTypeId);
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const locationId of createdLocationIds.reverse()) {
      try {
        await cleanup.location(locationId);
      } catch {
        // Ignore errors during cleanup
      }
    }
    for (const orgId of createdOrgIds.reverse()) {
      try {
        await cleanup.org(orgId);
      } catch {
        // Ignore errors during cleanup
      }
    }
  });

  // Helper to create test region
  const createTestRegion = async () => {
    const nationOrg = await getOrCreateF3NationOrg();
    const [region] = await db
      .insert(schema.orgs)
      .values({
        name: `Test Region ${uniqueId()}`,
        orgType: "region",
        parentId: nationOrg.id,
        isActive: true,
      })
      .returning();

    if (!region) throw new Error("Failed to create test region");
    createdOrgIds.push(region.id);
    return region;
  };

  // Helper to create test AO
  const createTestAO = async (regionId: number) => {
    const [ao] = await db
      .insert(schema.orgs)
      .values({
        name: `Test AO ${uniqueId()}`,
        orgType: "ao",
        parentId: regionId,
        isActive: true,
      })
      .returning();

    if (!ao) throw new Error("Failed to create test AO");
    createdOrgIds.push(ao.id);
    return ao;
  };

  // Helper to create test location
  const createTestLocation = async (orgId: number) => {
    const [location] = await db
      .insert(schema.locations)
      .values({
        name: `Test Location ${uniqueId()}`,
        orgId,
        isActive: true,
        latitude: 35.5,
        longitude: -80.5,
      })
      .returning();

    if (!location) throw new Error("Failed to create test location");
    createdLocationIds.push(location.id);
    return location;
  };

  // Helper to create test event
  const createTestEvent = async (aoId: number, locationId: number) => {
    const [event] = await db
      .insert(schema.events)
      .values({
        name: `Test Event ${uniqueId()}`,
        orgId: aoId,
        locationId,
        dayOfWeek: "monday",
        startTime: "0530",
        isActive: true,
        highlight: false,
        startDate: "2026-01-01",
      })
      .returning();

    if (!event) throw new Error("Failed to create test event");
    createdEventIds.push(event.id);
    return event;
  };

  describe("myLocationEditStatus", () => {
    const submitter = createUserSession({
      userId: 9021,
      email: "marker-editor@example.com",
    });

    const submitLocationEdit = async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const edit = {
        id: crypto.randomUUID(),
        requestType: "edit_ao_and_location" as const,
        originalRegionId: region.id,
        originalAoId: ao.id,
        originalLocationId: location.id,
        submittedBy: "ignored@example.com",
        aoName: ao.name,
        locationLat: 36,
        locationLng: -81,
      };
      await mockAuthWithSession(submitter);
      const client = createTestClient();
      const result = await client.request.submitEditAOAndLocationRequest(edit);
      createdRequestIds.push(result.updateRequest.id);
      expect(result.status).toBe("pending");
      return { client, edit, location };
    };

    it("rejects an ordinary submission that reuses a pending edit ID", async () => {
      const { client, edit, location } = await submitLocationEdit();
      await mockAuthWithSession(await createAdminSession());
      await expect(
        client.request.submitEditAOAndLocationRequest({
          ...edit,
          aoName: "Changed AO",
          locationLat: 39,
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });

      const [saved] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, edit.id));
      expect(saved).toMatchObject({
        status: "pending",
        submittedBy: submitter.user?.email,
        reviewedBy: null,
        locationLat: edit.locationLat,
        aoName: edit.aoName,
      });
      const [pin] = await db
        .select()
        .from(schema.locations)
        .where(eq(schema.locations.id, location.id));
      expect(pin?.latitude).toBe(location.latitude);
      const [ao] = await db
        .select()
        .from(schema.orgs)
        .where(eq(schema.orgs.id, edit.originalAoId));
      expect(ao?.name).toBe(edit.aoName);
      expect(mockNotifyMapDataChange).not.toHaveBeenCalled();
    });

    it("checks the filed region as well as the reviewer's corrected destination", async () => {
      const { client, edit } = await submitLocationEdit();
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const correction = {
        ...edit,
        originalRegionId: region.id,
        originalAoId: ao.id,
        originalLocationId: location.id,
        aoName: ao.name,
      };

      await mockAuthWithSession(
        createEditorSession({
          orgId: region.id,
          orgName: region.name,
        }),
      );
      await expect(
        client.request.validateSubmissionByAdmin(correction),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(mockNotifyMapDataChange).not.toHaveBeenCalled();
      const [row] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, edit.id));
      expect(row).toMatchObject({
        status: "pending",
        regionId: edit.originalRegionId,
        reviewedBy: null,
      });

      await mockAuthWithSession(await createAdminSession());
      const approval =
        await client.request.validateSubmissionByAdmin(correction);
      expect(approval.status).toBe("approved");
    });

    it.each(["location", "AO"])(
      "credits the reviewer when the %s changes",
      async (changed) => {
        const { client, edit } = await submitLocationEdit();
        const admin = await createAdminSession();
        await mockAuthWithSession(admin);
        const target =
          changed === "location"
            ? {
                originalLocationId: (
                  await createTestLocation(edit.originalAoId)
                ).id,
              }
            : { originalAoId: (await createTestAO(edit.originalRegionId)).id };
        await client.request.validateSubmissionByAdmin({ ...edit, ...target });
        const [saved] = await db
          .select()
          .from(schema.updateRequests)
          .where(eq(schema.updateRequests.id, edit.id));
        expect(saved).toMatchObject({
          status: "approved",
          submittedBy: admin.user?.email,
          reviewedBy: admin.user?.email,
        });
      },
    );

    it.each(["edit_ao_and_location", "delete_ao"] as const)(
      "%s cannot replace a pending edit inserted after the initial ID check",
      async (requestType) => {
        const { client, edit } = await submitLocationEdit();
        const id = crypto.randomUUID();
        createdRequestIds.push(id);
        mockNotifyMapChangeRequest.mockClear();

        // Let the competing submission commit between the preflight read and insert.
        const record = requestHandlers.recordUpdateRequest;
        const spy = vi
          .spyOn(requestHandlers, "recordUpdateRequest")
          .mockImplementationOnce(async (params) => {
            await client.request.submitEditAOAndLocationRequest({
              ...edit,
              id,
              locationLat: 38,
            });
            return record(params);
          });
        onTestFinished(() => spy.mockRestore());

        const submission =
          requestType === "delete_ao"
            ? client.request.submitDeleteAORequest({ ...edit, id, requestType })
            : client.request.submitEditAOAndLocationRequest({
                ...edit,
                id,
                locationLat: 37,
              });
        await expect(submission).rejects.toMatchObject({ code: "CONFLICT" });
        expect(mockNotifyMapChangeRequest).toHaveBeenCalledTimes(1);
        const [saved] = await db
          .select()
          .from(schema.updateRequests)
          .where(eq(schema.updateRequests.id, id));
        expect(saved?.locationLat).toBe(38);
      },
    );

    it("keeps the submitter's status visible when a reviewer corrects the pin", async () => {
      const { client, edit, location } = await submitLocationEdit();
      const lookup = { id: edit.id, locationId: location.id };
      expect(await client.request.myLocationEditStatus(lookup)).toBe("pending");
      expect(
        await client.request.myLocationEditStatus({
          ...lookup,
          id: crypto.randomUUID(),
        }),
      ).toBeNull();
      expect(
        await client.request.myLocationEditStatus({
          ...lookup,
          locationId: location.id + 1,
        }),
      ).toBeNull();

      const admin = await createAdminSession();
      await mockAuthWithSession(admin);
      expect(await client.request.myLocationEditStatus(lookup)).toBeNull();
      await client.request.validateSubmissionByAdmin({
        ...edit,
        locationLat: 37,
      });
      expect(await client.request.myLocationEditStatus(lookup)).toBeNull();

      await mockAuthWithSession(submitter);
      expect(await client.request.myLocationEditStatus(lookup)).toBe(
        "approved",
      );
      const [saved] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, lookup.id));
      expect(saved).toMatchObject({
        submittedBy: submitter.user?.email,
        reviewedBy: admin.user?.email,
        locationLat: 37,
      });
      const [pin] = await db
        .select({
          lat: schema.locations.latitude,
          lng: schema.locations.longitude,
        })
        .from(schema.locations)
        .where(eq(schema.locations.id, location.id));
      expect(pin).toEqual({ lat: 37, lng: -81 });
    });

    it("hides other request types for the same submitter and location", async () => {
      const region = await createTestRegion();
      const location = await createTestLocation(region.id);
      const lookup = { id: crypto.randomUUID(), locationId: location.id };
      await db.insert(schema.updateRequests).values({
        ...lookup,
        requestType: "delete_ao",
        regionId: region.id,
        submittedBy: "marker-editor@example.com",
      });
      createdRequestIds.push(lookup.id);
      await mockAuthWithSession(submitter);
      expect(
        await createTestClient().request.myLocationEditStatus(lookup),
      ).toBeNull();
    });

    it.each([0, 2147483648])(
      "rejects out-of-range location ID %i",
      async (locationId) => {
        await mockAuthWithSession(submitter);
        await expect(
          createTestClient().request.myLocationEditStatus({
            id: crypto.randomUUID(),
            locationId,
          }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      },
    );

    it("requires a user session even when a key belongs to the submitter", async () => {
      const lookup = { id: crypto.randomUUID(), locationId: 1 };
      const client = createTestClient();
      await mockAuthWithSession(null);
      await expect(
        client.request.myLocationEditStatus(lookup),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      await mockAuthWithSession({
        ...submitter,
        user: { ...submitter.user, email: null, roles: [] },
      });
      await expect(
        client.request.myLocationEditStatus(lookup),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      await mockAuthWithSession({
        ...submitter,
        apiKey: {
          id: 1,
          key: "test...key",
          ownerId: submitter.id,
          revokedAt: null,
          expiresAt: null,
          orgIds: [],
        },
      });
      await expect(
        client.request.myLocationEditStatus(lookup),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
  });

  describe("all", () => {
    it("pages tied sort values without repeats or omissions and preserves sort precedence", async () => {
      await getOrCreateRoles();
      const nationOrg = await getOrCreateF3NationOrg();
      const [user] = await db
        .insert(schema.users)
        .values({
          email: `${uniqueId()}@example.com`,
          f3Name: "Pagination Admin",
        })
        .returning({ id: schema.users.id });
      const [adminRole] = await db
        .select({ id: schema.roles.id })
        .from(schema.roles)
        .where(eq(schema.roles.name, "admin"));
      if (!user || !adminRole) throw new Error("Failed to seed nation admin");
      onTestFinished(() => cleanup.user(user.id));
      await db
        .insert(schema.rolesXUsersXOrg)
        .values({ userId: user.id, orgId: nationOrg.id, roleId: adminRole.id });
      const session = await createAdminSession();
      await mockAuthWithSession({
        ...session,
        id: user.id,
        user: {
          id: String(user.id),
          email: session.email,
          roles: session.roles ?? [],
        },
      });

      const region = await createTestRegion();
      const prefix = `Pagination ${uniqueId()}`;
      const requests = await db
        .insert(schema.updateRequests)
        .values(
          Array.from({ length: 40 }, (_, index) => ({
            regionId: region.id,
            requestType: "create_event" as const,
            eventName: `${prefix} ${index % 2 ? "Alpha" : "Zulu"}`,
            submittedBy: "pagination@example.com",
            status: "pending" as const,
          })),
        )
        .returning({
          id: schema.updateRequests.id,
          name: schema.updateRequests.eventName,
        });
      createdRequestIds.push(...requests.map((request) => request.id));
      // Move a tied tuple so physical row order cannot stand in for ID order.
      await db
        .update(schema.updateRequests)
        .set({ eventName: sql`${schema.updateRequests.eventName}` })
        .where(eq(schema.updateRequests.id, requests[0]!.id));
      const byId = [...requests].sort((a, b) =>
        a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
      );
      const client = createTestClient();
      const unsorted = await client.request.all({
        searchTerm: prefix,
        sorting: [],
        pageSize: 50,
      });
      expect(unsorted.requests.map((request) => request.id)).toEqual(
        byId.map((request) => request.id),
      );
      for (const desc of [false, true]) {
        for (const id of ["status", "workoutName"]) {
          const expected = [...byId]
            .sort((a, b) =>
              id === "status"
                ? 0
                : (a.name! < b.name! ? -1 : a.name! > b.name! ? 1 : 0) *
                  (desc ? -1 : 1),
            )
            .map((request) => request.id);
          for (const pageSize of [5, 7]) {
            const paged: string[] = [];
            for (
              let pageIndex = 0;
              pageIndex < Math.ceil(40 / pageSize);
              pageIndex++
            ) {
              const page = await client.request.all({
                searchTerm: prefix,
                sorting: [{ id, desc }],
                pageIndex,
                pageSize,
              });
              expect(page.totalCount).toBe(40);
              paged.push(...page.requests.map((request) => request.id));
            }
            expect(paged).toEqual(expected);
            expect(new Set(paged).size).toBe(40);
          }
        }
      }
      for (const sorting of [
        undefined,
        [
          { id: "status", desc: false },
          { id: "id", desc: true },
        ],
      ]) {
        const result = await client.request.all({
          searchTerm: prefix,
          sorting,
          pageSize: 50,
        });
        expect(result.requests.map((request) => request.id)).toEqual(
          byId.map((request) => request.id).reverse(),
        );
      }
    });

    it("should return a list of update requests", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();
      const result = await client.request.all({
        pageIndex: 0,
        pageSize: 10,
      });

      expect(result).toHaveProperty("requests");
      expect(result).toHaveProperty("totalCount");
      expect(Array.isArray(result.requests)).toBe(true);
    });

    it("should paginate results correctly", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();
      const page1 = await client.request.all({
        pageIndex: 0,
        pageSize: 2,
      });

      const page2 = await client.request.all({
        pageIndex: 1,
        pageSize: 2,
      });

      expect(page1.requests.length).toBeLessThanOrEqual(2);
      expect(page2.requests.length).toBeLessThanOrEqual(2);

      // Results should be different if there are more than 2 requests
      if (
        page1.totalCount > 2 &&
        page1.requests.length > 0 &&
        page2.requests.length > 0
      ) {
        expect(page1.requests[0]?.id).not.toBe(page2.requests[0]?.id);
      }
    });

    it("should filter by status", async () => {
      // request.all scopes by database roles, so seed a real nation admin.
      await getOrCreateRoles();
      const nationOrg = await getOrCreateF3NationOrg();
      const [user] = await db
        .insert(schema.users)
        .values({ email: `${uniqueId()}@example.com`, f3Name: "Status Admin" })
        .returning({ id: schema.users.id });
      const [adminRole] = await db
        .select({ id: schema.roles.id })
        .from(schema.roles)
        .where(eq(schema.roles.name, "admin"));
      if (!user || !adminRole) throw new Error("Failed to seed nation admin");
      onTestFinished(() => cleanup.user(user.id));
      await db
        .insert(schema.rolesXUsersXOrg)
        .values({ userId: user.id, orgId: nationOrg.id, roleId: adminRole.id });

      const region = await createTestRegion();
      const eventName = `Status Filter ${uniqueId()}`;
      const [pending] = await db
        .insert(schema.updateRequests)
        .values({
          regionId: region.id,
          requestType: "create_event",
          eventName,
          submittedBy: "submitter@example.com",
          status: "pending",
        })
        .returning({ id: schema.updateRequests.id });
      if (!pending) throw new Error("Failed to create request");
      createdRequestIds.push(pending.id);

      const session = await createAdminSession();
      await mockAuthWithSession({
        ...session,
        id: user.id,
        user: {
          id: String(user.id),
          email: session.email,
          roles: session.roles ?? [],
        },
      });

      const client = createTestClient();
      const result = await client.request.all({
        statuses: ["pending"],
        searchTerm: eventName,
        pageIndex: 0,
        pageSize: 10,
      });

      expect(result.requests.map((r) => r.id)).toContain(pending.id);
      expect(result.requests.every((r) => r.status === "pending")).toBe(true);
    });

    it("should search requests", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();
      const result = await client.request.all({
        searchTerm: "test",
        pageIndex: 0,
        pageSize: 10,
      });

      expect(result).toHaveProperty("requests");
      expect(Array.isArray(result.requests)).toBe(true);
    });
  });

  describe("byId", () => {
    it("should return a request by ID", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();

      // Create a test request
      const [testRequest] = await db
        .insert(schema.updateRequests)
        .values({
          regionId: region.id,
          requestType: "create_event",
          eventName: `Test Request ${uniqueId()}`,
          submittedBy: "test@example.com",
          status: "pending",
        })
        .returning();

      if (!testRequest) throw new Error("Failed to create test request");
      createdRequestIds.push(testRequest.id);

      // byId scopes by the caller's DB roles, so seed a real editor.
      const [editor] = await db
        .insert(schema.users)
        .values({ email: `${uniqueId()}@example.com`, f3Name: "Editor" })
        .returning({ id: schema.users.id });
      const [editorRole] = await db
        .select({ id: schema.roles.id })
        .from(schema.roles)
        .where(eq(schema.roles.name, "editor"));
      if (!editor || !editorRole) throw new Error("Failed to seed editor");
      onTestFinished(() => cleanup.user(editor.id));
      await db.insert(schema.rolesXUsersXOrg).values({
        userId: editor.id,
        orgId: region.id,
        roleId: editorRole.id,
      });
      await mockAuthWithSession({
        ...createEditorSession({ orgId: region.id, orgName: region.name }),
        id: editor.id,
      });

      const client = createTestClient();
      const result = await client.request.byId({
        id: testRequest.id,
      });

      expect(result).toHaveProperty("request");
      expect(result.request).not.toBeNull();
      expect(result.request?.id).toBe(testRequest.id);
    });

    it("should return null for non-existent request", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const client = createTestClient();
      const result = await client.request.byId({
        id: "00000000-0000-0000-0000-000000000000",
      });

      expect(result.request).toBeNull();
    });
  });

  describe("canDeleteEvent", () => {
    it("should return false when no pending delete request exists", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();

      const ao = await createTestAO(region.id);

      const location = await createTestLocation(region.id);

      const event = await createTestEvent(ao.id, location.id);

      const client = createTestClient();
      const result = await client.request.canDeleteEvent({
        eventId: event.id,
      });

      // Returns false because no pending delete request exists
      expect(result.canDelete).toBe(false);
    });

    it("should return true when pending delete request exists", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();

      const ao = await createTestAO(region.id);

      const location = await createTestLocation(region.id);

      const event = await createTestEvent(ao.id, location.id);

      // Create a pending delete request for this event
      const [deleteRequest] = await db
        .insert(schema.updateRequests)
        .values({
          regionId: region.id,
          eventId: event.id,
          requestType: "delete_event",
          eventName: event.name,
          submittedBy: "test@example.com",
          status: "pending",
        })
        .returning();

      if (deleteRequest) {
        createdRequestIds.push(deleteRequest.id);
      }

      const client = createTestClient();
      const result = await client.request.canDeleteEvent({
        eventId: event.id,
      });

      expect(result.canDelete).toBe(true);
    });
  });

  describe("canEditRegions", () => {
    it("should check multiple orgs at once", async () => {
      const region1 = await createTestRegion();
      const region2 = await createTestRegion();

      // Only has permission on region1
      const session = createEditorSession({
        orgId: region1.id,
        orgName: region1.name,
      });
      await mockAuthWithSession(session);

      const client = createTestClient();
      const result = await client.request.canEditRegions({
        orgIds: [region1.id, region2.id],
      });

      expect(result.results).toBeDefined();
      expect(result.results.length).toBe(2);
      // First should have permission, second should not
      expect(result.results[0]?.success).toBe(true);
      expect(result.results[1]?.success).toBe(false);
    });

    it("should return true for users with editor permission", async () => {
      const region = await createTestRegion();

      const session = createEditorSession({
        orgId: region.id,
        orgName: region.name,
      });
      await mockAuthWithSession(session);

      const client = createTestClient();
      const result = await client.request.canEditRegions({
        orgIds: [region.id],
      });

      expect(result.results).toBeDefined();
      expect(result.results.length).toBe(1);
      expect(result.results[0]?.success).toBe(true);
    });

    it("should return false for users without permission", async () => {
      const region = await createTestRegion();

      // Session with permission on a different org
      const session = createEditorSession({
        orgId: 99999,
        orgName: "Other Org",
      });
      await mockAuthWithSession(session);

      const client = createTestClient();
      const result = await client.request.canEditRegions({
        orgIds: [region.id],
      });

      expect(result.results).toBeDefined();
      expect(result.results.every((r) => r.success === false)).toBe(true);
    });
  });

  describe("map data change notifications", () => {
    it("fires notifyMapDataChange when a request is applied (approved)", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const event = await createTestEvent(ao.id, location.id);

      // Admin on F3 Nation has editor rights on descendants, so the delete
      // request is applied immediately instead of going to review.
      const client = createTestClient();
      const result = await client.request.submitDeleteEventRequest({
        id: crypto.randomUUID(),
        requestType: "delete_event",
        submittedBy: "admin@example.com",
        originalEventId: event.id,
        originalRegionId: region.id,
      });
      createdRequestIds.push(result.updateRequest.id);

      expect(result.status).toBe("approved");
      expect(mockNotifyMapDataChange).toHaveBeenCalledWith(
        expect.objectContaining({ type: "map.deleted", eventId: event.id }),
      );

      // The approved row records who applied the change
      const [savedRequest] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, result.updateRequest.id));
      expect(savedRequest?.reviewedBy).toBe(session.user?.email);
      expect(savedRequest?.reviewedAt).toBeTruthy();
    });

    it("does not fire notifyMapDataChange when the request stays pending", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const event = await createTestEvent(ao.id, location.id);

      // Editor on an unrelated org has no permission on this region.
      const noPermSession = createEditorSession({
        orgId: 99999,
        orgName: "Other Org",
      });
      await mockAuthWithSession(noPermSession);

      const client = createTestClient();
      const result = await client.request.submitDeleteEventRequest({
        id: crypto.randomUUID(),
        requestType: "delete_event",
        submittedBy: "editor@example.com",
        originalEventId: event.id,
        originalRegionId: region.id,
      });
      createdRequestIds.push(result.updateRequest.id);

      expect(result.status).toBe("pending");
      expect(mockNotifyMapDataChange).not.toHaveBeenCalled();
      await waitForRegionNotificationTasks();
      expect(mockMaybeNotifyRegionInABox).not.toHaveBeenCalled();

      // A pending row has no reviewer yet
      const [savedRequest] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, result.updateRequest.id));
      expect(savedRequest?.reviewedBy).toBeNull();
      expect(savedRequest?.reviewedAt).toBeNull();
    });

    it("fires notifyMapChangeRequest to alert admins when a submission lands pending", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const event = await createTestEvent(ao.id, location.id);

      // Editor on an unrelated org has no permission on this region, so the
      // request is recorded pending instead of applied.
      const noPermSession = createEditorSession({
        orgId: 99999,
        orgName: "Other Org",
      });
      await mockAuthWithSession(noPermSession);

      const client = createTestClient();
      const result = await client.request.submitDeleteEventRequest({
        id: crypto.randomUUID(),
        requestType: "delete_event",
        submittedBy: "editor@example.com",
        originalEventId: event.id,
        originalRegionId: region.id,
      });
      createdRequestIds.push(result.updateRequest.id);

      expect(result.status).toBe("pending");
      expect(mockNotifyMapChangeRequest).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: result.updateRequest.id }),
      );
    });

    it("swallows a notifyMapChangeRequest failure instead of failing the submission", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const event = await createTestEvent(ao.id, location.id);

      const noPermSession = createEditorSession({
        orgId: 99999,
        orgName: "Other Org",
      });
      await mockAuthWithSession(noPermSession);

      mockNotifyMapChangeRequest.mockRejectedValueOnce(
        new Error("notification service unavailable"),
      );

      const client = createTestClient();
      const result = await client.request.submitDeleteEventRequest({
        id: crypto.randomUUID(),
        requestType: "delete_event",
        submittedBy: "editor@example.com",
        originalEventId: event.id,
        originalRegionId: region.id,
      });
      createdRequestIds.push(result.updateRequest.id);

      expect(mockNotifyMapChangeRequest).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: result.updateRequest.id }),
      );

      // The submission itself must succeed as pending despite the failed notify
      expect(result.status).toBe("pending");
      const [savedRequest] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, result.updateRequest.id));
      expect(savedRequest?.status).toBe("pending");
    });
  });

  describe("approved request atomicity", () => {
    it("does not notify when a qualifying event creation rolls back", async () => {
      await mockAuthWithSession(await createAdminSession());
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const eventName = `Rolled back series ${uniqueId()}`;

      // The handler inserts the event before its event-type association. An
      // invalid type FK fails that later write and rolls the whole apply back.
      await expect(
        createTestClient().request.submitCreateEventRequest({
          id: crypto.randomUUID(),
          requestType: "create_event",
          submittedBy: "admin@example.com",
          originalRegionId: region.id,
          originalAoId: ao.id,
          originalLocationId: location.id,
          eventName,
          eventDayOfWeek: "monday",
          eventStartTime: "0530",
          eventEndTime: "0630",
          eventTypeIds: [999_999_999],
        }),
      ).rejects.toThrow();

      expect(
        await db.query.events.findFirst({
          where: eq(schema.events.name, eventName),
        }),
      ).toBeUndefined();
      expect(mockMaybeNotifyRegionInABox).not.toHaveBeenCalled();
    });

    it("rolls back the applied change when recording the audit row fails", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const event = await createTestEvent(ao.id, location.id);

      // A non-UUID id passes schema validation but makes the updateRequests
      // insert fail, after the delete handler has already run.
      const client = createTestClient();
      await expect(
        client.request.submitDeleteEventRequest({
          id: "not-a-uuid",
          requestType: "delete_event",
          submittedBy: "admin@example.com",
          originalEventId: event.id,
          originalRegionId: region.id,
        }),
      ).rejects.toThrow();

      // The event deactivation must have been rolled back
      const [unchangedEvent] = await db
        .select()
        .from(schema.events)
        .where(eq(schema.events.id, event.id));
      expect(unchangedEvent?.isActive).toBe(true);
      expect(mockNotifyMapDataChange).not.toHaveBeenCalled();
      expect(mockMaybeNotifyRegionInABox).not.toHaveBeenCalled();
    });

    it("applies a multi-write handler through the nested transactions", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const event = await createTestEvent(ao.id, location.id);

      // delete_ao writes both the AO and its events; it runs as a savepoint
      // inside handleRequest's transaction (with updateAO nesting once more).
      const client = createTestClient();
      const result = await client.request.submitDeleteAORequest({
        id: crypto.randomUUID(),
        requestType: "delete_ao",
        submittedBy: "admin@example.com",
        originalAoId: ao.id,
        originalRegionId: region.id,
      });
      createdRequestIds.push(result.updateRequest.id);

      expect(result.status).toBe("approved");
      const [savedAo] = await db
        .select()
        .from(schema.orgs)
        .where(eq(schema.orgs.id, ao.id));
      const [savedEvent] = await db
        .select()
        .from(schema.events)
        .where(eq(schema.events.id, event.id));
      expect(savedAo?.isActive).toBe(false);
      expect(savedEvent?.isActive).toBe(false);
    });
  });

  describe("approved create requests", () => {
    it("records the created event id on the approved request row", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);

      const [eventType] = await db
        .insert(schema.eventTypes)
        .values({
          name: `Test Event Type ${uniqueId()}`,
          eventCategory: "first_f",
        })
        .returning();
      if (!eventType) throw new Error("Failed to create event type");
      createdEventTypeIds.push(eventType.id);

      const client = createTestClient();
      const result = await client.request.submitCreateEventRequest({
        id: crypto.randomUUID(),
        requestType: "create_event",
        submittedBy: "admin@example.com",
        originalAoId: ao.id,
        originalLocationId: location.id,
        originalRegionId: region.id,
        eventName: `Created Event ${uniqueId()}`,
        eventDayOfWeek: "monday",
        eventStartTime: "0530",
        eventEndTime: "0615",
        eventTypeIds: [eventType.id],
      });
      createdRequestIds.push(result.updateRequest.id ?? "");
      if (result.updateRequest.eventId) {
        createdEventIds.push(result.updateRequest.eventId);
      }

      expect(result.status).toBe("approved");
      await vi.waitFor(() =>
        expect(mockMaybeNotifyRegionInABox).toHaveBeenCalledWith(
          expect.anything(),
          region.id,
        ),
      );
      await waitForRegionNotificationTasks();

      // The approved row links to the event the handler just created
      const [savedRequest] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, result.updateRequest.id ?? ""));
      expect(savedRequest?.eventId).toBeTruthy();

      const [createdEvent] = await db
        .select()
        .from(schema.events)
        .where(eq(schema.events.id, savedRequest?.eventId ?? -1));
      expect(createdEvent?.orgId).toBe(ao.id);

      // The webhook payload carries the created event id too
      expect(mockNotifyMapDataChange).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "map.created",
          eventId: savedRequest?.eventId,
        }),
      );
    });

    it("records the created ao, location, and event ids on the approved request row", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();

      const [eventType] = await db
        .insert(schema.eventTypes)
        .values({
          name: `Test Event Type ${uniqueId()}`,
          eventCategory: "first_f",
        })
        .returning();
      if (!eventType) throw new Error("Failed to create event type");
      createdEventTypeIds.push(eventType.id);

      const client = createTestClient();
      const result =
        await client.request.submitCreateAOAndLocationAndEventRequest({
          id: crypto.randomUUID(),
          requestType: "create_ao_and_location_and_event",
          submittedBy: "admin@example.com",
          originalRegionId: region.id,
          aoName: `Created AO ${uniqueId()}`,
          eventName: `Created Event ${uniqueId()}`,
          eventDayOfWeek: "monday",
          eventStartTime: "0530",
          eventEndTime: "0615",
          eventTypeIds: [eventType.id],
          locationLat: 36.21,
          locationLng: -81.68,
          locationAddress: "123 Test Street",
          locationCity: "Boone",
          locationState: "NC",
          locationZip: "28607",
          locationCountry: "United States",
        });
      createdRequestIds.push(result.updateRequest.id);

      expect(result.status).toBe("approved");
      await vi.waitFor(() =>
        expect(mockMaybeNotifyRegionInABox).toHaveBeenCalledWith(
          expect.anything(),
          region.id,
        ),
      );

      // The approved row links to all three entities the handler created — not
      // just the event (the create_event case above), but the AO and location
      // too (created.aoId/locationId → the aoId/locationId columns). (#5)
      const [savedRequest] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, result.updateRequest.id));
      expect(savedRequest?.aoId).toBeTruthy();
      expect(savedRequest?.locationId).toBeTruthy();
      expect(savedRequest?.eventId).toBeTruthy();

      if (savedRequest?.aoId) createdOrgIds.push(savedRequest.aoId);
      if (savedRequest?.locationId)
        createdLocationIds.push(savedRequest.locationId);
      if (savedRequest?.eventId) createdEventIds.push(savedRequest.eventId);

      // The created event belongs to the created AO, and the AO to the region
      const [createdEvent] = await db
        .select()
        .from(schema.events)
        .where(eq(schema.events.id, savedRequest?.eventId ?? -1));
      expect(createdEvent?.orgId).toBe(savedRequest?.aoId);

      const [createdAo] = await db
        .select()
        .from(schema.orgs)
        .where(eq(schema.orgs.id, savedRequest?.aoId ?? -1));
      expect(createdAo?.parentId).toBe(region.id);

      // The webhook payload carries all three created ids
      expect(mockNotifyMapDataChange).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "map.created",
          eventId: savedRequest?.eventId,
          locationId: savedRequest?.locationId,
          orgId: savedRequest?.aoId,
        }),
      );
    });
  });

  describe("submitMoveEventToDifferentAoRequest", () => {
    it("notifies the persisted destination region when newRegionId is omitted", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const sourceRegion = await createTestRegion();
      const destinationRegion = await createTestRegion();
      const sourceAo = await createTestAO(sourceRegion.id);
      const sourceLocation = await createTestLocation(sourceAo.id);
      const event = await createTestEvent(sourceAo.id, sourceLocation.id);
      const destinationAo = await createTestAO(destinationRegion.id);
      const destinationLocation = await createTestLocation(destinationAo.id);

      const client = createTestClient();
      const result = await client.request.submitMoveEventToDifferentAoRequest({
        id: crypto.randomUUID(),
        requestType: "move_event_to_different_ao",
        submittedBy: "admin@example.com",
        originalEventId: event.id,
        originalAoId: sourceAo.id,
        originalRegionId: sourceRegion.id,
        newAoId: destinationAo.id,
        newLocationId: destinationLocation.id,
      });
      createdRequestIds.push(result.updateRequest.id);

      expect(result.status).toBe("approved");
      await vi.waitFor(() =>
        expect(mockMaybeNotifyRegionInABox).toHaveBeenCalledWith(
          expect.anything(),
          destinationRegion.id,
        ),
      );
      expect(mockMaybeNotifyRegionInABox).not.toHaveBeenCalledWith(
        expect.anything(),
        sourceRegion.id,
      );
    });

    it("keeps the auto-applied destination region across a post-commit AO reparent", async () => {
      await mockAuthWithSession(await createAdminSession());
      const sourceRegion = await createTestRegion();
      const destinationRegion = await createTestRegion();
      const laterRegion = await createTestRegion();
      const sourceAo = await createTestAO(sourceRegion.id);
      const destinationAo = await createTestAO(destinationRegion.id);
      const sourceLocation = await createTestLocation(sourceAo.id);
      const destinationLocation = await createTestLocation(destinationAo.id);
      const event = await createTestEvent(sourceAo.id, sourceLocation.id);

      let notificationStarted!: () => void;
      const notificationStartedPromise = new Promise<void>((resolve) => {
        notificationStarted = resolve;
      });
      let releaseNotification!: () => void;
      const notificationBarrier = new Promise<void>((resolve) => {
        releaseNotification = resolve;
      });
      mockMaybeNotifyRegionInABox.mockImplementation(async (_db, regionId) => {
        expect(regionId).toBe(destinationRegion.id);
        notificationStarted();
        await notificationBarrier;
      });

      const result =
        await createTestClient().request.submitMoveEventToDifferentAoRequest({
          id: crypto.randomUUID(),
          requestType: "move_event_to_different_ao",
          submittedBy: "admin@example.com",
          originalEventId: event.id,
          originalAoId: sourceAo.id,
          originalRegionId: sourceRegion.id,
          newAoId: destinationAo.id,
          newLocationId: destinationLocation.id,
        });
      createdRequestIds.push(result.updateRequest.id);
      expect(result.status).toBe("approved");
      await notificationStartedPromise;

      await db
        .update(schema.orgs)
        .set({ parentId: laterRegion.id })
        .where(eq(schema.orgs.id, destinationAo.id));
      releaseNotification();
      await waitForRegionNotificationTasks();

      expect(mockMaybeNotifyRegionInABox).toHaveBeenCalledWith(
        expect.anything(),
        destinationRegion.id,
      );
      expect(mockMaybeNotifyRegionInABox).not.toHaveBeenCalledWith(
        expect.anything(),
        laterRegion.id,
      );
    });

    it("leaves a pending request pending when review input has no destination AO", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const source = await createTestRegion();
      const destination = await createTestRegion();
      const sourceAo = await createTestAO(source.id);
      const location = await createTestLocation(sourceAo.id);
      const event = await createTestEvent(sourceAo.id, location.id);
      const id = crypto.randomUUID();
      await insertPendingRequest({
        id,
        regionId: destination.id,
        requestType: "move_event_to_different_ao",
      });

      await expect(
        createTestClient().request.validateSubmissionByAdmin({
          id,
          requestType: "move_event_to_different_ao",
          submittedBy: "admin@example.com",
          originalEventId: event.id,
          originalAoId: sourceAo.id,
          originalRegionId: source.id,
          newRegionId: destination.id,
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });

      const [request] = await db
        .select({ status: schema.updateRequests.status })
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, id));
      expect(request?.status).toBe("pending");
      await waitForRegionNotificationTasks();
      expect(mockMaybeNotifyRegionInABox).not.toHaveBeenCalled();
    });

    it("returns NOT_FOUND and leaves a pending request untouched when the destination AO no longer exists", async () => {
      await mockAuthWithSession(await createAdminSession());
      const source = await createTestRegion();
      const destination = await createTestRegion();
      const sourceAo = await createTestAO(source.id);
      const location = await createTestLocation(sourceAo.id);
      const event = await createTestEvent(sourceAo.id, location.id);
      const missingDestinationAoId = 999_999_999;
      const id = crypto.randomUUID();
      await insertPendingRequest({
        id,
        regionId: destination.id,
        requestType: "move_event_to_different_ao",
      });

      // Simulate a stale destination AO id that passed the role preflight so
      // the locked-AO existence check inside the transaction is exercised.
      mockPermissionOrgId.value = missingDestinationAoId;
      try {
        await expect(
          createTestClient().request.validateSubmissionByAdmin({
            id,
            requestType: "move_event_to_different_ao",
            submittedBy: "admin@example.com",
            originalEventId: event.id,
            originalAoId: sourceAo.id,
            originalRegionId: source.id,
            newAoId: missingDestinationAoId,
            newRegionId: destination.id,
          }),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      } finally {
        mockPermissionOrgId.value = null;
      }

      const [request] = await db
        .select({ status: schema.updateRequests.status })
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, id));
      expect(request?.status).toBe("pending");
      await waitForRegionNotificationTasks();
      expect(mockMaybeNotifyRegionInABox).not.toHaveBeenCalled();
    });

    it("hydrates the destination AO's name and default location onto the approved request row", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const sourceAo = await createTestAO(region.id);
      const sourceLocation = await createTestLocation(sourceAo.id);
      const event = await createTestEvent(sourceAo.id, sourceLocation.id);

      const destinationAo = await createTestAO(region.id);
      const destinationLocation = await createTestLocation(destinationAo.id);

      // Give the destination AO a default location with address details
      // distinct from anything the client submits, so a passing assertion
      // can only mean hydrateDestinationAo's join actually ran.
      await db
        .update(schema.orgs)
        .set({ defaultLocationId: destinationLocation.id })
        .where(eq(schema.orgs.id, destinationAo.id));
      await db
        .update(schema.locations)
        .set({
          addressStreet: "999 Destination Ave",
          addressCity: "Destination City",
          addressState: "NC",
          addressZip: "28999",
        })
        .where(eq(schema.locations.id, destinationLocation.id));

      const client = createTestClient();
      const result = await client.request.submitMoveEventToDifferentAoRequest({
        id: crypto.randomUUID(),
        requestType: "move_event_to_different_ao",
        submittedBy: "admin@example.com",
        originalEventId: event.id,
        originalAoId: sourceAo.id,
        originalRegionId: region.id,
        newAoId: destinationAo.id,
        // newLocationId is deliberately omitted — the map UI never sends it
        // for this request type (see location-edit-buttons.tsx), relying on
        // the backend to hydrate it from the destination AO's default
        // location instead.
      });
      createdRequestIds.push(result.updateRequest.id);

      expect(result.status).toBe("approved");

      const [savedRequest] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, result.updateRequest.id));

      expect(savedRequest?.aoId).toBe(destinationAo.id);
      expect(savedRequest?.aoName).toBe(destinationAo.name);
      expect(savedRequest?.locationId).toBe(destinationLocation.id);
      expect(savedRequest?.locationAddress).toBe("999 Destination Ave");
      expect(savedRequest?.locationCity).toBe("Destination City");

      // The webhook payload (and the map cache invalidation it drives) must
      // point at the destination location too, not the source.
      expect(mockNotifyMapDataChange).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "map.updated",
          locationId: destinationLocation.id,
          orgId: destinationAo.id,
        }),
      );
    });
  });

  describe("submitMoveEventToNewLocationRequest", () => {
    it("backfills the event's existing name, schedule, and event types onto the approved request row", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const originalLocation = await createTestLocation(ao.id);
      const event = await createTestEvent(ao.id, originalLocation.id);

      const [eventType] = await db
        .insert(schema.eventTypes)
        .values({
          name: `Test Event Type ${uniqueId()}`,
          eventCategory: "first_f",
        })
        .returning();
      if (!eventType) throw new Error("Failed to create event type");
      createdEventTypeIds.push(eventType.id);

      // Give the event a distinguishing name/description the request never
      // submits, plus an event type — move_event_to_new_location's schema has
      // no event-field slots at all, so hydrateEventFields must copy these
      // straight from the existing row.
      await db
        .update(schema.events)
        .set({
          name: "Original Beatdown Name",
          description: "Original beatdown description",
        })
        .where(eq(schema.events.id, event.id));
      await db.insert(schema.eventsXEventTypes).values({
        eventId: event.id,
        eventTypeId: eventType.id,
      });

      const client = createTestClient();
      const result = await client.request.submitMoveEventToNewLocationRequest({
        id: crypto.randomUUID(),
        requestType: "move_event_to_new_location",
        submittedBy: "admin@example.com",
        originalEventId: event.id,
        originalLocationId: originalLocation.id,
        originalRegionId: region.id,
        locationLat: 35.9,
        locationLng: -81.1,
        locationAddress: "42 New Location Way",
        locationCity: "Newtown",
        locationState: "NC",
        locationZip: "28601",
        locationCountry: "United States",
      });
      createdRequestIds.push(result.updateRequest.id);

      expect(result.status).toBe("approved");

      const [savedRequest] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, result.updateRequest.id));
      if (savedRequest?.locationId) {
        createdLocationIds.push(savedRequest.locationId);
      }

      // The client never sent any of these — they must come from the
      // existing event row.
      expect(savedRequest?.eventName).toBe("Original Beatdown Name");
      expect(savedRequest?.eventDescription).toBe(
        "Original beatdown description",
      );
      expect(savedRequest?.eventDayOfWeek).toBe("monday");
      expect(savedRequest?.eventStartTime).toBe("0530");
      expect(savedRequest?.eventTypeIds).toEqual([eventType.id]);

      // The location itself must be the newly created destination, not the
      // original.
      expect(savedRequest?.locationId).not.toBe(originalLocation.id);
      expect(savedRequest?.locationAddress).toBe("42 New Location Way");
    });
  });

  describe("validateSubmissionByAdmin authorization", () => {
    it("throws UNAUTHORIZED when the reviewer has no editor role on the request's region", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const event = await createTestEvent(ao.id, location.id);

      // Editor on an unrelated org must not be able to review this region
      const noPermSession = createEditorSession({
        orgId: 99999,
        orgName: "Other Org",
      });
      await mockAuthWithSession(noPermSession);

      const client = createTestClient();
      await expect(
        client.request.validateSubmissionByAdmin({
          id: crypto.randomUUID(),
          requestType: "delete_event",
          submittedBy: "test@example.com",
          originalEventId: event.id,
          originalRegionId: region.id,
        }),
      ).rejects.toThrow(/not authorized/i);

      expect(mockNotifyMapDataChange).not.toHaveBeenCalled();
    });

    it("throws UNAUTHORIZED when the reviewer lacks permission on another affected region", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const originalRegion = await createTestRegion();
      const newRegion = await createTestRegion();
      const ao = await createTestAO(originalRegion.id);

      // Editor on the target region only: allowed to review that region, but
      // the move also affects the original region, so the approve must fail
      // loudly instead of silently re-recording the request as pending.
      const targetRegionSession = createEditorSession({
        orgId: newRegion.id,
        orgName: newRegion.name,
      });
      await mockAuthWithSession(targetRegionSession);

      const client = createTestClient();
      await expect(
        client.request.validateSubmissionByAdmin({
          id: crypto.randomUUID(),
          requestType: "move_ao_to_different_region",
          submittedBy: "editor@example.com",
          originalAoId: ao.id,
          originalRegionId: originalRegion.id,
          newRegionId: newRegion.id,
        }),
      ).rejects.toThrow(/ask an admin/i);
      expect(mockNotifyMapDataChange).not.toHaveBeenCalled();
    });
  });

  describe("rejectSubmission", () => {
    it("should reject a pending request", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();

      // Create a test request
      const [testRequest] = await db
        .insert(schema.updateRequests)
        .values({
          regionId: region.id,
          requestType: "create_event",
          eventName: `Reject Test ${uniqueId()}`,
          submittedBy: "test@example.com",
          status: "pending",
        })
        .returning();

      if (!testRequest) throw new Error("Failed to create test request");
      createdRequestIds.push(testRequest.id);

      // Give session editor permission on this region
      session.roles?.push({
        orgId: region.id,
        orgName: region.name,
        roleName: "editor",
      });
      session.user?.roles.push({
        orgId: region.id,
        orgName: region.name,
        roleName: "editor",
      });
      await mockAuthWithSession(session);

      const client = createTestClient();
      await client.request.rejectSubmission({
        id: testRequest.id,
      });

      // Verify it's rejected and the reviewer is stamped
      const [rejectedRequest] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, testRequest.id));

      expect(rejectedRequest?.status).toBe("rejected");
      expect(rejectedRequest?.reviewedBy).toBe("admin@example.com");
      expect(rejectedRequest?.reviewedAt).not.toBeNull();
      await waitForRegionNotificationTasks();
      expect(mockMaybeNotifyRegionInABox).not.toHaveBeenCalled();
    });

    it("should require editor permission to reject", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();

      // Create a test request
      const [testRequest] = await db
        .insert(schema.updateRequests)
        .values({
          regionId: region.id,
          requestType: "create_event",
          eventName: `Reject Auth Test ${uniqueId()}`,
          submittedBy: "test@example.com",
          status: "pending",
        })
        .returning();

      if (!testRequest) throw new Error("Failed to create test request");
      createdRequestIds.push(testRequest.id);

      // Session with no permission on this region
      const noPermSession = createEditorSession({
        orgId: 99999,
        orgName: "Other Org",
      });
      await mockAuthWithSession(noPermSession);

      const client = createTestClient();

      await expect(
        client.request.rejectSubmission({
          id: testRequest.id,
        }),
      ).rejects.toThrow();
    });

    it("throws NOT_FOUND for a non-existent request", async () => {
      const region = await createTestRegion();

      const session = createEditorSession({
        orgId: region.id,
        orgName: region.name,
      });
      await mockAuthWithSession(session);

      const client = createTestClient();

      await expect(
        client.request.rejectSubmission({
          id: "00000000-0000-0000-0000-000000000000",
        }),
      ).rejects.toMatchObject({
        code: "NOT_FOUND",
        message: "Failed to find update request",
      });
    });
  });

  describe("validateSubmissionByAdmin", () => {
    it("throws BAD_REQUEST when the end time is before the start time", async () => {
      const region = await createTestRegion();

      const ao = await createTestAO(region.id);

      const location = await createTestLocation(ao.id);

      const [eventType] = await db
        .insert(schema.eventTypes)
        .values({
          name: `Test Event Type ${uniqueId()}`,
          eventCategory: "first_f",
        })
        .returning();
      if (!eventType) throw new Error("Failed to create event type");
      createdEventTypeIds.push(eventType.id);

      const session = createEditorSession({
        orgId: region.id,
        orgName: region.name,
      });
      await mockAuthWithSession(session);

      const client = createTestClient();

      // Every other field is deliberately valid so the reversed times are the
      // only thing left to reject. With an invalid id / missing ao / null
      // eventTypeIds the union fails first and the time-order refinement never
      // runs, which is what made this assertion unreachable.
      const error: unknown = await client.request
        .validateSubmissionByAdmin({
          id: crypto.randomUUID(),
          regionId: region.id,
          requestType: "create_event",
          eventName: `Bad Time Test ${uniqueId()}`,
          eventDayOfWeek: "monday",
          eventStartTime: "0800",
          eventEndTime: "0700",
          eventTypeIds: [eventType.id],
          aoId: ao.id,
          locationId: location.id,
          aoName: "Test AO",
          submittedBy: "submitter@example.com",
        })
        .then(
          () => undefined,
          (rejection: unknown) => rejection,
        );

      expect(error).toMatchObject({ code: "BAD_REQUEST" });
      const issues =
        (
          error as {
            data?: { issues?: { path?: unknown[]; message?: string }[] };
          }
        ).data?.issues ?? [];
      expect(issues).toContainEqual(
        expect.objectContaining({
          path: ["eventEndTime"],
          message: "End time must be after start time",
        }),
      );
    });

    it("throws BAD_REQUEST when a delete_event request has neither eventId nor locationId", async () => {
      const region = await createTestRegion();

      const session = createEditorSession({
        orgId: region.id,
        orgName: region.name,
      });
      await mockAuthWithSession(session);

      const client = createTestClient();

      // `DeleteEventSchema` requires a positive `originalEventId`, so a request
      // that names no event is refused at the input boundary rather than by a
      // handler-level guard — earlier, and with the offending field named. A
      // valid UUID `id` is supplied deliberately so the missing event id is the
      // only possible reason for rejection; otherwise this would pass on an
      // unrelated validation error and stop testing anything.
      const error: unknown = await client.request
        .validateSubmissionByAdmin({
          id: crypto.randomUUID(),
          regionId: region.id,
          requestType: "delete_event",
          eventName: `Nothing To Delete Test ${uniqueId()}`,
          eventDayOfWeek: "monday",
          eventStartTime: "0600",
          eventEndTime: "0700",
          eventTypeIds: null,
          aoName: "Test AO",
          submittedBy: "submitter@example.com",
        })
        .then(
          () => undefined,
          (rejection: unknown) => rejection,
        );

      expect(error).toMatchObject({ code: "BAD_REQUEST" });
      const issues =
        (error as { data?: { issues?: { path?: unknown[] }[] } }).data
          ?.issues ?? [];
      expect(
        issues.some((issue) => issue.path?.[0] === "originalEventId"),
      ).toBe(true);
    });

    it("throws NOT_FOUND when locationId references a location that does not exist", async () => {
      const region = await createTestRegion();

      const ao = await createTestAO(region.id);

      const [eventType] = await db
        .insert(schema.eventTypes)
        .values({
          name: `Test Event Type ${uniqueId()}`,
          eventCategory: "first_f",
        })
        .returning();
      if (!eventType) throw new Error("Failed to create event type");
      createdEventTypeIds.push(eventType.id);

      const session = createEditorSession({
        orgId: region.id,
        orgName: region.name,
      });
      await mockAuthWithSession(session);

      const client = createTestClient();

      await expect(
        client.request.validateSubmissionByAdmin({
          // The create_event branch of the union requires a UUID `id`, a
          // positive `originalAoId` (backfilled from `aoId`), and at least one
          // event type. Without all three the input boundary rejects with
          // BAD_REQUEST and the location lookup under test never runs.
          id: crypto.randomUUID(),
          regionId: region.id,
          requestType: "create_event",
          eventName: `Bad Location Test ${uniqueId()}`,
          eventDayOfWeek: "monday",
          eventStartTime: "0600",
          eventEndTime: "0700",
          eventTypeIds: [eventType.id],
          aoId: ao.id,
          aoName: "Test AO",
          submittedBy: "submitter@example.com",
          locationId: 999999999,
          locationDescription: "Updated description",
        }),
      ).rejects.toMatchObject({
        code: "NOT_FOUND",
        message: "Failed to find location to update",
      });
    });

    it("throws NOT_FOUND when newLocationId references a location that does not exist", async () => {
      const region = await createTestRegion();

      const ao = await createTestAO(region.id);

      const location = await createTestLocation(ao.id);

      const session = createEditorSession({
        orgId: region.id,
        orgName: region.name,
      });
      await mockAuthWithSession(session);

      const client = createTestClient();

      // `handleMoveAOToDifferentLocation` writes a non-null `newLocationId`
      // straight into `events.locationId` / `orgs.defaultLocationId`, so a
      // dangling target must be caught by the preflight — otherwise the FK
      // constraint fires and oRPC masks it as an opaque 500. The
      // `originalLocationId` here is real, so the only broken reference is the
      // target, and the message must say so.
      await expect(
        client.request.validateSubmissionByAdmin({
          id: crypto.randomUUID(),
          regionId: region.id,
          requestType: "move_ao_to_different_location",
          originalAoId: ao.id,
          originalLocationId: location.id,
          newLocationId: 999999999,
          submittedBy: "submitter@example.com",
        }),
      ).rejects.toMatchObject({
        code: "NOT_FOUND",
        message: "Failed to find target location",
      });
    });
  });

  // Helper: insert a stored pending request row (the approve path requires a
  // matching pending row — see the #11 status guard).
  const insertPendingRequest = async (values: {
    id: string;
    regionId: number;
    requestType: typeof schema.updateRequests.$inferInsert.requestType;
  }) => {
    const [row] = await db
      .insert(schema.updateRequests)
      .values({
        id: values.id,
        regionId: values.regionId,
        requestType: values.requestType,
        submittedBy: "submitter@example.com",
        status: "pending",
      })
      .returning();
    if (row) createdRequestIds.push(row.id);
    return row;
  };

  describe("region notification on reviewed event moves", () => {
    it("notifies only the destination for an auto-applied AO move with a qualifying destination event", async () => {
      await mockAuthWithSession(await createAdminSession());
      const source = await createTestRegion();
      const destination = await createTestRegion();
      const ao = await createTestAO(source.id);
      const sourceLocation = await createTestLocation(source.id);
      await createTestEvent(ao.id, sourceLocation.id);
      const destinationAo = await createTestAO(destination.id);
      const destinationLocation = await createTestLocation(destinationAo.id);
      await createTestEvent(destinationAo.id, destinationLocation.id);

      const result =
        await createTestClient().request.submitMoveAOToDifferentRegionRequest({
          id: crypto.randomUUID(),
          requestType: "move_ao_to_different_region",
          submittedBy: "admin@example.com",
          originalAoId: ao.id,
          originalRegionId: source.id,
          newRegionId: destination.id,
        });
      createdRequestIds.push(result.updateRequest.id);

      expect(result.status).toBe("approved");
      await waitForRegionNotificationTasks();
      expect(mockMaybeNotifyRegionInABox).toHaveBeenCalledWith(
        expect.anything(),
        destination.id,
      );
      expect(mockMaybeNotifyRegionInABox).not.toHaveBeenCalledWith(
        expect.anything(),
        source.id,
      );
    });

    it("hands off an auto-applied AO move to the empty destination region, not the old region", async () => {
      await mockAuthWithSession(await createAdminSession());
      const source = await createTestRegion();
      const destination = await createTestRegion();
      const ao = await createTestAO(source.id);
      const sourceLocation = await createTestLocation(source.id);
      await createTestEvent(ao.id, sourceLocation.id);

      const result =
        await createTestClient().request.submitMoveAOToDifferentRegionRequest({
          id: crypto.randomUUID(),
          requestType: "move_ao_to_different_region",
          submittedBy: "admin@example.com",
          originalAoId: ao.id,
          originalRegionId: source.id,
          newRegionId: destination.id,
        });
      createdRequestIds.push(result.updateRequest.id);

      expect(result.status).toBe("approved");
      await waitForRegionNotificationTasks();
      expect(mockMaybeNotifyRegionInABox).toHaveBeenCalledWith(
        expect.anything(),
        destination.id,
      );
      expect(mockMaybeNotifyRegionInABox).not.toHaveBeenCalledWith(
        expect.anything(),
        source.id,
      );
    });

    it("does not notify for an auto-applied AO move within the same region", async () => {
      await mockAuthWithSession(await createAdminSession());
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const result =
        await createTestClient().request.submitMoveAOToDifferentRegionRequest({
          id: crypto.randomUUID(),
          requestType: "move_ao_to_different_region",
          submittedBy: "admin@example.com",
          originalAoId: ao.id,
          originalRegionId: region.id,
          newRegionId: region.id,
        });
      createdRequestIds.push(result.updateRequest.id);

      expect(result.status).toBe("approved");
      await waitForRegionNotificationTasks();
      expect(mockMaybeNotifyRegionInABox).not.toHaveBeenCalled();
    });

    it("does not notify for an auto-applied event move between AOs in the same region", async () => {
      await mockAuthWithSession(await createAdminSession());
      const region = await createTestRegion();
      const sourceAo = await createTestAO(region.id);
      const destinationAo = await createTestAO(region.id);
      const sourceLocation = await createTestLocation(sourceAo.id);
      const destinationLocation = await createTestLocation(destinationAo.id);
      const event = await createTestEvent(sourceAo.id, sourceLocation.id);

      const result =
        await createTestClient().request.submitMoveEventToDifferentAoRequest({
          id: crypto.randomUUID(),
          requestType: "move_event_to_different_ao",
          submittedBy: "admin@example.com",
          originalEventId: event.id,
          originalAoId: sourceAo.id,
          originalRegionId: region.id,
          newAoId: destinationAo.id,
          newLocationId: destinationLocation.id,
        });
      createdRequestIds.push(result.updateRequest.id);

      expect(result.status).toBe("approved");
      await waitForRegionNotificationTasks();
      expect(mockMaybeNotifyRegionInABox).not.toHaveBeenCalled();
    });

    it("returns NOT_FOUND and leaves a pending move-event request untouched when its event was deleted", async () => {
      await mockAuthWithSession(await createAdminSession());
      const source = await createTestRegion();
      const destination = await createTestRegion();
      const sourceAo = await createTestAO(source.id);
      const destinationAo = await createTestAO(destination.id);
      const location = await createTestLocation(sourceAo.id);
      const event = await createTestEvent(sourceAo.id, location.id);

      const id = crypto.randomUUID();
      await insertPendingRequest({
        id,
        regionId: destination.id,
        requestType: "move_event_to_different_ao",
      });
      await db.delete(schema.events).where(eq(schema.events.id, event.id));

      await expect(
        createTestClient().request.validateSubmissionByAdmin({
          id,
          requestType: "move_event_to_different_ao",
          submittedBy: "submitter@example.com",
          originalEventId: event.id,
          originalAoId: sourceAo.id,
          originalRegionId: source.id,
          newAoId: destinationAo.id,
          newRegionId: destination.id,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });

      const [request] = await db
        .select({ status: schema.updateRequests.status })
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, id));
      expect(request?.status).toBe("pending");
      expect(mockMaybeNotifyRegionInABox).not.toHaveBeenCalled();
    });

    it("uses the event's current source region instead of the request's stale source", async () => {
      await mockAuthWithSession(await createAdminSession());
      const requestedSource = await createTestRegion();
      const currentSource = await createTestRegion();
      const destination = await createTestRegion();
      const originalAo = await createTestAO(requestedSource.id);
      const currentAo = await createTestAO(currentSource.id);
      const destinationAo = await createTestAO(destination.id);
      const location = await createTestLocation(originalAo.id);
      const event = await createTestEvent(originalAo.id, location.id);
      await db
        .update(schema.events)
        .set({ orgId: currentAo.id })
        .where(eq(schema.events.id, event.id));

      const id = crypto.randomUUID();
      await insertPendingRequest({
        id,
        regionId: destination.id,
        requestType: "move_event_to_different_ao",
      });
      const result = await createTestClient().request.validateSubmissionByAdmin(
        {
          id,
          requestType: "move_event_to_different_ao",
          submittedBy: "submitter@example.com",
          originalEventId: event.id,
          originalAoId: originalAo.id,
          originalRegionId: requestedSource.id,
          newAoId: destinationAo.id,
          newRegionId: destination.id,
        },
      );

      expect(result.status).toBe("approved");
      await vi.waitFor(() =>
        expect(mockMaybeNotifyRegionInABox).toHaveBeenCalledWith(
          expect.anything(),
          destination.id,
        ),
      );
    });

    it("does not notify when the event already moved into the destination region", async () => {
      await mockAuthWithSession(await createAdminSession());
      const requestedSource = await createTestRegion();
      const destination = await createTestRegion();
      const originalAo = await createTestAO(requestedSource.id);
      const destinationAo = await createTestAO(destination.id);
      const location = await createTestLocation(originalAo.id);
      const event = await createTestEvent(originalAo.id, location.id);
      await db
        .update(schema.events)
        .set({ orgId: destinationAo.id })
        .where(eq(schema.events.id, event.id));

      const id = crypto.randomUUID();
      await insertPendingRequest({
        id,
        regionId: destination.id,
        requestType: "move_event_to_different_ao",
      });
      const result = await createTestClient().request.validateSubmissionByAdmin(
        {
          id,
          requestType: "move_event_to_different_ao",
          submittedBy: "submitter@example.com",
          originalEventId: event.id,
          originalAoId: originalAo.id,
          originalRegionId: requestedSource.id,
          newAoId: destinationAo.id,
          newRegionId: destination.id,
        },
      );

      expect(result.status).toBe("approved");
      // Await the detached task's completion before asserting the negative;
      // checking immediately after the mutation returned could race its import.
      await waitForRegionNotificationTasks();
      expect(mockMaybeNotifyRegionInABox).not.toHaveBeenCalled();
    });

    it("keeps the committed destination when the destination AO is reparented before notification completes", async () => {
      await mockAuthWithSession(await createAdminSession());
      let notificationStarted!: () => void;
      const notificationStartedPromise = new Promise<void>((resolve) => {
        notificationStarted = resolve;
      });
      let releaseNotification!: () => void;
      const notificationBarrier = new Promise<void>((resolve) => {
        releaseNotification = resolve;
      });
      const source = await createTestRegion();
      const destination = await createTestRegion();
      const laterRegion = await createTestRegion();
      mockMaybeNotifyRegionInABox.mockImplementation(async (_db, regionId) => {
        expect(regionId).toBe(destination.id);
        notificationStarted();
        await notificationBarrier;
      });
      const sourceAo = await createTestAO(source.id);
      const destinationAo = await createTestAO(destination.id);
      const location = await createTestLocation(sourceAo.id);
      const event = await createTestEvent(sourceAo.id, location.id);
      const id = crypto.randomUUID();
      await insertPendingRequest({
        id,
        regionId: destination.id,
        requestType: "move_event_to_different_ao",
      });

      const result = await createTestClient().request.validateSubmissionByAdmin(
        {
          id,
          requestType: "move_event_to_different_ao",
          submittedBy: "submitter@example.com",
          originalEventId: event.id,
          originalAoId: sourceAo.id,
          originalRegionId: source.id,
          newAoId: destinationAo.id,
          newRegionId: destination.id,
        },
      );
      expect(result.status).toBe("approved");
      await notificationStartedPromise;

      // The request transaction committed to `destination`; the AO is then
      // reparented while detached work is held at a deterministic barrier.
      // Notification must use the transaction's snapshot, not a post-commit AO lookup.
      await db
        .update(schema.orgs)
        .set({ parentId: laterRegion.id })
        .where(eq(schema.orgs.id, destinationAo.id));
      releaseNotification();
      await waitForRegionNotificationTasks();

      expect(mockMaybeNotifyRegionInABox).toHaveBeenCalledWith(
        expect.anything(),
        destination.id,
      );
      expect(mockMaybeNotifyRegionInABox).not.toHaveBeenCalledWith(
        expect.anything(),
        laterRegion.id,
      );
    });
  });

  describe("validateSubmissionByAdmin — originalLocationId preflight scoping", () => {
    // `handleMoveAOToNewLocation` always inserts a fresh location and moves the
    // AO onto it by `originalAoId`; it never reads `originalLocationId`, and the
    // id it creates shadows the stale one in the audit row. Approving such a
    // request stayed valid after the old location was deleted, so the preflight
    // must not 404 it — it did before the check was scoped to USES_ORIGINAL_IDS.
    it("approves move_ao_to_new_location when originalLocationId no longer exists", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);

      const requestId = crypto.randomUUID();
      await insertPendingRequest({
        id: requestId,
        regionId: region.id,
        requestType: "move_ao_to_new_location",
      });

      const client = createTestClient();
      const result = await client.request.validateSubmissionByAdmin({
        id: requestId,
        requestType: "move_ao_to_new_location",
        submittedBy: "submitter@example.com",
        originalAoId: ao.id,
        originalRegionId: region.id,
        // The location this request was raised against has since been deleted.
        originalLocationId: 999999999,
        locationLat: 35.6,
        locationLng: -80.6,
      });

      expect(result.status).toBe("approved");

      // The AO landed on a newly created location, never the missing id.
      const [movedAo] = await db
        .select({ defaultLocationId: schema.orgs.defaultLocationId })
        .from(schema.orgs)
        .where(eq(schema.orgs.id, ao.id));
      expect(movedAo?.defaultLocationId).not.toBe(999999999);
      expect(movedAo?.defaultLocationId ?? 0).toBeGreaterThan(0);
      if (movedAo?.defaultLocationId) {
        createdLocationIds.push(movedAo.defaultLocationId);
      }
    });

    // The mirror case, and the reason the check cannot simply be dropped:
    // `handleEditEvent` also ignores `originalLocationId`, but it creates no
    // replacement location, so `recordUpdateRequest` writes the stale id into
    // `update_requests.location_id` — which carries an FK. Without the preflight
    // that surfaces as an opaque 500 instead of this 404.
    it("still rejects edit_event when originalLocationId no longer exists", async () => {
      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const event = await createTestEvent(ao.id, location.id);

      const session = createEditorSession({
        orgId: region.id,
        orgName: region.name,
      });
      await mockAuthWithSession(session);

      const client = createTestClient();
      await expect(
        client.request.validateSubmissionByAdmin({
          id: crypto.randomUUID(),
          requestType: "edit_event",
          submittedBy: "submitter@example.com",
          originalEventId: event.id,
          originalRegionId: region.id,
          originalLocationId: 999999999,
          eventName: `Edited ${uniqueId()}`,
        }),
      ).rejects.toMatchObject({
        code: "NOT_FOUND",
        message: "Failed to find location to update",
      });
    });
  });

  describe("validateSubmissionByAdmin — approve success path (#10)", () => {
    it("applies an authorized reviewer's approval end-to-end and stamps reviewedBy", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const event = await createTestEvent(ao.id, location.id);

      const requestId = crypto.randomUUID();
      await insertPendingRequest({
        id: requestId,
        regionId: region.id,
        requestType: "delete_event",
      });

      const client = createTestClient();
      const result = await client.request.validateSubmissionByAdmin({
        id: requestId,
        requestType: "delete_event",
        submittedBy: "submitter@example.com",
        originalEventId: event.id,
        originalRegionId: region.id,
      });

      expect(result.status).toBe("approved");

      // Domain mutation applied
      const [applied] = await db
        .select()
        .from(schema.events)
        .where(eq(schema.events.id, event.id));
      expect(applied?.isActive).toBe(false);

      // Audit row flipped to approved with the reviewer stamped
      const [row] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, requestId));
      expect(row?.status).toBe("approved");
      expect(row?.reviewedBy).toBe("admin@example.com");
      expect(row?.reviewedAt).not.toBeNull();
      expect(mockNotifyMapDataChange).toHaveBeenCalledWith(
        expect.objectContaining({ type: "map.deleted" }),
      );
    });

    // `currentValues` is a snapshot of the entity as it stands, so a value older
    // than today's rules has to pass the input schema or it blocks the approval.
    it("approves an edit whose currentValues predate today's rules", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const event = await createTestEvent(ao.id, location.id);

      const requestId = crypto.randomUUID();
      await insertPendingRequest({
        id: requestId,
        regionId: region.id,
        requestType: "edit_event",
      });

      const eventName = `Edited ${uniqueId()}`;
      const client = createTestClient();
      const result = await client.request.validateSubmissionByAdmin({
        id: requestId,
        requestType: "edit_event",
        submittedBy: "submitter@example.com",
        originalEventId: event.id,
        originalRegionId: region.id,
        eventName,
        currentValues: {
          eventName: "AB",
          eventStartTime: "530",
          eventDescription: null,
          eventTypeIds: [],
        },
      });

      expect(result.status).toBe("approved");

      const [applied] = await db
        .select()
        .from(schema.events)
        .where(eq(schema.events.id, event.id));
      expect(applied?.name).toBe(eventName);
    });

    // Admin sends a missing AO name as "".
    it("approves an edit with a short stored address and no AO name", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const event = await createTestEvent(ao.id, location.id);

      const requestId = crypto.randomUUID();
      await insertPendingRequest({
        id: requestId,
        regionId: region.id,
        requestType: "edit_event",
      });

      const eventName = `Edited ${uniqueId()}`;
      const client = createTestClient();
      const result = await client.request.validateSubmissionByAdmin({
        id: requestId,
        requestType: "edit_event",
        submittedBy: "submitter@example.com",
        originalEventId: event.id,
        originalRegionId: region.id,
        eventName,
        aoName: "",
        locationAddress: "123",
      });

      expect(result.status).toBe("approved");

      const [applied] = await db
        .select({ name: schema.events.name })
        .from(schema.events)
        .where(eq(schema.events.id, event.id));
      expect(applied?.name).toBe(eventName);

      const [row] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, requestId));
      expect(row).toMatchObject({
        status: "approved",
        aoName: null,
        locationAddress: "123",
      });
    });

    // The edit doesn't touch the AO or location, but Admin's review screen
    // shows these values from the recorded request.
    it("applies an edit whose stored address breaks today's rules and records it", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const event = await createTestEvent(ao.id, location.id);

      const requestId = crypto.randomUUID();
      createdRequestIds.push(requestId);
      const eventName = `Edited ${uniqueId()}`;
      const recorded = {
        aoName: "A",
        locationAddress: "123",
        locationZip: "1",
      };
      const client = createTestClient();
      const result = await client.request.submitEditEventRequest({
        id: requestId,
        requestType: "edit_event",
        submittedBy: "submitter@example.com",
        originalEventId: event.id,
        originalRegionId: region.id,
        originalLocationId: location.id,
        eventName,
        ...recorded,
      });

      expect(result.status).toBe("approved");

      const [applied] = await db
        .select({ name: schema.events.name })
        .from(schema.events)
        .where(eq(schema.events.id, event.id));
      expect(applied?.name).toBe(eventName);

      const [row] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, requestId));
      expect(row).toMatchObject(recorded);

      const [unchangedAo] = await db
        .select({ name: schema.orgs.name })
        .from(schema.orgs)
        .where(eq(schema.orgs.id, ao.id));
      expect(unchangedAo?.name).toBe(ao.name);
      const [unchangedLocation] = await db
        .select()
        .from(schema.locations)
        .where(eq(schema.locations.id, location.id));
      expect(unchangedLocation).toMatchObject({
        addressStreet: location.addressStreet,
        addressZip: location.addressZip,
      });
    });
  });

  describe("submit*Request review path — permission gate parity with validateSubmissionByAdmin", () => {
    it("throws UNAUTHORIZED instead of re-recording as pending when reviewing an existing row without permission on an affected org", async () => {
      const admin = await createAdminSession();
      await mockAuthWithSession(admin);

      const originalRegion = await createTestRegion();
      const newRegion = await createTestRegion();
      const ao = await createTestAO(originalRegion.id);

      const requestId = crypto.randomUUID();
      await insertPendingRequest({
        id: requestId,
        regionId: newRegion.id,
        requestType: "move_ao_to_different_region",
      });

      // Editor on the target region only, matching what the map's review UI
      // (which only checks originalRegionId/newRegionId) would let through as
      // "canEdit". The original region is also affected by this move, so the
      // plain submit endpoint's Approve call must fail loudly instead of
      // silently re-recording the request as pending and re-notifying admins.
      const targetRegionSession = createEditorSession({
        orgId: newRegion.id,
        orgName: newRegion.name,
      });
      await mockAuthWithSession(targetRegionSession);

      const client = createTestClient();
      await expect(
        client.request.submitMoveAOToDifferentRegionRequest({
          id: requestId,
          requestType: "move_ao_to_different_region",
          submittedBy: "editor@example.com",
          originalAoId: ao.id,
          originalRegionId: originalRegion.id,
          newRegionId: newRegion.id,
        }),
      ).rejects.toThrow(/ask an admin/i);

      expect(mockNotifyMapDataChange).not.toHaveBeenCalled();

      // The stored row must remain pending, not be silently re-recorded
      const [row] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, requestId));
      expect(row?.status).toBe("pending");
    });

    it("still applies an authorized reviewer's approval when reviewing an existing pending row via the plain submit endpoint", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const event = await createTestEvent(ao.id, location.id);

      const requestId = crypto.randomUUID();
      await insertPendingRequest({
        id: requestId,
        regionId: region.id,
        requestType: "delete_event",
      });

      const client = createTestClient();
      const result = await client.request.submitDeleteEventRequest({
        id: requestId,
        requestType: "delete_event",
        submittedBy: "submitter@example.com",
        originalEventId: event.id,
        originalRegionId: region.id,
      });

      expect(result.status).toBe("approved");
      const [applied] = await db
        .select()
        .from(schema.events)
        .where(eq(schema.events.id, event.id));
      expect(applied?.isActive).toBe(false);
    });

    it("throws UNAUTHORIZED rather than flipping an already-resolved request back to pending", async () => {
      const admin = await createAdminSession();
      await mockAuthWithSession(admin);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const event = await createTestEvent(ao.id, location.id);

      const requestId = crypto.randomUUID();
      const [seeded] = await db
        .insert(schema.updateRequests)
        .values({
          id: requestId,
          regionId: region.id,
          requestType: "delete_event",
          submittedBy: "submitter@example.com",
          status: "approved",
          reviewedBy: "admin@example.com",
          reviewedAt: new Date().toISOString(),
        })
        .returning();
      if (seeded) createdRequestIds.push(seeded.id);

      const noPermSession = createEditorSession({
        orgId: 99999,
        orgName: "Other Org",
      });
      await mockAuthWithSession(noPermSession);

      const client = createTestClient();
      await expect(
        client.request.submitDeleteEventRequest({
          id: requestId,
          requestType: "delete_event",
          submittedBy: "editor@example.com",
          originalEventId: event.id,
          originalRegionId: region.id,
        }),
      ).rejects.toThrow(/ask an admin/i);

      const [after] = await db
        .select()
        .from(schema.updateRequests)
        .where(eq(schema.updateRequests.id, requestId));
      expect(after?.status).toBe("approved");
    });
  });

  describe("checkUpdatePermissions cross-region matrix (#7)", () => {
    it("approves a region move only when the reviewer edits BOTH source and target", async () => {
      const admin = await createAdminSession();
      await mockAuthWithSession(admin);

      const source = await createTestRegion();
      const target = await createTestRegion();
      const ao = await createTestAO(source.id);

      // Editor on BOTH regions — the `.every(c => c.success)` rule should pass.
      const session = createEditorSession({
        orgId: source.id,
        orgName: source.name,
      });
      session.roles?.push({
        orgId: target.id,
        orgName: target.name,
        roleName: "editor",
      });
      session.user?.roles.push({
        orgId: target.id,
        orgName: target.name,
        roleName: "editor",
      });
      await mockAuthWithSession(session);

      const requestId = crypto.randomUUID();
      await insertPendingRequest({
        id: requestId,
        regionId: target.id,
        requestType: "move_ao_to_different_region",
      });

      const client = createTestClient();
      const result = await client.request.validateSubmissionByAdmin({
        id: requestId,
        requestType: "move_ao_to_different_region",
        submittedBy: "submitter@example.com",
        originalAoId: ao.id,
        originalRegionId: source.id,
        newRegionId: target.id,
      });

      expect(result.status).toBe("approved");
      const [movedAo] = await db
        .select()
        .from(schema.orgs)
        .where(eq(schema.orgs.id, ao.id));
      expect(movedAo?.parentId).toBe(target.id);
      await vi.waitFor(() =>
        expect(mockMaybeNotifyRegionInABox).toHaveBeenCalledWith(
          expect.anything(),
          target.id,
        ),
      );
    });
  });

  describe("validateSubmissionByAdmin — reviewer-edited region (#8)", () => {
    it("moves the AO to the reviewer's edited destination, not the originally-requested one", async () => {
      const admin = await createAdminSession();
      await mockAuthWithSession(admin);

      const source = await createTestRegion();
      const requested = await createTestRegion();
      const edited = await createTestRegion();
      const ao = await createTestAO(source.id);

      const requestId = crypto.randomUUID();
      await insertPendingRequest({
        id: requestId,
        regionId: requested.id,
        requestType: "move_ao_to_different_region",
      });

      // The review form re-submits meta.newRegionId (the originally requested
      // region) but the RegionSelectField wrote the *edited* destination into
      // regionId. The edited region must win.
      const client = createTestClient();
      await client.request.validateSubmissionByAdmin({
        id: requestId,
        requestType: "move_ao_to_different_region",
        submittedBy: "submitter@example.com",
        originalAoId: ao.id,
        originalRegionId: source.id,
        regionId: edited.id,
        meta: { newRegionId: requested.id, originalRegionId: source.id },
      });

      const [movedAo] = await db
        .select()
        .from(schema.orgs)
        .where(eq(schema.orgs.id, ao.id));
      expect(movedAo?.parentId).toBe(edited.id);
      expect(movedAo?.parentId).not.toBe(requested.id);
    });
  });

  describe("validateSubmissionByAdmin — double-review guard (#11)", () => {
    it("409s when approving an already-approved request", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      const ao = await createTestAO(region.id);
      const location = await createTestLocation(ao.id);
      const event = await createTestEvent(ao.id, location.id);

      const requestId = crypto.randomUUID();
      const [row] = await db
        .insert(schema.updateRequests)
        .values({
          id: requestId,
          regionId: region.id,
          requestType: "delete_event",
          submittedBy: "submitter@example.com",
          status: "approved", // already resolved
        })
        .returning();
      if (row) createdRequestIds.push(row.id);

      const client = createTestClient();
      await expect(
        client.request.validateSubmissionByAdmin({
          id: requestId,
          requestType: "delete_event",
          submittedBy: "submitter@example.com",
          originalEventId: event.id,
          originalRegionId: region.id,
        }),
      ).rejects.toThrow(/already been approved/i);

      // The apply handler must not have run a second time
      const [unchanged] = await db
        .select()
        .from(schema.events)
        .where(eq(schema.events.id, event.id));
      expect(unchanged?.isActive).toBe(true);
    });

    it("409s when rejecting an already-rejected request", async () => {
      const session = await createAdminSession();
      await mockAuthWithSession(session);

      const region = await createTestRegion();
      session.roles?.push({
        orgId: region.id,
        orgName: region.name,
        roleName: "editor",
      });
      session.user?.roles.push({
        orgId: region.id,
        orgName: region.name,
        roleName: "editor",
      });
      await mockAuthWithSession(session);

      const requestId = crypto.randomUUID();
      const [row] = await db
        .insert(schema.updateRequests)
        .values({
          id: requestId,
          regionId: region.id,
          requestType: "create_event",
          eventName: `Already Rejected ${uniqueId()}`,
          submittedBy: "submitter@example.com",
          status: "rejected",
        })
        .returning();
      if (row) createdRequestIds.push(row.id);

      const client = createTestClient();
      await expect(
        client.request.rejectSubmission({ id: requestId }),
      ).rejects.toThrow(/already been reviewed/i);
    });
  });

  describe("moveAOLocsToNewRegion carries each event to its own location (#14)", () => {
    it("lands each event on the copy of its own location, not all on the last one", async () => {
      const admin = await createAdminSession();
      await mockAuthWithSession(admin);

      const source = await createTestRegion();
      const target = await createTestRegion();
      const ao = await createTestAO(source.id);

      // Two DISTINCT locations in the source region, one event on each.
      const locA = await createTestLocation(source.id);
      const locB = await createTestLocation(source.id);
      const eventA = await createTestEvent(ao.id, locA.id);
      const eventB = await createTestEvent(ao.id, locB.id);

      const requestId = crypto.randomUUID();
      await insertPendingRequest({
        id: requestId,
        regionId: target.id,
        requestType: "move_ao_to_different_region",
      });

      const client = createTestClient();
      await client.request.validateSubmissionByAdmin({
        id: requestId,
        requestType: "move_ao_to_different_region",
        submittedBy: "submitter@example.com",
        originalAoId: ao.id,
        originalRegionId: source.id,
        newRegionId: target.id,
      });

      const [movedA] = await db
        .select()
        .from(schema.events)
        .where(eq(schema.events.id, eventA.id));
      const [movedB] = await db
        .select()
        .from(schema.events)
        .where(eq(schema.events.id, eventB.id));

      const [newLocA] = await db
        .select()
        .from(schema.locations)
        .where(eq(schema.locations.id, movedA?.locationId ?? -1));
      const [newLocB] = await db
        .select()
        .from(schema.locations)
        .where(eq(schema.locations.id, movedB?.locationId ?? -1));
      if (newLocA) createdLocationIds.push(newLocA.id);
      if (newLocB) createdLocationIds.push(newLocB.id);

      // Each event follows the copy of ITS OWN location (identified by name),
      // in the target region — not both piled onto the last location's copy.
      expect(newLocA?.name).toBe(locA.name);
      expect(newLocB?.name).toBe(locB.name);
      expect(newLocA?.orgId).toBe(target.id);
      expect(newLocB?.orgId).toBe(target.id);
      expect(movedA?.locationId).not.toBe(movedB?.locationId);
    });
  });
});
