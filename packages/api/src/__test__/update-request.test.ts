import { beforeEach, describe, expect, it, vi } from "vitest";

import { schema } from "@acme/db";

import type * as aoHandlers from "../lib/ao-handlers";
import type * as eventHandlers from "../lib/event-handlers";
import type * as locationHandlers from "../lib/location-handlers";

import {
  handleCreateEvent,
  handleCreateLocationAndEvent,
  handleDeleteAO,
  handleDeleteEvent,
  handleEditAOAndLocation,
  handleEditEvent,
  handleMoveAOToDifferentLocation,
  handleMoveAOToDifferentRegion,
  handleMoveAOToNewLocation,
  handleMoveEventToDifferentAO,
  handleMoveEventToNewAO,
  handleMoveEventToNewLocation,
  recordUpdateRequest,
} from "../lib/update-request-handlers";
import {
  createAOAndLocationAndEventRequest,
  createDeleteAORequest,
  createDeleteEventRequest,
  createEditAOAndLocationRequest,
  createEditEventRequest,
  createEventRequest,
  createMoveAOToDifferentLocationRequest,
  createMoveAOToDifferentRegionRequest,
  createMoveAOToNewLocationRequest,
  createMoveEventToDifferentAORequest,
  createMoveEventToNewAORequest,
  createMoveEventToNewLocationRequest,
} from "./fixtures";
import { createMockContext } from "./mock";

// Mock the @acme/db module
vi.mock("@acme/db", () => ({
  // Capture the (column, value) predicate so tests can assert the actual
  // where clause, not just that where() was called.
  eq: vi.fn((column: unknown, value: unknown) => ({ column, value })),
  ne: vi.fn(
    (column: string, value: unknown) => (row: Record<string, unknown>) =>
      row[column] !== value,
  ),
  schema: {
    updateRequests: { id: "id", requestType: "requestType" },
    locations: { id: "id" },
    orgs: { id: "id" },
    events: { id: "id", orgId: "orgId" },
    eventsXEventTypes: { eventId: "eventId", eventTypeId: "eventTypeId" },
  },
}));

// Mock the handler dependencies
const {
  mockInsertLocation,
  mockUpdateLocation,
  mockCreateAO,
  mockUpdateAO,
  mockInsertEvent,
  mockUpdateEvent,
  mockUpdateEventTypes,
} = vi.hoisted(() => ({
  mockInsertLocation: vi.fn<typeof locationHandlers.insertLocation>(),
  mockUpdateLocation: vi.fn<typeof locationHandlers.updateLocation>(),
  mockCreateAO: vi.fn<typeof aoHandlers.createAO>(),
  mockUpdateAO: vi.fn<typeof aoHandlers.updateAO>(),
  mockInsertEvent: vi.fn<typeof eventHandlers.insertEvent>(),
  mockUpdateEvent: vi.fn<typeof eventHandlers.updateEvent>(),
  mockUpdateEventTypes: vi.fn<typeof eventHandlers.updateEventTypes>(),
}));

type InsertLocationResult = Awaited<
  ReturnType<typeof locationHandlers.insertLocation>
>;
type InsertEventResult = Awaited<ReturnType<typeof eventHandlers.insertEvent>>;

vi.mock("../lib/location-handlers", () => ({
  insertLocation: mockInsertLocation,
  updateLocation: mockUpdateLocation,
}));

vi.mock("../lib/ao-handlers", () => ({
  createAO: mockCreateAO,
  updateAO: mockUpdateAO,
}));

vi.mock("../lib/event-handlers", () => ({
  insertEvent: mockInsertEvent,
  updateEvent: mockUpdateEvent,
  updateEventTypes: mockUpdateEventTypes,
}));

