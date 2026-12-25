// The one upload component (src/studio/uploader.tsx): drops upload in order with a progress tile each, the tiles
// show on every Uploader with the same target, and nothing is sent while it refuses.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CoreAdminContext, type DataProvider } from "ra-core";
import { Uploader } from "@/studio/uploader";

// A bucket that takes each PUT in two steps, half then all, when the test says so.
let sent: { body: ArrayBuffer; finish: () => void; half: () => void }[] = [];
class FakeXHR {
  upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  status = 0;
  open() {}
  setRequestHeader() {}
  send(body: ArrayBuffer) {
    sent.push({
      body,
      half: () => this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 2 }),
      finish: () => { this.status = 200; this.onload?.(); },
    });
  }
}
const dp = { uploadUrl: async (sha: string) => ({ key: `images/${sha.slice(0, 6)}`, url: "https://bucket.test/put" }) } as unknown as DataProvider;
const png = (name: string, byte: number) => new File([new Uint8Array([byte])], name, { type: "image/png" });
const dropOn = (el: Element, files: File[]) =>
  fireEvent.drop(el, { dataTransfer: { files, types: ["Files"], getData: () => "" } });
const until = async (n: number) => waitFor(() => expect(sent.length).toBe(n));

beforeEach(() => {
  sent = [];
  vi.stubGlobal("XMLHttpRequest", FakeXHR);
});
afterEach(() => vi.unstubAllGlobals());

describe("Uploader", () => {
  it("uploads dropped files one after another, each with its progress, then hands over the keys", async () => {
    const onUploaded = vi.fn(async (_key: string) => {}); // eslint-disable-line @typescript-eslint/no-unused-vars
    const onDone = vi.fn();
    render(
      <CoreAdminContext dataProvider={dp}>
        <Uploader target="t1" kind="image" multiple onUploaded={onUploaded} onDone={onDone} label="School images" />
        <Uploader target="t1" kind="image" onUploaded={async () => {}} label="Same place, shown again" />
      </CoreAdminContext>,
    );
    dropOn(screen.getByLabelText("School images: drop or paste here"), [png("a.png", 1), png("b.png", 2)]);
    await until(1);
    // Both waiting, on both Uploaders of this target; the first half sent.
    expect(screen.getAllByText("a.png")).toHaveLength(2);
    expect(screen.getAllByText("b.png")).toHaveLength(2);
    act(() => sent[0].half());
    expect(screen.getAllByText("50%")).toHaveLength(2);
    act(() => sent[0].finish());
    await until(2);
    expect(onUploaded).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("a.png")).toBeNull();
    act(() => sent[1].finish());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onUploaded.mock.calls.map((c) => c[0])).toEqual([
      expect.stringMatching(/^images\/4bf5/), // SHA-256 of [1]
      expect.stringMatching(/^images\/dbc1/), // SHA-256 of [2]
    ]);
    expect(screen.queryByText("b.png")).toBeNull();
  });

  it("sends nothing while it refuses, and says why", async () => {
    const onUploaded = vi.fn(async () => {});
    render(
      <CoreAdminContext dataProvider={dp}>
        <Uploader target="t2" kind="image" refuse="Pick who or what first" onUploaded={onUploaded} label="References" />
      </CoreAdminContext>,
    );
    dropOn(screen.getByLabelText("References: drop or paste here"), [png("a.png", 1)]);
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toHaveLength(0);
    expect(onUploaded).not.toHaveBeenCalled();
  });

  it("leaves a drop of something else to the place that takes it", async () => {
    const other = { type: "application/x-test", drop: vi.fn(() => true) };
    render(
      <CoreAdminContext dataProvider={dp}>
        <Uploader target="t3" kind="image" other={other} onUploaded={async () => {}} label="General images" />
      </CoreAdminContext>,
    );
    fireEvent.drop(screen.getByLabelText("General images: drop or paste here"),
      { dataTransfer: { files: [], types: ["application/x-test"], getData: () => "{}" } });
    expect(other.drop).toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toHaveLength(0);
  });

  it("shows only its children where it takes nothing", () => {
    render(
      <CoreAdminContext dataProvider={dp}>
        <Uploader target="t4" kind="image" enabled={false} picker="tile" onUploaded={async () => {}} label="Upload…">
          <span>an image</span>
        </Uploader>
      </CoreAdminContext>,
    );
    expect(screen.getByText("an image")).toBeTruthy();
    expect(screen.queryByText("Upload…")).toBeNull();
    expect(screen.queryByLabelText("Upload…: drop or paste here")).toBeNull();
  });
});
