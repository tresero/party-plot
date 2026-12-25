// A series' library: its characters, locations and props, each with reference images (uploaded, or generated from
// text) and, for characters, an optional voice sample. Images are grouped by look (Suit, Wet from the rain), or are
// general; a clip says which look each character is in. Main parts show first and in full, the others fold away; the
// search finds names, descriptions, looks and image names. What each person can change, generate or delete follows
// their role (useMe).
import { useState } from "react";
import { useParams } from "react-router-dom";
import { useCreate, useDataProvider, useGetList, useGetOne, useNotify, useUpdate } from "ra-core";
import { ChevronDown, ChevronUp, Download, Search, Star } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { StudioDataProvider } from "@/lib/data-provider";
import { useMe } from "@/lib/permissions";
import { uploadFile } from "@/lib/upload";
import { cn } from "@/lib/utils";
import { byPart, Cost, DeleteButton, errorText, NativeSelect, PARTS, SeriesTabs, useConfirmSpend, usePaid } from "./common";
import { ModelPicker } from "./model-picker";
import { estimateImages, estimateText, imagePriceLabel, isFreeImage, money, type ImageModel } from "./models";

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

const isOpen = (j: Rec) => j.status === "pending" || j.status === "running";

// The prompt a look starts from: the element, the look, and what makes a usable reference.
const startingPrompt = (element: Rec, look: Rec | undefined) =>
  [element.description, look && `${look.name}${look.description ? `: ${look.description}` : ""}`, SUFFIX[element.kind]]
    .filter(Boolean).join("\n\n");

