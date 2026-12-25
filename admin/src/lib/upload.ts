// Uploads go straight from the browser to the workspace's bucket: the file is named by its SHA-256, the database signs
// a 15-minute upload link for that name (api.upload_url), and the file is PUT there. The server never handles it.
// XMLHttpRequest rather than fetch, because only it reports how much has been sent.
import type { StudioDataProvider } from "./data-provider";

export const sha256Hex = async (data: ArrayBuffer): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), (b) => b.toString(16).padStart(2, "0")).join("");

const refused = (status: number) => new Error(
  `The bucket refused the upload${status ? ` (${status})` : ""}. Check the storage settings, and that the bucket allows ` +
    `uploads from this site (CORS).`,
);

/** Uploads a file and returns its key in the bucket; sent gets the share sent so far (0 to 1). */
export const uploadFile = async (dp: StudioDataProvider, file: File, sent?: (share: number) => void): Promise<string> => {
  const bytes = await file.arrayBuffer();
  const type = file.type || "application/octet-stream";
  const { key, url } = await dp.uploadUrl(await sha256Hex(bytes), type);
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", type);
    xhr.upload.onprogress = (e) => e.lengthComputable && sent?.(e.loaded / e.total);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(refused(xhr.status)));
    xhr.onerror = () => reject(refused(0));
    xhr.send(bytes);
  });
  return key;
};
