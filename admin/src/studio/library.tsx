// A series' library: its characters, locations and props, each with reference images (uploaded, or made in the image
// panel beside it, image-panel.tsx) and, for characters, an optional voice sample. Images are grouped by look (Suit, Wet from the rain), or are
// general; a clip says which look each character is in. Main parts show first; main and supporting show in full,
// extras fold away (and take images folded too); the
// search finds names, descriptions, looks and image names. What each person can change, generate or delete follows
// their role (useMe).
import { useState } from "react";
import { useParams } from "react-router-dom";
import { useCreate, useDataProvider, useGetList, useGetOne, useNotify, useUpdate } from "ra-core";
import { ChevronDown, ChevronUp, Download, ImagePlus, RotateCcw, Search, Star, Upload } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { StudioDataProvider } from "@/lib/data-provider";
import { useMe } from "@/lib/permissions";
import { carriesImage, droppedImages } from "@/lib/dropped-images";
import { uploadFile } from "@/lib/upload";
import { cn } from "@/lib/utils";
import { byPart, Cost, DeleteButton, errorText, NativeSelect, PARTS, SeriesTabs } from "./common";
import { DRAG_TYPE, ImagePanel, ImagePanelProvider, useImagePanel } from "./image-panel";
import { money, type ImageModel } from "./models";

type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const KINDS = [["character", "Characters"], ["location", "Locations"], ["prop", "Props"]] as const;
const all = { page: 1, perPage: 1000 };

const isOpen = (j: Rec) => j.status === "pending" || j.status === "running";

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

/** One image: its name (what the image panel and the prompt call it, e.g. "Jo front"), its look and actions.
 *  naming: just added, so its name is ready to type. */
const ImageTile = ({ image: i, looks, naming, actions: { edit, save, run }, onChanged }: {
  image: Rec; looks: Rec[]; naming?: boolean; actions: Actions; onChanged: () => void;
}) => {
  const dp = useDataProvider<StudioDataProvider>();
  const panel = useImagePanel();
  const { can } = useMe();
  return (
    <div className="flex w-24 flex-col items-center" draggable={edit || can("generate")}
      onDragStart={(e) => e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(
        { id: i.id, name: i.name, url: i.url, file_key: i.file_key, element_id: i.element_id, look_id: i.look_id }))}>
      <button type="button" disabled={!edit}
        title={`${i.model ?? "uploaded"}${i.is_primary ? " · primary" : edit ? " · make primary" : ""}`}
        onClick={() => !i.is_primary && run("Could not save", () => dp.setPrimaryImage(i.id))}
        className={cn("relative size-24 overflow-hidden rounded border", i.is_primary && "ring-2 ring-primary")}>
        <img src={i.url} alt="" className="size-full object-cover" />
        {i.is_primary && <Star className="absolute top-1 right-1 size-3 fill-primary text-primary" />}
      </button>
      <input key={i.name} defaultValue={i.name} onBlur={(e) => save("element_image", i, "name", e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} autoFocus={naming} onFocus={(e) => e.target.select()}
        aria-label="Image name" title={edit ? `${i.name}: click to rename, e.g. “Jo front”` : i.name} readOnly={!edit}
        className={cn("mt-0.5 w-full truncate rounded bg-transparent px-1 text-center text-xs outline-none",
          edit && "border border-dashed border-input hover:border-ring focus:border-solid focus:border-ring focus:bg-background")} />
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
        {panel && can("generate") && (
          <Button size="xs" variant="ghost" onClick={() => panel.attach(i)} title={`Use ${i.name} as a reference`}
            aria-label={`Use ${i.name} as a reference`}><ImagePlus /></Button>
        )}
        {panel && can("generate") && i.job_id && (
          <Button size="xs" variant="ghost" onClick={() => panel.reuse(i.job_id)} title="Reuse what this was made from"
            aria-label={`Reuse what ${i.name} was made from`}><RotateCcw /></Button>
        )}
        <DeleteButton resource="element_image" record={i} what={i.name} onDeleted={onChanged} />
      </div>
    </div>
  );
};

const IMAGE_TYPES = "image/png,image/jpeg,image/webp";

