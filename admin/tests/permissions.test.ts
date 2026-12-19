import { describe, expect, it } from "vitest";
import { mayAccess, type Me } from "@/lib/permissions";

const person = (permissions: string[], platform_admin = false): Me => ({
  id: "u", email: "a@example.com", name: "A", platform_admin, workspace_id: 1, permissions,
  workspaces: [{ id: 1, name: "Studio", role: "Someone" }],
});
const viewer = person([]);
const editor = person(["edit", "generate"]);
const owner = person(["edit", "generate", "delete", "members", "settings"]);

describe("mayAccess", () => {
  it("lets everyone in the workspace see its work and its people", () => {
    for (const resource of ["series", "take", "element", "member", "role"]) expect(mayAccess(viewer, resource, "list")).toBe(true);
  });
  it("lets a viewer change nothing", () => {
    for (const [resource, action] of [["series", "create"], ["clip", "edit"], ["take", "create"], ["image_job", "create"]]) {
      expect(mayAccess(viewer, resource, action)).toBe(false);
    }
  });
  it("lets an editor change and generate, not delete", () => {
    expect(mayAccess(editor, "series", "create")).toBe(true);
    expect(mayAccess(editor, "take", "create")).toBe(true);
    expect(mayAccess(person(["edit"]), "take", "create")).toBe(false);
    expect(mayAccess(editor, "take", "delete")).toBe(false);
    expect(mayAccess(editor, "series", "delete")).toBe(false);
  });
  it("lets someone who edits remove a clip (the screen checks it has no takes)", () => {
    expect(mayAccess(editor, "clip", "delete")).toBe(true);
    expect(mayAccess(viewer, "clip", "delete")).toBe(false);
  });
  it("keeps people and settings for those whose role allows them", () => {
    expect(mayAccess(editor, "member", "create")).toBe(false);
    expect(mayAccess(editor, "role", "edit")).toBe(false);
    expect(mayAccess(editor, "settings", "list")).toBe(false);
    expect(mayAccess(owner, "member", "create")).toBe(true);
    expect(mayAccess(owner, "settings", "list")).toBe(true);
    expect(mayAccess(owner, "series", "delete")).toBe(true);
  });
  it("keeps every workspace and account for platform admins, whatever their role", () => {
    for (const resource of ["all_workspaces", "account"]) {
      expect(mayAccess(owner, resource, "list")).toBe(false);
      expect(mayAccess(person([], true), resource, "list")).toBe(true);
      expect(mayAccess(person([], true), resource, "delete")).toBe(true);
    }
  });
  it("shows nothing to someone not signed in", () => {
    expect(mayAccess(null, "series", "list")).toBe(false);
  });
});
