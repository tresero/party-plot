// Files dropped or pasted onto an upload target (components: studio/uploader.tsx): files from the computer or the
// clipboard, or a file dragged from another tab (an image made in Topview, say), which the browser fetches when that
// site allows it. The bucket takes these kinds only.
export const FILE_KINDS = {
  image: { types: ["image/png", "image/jpeg", "image/webp"], what: "PNG, JPEG and WebP images" },
  audio: { types: ["audio/mpeg", "audio/wav", "audio/mp4", "audio/x-m4a", "audio/aac"], what: "MP3, WAV, M4A and AAC audio" },
} as const;
export type FileKind = keyof typeof FILE_KINDS;

export const NOT_FETCHABLE =
  "That site doesn't let its files be taken this way. Copy the image there and paste it here (click where it goes, ⌘V), " +
  "or save it and drop the file.";

const takes = (kind: FileKind, type: string) => (FILE_KINDS[kind].types as readonly string[]).includes(type);
const only = (kind: FileKind, was?: string) => `Only ${FILE_KINDS[kind].what} can go here${was === undefined ? "" : ` (that was ${was || "neither"})`}.`;

/** The file a dragged link points at; throws NOT_FETCHABLE when the site refuses. */
export async function fetchFile(url: string, kind: FileKind, get: typeof fetch = fetch): Promise<File> {
  let blob: Blob;
  try {
    const res = await get(url);
    if (!res.ok) throw new Error(String(res.status));
    blob = await res.blob();
  } catch {
    throw new Error(NOT_FETCHABLE);
  }
  const type = blob.type.split(";")[0].trim();
  if (!takes(kind, type)) throw new Error(only(kind, type));
  return new File([blob], url.split("/").pop()?.split("?")[0] || kind, { type });
}

/** The files of this kind in a drop or a paste: its files, or else the one it links to. */
export async function droppedFiles(data: DataTransfer, kind: FileKind, get: typeof fetch = fetch): Promise<File[]> {
  const files = [...data.files].filter((f) => takes(kind, f.type));
  if (files.length) return files;
  if (data.files.length) throw new Error(only(kind));
  const url = data.getData("text/uri-list").split("\n").find((l) => l && !l.startsWith("#"))
    ?? data.getData("text/html").match(/<img[^>]+src="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&");
  return url ? [await fetchFile(url, kind, get)] : [];
}

/** Whether a drag carries files or a link. */
export const carriesFiles = (data: DataTransfer) => data.types.includes("Files") || data.types.includes("text/uri-list");
