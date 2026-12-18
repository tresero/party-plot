// Uploads go straight from the browser to the workspace's bucket: the file is named by its SHA-256, the database signs
// a 15-minute upload link for that name (api.upload_url), and the file is PUT there. The server never handles it.
import type { StudioDataProvider } from "./data-provider";

export const sha256Hex = async (data: ArrayBuffer): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), (b) => b.toString(16).padStart(2, "0")).join("");

/** Uploads a file and returns its key in the bucket. */
export const uploadFile = async (dp: StudioDataProvider, file: File): Promise<string> => {
  const bytes = await file.arrayBuffer();
  const type = file.type || "application/octet-stream";
  const { key, url } = await dp.uploadUrl(await sha256Hex(bytes), type);
  const res = await fetch(url, { method: "PUT", body: bytes, headers: { "Content-Type": type } });
  if (!res.ok) {
    throw new Error(
      `The bucket refused the upload (${res.status}). Check the storage settings, and that the bucket allows ` +
        `uploads from this site (CORS).`,
    );
  }
  return key;
};
