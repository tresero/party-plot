// A series' library: its characters, locations and props, each with reference images (uploaded, or generated from
// text) and, for characters, an optional voice sample. The primary image goes first to every model. What each person
// can change, generate or delete follows their role (useMe).
import { useState } from "react";
import { useParams } from "react-router-dom";
import { useCreate, useDataProvider, useGetList, useGetOne, useNotify, useUpdate } from "ra-core";
import { Download, Star } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { StudioDataProvider } from "@/lib/data-provider";
import { useMe } from "@/lib/permissions";
import { uploadFile } from "@/lib/upload";
import { cn } from "@/lib/utils";
import { DeleteButton, errorText, NativeSelect, SeriesTabs, useConfirmSpend } from "./common";
import { money } from "./models";

type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const KINDS = [["character", "Characters"], ["location", "Locations"], ["prop", "Props"]] as const;
// Added to the description to make a usable reference: plain, consistent, no lettering for the video model to copy.
export const SUFFIX: Record<string, string> = {
  character: "Character reference: full-body and close-up of the same person, plain neutral background, photorealistic, soft cinematic light. No text, captions or labels.",
  location: "Establishing shot of the location, no people, photorealistic, cinematic light. No text or signage.",
  prop: "Product-style reference of the object, plain background, photorealistic. No text or labels.",
};
const IMAGE_MODEL_KEY = "partyplot.imageModel";
const DEFAULT_IMAGE_MODEL = "google/gemini-nano-banana-3";
const all = { page: 1, perPage: 1000 };

