// Sign-in against the partyplot database (db/migrations/003-sign-in.sql). A passkey (checked by passkeyd) gives the
// app's own 8-hour token, kept in localStorage and swapped for a fresh one each time the admin loads or its tab is
// shown again; who the person is and what their role allows come from api.me at the same time.
import type { AuthProvider } from "ra-core";
import { API_URL } from "@/config";
import { claimsOf } from "./token";
import { mayAccess, type Me } from "./permissions";

export const TOKEN_KEY = "partyplot_token";

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (token: string) => localStorage.setItem(TOKEN_KEY, token);
let me: Me | null = null;
let refreshing: { tokens: string[]; done: Promise<boolean> } | null = null;
const forget = () => {
  localStorage.removeItem(TOKEN_KEY);
  me = null;
  refreshing = null;
};

export const currentClaims = () => {
  const token = getToken();
  const claims = token ? claimsOf(token) : null;
  if (!claims?.exp || claims.exp * 1000 <= Date.now()) return null;
  return claims;
};

/** Calls a function in the api schema with the current token. */
const rpc = async <T>(name: string, body: unknown = {}): Promise<T> => {
  const token = getToken();
  const res = await fetch(`${API_URL}/rpc/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.message || `Request failed (${res.status})`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return json as T;
};

/** Calls one of the sign-in functions; returns the new token. */
export const tokenRpc = async (name: string, body: unknown = {}): Promise<string> => {
  const { token } = await rpc<{ token?: unknown }>(name, body);
  if (typeof token !== "string") throw new Error("No token came back");
  return token;
};

/** Swap the token for a fresh one (api.refresh) and read api.me, once per page load: calls made while it runs wait
 *  for the same answer; again asks once more (the tab coming back). A 401 means the account was turned off, removed
 *  or taken out of the workspace, so the token is dropped; if the server can't be reached the current token stays.
 *  Resolves true when anything about the person changed (their role, name, workspaces), so the screens must be
 *  redrawn. */
export const refreshSignIn = (again = false): Promise<boolean> => {
  const token = getToken();
  if (!again && token && refreshing?.tokens.includes(token)) return refreshing.done;
  if (!token || !currentClaims()) return Promise.resolve(false);
  const tokens = [token];
  refreshing = { tokens, done: askForFreshToken(tokens) };
  return refreshing.done;
};

const askForFreshToken = async (tokens: string[]): Promise<boolean> => {
  try {
    const fresh = await tokenRpc("refresh");
    setToken(fresh);
    tokens.push(fresh);
    const before = me;
    me = await rpc<Me>("me");
    return before !== null && JSON.stringify(before) !== JSON.stringify(me);
  } catch (e) {
    if ((e as { status?: number }).status === 401) {
      forget();
      return true;
    }
    return false;
  }
};

/** When an open tab is shown again, ask once more, and reload if the account changed meanwhile (say, switched
 *  workspace in another tab), so the screen never shows one workspace under another's name. */
export const refreshWhenBack = (reload = () => window.location.reload()) => {
  const onShow = async () => {
    if (document.visibilityState === "visible" && (await refreshSignIn(true))) reload();
  };
  document.addEventListener("visibilitychange", onShow);
  return () => document.removeEventListener("visibilitychange", onShow);
};

/** Work in another of the person's workspaces: a new token for it, then a fresh start of the whole admin. */
export const switchWorkspace = async (workspaceId: number) => {
  setToken(await tokenRpc("switch_workspace", { workspace_id: workspaceId }));
  window.location.assign("/");
};

export type LoginParams = { token: string }; // from passkeyd, which already checked the passkey

export const authProvider: AuthProvider = {
  login: async (params: LoginParams) => {
    if (!params?.token) throw new Error("Sign in with your passkey");
    forget();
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
    if (!me) throw new Error("Not signed in");
    return { id: me.id, fullName: me.name || me.email };
  },

  /** The whole of api.me: what the role allows, the workspaces, whether they run the server (useMe). */
  getPermissions: async () => {
    await refreshSignIn();
    return me;
  },

  canAccess: async ({ resource, action }) => {
    await refreshSignIn();
    return mayAccess(me, resource, action);
  },
};
