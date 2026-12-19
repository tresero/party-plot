// What each person sees in the admin: the menu, the screens and the buttons (ra-core's canAccess and useMe below).
// The database decides what they may do (the permissions of their role in the workspace, db/migrations/002 and 005);
// this mirrors it so nobody is shown something they can't do. The permissions themselves are listed in one place,
// plot.permission, and the screens read them from api.permission.
import { usePermissions } from "ra-core";

/** The signed-in person, from api.me (db/migrations/003-sign-in.sql). */
export type Me = {
  id: string;
  email: string;
  name: string;
  platform_admin: boolean;
  workspace_id: number | null;
  /** What their role allows in the workspace they're working in: edit, generate, delete, members, settings. */
  permissions: string[];
  workspaces: { id: number; name: string; role: string }[];
};

/** Run the server: every workspace and account, never what is inside a workspace. */
const PLATFORM = new Set(["all_workspaces", "account"]);

/** The permissions that allow an action; reading needs none, except Settings. */
const allowedBy = (resource: string, action: string): string[] => {
  if (resource === "settings" || resource === "workspace") return ["settings"];
  if (action === "list" || action === "show") return [];
  if (resource === "member" || resource === "role") return ["members"];
  if (action === "delete") return resource === "clip" ? ["delete", "edit"] : ["delete"]; // edit: only one with no takes
  if (action === "create" && (resource === "take" || resource === "image_job")) return ["generate"];
  return ["edit"];
};

export const mayAccess = (me: Me | null | undefined, resource: string, action: string): boolean => {
  if (!me) return false;
  if (PLATFORM.has(resource)) return me.platform_admin;
  const needs = allowedBy(resource, action);
  return !needs.length || needs.some((p) => me.permissions.includes(p));
};

/** The signed-in person (from the auth provider's getPermissions), and whether their role allows a permission. */
export const useMe = () => {
  const { permissions: me } = usePermissions<Me>();
  return { me: me as Me | undefined, can: (permission: string) => !!me?.permissions.includes(permission) };
};