const GenerateImages = ({ element, aspect, models, hasImages, onQueued }: {
  element: Rec; aspect: string; models: Rec[]; hasImages: boolean; onQueued: () => void;
}) => {
  const notify = useNotify();
  const [create] = useCreate();
  const confirmSpend = useConfirmSpend();
  const [prompt, setPrompt] = useState(`${element.description}\n\n${SUFFIX[element.kind]}`.trim());
  const [model, setModel] = useState(localStorage.getItem(IMAGE_MODEL_KEY) ?? DEFAULT_IMAGE_MODEL);
  const [ratio, setRatio] = useState(element.kind === "location" ? aspect : "3:4");
  const [n, setN] = useState(1);
  const [useExisting, setUseExisting] = useState(false);
  const go = () => {
    if (!confirmSpend(`Generate ${n} image${n > 1 ? "s" : ""} of ${element.name} on ${model}?`)) return;
    localStorage.setItem(IMAGE_MODEL_KEY, model);
    create("image_job", { data: { element_id: element.id, model, prompt, aspect_ratio: ratio, n, use_existing: useExisting } },
      { onSuccess: onQueued, onError: (e) => notify(errorText(e, "Could not queue it"), { type: "error" }) });
  };
  return (
    <details>
      <summary className="cursor-pointer text-sm text-muted-foreground">Generate images</summary>
      <div className="mt-2 flex flex-col gap-2">
        <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={4} className="text-xs" />
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect value={model} onChange={(e) => setModel(e.target.value)} aria-label="Image model" className="max-w-52">
            {!models.some((m) => m.id === model) && <option value={model}>{model}</option>}
            {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </NativeSelect>
          <NativeSelect value={ratio} onChange={(e) => setRatio(e.target.value)} aria-label="Shape">
            {["3:4", "9:16", "1:1", "16:9"].map((a) => <option key={a}>{a}</option>)}
          </NativeSelect>
          <NativeSelect value={n} onChange={(e) => setN(Number(e.target.value))} aria-label="How many">
            {[1, 2, 4].map((x) => <option key={x} value={x}>×{x}</option>)}
          </NativeSelect>
          <label className="flex items-center gap-1 text-xs text-muted-foreground" title="Send the current images too, for new angles of the same face">
            <input type="checkbox" checked={useExisting} disabled={!hasImages} onChange={(e) => setUseExisting(e.target.checked)} />
            match existing
          </label>
          <Button size="sm" onClick={go} disabled={!prompt.trim()}>Generate</Button>
        </div>
      </div>
    </details>
  );
};

const ElementCard = ({ element, images, jobs, aspect, imageModels, onChanged }: {
  element: Rec; images: Rec[]; jobs: Rec[]; aspect: string; imageModels: Rec[]; onChanged: () => void;
}) => {
  const dp = useDataProvider<StudioDataProvider>();
  const notify = useNotify();
  const [update] = useUpdate();
  const [busy, setBusy] = useState(false);
  const { can } = useMe();
  const edit = can("edit");
  const saveTo = (resource: string, record: Rec, field: string, value: string) => {
    if (edit && value !== record[field]) {
      update(resource, { id: record.id, data: { [field]: value }, previousData: record },
        { onSuccess: onChanged, onError: (e) => notify(errorText(e, "Could not save"), { type: "error" }) });
    }
  };
  const save = (field: string, value: string) => saveTo("element", element, field, value);
  const run = async (what: string, f: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await f();
      onChanged();
    } catch (e) {
      notify(errorText(e, what), { type: "error" });
    } finally {
      setBusy(false);
    }
  };
  const upload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    run("The upload failed", async () => {
      for (const f of files) await dp.addElementImage(element.id, await uploadFile(dp, f));
    });
  };
  const uploadVoice = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) run("The upload failed", async () => dp.setVoice(element.id, await uploadFile(dp, f)));
  };
  const spent = images.reduce((s, i) => s + (i.cost ?? 0), 0);
  const open = jobs.filter((j) => j.status === "pending" || j.status === "running");
  const failed = jobs.filter((j) => j.status === "failed").slice(0, 1);
  return (
    <Card>
      <CardContent className="flex flex-col gap-2">
        <div className="flex items-center">
          <input defaultValue={element.name} onBlur={(e) => save("name", e.target.value)} aria-label="Name" readOnly={!edit}
            className="min-w-0 flex-1 bg-transparent font-semibold outline-none" />
          <DeleteButton resource="element" record={element} what={`${element.name} and their images`} onDeleted={onChanged} />
        </div>
        <Textarea defaultValue={element.description} onBlur={(e) => save("description", e.target.value)} rows={3} readOnly={!edit}
          placeholder="Description: from the script's cast list, or your own" className="text-xs" />
        <div className="flex flex-wrap gap-2">
          {images.map((i) => (
            <div key={i.id} className="flex w-20 flex-col items-center">
              <button type="button" disabled={!edit}
                title={`${i.model ?? "uploaded"}${i.is_primary ? " · primary" : edit ? " · make primary" : ""}`}
                onClick={() => !i.is_primary && run("Could not save", () => dp.setPrimaryImage(i.id))}
                className={cn("relative size-20 overflow-hidden rounded border", i.is_primary && "ring-2 ring-primary")}>
                <img src={i.url} alt="" className="size-full object-cover" />
                {i.is_primary && <Star className="absolute top-1 right-1 size-3 fill-primary text-primary" />}
              </button>
              <input key={i.name} defaultValue={i.name} onBlur={(e) => saveTo("element_image", i, "name", e.target.value)}
                aria-label="Image name" title={i.name} readOnly={!edit}
                className="w-full truncate bg-transparent text-center text-xs outline-none" />
              <div className="flex">
                <a href={i.download_url} title={`Download ${i.name}`} aria-label={`Download ${i.name}`}
                  className={buttonVariants({ size: "xs", variant: "ghost" })}><Download /></a>
                <DeleteButton resource="element_image" record={i} what={i.name} onDeleted={onChanged} />
              </div>
            </div>
          ))}
          {open.map((j) => (
            <div key={j.id} className="flex size-20 items-center justify-center rounded border border-dashed text-xs text-muted-foreground">
              making {j.n}…
            </div>
          ))}
          {!images.length && !open.length && <span className="text-sm text-muted-foreground">No images yet.</span>}
        </div>
        {failed.map((j) => <p key={j.id} className="text-xs text-destructive">Last generation failed: {j.error}</p>)}
        {spent > 0 && <p className="text-xs text-muted-foreground">Images so far: {money(spent)}</p>}
        {edit && (
          <label className="text-sm">
            <span className="cursor-pointer text-muted-foreground underline">Upload images…</span>
            <input type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={upload} disabled={busy} />
          </label>
        )}
        {can("generate") && (
          <GenerateImages element={element} aspect={aspect} models={imageModels} hasImages={images.length > 0} onQueued={onChanged} />
        )}
        {element.kind === "character" && (edit || element.voice_key) && (
          <details open={!!element.voice_key}>
            <summary className="cursor-pointer text-sm text-muted-foreground">Voice sample (optional)</summary>
            <div className="mt-2 flex flex-col gap-1">
              {element.voice_url && <audio src={element.voice_url} controls className="w-full" />}
              {edit && (
                <label className="text-sm">
                  <span className="cursor-pointer text-muted-foreground underline">{element.voice_key ? "Replace…" : "Upload…"}</span>
                  <input type="file" accept="audio/mpeg,audio/wav,audio/mp4,audio/x-m4a,audio/aac" hidden onChange={uploadVoice} disabled={busy} />
                </label>
              )}
              {edit && element.voice_key && (
                <button type="button" className="self-start text-xs text-muted-foreground underline"
                  onClick={() => run("Could not save", () => dp.setVoice(element.id, null))}>Remove</button>
              )}
              <p className="text-xs text-muted-foreground">Sent to models that take audio (HappyWan, Muse Video 2).</p>
            </div>
          </details>
        )}
      </CardContent>
    </Card>
  );
};

