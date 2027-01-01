import { notFound } from "next/navigation";

import { getUserById } from "~/lib/api/client";
import UserMutate from "./user-mutate";

const MAX_INT4 = 2_147_483_647;

export default async function UserEditPage(props: {
  params: Promise<{ id: string }>;
}) {
  const params = await props.params;
  // Reject ids the API would turn into a validation or Postgres range error.
  if (!/^\d+$/.test(params.id) || Number(params.id) > MAX_INT4) notFound();

  const { user, includePii } = await getUserById(Number(params.id));
  if (!user) notFound();

  return <UserMutate user={user} includePii={includePii} />;
}