// Syncing a series' dates is covered against a real database in
// src/lib/update-request-series-sync.test.ts.
vi.mock("../lib/cascade-service", () => ({
  loadSeriesSnapshot: vi.fn().mockResolvedValue(undefined),
  syncFutureInstancesAfterSeriesEdit: vi.fn(),
  createEventInstancesForSeries: vi.fn(),
  softDeleteFutureInstancesForSeries: vi.fn(),
  softDeleteFutureInstancesForOrg: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mockInsertLocation.mockResolvedValue({ id: 100 } as InsertLocationResult);
  mockCreateAO.mockResolvedValue(200);
  mockInsertEvent.mockResolvedValue({ id: 300 } as InsertEventResult);
  mockUpdateEventTypes.mockResolvedValue(undefined);
});

/**
 * Asserts that a recordUpdateRequest result has defined `created`/`reviewedAt`
 * timestamps and that the remaining (stable) fields match `expected`.
 */
function expectStableRequest(
  result: { created?: unknown; reviewedAt?: unknown },
  expected: Record<string, unknown>,
) {
  const { created, reviewedAt, ...stableResult } = result;
  expect(created).toBeDefined();
  expect(reviewedAt).toBeDefined();
  expect(stableResult).toEqual(expect.objectContaining(expected));
}

describe("handleCreateLocationAndEvent - creates a new AO with location and event", () => {
  it("creates location first, then AO with location ID, then event with both IDs, and updates event types", async () => {
    const { ctx } = createMockContext();
    const request = createAOAndLocationAndEventRequest();

    const created = await handleCreateLocationAndEvent(ctx, request);

    // The created ids are returned so the audit row can link to them
    expect(created).toEqual({ locationId: 100, aoId: 200, eventId: 300 });

    // Verify insertLocation was called with correct params
    expect(mockInsertLocation).toHaveBeenCalledTimes(1);
    expect(mockInsertLocation).toHaveBeenCalledWith(ctx, {
      regionId: 1,
      locationName: undefined,
      locationLat: 35.2271,
      locationLng: -80.8431,
      locationAddress: "123 Main St",
      locationAddress2: null,
      locationCity: "Charlotte",
      locationState: "NC",
      locationZip: "28202",
      locationCountry: "United States",
      locationDescription: "Near the park",
    });

    // Verify createAO was called with the location ID from insertLocation
    expect(mockCreateAO).toHaveBeenCalledTimes(1);
    expect(mockCreateAO).toHaveBeenCalledWith(ctx, {
      regionId: 1,
      aoName: "The Forge",
      aoLogo: null,
      aoWebsite: null,
      locationId: 100, // From mockInsertLocation
    });

    // Verify insertEvent was called with AO and location IDs
    expect(mockInsertEvent).toHaveBeenCalledTimes(1);
    expect(mockInsertEvent).toHaveBeenCalledWith(ctx, {
      aoId: 200, // From mockCreateAO
      locationId: 100, // From mockInsertLocation
      eventName: "Morning Beatdown",
      eventDescription: "A great workout",
      eventDayOfWeek: "monday",
      eventStartTime: "0530",
      eventEndTime: "0615",
      eventStartDate: undefined,
      eventRecurrencePattern: "weekly",
    });

    // Verify updateEventTypes was called with event ID and type IDs
    expect(mockUpdateEventTypes).toHaveBeenCalledTimes(1);
    expect(mockUpdateEventTypes).toHaveBeenCalledWith(ctx, {
      eventId: 300, // From mockInsertEvent
      eventTypeIds: [1, 2],
    });
  });
  it("records the update request with approved status and preserves all location, AO, and event fields", async () => {
    const { ctx } = createMockContext();
    const request = createAOAndLocationAndEventRequest();

    const result = await recordUpdateRequest({
      ctx,
      updateRequest: {
        ...request,
      },
      status: "approved",
    });

    expectStableRequest(result, {
      id: "test-request-id",
      aoId: undefined,
      requestType: "create_ao_and_location_and_event",
      submittedBy: "test@example.com",
      eventMeta: undefined,
      eventId: undefined,
      eventName: "Morning Beatdown",
      eventDayOfWeek: "monday",
      eventStartTime: "0530",
      eventEndTime: "0615",
      eventTypeIds: [1, 2],
      eventDescription: "A great workout",
      aoName: "The Forge",
      aoLogo: null,
      aoWebsite: null,
      locationId: undefined,
      locationLat: 35.2271,
      locationLng: -80.8431,
      locationAddress: "123 Main St",
      locationAddress2: null,
      locationCity: "Charlotte",
      locationState: "NC",
      locationZip: "28202",
      locationCountry: "United States",
      locationDescription: "Near the park",
      regionId: 1,
      status: "approved",
      meta: { originalRegionId: 1 },
    });
  });
});

describe("handleCreateEvent - adds event to an existing AO and location", () => {
  it("creates event and records update request with approved status referencing existing AO and location", async () => {
    const { ctx, mockDb } = createMockContext();
    const request = createEventRequest();
    mockDb._database.set(String(request.originalAoId), {
      id: request.originalAoId,
    });

    const created = await handleCreateEvent(ctx, request);

    const lockQuery = mockDb._mocks.mockFrom.mock.results[0]?.value as {
      for: ReturnType<typeof vi.fn>;
    };
    expect(lockQuery.for).toHaveBeenCalledWith("no key update");
    expect(lockQuery.for.mock.invocationCallOrder[0]).toBeLessThan(
      mockInsertEvent.mock.invocationCallOrder[0] ?? 0,
    );

    // The created event id is returned so the audit row can link to it
    expect(created).toEqual({ eventId: 300 });

    // Verify insertEvent was called with correct params
    expect(mockInsertEvent).toHaveBeenCalledTimes(1);
    expect(mockInsertEvent).toHaveBeenCalledWith(ctx, {
      aoId: 1,
      locationId: 1,
      eventName: "Morning Beatdown",
      eventDescription: "A great workout",
      eventDayOfWeek: "monday",
      eventStartTime: "0530",
      eventEndTime: "0615",
      eventStartDate: undefined,
    });

    // Verify updateEventTypes was called with event ID and type IDs
    expect(mockUpdateEventTypes).toHaveBeenCalledTimes(1);
    expect(mockUpdateEventTypes).toHaveBeenCalledWith(ctx, {
      eventId: 300,
      eventTypeIds: [1],
    });

    const result = await recordUpdateRequest({
      ctx,
      updateRequest: {
        ...request,
        eventDayOfWeek: "monday",
      },
      status: "approved",
    });

    expectStableRequest(result, {
      id: "test-request-id",
      requestType: "create_event",
      submittedBy: "test@example.com",
      eventId: undefined,
      eventMeta: undefined,
      eventName: "Morning Beatdown",
      eventDayOfWeek: "monday",
      eventStartTime: "0530",
      eventEndTime: "0615",
      eventTypeIds: [1],
      eventDescription: "A great workout",
      regionId: 1,
      aoId: 1,
      locationId: 1,
      status: "approved",
      meta: {
        originalAoId: 1,
        originalLocationId: 1,
        originalRegionId: 1,
      },
    });
  });
});

describe("handleEditEvent - modifies an existing event", () => {
  it("creates an event first, then edits it and records both requests with updated event details", async () => {
    const { ctx, mockDb } = createMockContext();

    // First create the event
    const createRequest = createEventRequest();
    mockDb._database.set(String(createRequest.originalAoId), {
      id: createRequest.originalAoId,
    });
    await handleCreateEvent(ctx, createRequest);

    const createResult = await recordUpdateRequest({
      ctx,
      updateRequest: {
        ...createRequest,
        eventDayOfWeek: "monday",
      },
      status: "approved",
    });

    expectStableRequest(createResult, {
      status: "approved",
      id: "test-request-id",
      aoId: 1,
      eventId: undefined,
      eventMeta: undefined,
      eventTypeIds: [1],
      eventDayOfWeek: "monday",
      requestType: "create_event",
      submittedBy: "test@example.com",
      eventName: "Morning Beatdown",
      locationId: 1,
      eventStartTime: "0530",
      regionId: 1,
      eventEndTime: "0615",
      eventDescription: "A great workout",
      meta: { originalRegionId: 1, originalAoId: 1, originalLocationId: 1 },
    });

    // Then edit the event (using the ID from mockInsertEvent)
    const editRequest = createEditEventRequest();
    await handleEditEvent(ctx, editRequest);

    // Verify updateEvent was called with correct params
    expect(mockUpdateEvent).toHaveBeenCalledTimes(1);
    expect(mockUpdateEvent).toHaveBeenCalledWith(ctx, {
      eventId: 1,
      locationId: undefined,
      eventName: "Updated Beatdown",
      eventDescription: undefined,
      eventDayOfWeek: "tuesday",
      eventStartTime: "0600",
      eventEndTime: "0700",
      eventStartDate: undefined,
    });

    // Verify updateEventTypes was called (2 times total: once for create, once for edit)
    expect(mockUpdateEventTypes).toHaveBeenCalledTimes(2);
    expect(mockUpdateEventTypes).toHaveBeenLastCalledWith(ctx, {
      eventId: 1,
      eventTypeIds: [1],
    });

    const editResult = await recordUpdateRequest({
      ctx,
      updateRequest: editRequest,
      status: "approved",
    });

    expect(editResult).toEqual(
      expect.objectContaining({
        status: "approved",
        eventName: "Updated Beatdown",
        eventDayOfWeek: "tuesday",
        eventStartTime: "0600",
        eventEndTime: "0700",
      }),
    );
  });
});

describe("handleEditAOAndLocation - modifies an existing AO and location", () => {
  it("creates an AO and location first, then edits them and records both requests with updated details", async () => {
    const { ctx } = createMockContext();

    // First create the AO and location
    const createRequest = createAOAndLocationAndEventRequest();
    await handleCreateLocationAndEvent(ctx, createRequest);

    const createResult = await recordUpdateRequest({
      ctx,
      updateRequest: { ...createRequest, eventDayOfWeek: "monday" },
      status: "approved",
    });

    expectStableRequest(createResult, {
      status: "approved",
      id: "test-request-id",
      eventDayOfWeek: "monday",
      aoLogo: null,
      aoWebsite: null,
      aoId: undefined,
      aoName: "The Forge",
      requestType: "create_ao_and_location_and_event",
      submittedBy: "test@example.com",
      eventId: undefined,
      eventName: "Morning Beatdown",
      eventStartTime: "0530",
      eventEndTime: "0615",
      eventTypeIds: [1, 2],
      eventDescription: "A great workout",
      eventMeta: undefined,
      locationId: undefined,
      locationAddress2: null,
      locationLat: 35.2271,
      locationLng: -80.8431,
      locationAddress: "123 Main St",
      locationCity: "Charlotte",
      locationState: "NC",
      locationZip: "28202",
      locationCountry: "United States",
      locationDescription: "Near the park",
      regionId: 1,
      meta: { originalRegionId: 1 },
    });

    // Then edit the AO and location
    const editRequest = createEditAOAndLocationRequest({
      id: "edit-request-id",
    });
    await handleEditAOAndLocation(ctx, editRequest);

    // Verify updateAO was called with correct params
    expect(mockUpdateAO).toHaveBeenCalledTimes(1);
    expect(mockUpdateAO).toHaveBeenCalledWith(ctx, {
      id: 1,
      name: "Updated AO Name",
      logoUrl: undefined,
      website: undefined,
    });

    // Verify updateLocation was called with correct params
    expect(mockUpdateLocation).toHaveBeenCalledTimes(1);
    expect(mockUpdateLocation).toHaveBeenCalledWith(ctx, {
      locationId: 1,
      locationName: null,
      locationLat: 35.2271,
      locationLng: -80.8431,
      locationAddress: "123 Main St",
      locationAddress2: undefined,
      locationCity: "Charlotte",
      locationState: "NC",
      locationZip: "28202",
      locationCountry: "United States",
      locationDescription: undefined,
    });

    const editResult = await recordUpdateRequest({
      ctx,
      updateRequest: {
        ...editRequest,
        eventDayOfWeek: "monday",
      },
      status: "approved",
    });

    expect(editResult).toEqual(
      expect.objectContaining({
        status: "approved",
        id: editRequest.id,
        requestType: "edit_ao_and_location",
        aoName: "Updated AO Name",
        locationLat: 35.2271,
        locationLng: -80.8431,
        locationAddress: "123 Main St",
        locationCity: "Charlotte",
        locationState: "NC",
        locationZip: "28202",
        locationCountry: "United States",
      }),
    );
  });
});

describe("handleMoveAOToDifferentRegion - moves an AO to a different region", () => {
  it("moves an AO to a different region and records the update request with approved status", async () => {
    const { ctx } = createMockContext();
    const request = createMoveAOToDifferentRegionRequest();
    mockUpdateAO.mockResolvedValue({
      oldRegionId: 1,
      newRegionId: 2,
    } as Awaited<ReturnType<typeof aoHandlers.updateAO>>);

    const moved = await handleMoveAOToDifferentRegion(ctx, request);

    // Verify updateAO was called to move the AO to a different region
    expect(mockUpdateAO).toHaveBeenCalledTimes(1);
    expect(mockUpdateAO).toHaveBeenCalledWith(ctx, {
      id: 1,
      parentId: 2,
    });
    expect(moved).toEqual({
      notificationRegionId: 2,
      notificationSourceRegionId: 1,
    });

    const result = await recordUpdateRequest({
      ctx,
      updateRequest: {
        ...request,
        eventDayOfWeek: "monday",
      },
      status: "approved",
    });

    expectStableRequest(result, {
      id: "test-request-id",
      eventId: undefined,
      eventMeta: undefined,
      eventDayOfWeek: "monday",
      status: "approved",
      requestType: "move_ao_to_different_region",
      submittedBy: "test@example.com",
      regionId: 2,
      aoId: 1,
      locationId: undefined,
      meta: {
        originalAoId: 1,
        originalRegionId: 1,
        newRegionId: 2,
      },
    });
  });
});

describe("handleMoveAOToDifferentLocation - moves an AO to a different location", () => {
  it("moves an AO to a different location and records the update request with approved status", async () => {
    const { ctx, mockDb } = createMockContext();
    const request = createMoveAOToDifferentLocationRequest();
    mockDb._database.set(String(request.originalAoId), {
      id: request.originalAoId,
    });

    await handleMoveAOToDifferentLocation(ctx, request);

    // Verify db.update was called to update events and the AO default location
    expect(mockDb._mocks.mockUpdate).toHaveBeenCalledTimes(2);
    expect(mockDb._mocks.mockSet).toHaveBeenCalledWith({ locationId: 2 });
    expect(mockDb._mocks.mockSet).toHaveBeenCalledWith({
      defaultLocationId: 2,
    });
    expect(mockDb._mocks.mockWhere).toHaveBeenCalledTimes(2);
    // Events are re-pointed by AO (orgId) and the AO row is targeted by id.
    expect(mockDb._mocks.mockWhere).toHaveBeenCalledWith({
      column: schema.events.orgId,
      value: 1,
    });
    expect(mockDb._mocks.mockWhere).toHaveBeenCalledWith({
      column: schema.orgs.id,
      value: 1,
    });
    const lockQuery = mockDb._mocks.mockFrom.mock.results[0]?.value as {
      for: ReturnType<typeof vi.fn>;
    };
    expect(lockQuery.for).toHaveBeenCalledWith("no key update");
    expect(lockQuery.for.mock.invocationCallOrder[0]).toBeLessThan(
      mockDb._mocks.mockUpdate.mock.invocationCallOrder[0] ?? 0,
    );

    const result = await recordUpdateRequest({
      ctx,
      updateRequest: {
        ...request,
        eventDayOfWeek: "monday",
      },
      status: "approved",
    });

    expectStableRequest(result, {
      id: "test-request-id",
      eventId: undefined,
      eventMeta: undefined,
      eventDayOfWeek: "monday",
      status: "approved",
      requestType: "move_ao_to_different_location",
      submittedBy: "test@example.com",
      regionId: 1,
      aoId: 1,
      locationId: 2,
      meta: {
        originalAoId: 1,
        originalLocationId: 1,
        originalRegionId: 1,
        newLocationId: 2,
      },
    });
  });
});

describe("handleMoveAOToNewLocation - moves an AO to a new location", () => {
  it("creates a new location and updates events to use it", async () => {
    const { ctx, mockDb } = createMockContext();
    const request = createMoveAOToNewLocationRequest();
    mockDb._database.set(String(request.originalAoId), {
      id: request.originalAoId,
    });

    await handleMoveAOToNewLocation(ctx, request);

    // Verify insertLocation was called with correct params
    expect(mockInsertLocation).toHaveBeenCalledTimes(1);
    expect(mockInsertLocation).toHaveBeenCalledWith(ctx, {
      locationLat: 35.3,
      locationLng: -80.9,
      locationAddress: "456 New St",
      locationAddress2: undefined,
      locationCity: "Charlotte",
      locationState: "NC",
      locationZip: "28203",
      locationCountry: "United States",
      locationDescription: undefined,
      regionId: 1,
    });

    // Verify db.update was called to update events and the AO default location
    expect(mockDb._mocks.mockUpdate).toHaveBeenCalledTimes(2);
    expect(mockDb._mocks.mockSet).toHaveBeenCalledWith({ locationId: 100 });
    expect(mockDb._mocks.mockSet).toHaveBeenCalledWith({
      defaultLocationId: 100,
    });
    expect(mockDb._mocks.mockWhere).toHaveBeenCalledTimes(2);
    // Events are re-pointed by AO (orgId) and the AO row is targeted by id.
    expect(mockDb._mocks.mockWhere).toHaveBeenCalledWith({
      column: schema.events.orgId,
      value: 1,
    });
    expect(mockDb._mocks.mockWhere).toHaveBeenCalledWith({
      column: schema.orgs.id,
      value: 1,
    });
    const lockQuery = mockDb._mocks.mockFrom.mock.results[0]?.value as {
      for: ReturnType<typeof vi.fn>;
    };
    expect(lockQuery.for).toHaveBeenCalledWith("no key update");
    expect(lockQuery.for.mock.invocationCallOrder[0]).toBeLessThan(
      mockDb._mocks.mockUpdate.mock.invocationCallOrder[0] ?? 0,
    );

    const result = await recordUpdateRequest({
      ctx,
      updateRequest: {
        ...request,
        eventDayOfWeek: "monday",
      },
      status: "approved",
    });

    expectStableRequest(result, {
      id: "test-request-id",
      eventId: undefined,
      eventMeta: undefined,
      status: "approved",
      requestType: "move_ao_to_new_location",
      submittedBy: "test@example.com",
      locationLat: 35.3,
      locationLng: -80.9,
      locationAddress: "456 New St",
      locationCity: "Charlotte",
      locationState: "NC",
      locationZip: "28203",
      locationCountry: "United States",
      regionId: 1,
      aoId: 1,
      locationId: 1,
      meta: {
        originalAoId: 1,
        originalLocationId: 1,
        originalRegionId: 1,
      },
    });
  });
});

describe("handleMoveEventToDifferentAO - moves an event to a different AO", () => {
  it("updates the event with new AO and location IDs", async () => {
    const { ctx } = createMockContext();
    const request = createMoveEventToDifferentAORequest();

    await handleMoveEventToDifferentAO(ctx, request);

    // Verify updateEvent was called with correct params
    expect(mockUpdateEvent).toHaveBeenCalledTimes(1);
    expect(mockUpdateEvent).toHaveBeenCalledWith(ctx, {
      eventId: 1,
      aoId: 2,
      locationId: 2,
    });

    const result = await recordUpdateRequest({
      ctx,
      updateRequest: {
        ...request,
        eventDayOfWeek: "monday",
      },
      status: "approved",
    });

    expectStableRequest(result, {
      id: "test-request-id",
      status: "approved",
      requestType: "move_event_to_different_ao",
      submittedBy: "test@example.com",
      regionId: 1,
      aoId: 2,
      locationId: 2,
      eventId: 1,
      eventDayOfWeek: "monday",
      eventMeta: undefined,
      meta: {
        originalAoId: 1,
        originalRegionId: 1,
        newAoId: 2,
        newLocationId: 2,
        originalEventId: 1,
      },
    });
  });
});

describe("handleMoveEventToNewAO - moves an event to a brand-new AO", () => {
  it("creates a location and AO, repoints the event, and returns the new ids", async () => {
    const { ctx } = createMockContext();
    const request = createMoveEventToNewAORequest();

    const created = await handleMoveEventToNewAO(ctx, request);

    // No target location supplied, so a new one is created from the address
    expect(mockInsertLocation).toHaveBeenCalledTimes(1);
    expect(mockInsertLocation).toHaveBeenCalledWith(ctx, {
      regionId: 1,
      locationName: undefined,
      locationLat: 35.3,
      locationLng: -80.9,
      locationAddress: "789 New AO St",
      locationAddress2: undefined,
      locationCity: "Charlotte",
      locationState: "NC",
      locationZip: "28205",
      locationCountry: "United States",
      locationDescription: undefined,
    });

    // AO is created in the original region, pointing at the new location
    expect(mockCreateAO).toHaveBeenCalledTimes(1);
    expect(mockCreateAO).toHaveBeenCalledWith(ctx, {
      regionId: 1,
      aoName: "New AO",
      aoLogo: null,
      aoWebsite: null,
      locationId: 100, // From mockInsertLocation
    });

    // The event is repointed to the newly created AO and location
    expect(mockUpdateEvent).toHaveBeenCalledTimes(1);
    expect(mockUpdateEvent).toHaveBeenCalledWith(ctx, {
      eventId: 1,
      aoId: 200, // From mockCreateAO
      locationId: 100, // From mockInsertLocation
    });

    // Both created ids are returned so the audit row can link to them
    expect(created).toEqual({ aoId: 200, locationId: 100 });
  });

  it("reuses an existing target location instead of creating one", async () => {
    const { ctx } = createMockContext();
    const request = createMoveEventToNewAORequest({ newLocationId: 5 });

    const created = await handleMoveEventToNewAO(ctx, request);

    // A target location was supplied, so none is created
    expect(mockInsertLocation).not.toHaveBeenCalled();
    expect(mockCreateAO).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ locationId: 5 }),
    );
    expect(mockUpdateEvent).toHaveBeenCalledWith(ctx, {
      eventId: 1,
      aoId: 200,
      locationId: 5,
    });

    // No location was created, so only the new AO id is returned
    expect(created).toEqual({ aoId: 200, locationId: undefined });
  });
});

