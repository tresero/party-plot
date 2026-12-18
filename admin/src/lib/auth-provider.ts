// Sign-in against the partyplot database (db/migrations/002-sign-in.sql, 003-check-session.sql).
// A passkey (checked by passkeyd) gives the app's own 8-hour token, kept in localStorage and swapped for a fresh one
// with the current role, name and workspace each time the admin loads or its tab is shown again.
import type { AuthProvider } from "ra-core";
import { API_URL } from "@/config";
import { claimsOf } from "./token";
import { mayAccess } from "./permissions";

export const TOKEN_KEY = "partyplot_token";

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (token: string) => localStorage.setItem(TOKEN_KEY, token);
const forget = () => localStorage.removeItem(TOKEN_KEY);

export const currentClaims = () => {
  const token = getToken();
  const claims = token ? claimsOf(token) : null;
  if (!claims?.exp || claims.exp * 1000 <= Date.now()) return null;
  return claims;
};

/** Calls one of the sign-in functions in the api schema with the current token; returns the new token. */
export const tokenRpc = async (name: string, body: unknown = {}): Promise<string> => {
  const token = getToken();
  const res = await fetch(`${API_URL}/rpc/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || typeof json.token !== "string") {
    const err = new Error(json.message || `Request failed (${res.status})`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return json.token;
};

/** Swap the token for a fresh one (api.refresh), once per page load: calls made while it runs wait for the same
 *  answer; again asks once more (the tab coming back). A 401 means the account was turned off or removed, so the
 *  token is dropped; if the server can't be reached the current token stays. Resolves true when the role, name or
 *  workspace changed, so the screens must be redrawn. */
let refreshing: { tokens: string[]; done: Promise<boolean> } | null = null;

export const refreshSignIn = (again = false): Promise<boolean> => {
  const token = getToken();
  if (!again && token && refreshing?.tokens.includes(token)) return refreshing.done;
  if (!token || !currentClaims()) return Promise.resolve(false);
  const tokens = [token];
  refreshing = { tokens, done: askForFreshToken(token, tokens) };
  return refreshing.done;
};

const askForFreshToken = async (token: string, tokens: string[]): Promise<boolean> => {
  const before = claimsOf(token)!;
  try {
    const fresh = await tokenRpc("refresh");
    const after = claimsOf(fresh);
    if (!after) return false;
    setToken(fresh);
    tokens.push(fresh);
    return after.role !== before.role || after.name !== before.name || after.workspace_id !== before.workspace_id;
  } catch (e) {
    if ((e as { status?: number }).status === 401) {
      forget();
      return true;
    }
    return false;
  }
};

/** When an open tab is shown again, ask once more, and reload if the account changed meanwhile (for the superadmin:
 *  switched workspace in another tab), so the screen never shows one workspace under another's name. */
export const refreshWhenBack = (reload = () => window.location.reload()) => {
  const onShow = async () => {
    if (document.visibilityState === "visible" && (await refreshSignIn(true))) reload();
  };
  document.addEventListener("visibilitychange", onShow);
  return () => document.removeEventListener("visibilitychange", onShow);
};

/** The superadmin works in another workspace: a new token for it, then a fresh start of the whole admin. */
export const switchWorkspace = async (workspaceId: number) => {
  setToken(await tokenRpc("switch_workspace", { workspace_id: workspaceId }));
  window.location.assign("/");
};

export type LoginParams = { token: string }; // from passkeyd, which already checked the passkey

export const authProvider: AuthProvider = {
  login: async (params: LoginParams) => {
    if (!params?.token) throw new Error("Sign in with your passkey");
    setToken(params.token);
  },

  logout: async () => {
    forget();
  },

  checkAuth: async () => {
    await refreshSignIn();
    if (!currentClaims()) {
      forget();
      throw new Error("Please sign in");
    }
  },

  // 401: token missing, expired or no longer good for its account → sign in again. 403: signed in but not allowed.
  checkError: async (error) => {
    if (error?.status === 401) {
      forget();
      throw new Error("Session ended");
    }
  },

  getIdentity: async () => {
    await refreshSignIn();
    const c = currentClaims();
    if (!c?.email) throw new Error("Not signed in");
    return { id: c.email, fullName: c.name || c.email, workspace: c.workspace, workspaceId: c.workspace_id, role: c.role };
  },

  getPermissions: async () => {
    await refreshSignIn();
    return currentClaims()?.role ?? null;
  },

  canAccess: async ({ resource, action }) => {
    await refreshSignIn();
    return mayAccess(currentClaims(), resource, action);
  },
};
