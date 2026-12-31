// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getSession, isNationAdmin, lib } = vi.hoisted(() => ({
  getSession: vi.fn(),
  isNationAdmin: vi.fn(),
  lib: {
    listClients: vi.fn(),
    createClient: vi.fn(),
    updateClient: vi.fn(),
    rotateClientSecret: vi.fn(),
    deleteClient: vi.fn(),
  },
}));
const { listClients } = lib;

const auth = { api: { getSession } };
const db = { marker: "db" };
const requestHeaders = new Headers({ cookie: "session=abc" });

vi.mock("~/lib/auth", () => ({ auth }));
vi.mock("~/lib/db", () => ({ db }));
vi.mock("~/env", () => ({
  env: { F3_API_AUDIENCE: "https://api.example.org", NODE_ENV: "production" },
}));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("~/lib/client-access", () => ({ isNationAdmin }));
vi.mock("~/lib/oauth-clients", () => lib);
vi.mock("~/app/clients/clients-manager", () => ({
  ClientsManager: (props: unknown) => <p>manager {JSON.stringify(props)}</p>,
}));

const { default: ClientsPage } = await import("~/app/clients/page");
const actions = await import("~/app/clients/actions");

beforeEach(() => {
  getSession.mockReset();
  isNationAdmin.mockReset();
  listClients.mockReset();
});
afterEach(cleanup);

describe("OAuth Clients page", () => {
  it("asks a signed-out visitor to sign in", async () => {
    getSession.mockResolvedValue(null);
    render(await ClientsPage());
    expect(screen.getByText("Sign in first")).toBeTruthy();
    expect(isNationAdmin).not.toHaveBeenCalled();
    expect(listClients).not.toHaveBeenCalled();
  });

  it("tells anyone who isn't a nation admin they're not allowed", async () => {
    getSession.mockResolvedValue({ user: { id: "7" } });
    isNationAdmin.mockResolvedValue(false);
    render(await ClientsPage());
    expect(isNationAdmin).toHaveBeenCalledWith(db, "7");
    expect(screen.getByText("Not allowed")).toBeTruthy();
    expect(listClients).not.toHaveBeenCalled();
  });

  it("lists the clients for a nation admin", async () => {
    getSession.mockResolvedValue({ user: { id: "1" } });
    isNationAdmin.mockResolvedValue(true);
    listClients.mockResolvedValue({ ok: true, value: [{ clientId: "c1" }] });
    render(await ClientsPage());
    expect(screen.getByText(/^manager /).textContent).toBe(
      'manager {"initial":[{"clientId":"c1"}],"loadError":""}',
    );
  });

  it("shows why the list didn't load", async () => {
    getSession.mockResolvedValue({ user: { id: "1" } });
    isNationAdmin.mockResolvedValue(true);
    listClients.mockResolvedValue({ ok: false, error: "Down." });
    render(await ClientsPage());
    expect(screen.getByText(/^manager /).textContent).toBe(
      'manager {"initial":[],"loadError":"Down."}',
    );
  });
});

describe("OAuth Clients actions", () => {
  const ctx = {
    api: auth.api,
    db,
    headers: requestHeaders,
    apiAudience: "https://api.example.org",
    allowLocalhostRedirects: false,
  };

  it.each([
    ["createClientAction", "createClient", { name: "x" }],
    ["updateClientAction", "updateClient", { clientId: "c" }],
    ["rotateClientSecretAction", "rotateClientSecret", "c"],
    ["deleteClientAction", "deleteClient", "c"],
  ] as const)(
    "%s runs with the caller's own headers",
    async (action, fn, input) => {
      lib[fn].mockResolvedValue({ ok: true });
      expect(await actions[action](input)).toEqual({ ok: true });
      expect(lib[fn]).toHaveBeenCalledWith(ctx, input);
    },
  );

  it("listClientsAction runs with the caller's own headers", async () => {
    listClients.mockResolvedValue({ ok: true, value: [] });
    expect(await actions.listClientsAction()).toEqual({ ok: true, value: [] });
    expect(listClients).toHaveBeenCalledWith(ctx);
  });
});
