// Browser side of passkey sign-in (the Go service passkeyd checks them; see services/).
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { PASSKEY_URL } from "@/config";
import { bearer, requestJSON } from "./http";

// passkeyd sends the browser options directly (pinned by TestBeginRepliesCarryBrowserOptionsDirectly).
type Begin = { session: string; options: unknown };

const post = <T,>(path: string, body: unknown, token?: string): Promise<T> =>
  requestJSON<T>(
    `${PASSKEY_URL}${path}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? bearer(token) : {}) },
      body: JSON.stringify(body ?? {}),
    },
    "Passkey request failed",
  );

/** Sign in with any passkey for this site; returns our session token. */
export const passkeySignIn = async (): Promise<string> => {
  const begin = await post<Begin>("/login/begin", {});
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const credential = await startAuthentication({ optionsJSON: begin.options as any });
  const done = await post<{ token: string }>(`/login/finish?session=${encodeURIComponent(begin.session)}`, credential);
  return done.token;
};

/** Create a passkey, with an invite link's token or for the signed-in user; returns a session token. */
export const passkeyRegister = async (who: { invite: string } | { bearer: string }): Promise<string> => {
  const begin =
    "invite" in who
      ? await post<Begin>("/register/begin", { invite: who.invite })
      : await post<Begin>("/register/begin", {}, who.bearer);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const credential = await startRegistration({ optionsJSON: begin.options as any });
  const done = await post<{ token: string }>(
    `/register/finish?session=${encodeURIComponent(begin.session)}`,
    credential,
  );
  return done.token;
};