/** Adding images to one look of an element (look undefined: the general ones) by upload, drop or paste. A library
 *  image dragged here moves to this look (same element) or is added to this element too, with no upload; anything
 *  else is a file or a picture from another tab. added gets each new image's id, so its name can be typed. */
const useGallery = (element: Rec, look: Rec | undefined, { edit, save, run }: Actions, added: (id: number) => void) => {
  const dp = useDataProvider<StudioDataProvider>();
  const [over, setOver] = useState(false);
  const lookId = look?.id ?? null;
  const put = async (key: string) => {
    const [i] = await dp.addElementImage(element.id, key, lookId);
    if (i) added(i.id);
  };
  const add = (files: () => Promise<File[]>) => run("The upload failed", async () => {
    for (const f of await files()) await put(await uploadFile(dp, f));
  });
  const upload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    add(async () => files);
  };
  const drop = (e: React.DragEvent) => {
    e.preventDefault();
    setOver(false);
    const mine = e.dataTransfer.getData(DRAG_TYPE);
    if (!mine) return add(() => droppedImages(e.dataTransfer));
    const i = JSON.parse(mine);
    if (i.element_id !== element.id) run("Could not add it", () => put(i.file_key));
    else if ((i.look_id ?? null) !== lookId) save("element_image", i, "look_id", lookId);
  };
  const target = edit ? {
    tabIndex: 0,
    onDragOver: (e: React.DragEvent) => {
      if (carriesImage(e.dataTransfer) || e.dataTransfer.types.includes(DRAG_TYPE)) { e.preventDefault(); setOver(true); }
    },
    onDragLeave: () => setOver(false),
    onDrop: drop,
    onPaste: (e: React.ClipboardEvent) => {
      if (e.clipboardData.files.length) { e.preventDefault(); add(() => droppedImages(e.clipboardData)); }
    },
  } : {};
  return { over, upload, target };
};

