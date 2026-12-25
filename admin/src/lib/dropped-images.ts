// Images dropped or pasted onto a gallery: files from the computer or the clipboard, or an image dragged from another
// tab (made in Topview, say), which the browser fetches when that site allows it. The bucket takes PNG, JPEG and WebP.
const TYPES = ["image/png", "image/jpeg", "image/webp"];

export const NOT_FETCHABLE =
  "That site doesn't let its images be taken this way. Copy the image there and paste it here (click the gallery, ⌘V), " +
  "or save it and drop the file.";

const usable = (files: FileList | File[]) => [...files].filter((f) => TYPES.includes(f.type));

/** The image a dragged link points at, as a file; throws NOT_FETCHABLE when the site refuses. */
export async function fetchImage(url: string, get: typeof fetch = fetch): Promise<File> {
  let blob: Blob;
  try {
    const res = await get(url);
    if (!res.ok) throw new Error(String(res.status));
    blob = await res.blob();
  } catch {
    throw new Error(NOT_FETCHABLE);
  }
  const type = blob.type.split(";")[0].trim();
  if (!TYPES.includes(type)) throw new Error(`Only PNG, JPEG and WebP images can go in the library (that was ${type || "not an image"}).`);
  return new File([blob], url.split("/").pop()?.split("?")[0] || "image", { type });
}

/** The images in a drop or a paste: its files, or else the image it links to. */
export async function droppedImages(data: DataTransfer, get: typeof fetch = fetch): Promise<File[]> {
  const files = usable(data.files);
  if (files.length) return files;
  if (data.files.length) throw new Error("Only PNG, JPEG and WebP images can go in the library.");
  const url = data.getData("text/uri-list").split("\n").find((l) => l && !l.startsWith("#"))
    ?? data.getData("text/html").match(/<img[^>]+src="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&");
  return url ? [await fetchImage(url, get)] : [];
}

/** Whether a drag carries something a gallery can take. */
export const carriesImage = (data: DataTransfer) => data.types.includes("Files") || data.types.includes("text/uri-list");
