// What each person sees in the admin: the menu, the screens and the Delete buttons (ra-core's canAccess).
// The database decides what they may do (grants and row security, db/migrations/); this mirrors it so nobody is
// shown something they can't do.
//   superadmin: everything, in the workspace they're working in, plus users, workspaces and storage.
//   editor:     their own workspace's series, library and takes: read, add and change, never delete.
import type { Claims } from "./token";

const SUPERADMIN_ONLY = new Set(["users", "workspace", "storage"]);

export const isSuperadmin = (who: Claims | null | undefined) => who?.role === "partyplot_superadmin";

export const mayAccess = (who: Claims | null | undefined, resource: string, action: string): boolean => {
  if (!who?.role) return false;
  if (isSuperadmin(who)) return true;
  if (SUPERADMIN_ONLY.has(resource)) return false;
  return action !== "delete";
};