describe("handleMoveEventToNewLocation - moves an event to a new location", () => {
  it("creates a location, repoints the event, and returns the new location id", async () => {
    const { ctx } = createMockContext();
    const request = createMoveEventToNewLocationRequest();

    const created = await handleMoveEventToNewLocation(ctx, request);

    // Verify insertLocation was called with the submitted address in the
    // original region
    expect(mockInsertLocation).toHaveBeenCalledTimes(1);
    expect(mockInsertLocation).toHaveBeenCalledWith(ctx, {
      locationLat: 35.3,
      locationLng: -80.9,
      locationAddress: "789 Event St",
      locationAddress2: undefined,
      locationCity: "Charlotte",
      locationState: "NC",
      locationZip: "28204",
      locationCountry: "United States",
      locationDescription: undefined,
      regionId: 1,
    });

    // The event is repointed to the new location (AO is unchanged)
    expect(mockUpdateEvent).toHaveBeenCalledTimes(1);
    expect(mockUpdateEvent).toHaveBeenCalledWith(ctx, {
      eventId: 1,
      locationId: 100, // From mockInsertLocation
    });

    // The created location id is returned so the audit row can link to it
    expect(created).toEqual({ locationId: 100 });
  });
});

describe("handleDeleteEvent - soft deletes an event", () => {
  it("creates an event first, then deletes it by setting isActive to false", async () => {
    const { ctx, mockDb } = createMockContext();

    // First create the event
    const createRequest = createEventRequest();
    mockDb._database.set(String(createRequest.originalAoId), {
      id: createRequest.originalAoId,
    });
    await handleCreateEvent(ctx, createRequest);

    // Verify event was created
    expect(mockInsertEvent).toHaveBeenCalledTimes(1);
    expect(mockInsertEvent).toHaveBeenCalledWith(ctx, {
      aoId: 1,
      locationId: 1,
      eventName: "Morning Beatdown",
      eventDescription: "A great workout",
      eventDayOfWeek: "monday",
      eventStartTime: "0530",
      eventEndTime: "0615",
      eventStartDate: undefined,
    });

    // Then delete the event
    const deleteRequest = createDeleteEventRequest();
    mockDb._mocks.mockWhere.mockReturnValueOnce({
      returning: () =>
        Promise.resolve([{ id: deleteRequest.originalEventId, orgId: 1 }]),
    });
    await handleDeleteEvent(ctx, deleteRequest);

    // Verify db.update was called to set isActive to false
    expect(mockDb._mocks.mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockDb._mocks.mockSet).toHaveBeenCalledWith({ isActive: false });
    expect(mockDb._mocks.mockWhere).toHaveBeenCalledTimes(1);
    // The target event row is matched by its id.
    expect(mockDb._mocks.mockWhere).toHaveBeenCalledWith({
      column: schema.events.id,
      value: 1,
    });

    const result = await recordUpdateRequest({
      ctx,
      updateRequest: {
        ...deleteRequest,
        eventDayOfWeek: "monday",
      },
      status: "approved",
    });

    expectStableRequest(result, {
      id: "test-request-id",
      status: "approved",
      requestType: "delete_event",
      submittedBy: "test@example.com",
      regionId: 1,
      eventId: 1,
      meta: {
        originalRegionId: 1,
        originalEventId: 1,
      },
    });
  });
});

