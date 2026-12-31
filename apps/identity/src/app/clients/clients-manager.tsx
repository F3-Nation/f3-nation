"use client";

import { useState } from "react";
import Link from "next/link";

import type { ClientKind, ClientSummary } from "~/lib/oauth-clients";
import {
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "~/app/components/auth-card";
import {
  createClientAction,
  deleteClientAction,
  listClientsAction,
  rotateClientSecretAction,
  updateClientAction,
} from "./actions";

const KIND_LABELS: Record<ClientKind, string> = {
  web: "Web app (has a server)",
  browser: "Browser app (no secret)",
  native: "Mobile app (no secret)",
};

const smallButtonClass =
  "rounded-md border px-3 py-1.5 text-sm font-medium transition-colors hover:bg-accent disabled:opacity-50";

/** One address per line, blanks dropped. */
const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** A secret shown once, with a copy button. */
function SecretNotice({
  name,
  secret,
  onDone,
}: {
  name: string;
  secret: string;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div
      role="alert"
      className="space-y-3 rounded-md border border-amber-500 bg-amber-50 p-4 text-amber-950"
    >
      <p className="font-medium">
        The secret for {name}. Copy it now: it can&apos;t be shown again.
      </p>
      <code className="block rounded-sm bg-white p-2 text-sm break-all">
        {secret}
      </code>
      <div className="flex gap-2">
        <button
          type="button"
          className={smallButtonClass}
          onClick={() => {
            void navigator.clipboard
              .writeText(secret)
              .then(() => setCopied(true))
              .catch(() => setCopied(false));
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" className={smallButtonClass} onClick={onDone}>
          I&apos;ve stored it
        </button>
      </div>
    </div>
  );
}

function NewClientForm({
  onCreated,
}: {
  onCreated: (name: string, secret?: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ClientKind>("web");
  const [redirects, setRedirects] = useState("");
  const [signOuts, setSignOuts] = useState("");
  const [apiAccess, setApiAccess] = useState(false);
  const [staysSignedIn, setStaysSignedIn] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.SyntheticEvent) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      const result = await createClientAction({
        name,
        kind,
        redirectUris: lines(redirects),
        postLogoutRedirectUris: lines(signOuts),
        apiAccess,
        staysSignedIn: kind === "native" && staysSignedIn,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setName("");
      setRedirects("");
      setSignOuts("");
      setApiAccess(false);
      setStaysSignedIn(false);
      await onCreated(name, result.value.clientSecret);
    } catch {
      setError("Something went wrong. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4 rounded-lg border p-6">
      <h2 className="text-xl font-semibold">New client</h2>
      <label className="block space-y-1">
        <span className="text-sm font-medium">Name</span>
        <input
          className={inputClass}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={100}
          required
        />
      </label>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">Type</legend>
        {(Object.keys(KIND_LABELS) as ClientKind[]).map((k) => (
          <label key={k} className="flex items-center gap-2">
            <input
              type="radio"
              name="kind"
              value={k}
              checked={kind === k}
              onChange={() => setKind(k)}
            />
            {KIND_LABELS[k]}
          </label>
        ))}
      </fieldset>
      <label className="block space-y-1">
        <span className="text-sm font-medium">Redirect URIs, one per line</span>
        <textarea
          className={inputClass}
          rows={2}
          value={redirects}
          onChange={(e) => setRedirects(e.target.value)}
          placeholder={
            kind === "native"
              ? "com.example.app:/callback"
              : "https://app.example.org/api/auth/callback"
          }
          required
        />
      </label>
      <label className="block space-y-1">
        <span className="text-sm font-medium">
          Sign-out return addresses, one per line (optional)
        </span>
        <textarea
          className={inputClass}
          rows={2}
          value={signOuts}
          onChange={(e) => setSignOuts(e.target.value)}
        />
      </label>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={apiAccess}
          onChange={(e) => setApiAccess(e.target.checked)}
        />
        Can call the F3 API
      </label>
      {kind === "native" && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={staysSignedIn}
            onChange={(e) => setStaysSignedIn(e.target.checked)}
          />
          Stays signed in on its own
        </label>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <button type="submit" className={primaryButtonClass} disabled={pending}>
        {pending ? "Creating…" : "Create client"}
      </button>
    </form>
  );
}

function ClientRow({
  client,
  onChanged,
  onSecret,
}: {
  client: ClientSummary;
  onChanged: () => Promise<void>;
  onSecret: (name: string, secret: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [redirects, setRedirects] = useState(client.redirectUris.join("\n"));
  const [signOuts, setSignOuts] = useState(
    client.postLogoutRedirectUris.join("\n"),
  );
  const [confirmName, setConfirmName] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function run(
    action: () => Promise<{ ok: true } | { ok: false; error: string }>,
  ) {
    setPending(true);
    setError("");
    try {
      const result = await action();
      if (!result.ok) {
        setError(result.error);
        return false;
      }
      await onChanged();
      return true;
    } catch {
      setError("Something went wrong. Try again.");
      return false;
    } finally {
      setPending(false);
    }
  }

  async function saveAddresses() {
    const signOutList = lines(signOuts);
    const saved = await run(() =>
      updateClientAction({
        clientId: client.clientId,
        redirectUris: lines(redirects),
        ...(signOutList.length > 0 && { postLogoutRedirectUris: signOutList }),
      }),
    );
    if (saved) setEditing(false);
  }

  async function rotate() {
    setPending(true);
    setError("");
    try {
      const result = await rotateClientSecretAction(client.clientId);
      if (!result.ok) setError(result.error);
      else onSecret(client.name, result.value.clientSecret);
    } catch {
      setError("Something went wrong. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <li className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-lg font-semibold">
          {client.name}
          {client.disabled && (
            <span className="ml-2 text-sm font-normal text-destructive">
              Disabled
            </span>
          )}
        </h3>
        <code className="text-sm text-muted-foreground">{client.clientId}</code>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Type</dt>
        <dd>{KIND_LABELS[client.kind]}</dd>
        <dt className="text-muted-foreground">F3 API</dt>
        <dd>{client.apiAccess ? "Can call it" : "No access"}</dd>
        <dt className="text-muted-foreground">Refresh tokens</dt>
        <dd>{client.refreshTokens ? "Yes" : "No"}</dd>
        {!editing && (
          <>
            <dt className="text-muted-foreground">Redirect URIs</dt>
            <dd className="break-all">{client.redirectUris.join(", ")}</dd>
            <dt className="text-muted-foreground">Sign-out addresses</dt>
            <dd className="break-all">
              {client.postLogoutRedirectUris.join(", ") || "None"}
            </dd>
          </>
        )}
      </dl>
      {editing && (
        <div className="space-y-2">
          <label className="block space-y-1">
            <span className="text-sm font-medium">
              Redirect URIs, one per line
            </span>
            <textarea
              className={inputClass}
              rows={2}
              value={redirects}
              onChange={(e) => setRedirects(e.target.value)}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-sm font-medium">
              Sign-out return addresses, one per line
            </span>
            <textarea
              className={inputClass}
              rows={2}
              value={signOuts}
              onChange={(e) => setSignOuts(e.target.value)}
            />
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              className={smallButtonClass}
              disabled={pending}
              onClick={() => void saveAddresses()}
            >
              Save addresses
            </button>
            <button
              type="button"
              className={smallButtonClass}
              disabled={pending}
              onClick={() => setEditing(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {!editing && (
          <button
            type="button"
            className={smallButtonClass}
            disabled={pending}
            onClick={() => setEditing(true)}
          >
            Edit addresses
          </button>
        )}
        <button
          type="button"
          className={smallButtonClass}
          disabled={pending}
          onClick={() =>
            void run(() =>
              updateClientAction({
                clientId: client.clientId,
                apiAccess: !client.apiAccess,
              }),
            )
          }
        >
          {client.apiAccess ? "Remove API access" : "Allow API access"}
        </button>
        <button
          type="button"
          className={smallButtonClass}
          disabled={pending}
          onClick={() =>
            void run(() =>
              updateClientAction({
                clientId: client.clientId,
                disabled: !client.disabled,
              }),
            )
          }
        >
          {client.disabled ? "Enable" : "Disable"}
        </button>
        {client.kind === "web" && (
          <button
            type="button"
            className={smallButtonClass}
            disabled={pending}
            onClick={() => void rotate()}
          >
            Rotate secret
          </button>
        )}
        <button
          type="button"
          className={`${smallButtonClass} text-destructive`}
          disabled={pending}
          onClick={() => setConfirmName("")}
        >
          Delete
        </button>
      </div>
      {confirmName !== null && (
        <div className="space-y-2 rounded-md border border-destructive p-3">
          <label className="block space-y-1 text-sm">
            <span>
              Type <strong>{client.name}</strong> to delete it. Anyone using it
              can no longer sign in.
            </span>
            <input
              className={inputClass}
              value={confirmName}
              onChange={(e) => setConfirmName(e.target.value)}
            />
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              className={`${smallButtonClass} text-destructive`}
              disabled={pending || confirmName !== client.name}
              onClick={() =>
                void run(() => deleteClientAction(client.clientId))
              }
            >
              Delete {client.name}
            </button>
            <button
              type="button"
              className={smallButtonClass}
              onClick={() => setConfirmName(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </li>
  );
}

/** The OAuth Clients page for a nation admin. */
export function ClientsManager({
  initial,
  loadError,
}: {
  initial: ClientSummary[];
  loadError: string;
}) {
  const [clients, setClients] = useState(initial);
  const [error, setError] = useState(loadError);
  const [secret, setSecret] = useState<{ name: string; secret: string }>();

  async function refresh() {
    const result = await listClientsAction();
    if (result.ok) {
      setClients(result.value);
      setError("");
    } else {
      setError(result.error);
    }
  }

  return (
    <main className="mx-auto max-w-4xl space-y-8 p-6">
      <div className="space-y-2">
        <h1 className="text-3xl font-bold">OAuth Clients</h1>
        <p className="text-muted-foreground">
          The apps that sign people in with F3. Every app gets PKCE, sign-out
          and exact redirect matching.
        </p>
      </div>
      {secret && (
        <SecretNotice
          name={secret.name}
          secret={secret.secret}
          onDone={() => setSecret(undefined)}
        />
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <NewClientForm
        onCreated={async (name, clientSecret) => {
          if (clientSecret) setSecret({ name, secret: clientSecret });
          await refresh();
        }}
      />
      <section className="space-y-4">
        <h2 className="text-xl font-semibold">
          {clients.length === 1 ? "1 client" : `${clients.length} clients`}
        </h2>
        <ul className="space-y-4">
          {clients.map((client) => (
            <ClientRow
              key={client.clientId}
              client={client}
              onChanged={refresh}
              onSecret={(name, s) => setSecret({ name, secret: s })}
            />
          ))}
        </ul>
      </section>
      <Link href="/" className={`${secondaryButtonClass} block text-center`}>
        Back
      </Link>
    </main>
  );
}
