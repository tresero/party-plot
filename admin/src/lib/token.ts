// base64url (RFC 4648 §5, no padding): used by JWTs and WebAuthn.

export const bytesToB64url = (bytes: Uint8Array): string => {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export const b64urlToBytes = (s: string): Uint8Array => {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
};

/** What the app's own token carries (auth_private.token_for in db/migrations/002-sign-in.sql). */
export type Claims = {
  sub?: string;
  email?: string;
  name?: string;
  role?: "partyplot_editor" | "partyplot_superadmin";
  workspace_id?: number;
  workspace?: string;
  exp?: number;
};

/** The payload of a JWT, or null if it can't be read. The server checks signatures; this doesn't. */
export const claimsOf = (token: string): Claims | null => {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    return JSON.parse(new TextDecoder().decode(b64urlToBytes(part)));
  } catch {
    return null;
  }
};
