"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { routes } from "@acme/shared/app/constants";
import { Button } from "@acme/ui/button";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  useForm,
} from "@acme/ui/form";
import { Input } from "@acme/ui/input";
import { toast } from "@acme/ui/toast";
import { CrupdateUserSchema } from "@acme/validators";

import type { RouterOutputs } from "~/orpc/types";
import { invalidateQueries, orpc, ORPCError, useMutation } from "~/orpc/react";
import { useAdminSession } from "~/lib/auth/client";
import { toRoleAssignments, toSessionRoles } from "~/lib/roles";
import { RoleAssignmentsField } from "~/app/_components/role-assignments-field";
import { useAuth } from "~/utils/hooks/use-auth";
import { useRoleGrantOrgs } from "~/utils/hooks/use-role-grant-orgs";
import { EmailChangeHint } from "~/app/_components/email-change-hint";
import { ProfileInput } from "~/app/_components/profile-input";
import { canEditUserProfile } from "~/app/_components/modal/user-editor-config";
import { useProfileEditorOrgs } from "~/utils/hooks/use-profile-editor-orgs";

export default function UserMutate({
  user,
  includePii,
}: {
  user: RouterOutputs["user"]["byId"]["user"];
  /** Whether `user` carries contact details this admin may read. */
  includePii: boolean;
}) {
  const router = useRouter();
  const { session, isNationAdmin } = useAuth();
  const { update } = useAdminSession();
  const {
    orgs: editableOrgs,
    isLoaded: areEditableOrgsLoaded,
    isError: editableOrgsFailed,
  } = useProfileEditorOrgs();
  const canEditUser = canEditUserProfile({
    user,
    sessionUserId: session?.id,
    editableOrgs,
  });
  // The API lets only nation admins change an existing user's email.
  const canChangeEmail = !user?.id || isNationAdmin;
  const {
    orgs: grantOrgs,
    isLoading: isLoadingOrgs,
    isError: orgsFailed,
  } = useRoleGrantOrgs();
  const [hasIncompleteRoles, setHasIncompleteRoles] = useState(false);
  // Names for the read-only rows of orgs this admin can't manage.
  const roleOrgNames = useMemo(
    () =>
      new Map(
        (user?.roles ?? []).flatMap((role) =>
          role.orgName ? [[role.orgId, role.orgName] as const] : [],
        ),
      ),
    [user],
  );

  const form = useForm({
    schema: CrupdateUserSchema,
    defaultValues: {
      id: user?.id,
      f3Name: user?.f3Name ?? "",
      firstName: user?.firstName ?? "",
      lastName: user?.lastName ?? "",
      email: user?.email ?? "",
      roles: toRoleAssignments(user?.roles),
    },
  });

  const crupdateUser = useMutation(
    orpc.user.crupdate.mutationOptions({
      onSuccess: async (data) => {
        await invalidateQueries("user");
        if (session?.id === data.id) {
          await update({ ...session, roles: toSessionRoles(data.roles) });
        }
        router.push(routes.admin.users.__path);
        toast.success("Successfully upserted user");
      },
      onError: (err) => {
        toast.error(
          err instanceof ORPCError
            ? err.code === "UNAUTHORIZED"
              ? "You are not authorized to upsert this user"
              : err.message || "Failed to upsert user"
            : "Failed to upsert user",
        );
      },
    }),
  );

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-gray-50">
      <div className="w-full max-w-md rounded-lg bg-white p-8 shadow-lg">
        <div className="flex flex-col space-y-6">
          <div className="flex flex-col items-center space-y-2 text-center">
            <h2 className="text-2xl font-semibold text-gray-900">
              {user ? "Edit User" : "Create User"}
            </h2>
            <p className="text-sm text-gray-500">
              {user
                ? "Edit user information below"
                : "Create user information below"}
            </p>
          </div>

          {editableOrgsFailed && !canEditUser && (
            <p role="alert" className="text-sm text-destructive">
              Unable to check what you can edit. Reload the page to try again.
            </p>
          )}

          {areEditableOrgsLoaded && !canEditUser && (
            <p className="rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground">
              {user?.homeRegionId == null
                ? "Only nation admins and editors can edit the profile of a user with no home region."
                : "Only admins and editors of this user's home region, or of an org above it, can edit their profile."}
              {!orgsFailed &&
                grantOrgs.length > 0 &&
                " You can still change their roles below."}
            </p>
          )}

          <Form {...form}>
            <form
              onSubmit={form.handleSubmit(
                (data) => {
                  if (hasIncompleteRoles) {
                    toast.error(
                      "Choose at least one role for each organization you added",
                    );
                    return;
                  }
                  if (data.roles.some((role) => role.orgId < 0)) {
                    toast.error(
                      "Please select an organization for all roles before saving",
                    );
                    return;
                  }
                  // Deliberately not logged: this payload is a full user record
                  // (email, phone, emergency contact). AGENTS.md: never log PII.
                  crupdateUser.mutate(data);
                },
                () => {
                  toast.error("Failed to upsert user");
                },
              )}
              className="space-y-4"
            >
              <FormField
                control={form.control}
                name="id"
                render={({ field }) =>
                  user ? (
                    <FormItem>
                      <FormLabel>ID</FormLabel>
                      <FormControl>
                        <Input placeholder="ID" disabled {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  ) : (
                    <></>
                  )
                }
              />
              <FormField
                control={form.control}
                name="f3Name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Name</FormLabel>
                    <FormControl>
                      <ProfileInput
                        placeholder="F3 Name"
                        locked={!canEditUser}
                        {...field}
                        value={field.value ?? ""}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="firstName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>First Name</FormLabel>
                    <FormControl>
                      <ProfileInput
                        placeholder="First Name"
                        locked={!canEditUser}
                        {...field}
                        value={field.value ?? ""}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="lastName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Last Name</FormLabel>
                    <FormControl>
                      <ProfileInput
                        placeholder="Last Name"
                        locked={!canEditUser}
                        {...field}
                        value={field.value ?? ""}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {(includePii || !user?.id) && (
                <FormField
                  control={form.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Email</FormLabel>
                      <FormControl>
                        <ProfileInput
                          placeholder="Email"
                          type="email"
                          locked={!canEditUser}
                          disabled={!canChangeEmail}
                          {...field}
                        />
                      </FormControl>
                      {canEditUser && !canChangeEmail && <EmailChangeHint />}
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}

              <FormField
                control={form.control}
                name="roles"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Roles</FormLabel>
                    <RoleAssignmentsField
                      value={field.value}
                      onChange={field.onChange}
                      orgOptions={grantOrgs}
                      orgNames={roleOrgNames}
                      isLoadingOrgs={isLoadingOrgs}
                      orgsFailed={orgsFailed}
                      onIncompleteChange={setHasIncompleteRoles}
                    />
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="flex space-x-4 pt-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => router.push(routes.admin.users.__path)}
                  className="w-full"
                >
                  Cancel
                </Button>
                <Button type="submit" className="w-full">
                  Save Changes
                </Button>
              </div>
            </form>
          </Form>
        </div>
      </div>
    </div>
  );
}
