import { describe, expect, it } from "vitest";
import { inviteTokenFrom } from "@/invite-page";
import { FIELDS } from "@/lib/data-provider";
import { claimsOf } from "@/lib/token";

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

describe("sign-in pieces", () => {
  it("reads the invite token from the link", () => {
    expect(inviteTokenFrom("#/passkey-invite?token=abc_DEF-1")).toBe("abc_DEF-1");
    expect(inviteTokenFrom("#/users")).toBeNull();
  });
  it("reads who and where from a token", () => {
    const token = `${b64({ alg: "HS256" })}.${b64({ sub: "1b2c", workspace_id: 2, exp: 9 })}.sig`;
    expect(claimsOf(token)).toMatchObject({ sub: "1b2c", workspace_id: 2 });
    expect(claimsOf("not a token")).toBeNull();
  });
});

describe("what is written through each view", () => {
  it("never sends counted or computed columns", () => {
    expect(FIELDS.series({ id: 1, title: " Velvet ", aspect_ratio: "9:16", episodes: 3, spent: 2.4 }))
      .toEqual({ title: "Velvet", aspect_ratio: "9:16" });
    expect(FIELDS.clip({ id: 1, prompt: "x", element_ids: [1], takes: 2, kept_take_id: 4 })).toEqual({ prompt: "x" });
  });
  it("lets a take only be kept or rejected", () => {
    expect(FIELDS.take({ id: 1, kept: true, status: "completed", cost: 0 })).toEqual({ kept: true });
  });
  it("sends a role's name and permissions, never its count of people", () => {
    expect(FIELDS.role({ id: 1, name: " Cutter ", permissions: ["edit"], members: 2 })).toEqual({ name: "Cutter", permissions: ["edit"] });
  });
  it("lets a platform admin only turn an account off or make it an admin", () => {
    expect(FIELDS.account({ id: "u", email: "a@example.com", name: "A", active: false, platform_admin: true, passkeys: 1 }))
      .toEqual({ active: false, platform_admin: true });
  });
});
