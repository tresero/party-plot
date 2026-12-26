// PostgREST data access: everything is in the api schema (views over plot, and RPC functions; db/migrations/).
import { combineDataProviders, fetchUtils, type DataProvider } from "ra-core";
import postgrestRestProvider, { defaultPrimaryKeys, defaultSchema } from "@raphiniert/ra-data-postgrest";
import { API_URL } from "@/config";
import { getToken } from "./auth-provider";

const httpClient = (url: string, options: fetchUtils.Options = {}) => {
  const token = getToken();
  return fetchUtils.fetchJson(url, {
    ...options,
    user: token ? { authenticated: true, token: `Bearer ${token}` } : undefined,
  });
};

const api = postgrestRestProvider({
  apiUrl: API_URL,
  httpClient,
  defaultListOp: "eq",
  primaryKeys: new Map([...defaultPrimaryKeys, ["clip_element", ["clip_id", "element_id"]]]),
  schema: defaultSchema,
});

/** Keeps only the given fields that are present: the rest are read-only or computed. */
export const only =
  (...fields: string[]) =>
  (d: Record<string, unknown>) =>
    Object.fromEntries(fields.filter((f) => d[f] !== undefined).map((f) => [f, d[f]]));

/** A provider that writes only the editable fields. */
const editable = (dp: DataProvider, fields: (d: Record<string, unknown>) => Record<string, unknown>): DataProvider => ({
  ...dp,
  create: (resource, params) => dp.create(resource, { ...params, data: fields(params.data) }),
  update: (resource, params) => dp.update(resource, { ...params, data: fields(params.data) }),
});

const trimmed = (v: unknown) => (typeof v === "string" ? v.trim() : v);
const trimAll = (fields: (d: Record<string, unknown>) => Record<string, unknown>) => (d: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(fields(d)).map(([k, v]) => [k, trimmed(v)]));

/** What can be written through each view; the rest is counted, computed or set by the worker. People are added,
 *  changed and removed through functions (api.invite_member and the rest), not views. */
export const FIELDS: Record<string, (d: Record<string, unknown>) => Record<string, unknown>> = {
  workspace: trimAll(only("name", "notes")),
  account: only("platform_admin", "active"),
  role: trimAll(only("name", "permissions")),
  series: trimAll(only("title", "aspect_ratio", "notes")),
  episode: trimAll(only("series_id", "number", "title")),
  clip: only("episode_id", "number", "title", "duration", "prompt"),
  element: trimAll(only("series_id", "kind", "name", "description", "part")),
  look: trimAll(only("element_id", "name", "description")),
  element_image: trimAll(only("name", "look_id")),
  take: only("kept"),
  image_job: only("element_id", "look_id", "model", "prompt", "aspect_ratio", "n", "reference_ids", "estimate"),
};

const byResource: Record<string, DataProvider> = Object.fromEntries(
  Object.entries(FIELDS).map(([r, f]) => [r, editable(api, f)]),
);

const rpc = async <T,>(name: string, body: unknown): Promise<T> => {
  const { json } = await httpClient(`${API_URL}/rpc/${name}`, { method: "POST", body: JSON.stringify(body) });
  return json as T;
};

export type PasskeyInvite = { url: string; expires_at: string };
/** Someone added to a workspace: a sign-in link when they have no passkey yet, none when they already sign in. */
export type Added = { id: string; invite: PasskeyInvite | null };
/** A model for a take, and what it was estimated to cost when queued (kept with the take). */
export type Pick = { model: string; resolution?: string; estimate?: number };
export type Storage = {
  endpoint: string; bucket: string; access_key_id: string; secret_access_key?: string; region: string; prefix: string;
  path_style: boolean;
};
/** A parsed script, as api.import_script takes it (studio/script.ts makes it). */
export type ParsedEpisode = {
  number: number; title: string; script: string;
  cast: { name: string; description: string }[];
  clips: {
    number: number; title: string; duration: number | null; prompt: string; characters: string[];
    location: { name: string; description: string } | null;
  }[];
};

