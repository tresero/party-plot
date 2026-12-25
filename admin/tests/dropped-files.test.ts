// Files dropped or pasted onto an upload target: files, or one dragged from another tab (src/lib/dropped-files.ts).
import { describe, expect, it } from "vitest";
import { droppedFiles, NOT_FETCHABLE } from "@/lib/dropped-files";

const droppedImages = (data: DataTransfer, get?: typeof fetch) => droppedFiles(data, "image", get);

const drop = (files: File[], data: Record<string, string> = {}) =>
  ({ files, types: [...(files.length ? ["Files"] : []), ...Object.keys(data)], getData: (t: string) => data[t] ?? "" }) as unknown as DataTransfer;
const png = (name = "a.png") => new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" });
const site = (type: string, ok = true) =>
  (async () => (ok ? new Response("x", { headers: { "Content-Type": type } }) : new Response("no", { status: 403 }))) as typeof fetch;
const refusing = (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch;

describe("dropped files", () => {
  it("takes the image files, leaving others out", async () => {
    const files = await droppedImages(drop([png(), new File(["x"], "notes.txt", { type: "text/plain" })]));
    expect(files.map((f) => f.name)).toEqual(["a.png"]);
  });
  it("says so when no file is an image it can keep", async () => {
    await expect(droppedImages(drop([new File(["x"], "a.gif", { type: "image/gif" })]))).rejects.toThrow(/PNG, JPEG and WebP/);
  });
  it("fetches a picture dragged from another tab", async () => {
    const [f] = await droppedImages(drop([], { "text/uri-list": "https://cdn.example.com/out/jo.webp?sig=1" }), site("image/webp"));
    expect([f.name, f.type]).toEqual(["jo.webp", "image/webp"]);
  });
  it("finds the picture in dragged HTML when there's no link", async () => {
    const [f] = await droppedImages(drop([], { "text/html": '<img alt="" src="https://x.test/a.png?a=1&amp;b=2">' }), site("image/png"));
    expect(f.name).toBe("a.png");
  });
  it("explains what to do when the site won't let it", async () => {
    await expect(droppedImages(drop([], { "text/uri-list": "https://x.test/a.png" }), refusing)).rejects.toThrow(NOT_FETCHABLE);
    await expect(droppedImages(drop([], { "text/uri-list": "https://x.test/a.png" }), site("image/png", false))).rejects.toThrow(NOT_FETCHABLE);
  });
  it("refuses a link that isn't a picture", async () => {
    await expect(droppedImages(drop([], { "text/uri-list": "https://x.test/page" }), site("text/html"))).rejects.toThrow(/that was text\/html/);
  });
  it("takes audio where audio goes, and refuses an image there", async () => {
    const mp3 = new File(["x"], "voice.mp3", { type: "audio/mpeg" });
    expect((await droppedFiles(drop([mp3]), "audio")).map((f) => f.name)).toEqual(["voice.mp3"]);
    await expect(droppedFiles(drop([png()]), "audio")).rejects.toThrow(/MP3, WAV, M4A and AAC/);
  });
  it("finds nothing in a drag with neither", async () => {
    expect(await droppedImages(drop([], { "text/plain": "hello" }))).toEqual([]);
  });
});