const AddElement = ({ seriesId, kind, onAdded }: { seriesId: number; kind: string; onAdded: () => void }) => {
  const [create] = useCreate();
  const notify = useNotify();
  const [name, setName] = useState("");
  return (
    <form className="flex gap-2" onSubmit={(e) => {
      e.preventDefault();
      create("element", { data: { series_id: seriesId, kind, name } }, {
        onSuccess: () => { setName(""); onAdded(); },
        onError: (err) => notify(errorText(err, "Could not add it"), { type: "error" }),
      });
    }}>
      <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={`New ${kind}`} className="max-w-60" required />
      <Button type="submit" variant="outline">Add</Button>
    </form>
  );
};

export const LibraryPage = () => {
  const id = Number(useParams().id);
  const { data: series } = useGetOne("series", { id });
  const { data: elements, refetch: r1 } = useGetList("element", { filter: { series_id: id }, sort: { field: "name", order: "ASC" }, pagination: all });
  const { data: images, refetch: r2 } = useGetList("element_image", { filter: { series_id: id }, sort: { field: "id", order: "ASC" }, pagination: all });
  const { data: jobs, refetch: r3 } = useGetList(
    "image_job", { filter: { series_id: id }, sort: { field: "id", order: "DESC" }, pagination: { page: 1, perPage: 200 } },
    { refetchInterval: (q) => ((q.state.data as { data?: Rec[] } | undefined)?.data?.some((j) => j.status === "pending" || j.status === "running") ? 5_000 : false) },
  );
  const { data: imageModels } = useGetList("image_model", { sort: { field: "name", order: "ASC" }, pagination: all });
  const { can } = useMe();
  const [lastOpen, setLastOpen] = useState(0);
  const openJobs = (jobs ?? []).filter((j) => j.status === "pending" || j.status === "running").length;
  if (openJobs !== lastOpen) {
    // A job just finished: show its images.
    if (openJobs < lastOpen) r2();
    setLastOpen(openJobs);
  }
  const refetch = () => {
    r1();
    r2();
    r3();
  };
  if (!series) return null;
  return (
    <div className="flex flex-col gap-4 py-4">
      <h1 className="text-2xl font-semibold">{series.title}</h1>
      <SeriesTabs seriesId={id} active="library" />
      {KINDS.map(([kind, label]) => (
        <section key={kind} className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">{label}</h2>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {(elements ?? []).filter((e) => e.kind === kind).map((e) => (
              <ElementCard key={e.id} element={e} aspect={series.aspect_ratio} imageModels={imageModels ?? []}
                images={(images ?? []).filter((i) => i.element_id === e.id)}
                jobs={(jobs ?? []).filter((j) => j.element_id === e.id)} onChanged={refetch} />
            ))}
          </div>
          {can("edit") && <AddElement seriesId={id} kind={kind} onAdded={refetch} />}
        </section>
      ))}
    </div>
  );
};
