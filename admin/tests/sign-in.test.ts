import { describe, expect, it } from "vitest";
import { inviteTokenFrom } from "@/invite-page";
import { FIELDS, userFields } from "@/lib/data-provider";
import { claimsOf } from "@/lib/token";

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

describe("sign-in pieces", () => {
  it("reads the invite token from the link", () => {
    expect(inviteTokenFrom("#/passkey-invite?token=abc_DEF-1")).toBe("abc_DEF-1");
    expect(inviteTokenFrom("#/users")).toBeNull();
  });
  it("reads a token's workspace", () => {
    const token = `${b64({ alg: "HS256" })}.${b64({ workspace: "Studio", workspace_id: 2 })}.sig`;
    expect(claimsOf(token)).toMatchObject({ workspace: "Studio", workspace_id: 2 });
    expect(claimsOf("not a token")).toBeNull();
  });
  it("saves only an account's editable fields, email lower case", () => {
    expect(userFields({ id: "x", email: " Ann@Example.COM ", name: " Ann ", role: "editor", workspace_id: 2,
      passkeys: 3, last_login: "2026-12-11" }))
      .toEqual({ email: "ann@example.com", name: "Ann", role: "editor", workspace_id: 2 });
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
});
