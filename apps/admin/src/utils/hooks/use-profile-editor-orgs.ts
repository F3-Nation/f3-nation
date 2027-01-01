import { useMemo } from "react";

import { AdminScopeOrgTypes } from "~/app/_components/org/org-ancestry";
import { client } from "~/orpc/client";
import { useFetchAllPages } from "~/utils/hooks/use-fetch-all-pages";

/**
 * The orgs whose members' profiles the signed-in user may edit, for
 * `canEditUserProfile`: those they administer or edit, and every org listed
 * without a direct role, as for someone with an F3 Nation role. `isLoaded` is
 * false until the list arrives, so a form can wait before saying why it's locked.
 * `isError` is true when the list couldn't be loaded at all.
 */
export function useProfileEditorOrgs() {
  const { data, isError } = useFetchAllPages({
    // Callers say when this fails, so it must not replace the page.
    throwOnError: false,
    path: ["org", "accessible"],
    queryKey: ["org.accessible.profileEditorOrgs"],
    fetchPage: async ({ pageIndex, pageSize }) => {
      const { orgs, total } = await client.org.accessible({
        orgTypes: AdminScopeOrgTypes,
        pageIndex,
        pageSize,
      });
      return { items: orgs, total };
    },
  });
  const orgs = useMemo(
    () =>
      (data ?? []).filter(
        (org) =>
          // `roles` lists direct roles only: a role on an org above, or on F3 Nation, leaves it empty
          org.roles.length === 0 ||
          org.roles.includes("admin") ||
          org.roles.includes("editor"),
      ),
    [data],
  );
  return { orgs, isLoaded: !!data, isError: isError && !data };
}