describe("handleDeleteAO - soft deletes an AO and its events", () => {
  it("creates an AO first, then deletes it by setting isActive to false on AO and events", async () => {
    const { ctx, mockDb } = createMockContext();

    // First create the AO and location
    const createRequest = createAOAndLocationAndEventRequest();
    await handleCreateLocationAndEvent(ctx, createRequest);

    // Verify AO was created
    expect(mockCreateAO).toHaveBeenCalledTimes(1);

    // Then delete the AO
    const deleteRequest = createDeleteAORequest();
    await handleDeleteAO(ctx, deleteRequest);

    // Verify updateAO was called to set isActive to false
    expect(mockUpdateAO).toHaveBeenCalledTimes(1);
    expect(mockUpdateAO).toHaveBeenCalledWith(ctx, {
      id: 1,
      isActive: false,
    });

    // Verify db.update was called to set isActive to false on events
    expect(mockDb._mocks.mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockDb._mocks.mockSet).toHaveBeenCalledWith({ isActive: false });
    expect(mockDb._mocks.mockWhere).toHaveBeenCalledTimes(1);
    // The AO's events are matched by AO (orgId).
    expect(mockDb._mocks.mockWhere).toHaveBeenCalledWith({
      column: schema.events.orgId,
      value: 1,
    });

    const result = await recordUpdateRequest({
      ctx,
      updateRequest: {
        ...deleteRequest,
        eventDayOfWeek: "monday",
      },
      status: "approved",
    });

    expectStableRequest(result, {
      id: "test-request-id",
      status: "approved",
      requestType: "delete_ao",
      submittedBy: "test@example.com",
      regionId: 1,
      aoId: 1,
      meta: {
        originalRegionId: 1,
        originalAoId: 1,
      },
    });
  });
});