export type StudioDataProvider = DataProvider & {
  inviteMember: (email: string, name: string, roleId: number, monthlyLimit: number | null) => Promise<Added>;
  setMember: (userId: string, roleId: number, monthlyLimit: number | null) => Promise<void>;
  removeMember: (userId: string) => Promise<void>;
  memberInviteLink: (userId: string) => Promise<PasskeyInvite>;
  createWorkspace: (name: string, ownerEmail: string, ownerName: string) => Promise<Added>;
  accountInviteLink: (userId: string) => Promise<PasskeyInvite>;
  removePasskeys: (userId: string) => Promise<{ removed: number }>;
  /** Queues one take per pick (api.create_takes). Each is paid for when the worker sends it. */
  createTakes: (clipId: number, picks: Pick[], continueFromPrevious: boolean) => Promise<unknown[]>;
  retryTake: (takeId: number) => Promise<unknown[]>;
  setClipElements: (clipId: number, elementIds: number[]) => Promise<void>;
  /** The look an element is in for a clip; null: all its images. */
  setClipLook: (clipId: number, elementId: number, lookId: number | null) => Promise<void>;
  setPrimaryImage: (imageId: number) => Promise<void>;
  setVoice: (elementId: number, voiceKey: string | null) => Promise<void>;
  /** Returns the image added (api.element_image), in a list of one. */
  addElementImage: (elementId: number, fileKey: string, lookId: number | null) => Promise<{ id: number }[]>;
  importScript: (seriesId: number, episode: ParsedEpisode) => Promise<number>;
  /** After the episode's last clip; returns its id. */
  addClip: (episodeId: number, clip: Omit<ParsedEpisode["clips"][number], "number"> & { cast: ParsedEpisode["cast"] }) =>
    Promise<number>;
  uploadUrl: (sha256: string, contentType: string) => Promise<{ key: string; url: string }>;
  setStorage: (s: Storage) => Promise<void>;
  /** An empty key removes it. */
  setOpenRouterKey: (key: string) => Promise<void>;
};

export const dataProvider: StudioDataProvider = {
  ...combineDataProviders((resource) => byResource[resource] ?? api),
  inviteMember: (email, name, roleId, monthlyLimit) =>
    rpc("invite_member", { email: email.trim(), name: name.trim(), role_id: roleId, monthly_limit: monthlyLimit }),
  setMember: (userId, roleId, monthlyLimit) =>
    rpc("set_member", { user_id: userId, role_id: roleId, monthly_limit: monthlyLimit }),
  removeMember: (userId) => rpc("remove_member", { user_id: userId }),
  memberInviteLink: (userId) => rpc("member_invite_link", { user_id: userId }),
  createWorkspace: (name, ownerEmail, ownerName) =>
    rpc("create_workspace", { name: name.trim(), owner_email: ownerEmail.trim(), owner_name: ownerName.trim() }),
  accountInviteLink: (userId) => rpc("account_invite_link", { user_id: userId }),
  removePasskeys: (userId) => rpc("remove_passkeys", { user_id: userId }),
  createTakes: (clipId, picks, continueFromPrevious) =>
    rpc("create_takes", { clip_id: clipId, picks, continue_from_previous: continueFromPrevious }),
  retryTake: (takeId) => rpc("retry_take", { take_id: takeId }),
  setClipElements: (clipId, elementIds) => rpc("set_clip_elements", { clip_id: clipId, element_ids: elementIds }),
  setClipLook: (clipId, elementId, lookId) => rpc("set_clip_look", { clip_id: clipId, element_id: elementId, look_id: lookId }),
  setPrimaryImage: (imageId) => rpc("set_primary_image", { image_id: imageId }),
  setVoice: (elementId, voiceKey) => rpc("set_voice", { element_id: elementId, voice_key: voiceKey }),
  addElementImage: (elementId, fileKey, lookId) =>
    rpc("add_element_image", { element_id: elementId, file_key: fileKey, look_id: lookId }),
  importScript: (seriesId, episode) => rpc("import_script", { series_id: seriesId, episode }),
  addClip: (episodeId, clip) => rpc("add_clip", { episode_id: episodeId, clip }),
  uploadUrl: (sha256, contentType) => rpc("upload_url", { sha256, content_type: contentType }),
  setStorage: (s) =>
    rpc("set_storage", {
      endpoint: s.endpoint.trim(), bucket: s.bucket.trim(), access_key_id: s.access_key_id.trim(),
      secret_access_key: s.secret_access_key?.trim() || null, region: s.region.trim() || "us-east-1",
      prefix: s.prefix.trim(), path_style: s.path_style,
    }),
  setOpenRouterKey: (key) => rpc("set_openrouter_key", { api_key: key.trim() }),
};
