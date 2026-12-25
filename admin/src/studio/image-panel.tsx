// Making library images: one panel beside the library. Drag images into its tray (or "Use as reference" on any image,
// this series' or another's, e.g. a spinoff's cast); a file, a pasted image or a picture from another tab is saved to
// the library first (where the results go), since references are library images, write the prompt, pick the model, shape and count, and the
// character (and look) the results are saved to. The worker sends the references in order and names them in the
// prompt ("References — image 1: Jo front"), so the prompt can say "the reference photo" or "image 2". "Reuse"
// on a generated image loads what it was made from.
import { createContext, useContext, useState } from "react";
import { useCreate, useDataProvider, useGetList, useNotify } from "ra-core";
import { ArrowLeft, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import type { StudioDataProvider } from "@/lib/data-provider";
import { carriesImage, droppedImages } from "@/lib/dropped-images";
import { uploadFile } from "@/lib/upload";
import { cn } from "@/lib/utils";
import { errorText, NativeSelect, usePaid } from "./common";
import { ModelPicker } from "./model-picker";
import { estimateImages, imagePriceLabel, isFreeImage, money, type ImageModel } from "./models";

type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

// Added to the description to make a usable reference: plain, consistent, no lettering for the video model to copy.
const SUFFIX: Record<string, string> = {
  character: "Character reference: full-body and close-up of the same person, plain neutral background, photorealistic, soft cinematic light. No text, captions or labels.",
  location: "Establishing shot of the location, no people, photorealistic, cinematic light. No text or signage.",
  prop: "Product-style reference of the object, plain background, photorealistic. No text or labels.",
};
const MODEL_KEY = "partyplot.imageModel";
const DEFAULT_MODEL = "google/gemini-nano-banana-3";
/** What a dragged library image carries. */
export const DRAG_TYPE = "application/x-partyplot-image";

// The prompt an element (and look) starts from: its description, the look, and what makes a usable reference.
const startingPrompt = (element: Rec, look: Rec | undefined) =>
  [element.description, look && `${look.name}${look.description ? `: ${look.description}` : ""}`, SUFFIX[element.kind]]
    .filter(Boolean).join("\n\n");

type Draft = { elementId: number | null; lookId: number | null; refs: Rec[]; prompt: string; model: string; ratio: string; n: number };

const useDraft = (aspect: string) => {
  const notify = useNotify();
  const dp = useDataProvider();
  const [d, setD] = useState<Draft>({
    elementId: null, lookId: null, refs: [], prompt: "", model: localStorage.getItem(MODEL_KEY) ?? DEFAULT_MODEL, ratio: "3:4", n: 1,
  });
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  const attach = (image: Rec) =>
    setD((x) => (x.refs.some((r) => r.id === image.id) ? x : { ...x, refs: [...x.refs, image] }));
  /** Start from an element (and look): its primary image attached, its starting prompt. */
  const start = (element: Rec, look: Rec | undefined, primary: Rec | undefined) =>
    set({ elementId: element.id, lookId: look?.id ?? null, refs: primary ? [primary] : [], prompt: startingPrompt(element, look),
      ratio: element.kind === "location" ? aspect : "3:4" });
  /** What a generated image was made from, to make it again or change it. */
  const reuse = async (jobId: number) => {
    try {
      const { data: job } = await dp.getOne("image_job", { id: jobId });
      const { data: refs } = job.reference_ids.length ? await dp.getMany("element_image", { ids: job.reference_ids }) : { data: [] };
      const ordered = job.reference_ids.map((id: number) => refs.find((r) => r.id === id)).filter(Boolean);
      if (ordered.length < job.reference_ids.length) notify("Some of its references have been deleted since", { type: "warning" });
      set({ elementId: job.element_id, lookId: job.look_id, refs: ordered, prompt: job.prompt, model: job.model,
        ratio: job.aspect_ratio ?? "3:4", n: job.n });
    } catch (e) {
      notify(errorText(e, "Could not load it"), { type: "error" });
    }
  };
  return { d, set, attach, start, reuse };
};

const Panel = createContext<ReturnType<typeof useDraft> | null>(null);
/** The panel's draft, for the library's cards and images: start from an element, attach an image, reuse a job. */
export const useImagePanel = () => useContext(Panel);
export const ImagePanelProvider = ({ aspect, children }: { aspect: string; children: React.ReactNode }) => (
  <Panel.Provider value={useDraft(aspect)}>{children}</Panel.Provider>
);

/** Images of another series of the workspace, to use as references (a spinoff's cast, a shared location). */
const OtherSeries = ({ seriesId, onPick }: { seriesId: number; onPick: (image: Rec) => void }) => {
  const [other, setOther] = useState<number | null>(null);
  const { data: series } = useGetList("series", { pagination: { page: 1, perPage: 200 }, sort: { field: "title", order: "ASC" } });
  const { data: images } = useGetList("element_image", { filter: { series_id: other }, pagination: { page: 1, perPage: 500 },
    sort: { field: "name", order: "ASC" } }, { enabled: !!other });
  const others = (series ?? []).filter((s) => s.id !== seriesId);
  if (!others.length) return null;
  return (
    <details>
      <summary className="cursor-pointer text-xs text-muted-foreground">From another series</summary>
      <div className="mt-1 flex flex-col gap-1">
        <NativeSelect value={other ?? ""} onChange={(e) => setOther(e.target.value ? Number(e.target.value) : null)} aria-label="Series">
          <option value="">Pick a series</option>
          {others.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
        </NativeSelect>
        <div className="flex max-h-48 flex-wrap gap-1 overflow-y-auto">
          {(images ?? []).map((i) => (
            <button key={i.id} type="button" onClick={() => onPick(i)} title={`Use ${i.name} as a reference`}
              className="size-12 overflow-hidden rounded border hover:ring-2 hover:ring-primary">
              <img src={i.url} alt={i.name} className="size-full object-cover" />
            </button>
          ))}
        </div>
      </div>
    </details>
  );
};

/** onChanged: a job was queued, or images were saved to the library. */
export const ImagePanel = ({ seriesId, elements, looks, models, onChanged }: {
  seriesId: number; elements: Rec[]; looks: Rec[]; models: ImageModel[]; onChanged: () => void;
}) => {
  const { d, set, attach } = useImagePanel()!;
  const dp = useDataProvider<StudioDataProvider>();
  const [saving, setSaving] = useState(false);
  const [create, { isPending }] = useCreate();
  const notify = useNotify();
  const paid = usePaid();
  const [over, setOver] = useState(false);
  const element = elements.find((e) => e.id === d.elementId);
  const itsLooks = looks.filter((l) => l.element_id === d.elementId);
  const chosen = models.find((m) => m.id === d.model);
  const max = chosen?.data.supported_parameters?.input_references?.max ?? 0;
  const tooMany = d.refs.length > max;
  const cost = estimateImages(chosen, d.n, paid);
  const choices = models.map((m) => ({ id: m.id, name: m.name, free: isFreeImage(m.data), trains: m.trains, price: imagePriceLabel(m, paid) }));
  const move = (i: number) => set({ refs: d.refs.map((r, j) => (j === i - 1 ? d.refs[i] : j === i ? d.refs[i - 1] : r)) });
  // Images from outside the library are saved to it (to "Save to"), then attached.
  const save = async (files: () => Promise<File[]>) => {
    if (!element) {
      notify("Pick who or what in “Save to” first: the images are kept in their library, then used here", { type: "warning" });
      return;
    }
    setSaving(true);
    try {
      for (const f of await files()) {
        const [image] = await dp.addElementImage(element.id, await uploadFile(dp, f), d.lookId);
        if (image) attach(image);
      }
      onChanged();
    } catch (err) {
      notify(errorText(err, "The upload failed"), { type: "error" });
    } finally {
      setSaving(false);
    }
  };
  const drop = (e: React.DragEvent) => {
    e.preventDefault();
    setOver(false);
    const data = e.dataTransfer.getData(DRAG_TYPE);
    if (data) attach(JSON.parse(data));
    else save(() => droppedImages(e.dataTransfer));
  };
  const go = () => {
    if (!element) return;
    localStorage.setItem(MODEL_KEY, d.model);
    create("image_job", { data: { element_id: element.id, look_id: d.lookId, model: d.model, prompt: d.prompt, aspect_ratio: d.ratio,
      n: d.n, reference_ids: d.refs.map((r) => r.id), estimate: cost?.amount ?? null } }, {
      onSuccess: onChanged,
      onError: (e) => notify(errorText(e, "Could not queue it"), { type: "error" }),
    });
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Make an image</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Save to</span>
          <NativeSelect value={d.elementId ?? ""} aria-label="Save to"
            onChange={(e) => set({ elementId: e.target.value ? Number(e.target.value) : null, lookId: null })}>
            <option value="">Pick who or what</option>
            {elements.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.kind})</option>)}
          </NativeSelect>
          {itsLooks.length > 0 && (
            <NativeSelect value={d.lookId ?? ""} aria-label="Look" onChange={(e) => set({ lookId: e.target.value ? Number(e.target.value) : null })}>
              <option value="">General</option>
              {itsLooks.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </NativeSelect>
          )}
        </div>
        <div tabIndex={0} aria-label="References: drop or paste images here"
          onDragOver={(e) => { if (carriesImage(e.dataTransfer) || e.dataTransfer.types.includes(DRAG_TYPE)) { e.preventDefault(); setOver(true); } }}
          onDragLeave={() => setOver(false)} onDrop={drop}
          onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); save(() => droppedImages(e.clipboardData)); } }}
          className={cn("flex min-h-24 flex-wrap gap-2 rounded-lg border border-dashed p-2 outline-none focus-visible:ring-2 focus-visible:ring-ring",
            over && "border-primary bg-primary/5")}>
          {d.refs.map((r, i) => (
            <div key={r.id} className={cn("flex w-20 flex-col items-center", i >= max && "opacity-40")}>
              <div className="relative size-20 overflow-hidden rounded border">
                <img src={r.url} alt="" className="size-full object-cover" />
                <span className="absolute top-0.5 left-0.5 rounded bg-background/80 px-1 text-[10px] font-medium">{i + 1}</span>
                <button type="button" onClick={() => set({ refs: d.refs.filter((x) => x.id !== r.id) })} aria-label={`Remove ${r.name}`}
                  className="absolute top-0.5 right-0.5 rounded bg-background/80"><X className="size-3" /></button>
                {i > 0 && (
                  <button type="button" onClick={() => move(i)} aria-label={`Move ${r.name} earlier`}
                    className="absolute bottom-0.5 left-0.5 rounded bg-background/80"><ArrowLeft className="size-3" /></button>
                )}
              </div>
              <span className="w-full truncate text-center text-xs" title={r.name}>{r.name}</span>
            </div>
          ))}
          {saving && <span className="m-auto text-xs text-muted-foreground">Saving…</span>}
          {!d.refs.length && !saving && (
            <p className="m-auto text-center text-xs text-muted-foreground">
              Drag or paste images here: from the library, your computer or another tab (new ones are saved to
              {element ? ` ${element.name}` : " “Save to”"}). None: from the prompt alone.
            </p>
          )}
        </div>
        {tooMany && (
          <p className="text-xs text-destructive">
            {chosen?.name ?? d.model} takes {max ? `at most ${max} reference images` : "no reference images"}: remove some or pick another model.
          </p>
        )}
        <OtherSeries seriesId={seriesId} onPick={attach} />
        <Textarea value={d.prompt} onChange={(e) => set({ prompt: e.target.value })} rows={9} className="text-xs"
          placeholder="What to make. The references are named in order (image 1, image 2), so the prompt can point at them." />
        <div className="flex flex-wrap items-center gap-2">
          <ModelPicker choices={choices} value={d.model} onPick={(model) => set({ model })} placeholder="Pick a model" label="Image model" />
          <NativeSelect value={d.ratio} onChange={(e) => set({ ratio: e.target.value })} aria-label="Shape">
            {["1:1", "3:4", "9:16", "16:9"].map((a) => <option key={a}>{a}</option>)}
          </NativeSelect>
          <NativeSelect value={d.n} onChange={(e) => set({ n: Number(e.target.value) })} aria-label="How many">
            {[1, 2, 4].map((x) => <option key={x} value={x}>×{x}</option>)}
          </NativeSelect>
        </div>
        <Button onClick={go} disabled={!element || !d.prompt.trim() || tooMany || isPending} className="self-start">
          Generate{cost ? ` · ≈ ${money(cost.amount)}` : ""}
        </Button>
        {!element && <p className="text-xs text-muted-foreground">Pick who or what the images are of, to save them there.</p>}
      </CardContent>
    </Card>
  );
};