/** The images of one look (or the general ones, look undefined), taking uploads, drops and pastes. */
const LookGroup = ({ element, look, images, jobs, looks, titled, naming, onAdded, actions, onChanged }: {
  element: Rec; look?: Rec; images: Rec[]; jobs: Rec[]; looks: Rec[]; titled: boolean;
  naming: number | null; onAdded: (id: number) => void; actions: Actions; onChanged: () => void;
}) => {
  const { edit, busy, save } = actions;
  const { over, upload, target } = useGallery(element, look, actions, onAdded);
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
      <div className={cn("flex flex-wrap gap-2 rounded-lg outline-none", edit && "focus-visible:ring-2 focus-visible:ring-ring",
        over && "bg-primary/5 ring-2 ring-primary")}
        aria-label={edit ? `${look?.name ?? "General"} images: drop or paste images here` : undefined} {...target}>
        {images.map((i) => <ImageTile key={i.id} image={i} looks={looks} naming={i.id === naming} actions={actions} onChanged={onChanged} />)}
        {jobs.filter(isOpen).map((j) => (
          <div key={j.id} className="flex size-24 items-center justify-center rounded border border-dashed text-xs text-muted-foreground">
            <span className="flex flex-col items-center">making {j.n}…<Cost estimate={j.estimate} done={false} /></span>
          </div>
        ))}
        {edit && (
          <label className="flex size-24 cursor-pointer items-center justify-center rounded border border-dashed text-center text-xs text-muted-foreground hover:bg-muted">
            Upload, drop or paste…
            <input type="file" accept={IMAGE_TYPES} multiple hidden onChange={upload} disabled={busy} />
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

/** naming: the image just added in the library, so its name is ready to type (kept by the page: a card opened by
 *  adding an image moves to the open block and is made anew). */
const ElementCard = ({ element, images, looks, jobs, shown, onToggle, naming, onAdded, onChanged }: {
  element: Rec; images: Rec[]; looks: Rec[]; jobs: Rec[]; shown: boolean; onToggle?: () => void;
  naming: number | null; onAdded: (id: number) => void; onChanged: () => void;
}) => {
  const panel = useImagePanel();
  const dp = useDataProvider<StudioDataProvider>();
  const actions = useActions(onChanged);
  const { edit, busy, save, run } = actions;
  const { can } = useMe();
  // Adding an image to a folded card opens it, to show it.
  const added = (id: number) => {
    onAdded(id);
    if (!shown) onToggle?.();
  };
  const folded = useGallery(element, undefined, actions, added);
  const make = () => panel?.start(element, undefined, images.find((i) => i.is_primary));
  const uploadVoice = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) run("The upload failed", async () => dp.setVoice(element.id, await uploadFile(dp, f)));
  };
  const spent = images.reduce((s, i) => s + (i.cost ?? 0), 0);
  const failed = jobs.filter((j) => j.status === "failed").slice(0, 1);
  const groups = [undefined, ...looks];
  return (
    <Card size={shown ? "default" : "sm"} {...(shown ? {} : folded.target)}
      aria-label={!shown && edit ? `${element.name}: drop or paste images here` : undefined}
      className={cn(!shown && "outline-none focus-visible:ring-2 focus-visible:ring-ring", !shown && folded.over && "bg-primary/5 ring-2 ring-primary")}>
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
          {!shown && edit && (
            <label className={cn(buttonVariants({ size: "xs", variant: "ghost" }), "cursor-pointer")} title="Upload, drop or paste images">
              <Upload /><span className="sr-only">Upload images of {element.name}</span>
              <input type="file" accept={IMAGE_TYPES} multiple hidden onChange={folded.upload} disabled={busy} />
            </label>
          )}
          {!shown && panel && can("generate") && (
            <Button size="xs" variant="ghost" onClick={make} title={`Make an image of ${element.name}`}
              aria-label={`Make an image of ${element.name}`}><ImagePlus /></Button>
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
                jobs={jobs.filter((j) => (j.look_id ?? undefined) === look?.id)} naming={naming} onAdded={onAdded}
                actions={actions} onChanged={onChanged} />
            ))}
            {edit && <AddLook elementId={element.id} onAdded={onChanged} />}
            {failed.map((j) => <p key={j.id} className="text-xs text-destructive">Last generation failed: {j.error}</p>)}
            {spent > 0 && <p className="text-xs text-muted-foreground">Images so far: {money(spent)}</p>}
            {panel && can("generate") && (
              <Button size="sm" variant="outline" className="self-start"
                onClick={make}>
                <ImagePlus />Make an image of {element.name}
              </Button>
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
  // Main and supporting parts start open and extras folded, until someone opens or folds one.
  const [toggled, setToggled] = useState<Record<number, boolean>>({});
  const [lastOpen, setLastOpen] = useState(0);
  const [naming, setNaming] = useState<number | null>(null);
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
  const isShown = (e: Rec) => !!q || (toggled[e.id] ?? e.part !== "extra");
  const card = (e: Rec) => (
    <ElementCard key={e.id} element={e} images={of(images, e)} looks={of(looks, e)} jobs={of(jobs, e)} shown={isShown(e)} onChanged={refetch}
      naming={naming} onAdded={setNaming}
      onToggle={q ? undefined : () => setToggled({ ...toggled, [e.id]: !isShown(e) })} />
  );
  const library = (
    <div className="flex min-w-0 flex-col gap-4">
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
              <div key={i} className="grid items-start gap-3 lg:grid-cols-2">{cards.map(card)}</div>
            ))}
            {can("edit") && !q && <AddElement seriesId={id} kind={kind} onAdded={refetch} />}
          </section>
        );
      })}
    </div>
  );
  return (
    <ImagePanelProvider aspect={series.aspect_ratio}>
      <div className="flex flex-col gap-4 py-4">
        <h1 className="text-2xl font-semibold">{series.title}</h1>
        <SeriesTabs seriesId={id} active="library" />
        {can("generate") ? (
          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_26rem]">
            {library}
            {/* Beside the library, in view while scrolling, so images can be dragged into it. */}
            <aside className="xl:sticky xl:top-4">
              <ImagePanel seriesId={id} elements={[...(elements ?? [])].sort(byPart)} looks={looks ?? []}
                models={(imageModels ?? []) as ImageModel[]} onChanged={refetch} />
            </aside>
          </div>
        ) : library}
      </div>
    </ImagePanelProvider>
  );
};
