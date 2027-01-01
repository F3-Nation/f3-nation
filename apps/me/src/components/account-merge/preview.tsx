import { Card, CardContent, CardHeader, CardTitle } from "@acme/ui/card";
import type { MergeSummary } from "@/lib/merge-request";

const LOST_FIELDS: Record<
  MergeSummary["oldAccounts"][number]["lostProfileFields"][number],
  string
> = {
  f3Name: "F3 name",
  firstName: "first name",
  lastName: "last name",
  phone: "phone",
  homeRegionId: "home region",
  avatarUrl: "photo",
  emergencyContact: "emergency contact",
  emergencyPhone: "emergency phone",
  emergencyNotes: "emergency notes",
  start_date_override: "start date",
  brought_by: "who brought you",
  battle_buddy: "battle buddy",
  f3_name_origin: "F3 name origin",
  my_f3_why: "my F3 why",
};

const CATEGORIES = [
  ["roles", "Roles"],
  ["positions", "Positions"],
  ["achievements", "Achievements"],
  ["expansionRequests", "Expansion requests"],
  ["apiKeys", "API keys"],
  ["slackIdentities", "Slack profiles"],
] as const;

type Items = MergeSummary["roles"]["moving"];

const describe = (items: Items) =>
  items
    .map(({ label, count }) => (count > 1 ? `${label} (${count})` : label))
    .join(", ");

const workouts = (count: number) =>
  `${count} ${count === 1 ? "workout" : "workouts"}`;

/**
 * What the kept account gains, as lines for a list. Empty when it gains nothing.
 * The Q and Co-Q counts cover both attended and planned workouts.
 */
export const movedLines = ({ attendance, ...summary }: MergeSummary) => {
  const { attended, planned, q, coQ } = attendance.moving;
  const credit = [q > 0 && `${q} as Q`, coQ > 0 && `${coQ} as Co-Q`].filter(
    Boolean,
  );
  const { upgraded } = attendance;
  return [
    attended > 0 && workouts(attended),
    planned > 0 && `${workouts(planned)} you signed up for`,
    credit.length > 0 && `Of those, ${credit.join(" and ")}`,
    upgraded > 0 &&
      `Higher Q or Co-Q credit on ${workouts(upgraded)} already on your account`,
    ...CATEGORIES.map(
      ([key, label]) =>
        summary[key].moving.length > 0 &&
        `${label}: ${describe(summary[key].moving)}`,
    ),
  ].filter((line) => line !== false);
};

const duplicateLines = ({ attendance, ...summary }: MergeSummary) => {
  const { attended, planned } = attendance.deleted;
  return [
    attended + planned > 0 &&
      `${attended + planned} duplicate attendance ${attended + planned === 1 ? "record" : "records"}. One record of each workout stays, with the higher Q or Co-Q credit`,
    ...CATEGORIES.map(
      ([key, label]) =>
        summary[key].deleted.length > 0 &&
        `${label}: ${describe(summary[key].deleted)}`,
    ),
  ].filter((line) => line !== false);
};

function Lines({ lines }: { lines: string[] }) {
  return (
    <ul className="list-disc space-y-1 pl-5">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

/** What merging the proven accounts does, and what it loses. */
export function Preview({
  summary,
  partial,
}: {
  summary: MergeSummary;
  /** Whether other old emails aren't proven yet, so it can still grow. */
  partial: boolean;
}) {
  const moved = movedLines(summary);
  const duplicates = duplicateLines(summary);
  const losing = summary.oldAccounts.filter(
    (account) => account.lostProfileFields.length > 0,
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">What will happen</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm [overflow-wrap:anywhere]">
        {partial && (
          <p>
            This covers only the emails that are proven so far. The rest is
            added as the others are proven.
          </p>
        )}
        <section className="space-y-2">
          <h3 className="font-semibold">
            Moves to {summary.keptAccount.email}
          </h3>
          {moved.length > 0 ? (
            <Lines lines={moved} />
          ) : (
            <p>There is nothing to move.</p>
          )}
        </section>
        {duplicates.length > 0 && (
          <section className="space-y-2">
            <h3 className="font-semibold">Duplicates, so not moved</h3>
            <Lines lines={duplicates} />
          </section>
        )}
        <section className="space-y-2 rounded-md border border-destructive/50 p-3">
          <h3 className="font-semibold">Your profile is not copied</h3>
          <p>
            Names, phone, photo, emergency contact and the rest of an old
            profile are deleted with it. Where both accounts have something
            filled in, only what this account has stays.
            {losing.length > 0
              ? " These are filled in there but empty on this account. Copy them to your profile first if you want to keep them:"
              : ""}
          </p>
          {losing.length > 0 && (
            <Lines
              lines={losing.map(
                (account) =>
                  `${account.email}: ${account.lostProfileFields.map((field) => LOST_FIELDS[field]).join(", ")}`,
              )}
            />
          )}
        </section>
        <p>
          The old{" "}
          {summary.oldAccounts.length === 1 ? "account is" : "accounts are"}{" "}
          deleted and signed out everywhere. Strava has to be connected again if
          only an old account had it.
        </p>
      </CardContent>
    </Card>
  );
}
