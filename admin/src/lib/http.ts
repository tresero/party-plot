// One way to call the app's own JSON services (passkeyd): errors carry the service's
// plain-language "message", so screens can show it as is.
import { getToken } from "./auth-provider";

export const requestJSON = async <T,>(url: string, init: RequestInit, fallback: string): Promise<T> => {
  const res = await fetch(url, init);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.message || `${fallback} (${res.status})`);
  return json as T;
};

/** The Authorization header for the signed-in user, if any. */
export const bearer = (token = getToken()): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});
