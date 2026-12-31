// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClientSummary } from "~/lib/oauth-clients";
import { ClientsManager } from "~/app/clients/clients-manager";

const actions = vi.hoisted(() => ({
  listClientsAction: vi.fn(),
  createClientAction: vi.fn(),
  updateClientAction: vi.fn(),
  rotateClientSecretAction: vi.fn(),
  deleteClientAction: vi.fn(),
}));
vi.mock("~/app/clients/actions", () => actions);

const web: ClientSummary = {
  clientId: "web-1",
  name: "Pax Vault",
  kind: "web",
  redirectUris: ["https://pax.example.org/api/auth/callback"],
  postLogoutRedirectUris: ["https://pax.example.org/"],
  apiAccess: false,
  refreshTokens: false,
  disabled: false,
};
const native: ClientSummary = {
  ...web,
  clientId: "native-1",
  name: "Digital Weinke",
  kind: "native",
  redirectUris: ["com.digitalweinke.f3nationapp:/oauth2redirect"],
  postLogoutRedirectUris: [],
  apiAccess: true,
  refreshTokens: true,
  disabled: true,
};

beforeEach(() => {
  for (const fn of Object.values(actions)) fn.mockReset();
  actions.listClientsAction.mockResolvedValue({ ok: true, value: [web] });
  actions.updateClientAction.mockResolvedValue({ ok: true });
  actions.deleteClientAction.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

const button = (name: string | RegExp) =>
  screen.getByRole<HTMLButtonElement>("button", { name });

function fill(label: RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe("OAuth Clients manager", () => {
  it("shows each client's settings", () => {
    render(<ClientsManager initial={[web, native]} loadError="" />);
    expect(screen.getByText("2 clients")).toBeTruthy();
    const [first, second] = screen.getAllByRole("listitem");
    expect(within(first!).getByText("Web app (has a server)")).toBeTruthy();
    expect(within(second!).getByText("Mobile app (no secret)")).toBeTruthy();
    expect(screen.getByText("Disabled")).toBeTruthy();
    expect(screen.getByText("None")).toBeTruthy();
    // Only a web app has a secret to rotate.
    expect(
      screen.getAllByRole("button", { name: "Rotate secret" }),
    ).toHaveLength(1);
  });

  it("shows a load error", () => {
    render(<ClientsManager initial={[]} loadError="Down." />);
    expect(screen.getByRole("alert").textContent).toBe("Down.");
    expect(screen.getByText("0 clients")).toBeTruthy();
  });

  it("creates a web app and shows its secret once", async () => {
    actions.createClientAction.mockResolvedValue({
      ok: true,
      value: { clientId: "new", clientSecret: "s3cret" },
    });
    render(<ClientsManager initial={[]} loadError="" />);
    fill(/^Name/, "Pax Vault");
    fill(/^Redirect URIs/, " https://pax.example.org/cb \n\n");
    fireEvent.click(screen.getByLabelText("Can call the F3 API"));
    fireEvent.click(button("Create client"));

    expect(await screen.findByText("s3cret")).toBeTruthy();
    expect(actions.createClientAction).toHaveBeenCalledWith({
      name: "Pax Vault",
      kind: "web",
      redirectUris: ["https://pax.example.org/cb"],
      postLogoutRedirectUris: [],
      apiAccess: true,
      staysSignedIn: false,
    });
    expect(await screen.findByText("1 client")).toBeTruthy();
    fireEvent.click(button("I've stored it"));
    expect(screen.queryByText("s3cret")).toBeNull();
  });

  it("offers staying signed in only for a mobile app", async () => {
    actions.createClientAction.mockResolvedValue({
      ok: true,
      value: { clientId: "new" },
    });
    render(<ClientsManager initial={[]} loadError="" />);
    expect(screen.queryByLabelText("Stays signed in on its own")).toBeNull();
    fireEvent.click(screen.getByLabelText("Mobile app (no secret)"));
    fireEvent.click(screen.getByLabelText("Stays signed in on its own"));
    fill(/^Name/, "DW");
    fill(/^Redirect URIs/, "com.example.app:/cb");
    fireEvent.click(button("Create client"));
    await vi.waitFor(() =>
      expect(actions.createClientAction).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "native", staysSignedIn: true }),
      ),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the server's error and keeps the form", async () => {
    actions.createClientAction.mockResolvedValue({
      ok: false,
      error: "x: must start with https://.",
    });
    render(<ClientsManager initial={[]} loadError="" />);
    fill(/^Name/, "App");
    fill(/^Redirect URIs/, "x");
    fireEvent.click(button("Create client"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "x: must start with https://.",
    );
    expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe("App");
    expect(button("Create client").disabled).toBe(false);
  });

  it("toggles API access and disabled", async () => {
    render(<ClientsManager initial={[web]} loadError="" />);
    fireEvent.click(button("Allow API access"));
    await vi.waitFor(() =>
      expect(actions.updateClientAction).toHaveBeenCalledWith({
        clientId: "web-1",
        apiAccess: true,
      }),
    );
    await vi.waitFor(() => expect(button("Disable").disabled).toBe(false));
    fireEvent.click(button("Disable"));
    await vi.waitFor(() =>
      expect(actions.updateClientAction).toHaveBeenCalledWith({
        clientId: "web-1",
        disabled: true,
      }),
    );
    expect(actions.listClientsAction).toHaveBeenCalledTimes(2);
  });

  it("edits addresses", async () => {
    render(<ClientsManager initial={[web]} loadError="" />);
    fireEvent.click(button("Edit addresses"));
    const row = within(screen.getByRole("listitem"));
    fireEvent.change(row.getByLabelText(/^Redirect URIs/), {
      target: { value: "https://a.example.org/cb\nhttps://b.example.org/cb" },
    });
    fireEvent.change(row.getByLabelText(/^Sign-out return addresses/), {
      target: { value: "" },
    });
    fireEvent.click(button("Save addresses"));
    await vi.waitFor(() =>
      expect(actions.updateClientAction).toHaveBeenCalledWith({
        clientId: "web-1",
        redirectUris: ["https://a.example.org/cb", "https://b.example.org/cb"],
      }),
    );
    await vi.waitFor(() => expect(button("Edit addresses")).toBeTruthy());
  });

  it("shows an action's error on its client", async () => {
    actions.updateClientAction.mockResolvedValue({
      ok: false,
      error: "You're not allowed to manage apps.",
    });
    render(<ClientsManager initial={[web]} loadError="" />);
    fireEvent.click(button("Disable"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "You're not allowed to manage apps.",
    );
    expect(actions.listClientsAction).not.toHaveBeenCalled();
  });

  it("rotates a secret and shows the new one", async () => {
    actions.rotateClientSecretAction.mockResolvedValue({
      ok: true,
      value: { clientSecret: "rotated" },
    });
    render(<ClientsManager initial={[web]} loadError="" />);
    fireEvent.click(button("Rotate secret"));
    expect(await screen.findByText("rotated")).toBeTruthy();
    expect(actions.rotateClientSecretAction).toHaveBeenCalledWith("web-1");
  });

  it("deletes only after the client's name is typed", async () => {
    render(<ClientsManager initial={[web]} loadError="" />);
    fireEvent.click(button("Delete"));
    const confirm = button("Delete Pax Vault");
    expect(confirm.disabled).toBe(true);
    fill(/to delete it/, "Pax");
    expect(confirm.disabled).toBe(true);
    fill(/to delete it/, "Pax Vault");
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await vi.waitFor(() =>
      expect(actions.deleteClientAction).toHaveBeenCalledWith("web-1"),
    );
  });

  it("copies a shown secret", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    actions.rotateClientSecretAction.mockResolvedValue({
      ok: true,
      value: { clientSecret: "rotated" },
    });
    render(<ClientsManager initial={[web]} loadError="" />);
    fireEvent.click(button("Rotate secret"));
    fireEvent.click(await screen.findByRole("button", { name: "Copy" }));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith("rotated");
  });

  it("keeps the Copy label when the clipboard refuses", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.assign(navigator, { clipboard: { writeText } });
    actions.rotateClientSecretAction.mockResolvedValue({
      ok: true,
      value: { clientSecret: "rotated" },
    });
    render(<ClientsManager initial={[web]} loadError="" />);
    fireEvent.click(button("Rotate secret"));
    fireEvent.click(await screen.findByRole("button", { name: "Copy" }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(button("Copy")).toBeTruthy();
  });

  it("sends sign-out addresses with a new client", async () => {
    actions.createClientAction.mockRejectedValue(new Error("offline"));
    render(<ClientsManager initial={[]} loadError="" />);
    fill(/^Name/, "App");
    fill(/^Redirect URIs/, "https://a.example.org/cb");
    fill(/^Sign-out return addresses/, "https://a.example.org/");
    fireEvent.click(button("Create client"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Something went wrong. Try again.",
    );
    expect(actions.createClientAction).toHaveBeenCalledWith(
      expect.objectContaining({
        postLogoutRedirectUris: ["https://a.example.org/"],
      }),
    );
  });

  it("keeps editing when saving addresses fails, and cancels", async () => {
    actions.updateClientAction.mockRejectedValue(new Error("offline"));
    render(<ClientsManager initial={[web]} loadError="" />);
    fireEvent.click(button("Edit addresses"));
    fireEvent.click(button("Save addresses"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Something went wrong. Try again.",
    );
    expect(actions.updateClientAction).toHaveBeenCalledWith({
      clientId: "web-1",
      redirectUris: web.redirectUris,
      postLogoutRedirectUris: web.postLogoutRedirectUris,
    });
    fireEvent.click(button("Cancel"));
    expect(button("Edit addresses")).toBeTruthy();
  });

  it.each([
    [
      "an error",
      () =>
        actions.rotateClientSecretAction.mockResolvedValue({
          ok: false,
          error: "Only web apps have a secret.",
        }),
      "Only web apps have a secret.",
    ],
    [
      "a failure",
      () => actions.rotateClientSecretAction.mockRejectedValue(new Error("x")),
      "Something went wrong. Try again.",
    ],
  ])("shows %s from rotating a secret", async (_label, arrange, message) => {
    arrange();
    render(<ClientsManager initial={[web]} loadError="" />);
    fireEvent.click(button("Rotate secret"));
    expect((await screen.findByRole("alert")).textContent).toBe(message);
  });

  it("cancels a delete", () => {
    render(<ClientsManager initial={[web]} loadError="" />);
    fireEvent.click(button("Delete"));
    fireEvent.click(button("Cancel"));
    expect(
      screen.queryByRole("button", { name: "Delete Pax Vault" }),
    ).toBeNull();
  });

  it("shows why the list couldn't be reloaded", async () => {
    actions.listClientsAction.mockResolvedValue({ ok: false, error: "Down." });
    render(<ClientsManager initial={[web]} loadError="" />);
    fireEvent.click(button("Disable"));
    expect((await screen.findByRole("alert")).textContent).toBe("Down.");
  });
});