const GenerateImages = ({ element, looks, aspect, models, hasImages, onQueued }: {
  element: Rec; looks: Rec[]; aspect: string; models: ImageModel[]; hasImages: boolean; onQueued: () => void;
}) => {
  const paid = usePaid();
  const notify = useNotify();
  const [create] = useCreate();
  const confirmSpend = useConfirmSpend();
  const [lookId, setLookId] = useState<number | null>(null);
  const look = looks.find((l) => l.id === lookId);
  const [prompt, setPrompt] = useState(startingPrompt(element, undefined));
  const [model, setModel] = useState(localStorage.getItem(IMAGE_MODEL_KEY) ?? DEFAULT_IMAGE_MODEL);
  const [ratio, setRatio] = useState(element.kind === "location" ? aspect : "3:4");
  const [n, setN] = useState(1);
  const [useExisting, setUseExisting] = useState(false);
  const pickLook = (id: number | null) => {
    setLookId(id);
    setPrompt(startingPrompt(element, looks.find((l) => l.id === id)));
  };
  const chosen = models.find((m) => m.id === model);
  const cost = estimateImages(chosen, n, paid);
  const choices = models.map((m) => ({ id: m.id, name: m.name, free: isFreeImage(m.data), trains: m.trains, price: imagePriceLabel(m, paid) }));
  const go = () => {
    const what = `${n} image${n > 1 ? "s" : ""} of ${element.name}${look ? ` (${look.name})` : ""}`;
    if (!confirmSpend(`Generate ${what} on ${chosen?.name ?? model}? ${estimateText(cost)}.`)) return;
    localStorage.setItem(IMAGE_MODEL_KEY, model);
    create("image_job", { data: { element_id: element.id, look_id: lookId, model, prompt, aspect_ratio: ratio, n, use_existing: useExisting,
      estimate: cost?.amount ?? null } },
      { onSuccess: onQueued, onError: (e) => notify(errorText(e, "Could not queue it"), { type: "error" }) });
  };
  return (
    <details>
      <summary className="cursor-pointer text-sm text-muted-foreground">Generate images</summary>
      <div className="mt-2 flex flex-col gap-2">
        {looks.length > 0 && (
          <NativeSelect value={lookId ?? ""} onChange={(e) => pickLook(e.target.value ? Number(e.target.value) : null)}
            aria-label="Look" className="self-start">
            <option value="">General</option>
            {looks.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </NativeSelect>
        )}
        <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={4} className="text-xs" />
        <div className="flex flex-wrap items-center gap-2">
          <ModelPicker choices={choices} value={model} onPick={setModel} placeholder="Pick a model" label="Image model" />
          <NativeSelect value={ratio} onChange={(e) => setRatio(e.target.value)} aria-label="Shape">
            {["3:4", "9:16", "1:1", "16:9"].map((a) => <option key={a}>{a}</option>)}
          </NativeSelect>
          <NativeSelect value={n} onChange={(e) => setN(Number(e.target.value))} aria-label="How many">
            {[1, 2, 4].map((x) => <option key={x} value={x}>×{x}</option>)}
          </NativeSelect>
          <label className="flex items-center gap-1 text-xs text-muted-foreground"
            title="Send the current images of this look (and the general ones) too, for new angles of the same face">
            <input type="checkbox" checked={useExisting} disabled={!hasImages} onChange={(e) => setUseExisting(e.target.checked)} />
            match existing
          </label>
          <Button size="sm" onClick={go} disabled={!prompt.trim()}>Generate{cost ? ` · ≈ ${money(cost.amount)}` : ""}</Button>
        </div>
      </div>
    </details>
  );
};

/** Saving one field of a record, and running an action, with the error shown if it fails. */
const useActions = (onChanged: () => void) => {
  const notify = useNotify();
  const [update] = useUpdate();
  const [busy, setBusy] = useState(false);
  const { can } = useMe();
  const edit = can("edit");
  const save = (resource: string, record: Rec, field: string, value: unknown) => {
    if (edit && value !== record[field]) {
      update(resource, { id: record.id, data: { [field]: value }, previousData: record },
        { onSuccess: onChanged, onError: (e) => notify(errorText(e, "Could not save"), { type: "error" }) });
    }
  };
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
  return { edit, busy, save, run };
};
type Actions = ReturnType<typeof useActions>;

const ImageTile = ({ image: i, looks, actions: { edit, save, run }, onChanged }: {
  image: Rec; looks: Rec[]; actions: Actions; onChanged: () => void;
}) => {
  const dp = useDataProvider<StudioDataProvider>();
  return (
    <div className="flex w-20 flex-col items-center">
      <button type="button" disabled={!edit}
        title={`${i.model ?? "uploaded"}${i.is_primary ? " · primary" : edit ? " · make primary" : ""}`}
        onClick={() => !i.is_primary && run("Could not save", () => dp.setPrimaryImage(i.id))}
        className={cn("relative size-20 overflow-hidden rounded border", i.is_primary && "ring-2 ring-primary")}>
        <img src={i.url} alt="" className="size-full object-cover" />
        {i.is_primary && <Star className="absolute top-1 right-1 size-3 fill-primary text-primary" />}
      </button>
      <input key={i.name} defaultValue={i.name} onBlur={(e) => save("element_image", i, "name", e.target.value)}
        aria-label="Image name" title={i.name} readOnly={!edit}
        className="w-full truncate bg-transparent text-center text-xs outline-none" />
      {edit && looks.length > 0 && (
        <select value={i.look_id ?? ""} aria-label="Look" title="Move to another look"
          onChange={(e) => save("element_image", i, "look_id", e.target.value ? Number(e.target.value) : null)}
          className="w-full truncate bg-transparent text-center text-xs text-muted-foreground">
          <option value="">General</option>
          {looks.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      )}
      {i.model && <Cost cost={i.cost} estimate={i.estimate} done className="text-center text-[10px] leading-tight" />}
      <div className="flex">
        <a href={i.download_url} title={`Download ${i.name}`} aria-label={`Download ${i.name}`}
          className={buttonVariants({ size: "xs", variant: "ghost" })}><Download /></a>
        <DeleteButton resource="element_image" record={i} what={i.name} onDeleted={onChanged} />
      </div>
    </div>
  );
};

/** The images of one look (or the general ones, look undefined), with uploading into it. */
const LookGroup = ({ element, look, images, jobs, looks, titled, actions, onChanged }: {
  element: Rec; look?: Rec; images: Rec[]; jobs: Rec[]; looks: Rec[]; titled: boolean; actions: Actions; onChanged: () => void;
}) => {
  const dp = useDataProvider<StudioDataProvider>();
  const { edit, busy, save, run } = actions;
  const upload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    run("The upload failed", async () => {
      for (const f of files) await dp.addElementImage(element.id, await uploadFile(dp, f), look?.id ?? null);
    });
  };
  return (
    <div className="flex flex-col gap-1">
      {titled && (
        <div className="flex items-center gap-2 text-sm">
          {look ? (
            <>
              <input defaultValue={look.name} onBlur={(e) => save("look", look, "name", e.target.value)} aria-label="Look name"
                readOnly={!edit} className="w-28 bg-transparent font-medium outline-none" />
              <input defaultValue={look.description} onBlur={(e) => save("look", look, "description", e.target.value)}
                aria-label="What sets this look apart" placeholder="what sets it apart" readOnly={!edit}
                className="min-w-0 flex-1 bg-transparent text-xs text-muted-foreground outline-none" />
              <DeleteButton resource="look" record={look} what={`the look ${look.name} and its images`} onDeleted={onChanged} />
            </>
          ) : <span className="flex-1 font-medium">General</span>}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {images.map((i) => <ImageTile key={i.id} image={i} looks={looks} actions={actions} onChanged={onChanged} />)}
        {jobs.filter(isOpen).map((j) => (
          <div key={j.id} className="flex size-20 items-center justify-center rounded border border-dashed text-xs text-muted-foreground">
            <span className="flex flex-col items-center">making {j.n}…<Cost estimate={j.estimate} done={false} /></span>
          </div>
        ))}
        {edit && (
          <label className="flex size-20 cursor-pointer items-center justify-center rounded border border-dashed text-center text-xs text-muted-foreground hover:bg-muted">
            Upload…
            <input type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={upload} disabled={busy} />
          </label>
        )}
        {!edit && !images.length && <span className="text-sm text-muted-foreground">No images yet.</span>}
      </div>
    </div>
  );
};

const AddLook = ({ elementId, onAdded }: { elementId: number; onAdded: () => void }) => {
  const [create] = useCreate();
  const notify = useNotify();
  const [name, setName] = useState("");
  return (
    <form className="flex gap-2" onSubmit={(e) => {
      e.preventDefault();
      create("look", { data: { element_id: elementId, name } }, {
        onSuccess: () => { setName(""); onAdded(); },
        onError: (err) => notify(errorText(err, "Could not add it"), { type: "error" }),
      });
    }}>
      <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="New look, e.g. Suit" className="h-8 max-w-48 text-sm" required />
      <Button type="submit" size="sm" variant="outline">Add look</Button>
    </form>
  );
};

const ElementCard = ({ element, images, looks, jobs, aspect, imageModels, shown, onToggle, onChanged }: {
  element: Rec; images: Rec[]; looks: Rec[]; jobs: Rec[]; aspect: string; imageModels: ImageModel[]; shown: boolean;
  onToggle?: () => void; onChanged: () => void;
}) => {
  const dp = useDataProvider<StudioDataProvider>();
  const actions = useActions(onChanged);
  const { edit, busy, save, run } = actions;
  const { can } = useMe();
  const uploadVoice = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) run("The upload failed", async () => dp.setVoice(element.id, await uploadFile(dp, f)));
  };
  const spent = images.reduce((s, i) => s + (i.cost ?? 0), 0);
  const failed = jobs.filter((j) => j.status === "failed").slice(0, 1);
  const groups = [undefined, ...looks];
  return (
    <Card size={shown ? "default" : "sm"}>
      <CardContent className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          {!shown && (element.image_url ? <img src={element.image_url} alt="" className="size-8 rounded object-cover" />
            : <span className="size-8 rounded bg-muted" />)}
          <input defaultValue={element.name} onBlur={(e) => save("element", element, "name", e.target.value)} aria-label="Name"
            readOnly={!edit} className="min-w-0 flex-1 bg-transparent font-semibold outline-none" />
          {!shown && (
            <span className="text-xs text-muted-foreground">
              {looks.length > 0 && `${looks.length} look${looks.length > 1 ? "s" : ""} · `}{images.length} image{images.length === 1 ? "" : "s"}
            </span>
          )}
          <NativeSelect value={element.part} onChange={(e) => save("element", element, "part", e.target.value)} disabled={!edit}
            aria-label="Part" className="h-7 text-xs">
            {PARTS.map(([p, label]) => <option key={p} value={p}>{label}</option>)}
          </NativeSelect>
          {onToggle && (
            <Button size="xs" variant="ghost" onClick={onToggle} aria-label={shown ? "Fold" : "Open"}>
              {shown ? <ChevronUp /> : <ChevronDown />}
            </Button>
          )}
          <DeleteButton resource="element" record={element} what={`${element.name} and their images`} onDeleted={onChanged} />
        </div>
        {shown && (
          <>
            <Textarea defaultValue={element.description} onBlur={(e) => save("element", element, "description", e.target.value)}
              rows={3} readOnly={!edit} placeholder="Description: from the script's cast list, or your own" className="text-xs" />
            {groups.map((look) => (
              <LookGroup key={look?.id ?? "general"} element={element} look={look} looks={looks} titled={looks.length > 0}
                images={images.filter((i) => (i.look_id ?? undefined) === look?.id)}
                jobs={jobs.filter((j) => (j.look_id ?? undefined) === look?.id)} actions={actions} onChanged={onChanged} />
            ))}
            {edit && <AddLook elementId={element.id} onAdded={onChanged} />}
            {failed.map((j) => <p key={j.id} className="text-xs text-destructive">Last generation failed: {j.error}</p>)}
            {spent > 0 && <p className="text-xs text-muted-foreground">Images so far: {money(spent)}</p>}
            {can("generate") && (
              <GenerateImages element={element} looks={looks} aspect={aspect} models={imageModels} hasImages={images.length > 0}
                onQueued={onChanged} />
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
          </>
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

// Everything a search looks at for one element, lowercased.
const searchText = (e: Rec, looks: Rec[], images: Rec[]) =>
  [e.name, e.description, ...looks.flatMap((l) => [l.name, l.description]), ...images.map((i) => i.name)].join("\n").toLowerCase();

export const LibraryPage = () => {
  const id = Number(useParams().id);
  const bySeries = { filter: { series_id: id }, pagination: all };
  const { data: series } = useGetOne("series", { id });
  const { data: elements, refetch: r1 } = useGetList("element", { ...bySeries, sort: { field: "name", order: "ASC" } });
  const { data: images, refetch: r2 } = useGetList("element_image", { ...bySeries, sort: { field: "id", order: "ASC" } });
  const { data: looks, refetch: r4 } = useGetList("look", { ...bySeries, sort: { field: "name", order: "ASC" } });
  const { data: jobs, refetch: r3 } = useGetList(
    "image_job", { filter: { series_id: id }, sort: { field: "id", order: "DESC" }, pagination: { page: 1, perPage: 200 } },
    { refetchInterval: (q) => ((q.state.data as { data?: Rec[] } | undefined)?.data?.some(isOpen) ? 5_000 : false) },
  );
  const { data: imageModels } = useGetList("image_model", { sort: { field: "name", order: "ASC" }, pagination: all });
  const { can } = useMe();
  const [query, setQuery] = useState("");
  // Main parts start open and the others folded, until someone opens or folds one.
  const [toggled, setToggled] = useState<Record<number, boolean>>({});
  const [lastOpen, setLastOpen] = useState(0);
  const openJobs = (jobs ?? []).filter(isOpen).length;
  if (openJobs !== lastOpen) {
    // A job just finished: show its images.
    if (openJobs < lastOpen) r2();
    setLastOpen(openJobs);
  }
  const refetch = () => {
    r1();
    r2();
    r3();
    r4();
  };
  if (!series) return null;
  const of = <T extends Rec>(rows: T[] | undefined, e: Rec) => (rows ?? []).filter((r) => r.element_id === e.id);
  const q = query.trim().toLowerCase();
  const found = (elements ?? []).filter((e) => !q || searchText(e, of(looks, e), of(images, e)).includes(q)).sort(byPart);
  // A search opens everything it finds.
  const isShown = (e: Rec) => !!q || (toggled[e.id] ?? e.part === "main");
  const card = (e: Rec) => (
    <ElementCard key={e.id} element={e} aspect={series.aspect_ratio} imageModels={(imageModels ?? []) as ImageModel[]}
      images={of(images, e)} looks={of(looks, e)} jobs={of(jobs, e)} shown={isShown(e)} onChanged={refetch}
      onToggle={q ? undefined : () => setToggled({ ...toggled, [e.id]: !isShown(e) })} />
  );
  return (
    <div className="flex flex-col gap-4 py-4">
      <h1 className="text-2xl font-semibold">{series.title}</h1>
      <SeriesTabs seriesId={id} active="library" />
      <div className="relative max-w-md">
        <Search className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
        <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} className="pl-8"
          placeholder="Search names, descriptions, looks and images" aria-label="Search the library" />
      </div>
      {q && !found.length && <p className="text-sm text-muted-foreground">Nothing matches “{query.trim()}”.</p>}
      {KINDS.map(([kind, label]) => {
        const here = found.filter((e) => e.kind === kind);
        if (q && !here.length) return null;
        return (
          <section key={kind} className="flex flex-col gap-2">
            <h2 className="text-lg font-semibold">{label}</h2>
            {/* Open cards, then the folded ones in a compact block of their own. */}
            {[here.filter(isShown), here.filter((e) => !isShown(e))].map((cards, i) => cards.length > 0 && (
              <div key={i} className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">{cards.map(card)}</div>
            ))}
            {can("edit") && !q && <AddElement seriesId={id} kind={kind} onAdded={refetch} />}
          </section>
        );
      })}
    </div>
  );
};
