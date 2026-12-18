import { describe, expect, it } from "vitest";
import { mayAccess } from "@/lib/permissions";

const editor = { role: "partyplot_editor" as const, workspace_id: 1 };
const superadmin = { role: "partyplot_superadmin" as const, workspace_id: 1 };

describe("mayAccess", () => {
  it("lets an editor list, add and change their workspace's series, library and takes", () => {
    for (const resource of ["series", "episode", "clip", "element", "take"]) {
      for (const action of ["list", "show", "create", "edit"]) expect(mayAccess(editor, resource, action)).toBe(true);
    }
  });
  it("never lets an editor delete", () => {
    expect(mayAccess(editor, "series", "delete")).toBe(false);
    expect(mayAccess(editor, "take", "delete")).toBe(false);
  });
  it("keeps users, workspaces and storage for the superadmin", () => {
    for (const resource of ["users", "workspace", "storage"]) {
      expect(mayAccess(editor, resource, "list")).toBe(false);
      expect(mayAccess(superadmin, resource, "list")).toBe(true);
    }
    expect(mayAccess(superadmin, "series", "delete")).toBe(true);
  });
  it("shows nothing to someone not signed in", () => {
    expect(mayAccess(null, "series", "list")).toBe(false);
    expect(mayAccess({}, "series", "list")).toBe(false);
  });
});
