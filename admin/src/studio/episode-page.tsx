// An episode, clip by clip: who is in each clip (and in which look), its prompt, and its takes (v1, v2, …) from up
// to three models at a time, to watch side by side and keep or reject. Nothing is generated without a click on a
// button that shows the rough cost. What each person can change, generate or delete follows their role (useMe).
import { memo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useDataProvider, useGetList, useGetOne, useNotify, useUpdate } from "ra-core";
import { Download, RotateCcw, ThumbsDown, ThumbsUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import type { Pick, StudioDataProvider } from "@/lib/data-provider";
import { useMe } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { byPart, Cost, DeleteButton, errorText, NativeSelect, pad, RenderTime, SeriesCrumbs, usePaid } from "./common";
import { AddClipButton, NewEpisodeButton } from "./import-script";
import { ModelPicker } from "./model-picker";
import {
  defaultResolution, estimateTake, isFreeVideo, money, snapDuration, sortModels, videoPriceLabel, type Paid, type VideoModel,
} from "./models";

const MAX_PICKS = 3;
const PICKS_KEY = "partyplot.videoPicks";
const ACTIVE = new Set(["pending", "submitting", "in_progress"]);

// Picks are per browser and shared by every clip: pick once, generate clip after clip.
const loadPicks = (): Pick[] => {
  try {
    return JSON.parse(localStorage.getItem(PICKS_KEY) ?? "") as Pick[];
  } catch {
    return [{ model: "alibaba/happywan", resolution: "720p" }];
  }
};

type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const ModelPicks = ({ models, paid, picks, setPicks }: {
  models: VideoModel[]; paid: Paid[]; picks: Pick[]; setPicks: (p: Pick[]) => void;
}) => {
  const choices = models.map((m) => ({ id: m.id, name: m.name, free: isFreeVideo(m.data), trains: m.trains, price: videoPriceLabel(m, paid) }));
  const change = (i: number, model: string) => {
    const m = models.find((x) => x.id === model);
    const next = [...picks];
    if (!m) next.splice(i, 1);
    else next[i] = { model: m.id, resolution: defaultResolution(m.data) };
    setPicks(next);
  };
  const slots = picks.length < MAX_PICKS ? [...picks, { model: "" }] : picks;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-muted-foreground">Models:</span>
      {slots.map((p, i) => {
        const m = models.find((x) => x.id === p.model);
        return (
          <span key={i} className="flex items-center gap-1">
            <ModelPicker choices={choices} value={p.model} onPick={(id) => change(i, id)} onRemove={() => change(i, "")}
              placeholder="+ model" label={`Model ${i + 1}`} />
            {m?.data.supported_resolutions?.length ? (
              <NativeSelect value={p.resolution} aria-label="Resolution"
                onChange={(e) => setPicks(picks.map((q, j) => (j === i ? { ...q, resolution: e.target.value } : q)))}>
                {m.data.supported_resolutions.map((r) => <option key={r}>{r}</option>)}
              </NativeSelect>
            ) : null}
          </span>
        );
      })}
    </div>
  );
};

/** A take's frame shape, "16:9" → "16 / 9": what it was made at, else the series'. */
const frame = (ratio: string) => ratio.replace(":", " / ");
const isWide = (ratio: string) => { const [w, h] = ratio.split(":").map(Number); return w > h; };

const TakeCard = memo(({ take, modelName, seriesAspect, onChanged }: {
  take: Rec; modelName: string; seriesAspect: string; onChanged: () => void;
}) => {
  const dp = useDataProvider<StudioDataProvider>();
  const notify = useNotify();
  const [update] = useUpdate();
  const { can } = useMe();
  const judge = (kept: boolean) =>
    update("take", { id: take.id, data: { kept: take.kept === kept ? null : kept }, previousData: take },
      { onSuccess: onChanged, onError: (e) => notify(errorText(e, "Could not save"), { type: "error" }) });
  const again = async () => {
    try {
      await dp.retryTake(take.id);
      onChanged();
    } catch (e) {
      notify(errorText(e, "Could not queue it"), { type: "error" });
    }
  };
  const p = take.params ?? {};
  const aspect: string = p.aspect_ratio ?? seriesAspect;
  return (
    <div className={cn("flex shrink-0 flex-col", isWide(aspect) ? "w-96" : "w-56", " gap-1 rounded-lg border p-2 text-xs",
      take.kept === true && "border-green-600 ring-1 ring-green-600", take.kept === false && "opacity-50")}>
      {take.status === "completed" && take.video_url ? (
        <video src={take.video_url} controls preload="metadata" playsInline style={{ aspectRatio: frame(aspect) }}
          className="w-full rounded bg-black object-contain" />
      ) : (
        <div style={{ aspectRatio: frame(aspect) }} className={cn("flex w-full items-center justify-center rounded bg-muted p-2 text-center",
          // An error can be longer than a wide frame is tall: it scrolls inside the frame.
          take.status === "failed" && "items-start justify-start overflow-y-auto text-left break-words text-destructive")}>
          {take.status === "failed" ? take.error : `${String(take.status).replace("_", " ")}…`}
        </div>
      )}
      <div className="flex justify-between">
        <strong>v{take.version}</strong>
        <span className="truncate px-1" title={take.model}>{modelName}</span>
        <Cost cost={take.cost} estimate={take.estimate} done={take.status === "completed" || take.status === "failed"} />
      </div>
      <div className="flex justify-between text-muted-foreground">
        <span>{[p.duration && `${p.duration}s`, p.resolution].filter(Boolean).join(" · ")}{take.inputs?.first_frame ? " · continues" : ""}</span>
        <span>{take.inputs?.images?.length ?? 0} refs</span>
      </div>
      <RenderTime seconds={take.render_seconds} startedAt={ACTIVE.has(take.status) ? take.created_at : null}
        like={{ kind: "video", model: take.model, resolution: take.resolution, length: p.duration }} />
      <div className="flex gap-1">
        {take.status === "completed" && (
          <>
            {can("edit") && (
              <>
                <Button size="xs" variant={take.kept === true ? "default" : "outline"} onClick={() => judge(true)} title="Keep">
                  <ThumbsUp />Keep
                </Button>
                <Button size="xs" variant={take.kept === false ? "secondary" : "outline"} onClick={() => judge(false)} title="Reject">
                  <ThumbsDown />
                </Button>
              </>
            )}
            <Button size="xs" variant="outline" render={<a href={take.download_url} />} title="Download">
              <Download />
            </Button>
          </>
        )}
        {can("generate") && (
          <Button size="xs" variant="ghost" onClick={again} title="The same request again, as a new version">
            <RotateCcw />Again
          </Button>
        )}
        <DeleteButton resource="take" record={take} what={`take v${take.version}`} onDeleted={onChanged} />
      </div>
    </div>
  );
});

const ClipSection = ({ clip, takes, elements, looks, models, paid, picks, added, seriesAspect, onChanged }: {
  clip: Rec; takes: Rec[]; elements: Rec[]; looks: Rec[]; models: VideoModel[]; paid: Paid[]; picks: Pick[]; added?: boolean;
  seriesAspect: string;
  onChanged: () => void;
}) => {
  const dp = useDataProvider<StudioDataProvider>();
  const notify = useNotify();
  const [update] = useUpdate();
  const [busy, setBusy] = useState(false);
  const [cont, setCont] = useState(false);
  const { can } = useMe();
  const edit = can("edit");
  const save = (field: string, value: unknown) => {
    if (edit && value !== clip[field]) update("clip", { id: clip.id, data: { [field]: value }, previousData: clip }, { onSuccess: onChanged });
  };
  const saving = async (f: () => Promise<void>) => {
    try {
      await f();
      onChanged();
    } catch (e) {
      notify(errorText(e, "Could not save"), { type: "error" });
    }
  };
  const toggle = (eid: number) => saving(() => dp.setClipElements(clip.id,
    clip.element_ids.includes(eid) ? clip.element_ids.filter((x: number) => x !== eid) : [...clip.element_ids, eid]));
  const setLook = (eid: number, lookId: number | null) => saving(() => dp.setClipLook(clip.id, eid, lookId));
  const picked = picks.map((p) => ({ p, m: models.find((x) => x.id === p.model) })).filter((x) => x.m);
  const costs = picked.map(({ p, m }) => estimateTake(m, p.resolution, clip.duration, paid));
  const total = costs.every((c) => c !== null) ? costs.reduce((a, c) => a + c!.amount, 0) : null;
  const generate = async () => {
    setBusy(true);
    try {
      await dp.createTakes(clip.id, picked.map(({ p }, i) => ({ ...p, estimate: costs[i]?.amount })), cont);
      onChanged();
    } catch (e) {
      notify(errorText(e, "Could not queue the takes"), { type: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <span className="font-mono text-sm text-muted-foreground">C{pad(clip.number)}</span>
          <input defaultValue={clip.title} onBlur={(e) => save("title", e.target.value)} aria-label="Clip title" readOnly={!edit}
            autoFocus={added} placeholder="Clip title"
            className="min-w-0 flex-1 bg-transparent text-lg font-semibold outline-none" />
          <label className="flex items-center gap-1 text-sm text-muted-foreground">
            target
            <input type="number" min={1} max={120} defaultValue={clip.duration ?? ""} aria-label="Target seconds" readOnly={!edit}
              onBlur={(e) => save("duration", e.target.value ? Number(e.target.value) : null)}
              className="w-14 rounded border bg-background px-1" />s
          </label>
          {/* Someone who edits can remove a clip nobody has generated yet; once it has takes, only someone who deletes. */}
          <DeleteButton resource="clip" record={clip} what={`clip C${pad(clip.number)} and its takes`} onDeleted={onChanged}
            allowed={can("delete") || (edit && !takes.length)} />
        </div>
        <div className="flex flex-wrap gap-1">
          {elements.length ? elements.map((el) => {
            const inClip = clip.element_ids.includes(el.id);
            const itsLooks = looks.filter((l) => l.element_id === el.id);
            return (
              <span key={el.id} className={cn("flex items-center rounded-full border text-xs",
                inClip ? "border-primary bg-primary/10" : "opacity-60")}>
                <button type="button" onClick={() => toggle(el.id)} disabled={!edit}
                  title={`${el.kind}${el.image_url ? "" : " · no image yet"}`} className="flex items-center gap-1 py-0.5 pr-2 pl-0.5">
                  {el.image_url ? <img src={el.image_url} alt="" className="size-5 rounded-full object-cover" />
                    : <span className="size-5 rounded-full bg-muted" />}
                  {el.name}
                </button>
                {/* In a look, only that look's images (and the general ones) go to the model. */}
                {inClip && itsLooks.length > 0 && (
                  <select value={clip.looks[el.id] ?? ""} disabled={!edit} aria-label={`${el.name}'s look`}
                    onChange={(e) => setLook(el.id, e.target.value ? Number(e.target.value) : null)}
                    className="mr-1 rounded-full bg-transparent pr-1 text-xs text-muted-foreground">
                    <option value="">any look</option>
                    {itsLooks.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </select>
                )}
              </span>
            );
          }) : <span className="text-sm text-muted-foreground">The library is empty.</span>}
        </div>
        <details>
          <summary className="cursor-pointer text-sm text-muted-foreground">Prompt</summary>
          <Textarea defaultValue={clip.prompt} onBlur={(e) => save("prompt", e.target.value)} rows={10} readOnly={!edit}
            className="mt-2 font-mono text-xs" />
        </details>
        {can("generate") && <div className="flex flex-wrap items-center gap-3">
          <Button onClick={generate} disabled={busy || !picked.length}>
            Generate {picked.length > 1 ? `${picked.length} takes` : "take"}{total !== null ? ` · ≈ ${money(total)}` : ""}
          </Button>
          {clip.number > 1 && (
            <label className="flex items-center gap-1 text-sm text-muted-foreground">
              <input type="checkbox" checked={cont} onChange={(e) => setCont(e.target.checked)} />
              start from the previous clip's last frame
            </label>
          )}
          <span className="text-xs text-muted-foreground">
            {picked.map(({ m }) => `${m!.name} ${snapDuration(m!.data, clip.duration) ?? "?"}s`).join(" · ")}
          </span>
        </div>}
        {takes.length > 0 && (
          <div className="flex gap-2 overflow-x-auto pb-2">
            {takes.map((t) => (
              <TakeCard key={t.id} take={t} modelName={models.find((m) => m.id === t.model)?.name ?? t.model}
                seriesAspect={seriesAspect} onChanged={onChanged} />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export const EpisodePage = () => {
  const id = Number(useParams().id);
  const { data: episode, refetch: refetchEpisode } = useGetOne("episode", { id });
  const seriesId = episode?.series_id;
  const { data: series } = useGetOne("series", { id: seriesId }, { enabled: !!seriesId });
  const all = { page: 1, perPage: 1000 };
  const { data: clips, refetch: refetchClips } = useGetList("clip", { filter: { episode_id: id }, sort: { field: "number", order: "ASC" }, pagination: all });
  const { data: takes, refetch: refetchTakes } = useGetList(
    "take", { filter: { episode_id: id }, sort: { field: "version", order: "DESC" }, pagination: all },
    // Follow takes only while something is being made.
    { refetchInterval: (q) => ((q.state.data as { data?: Rec[] } | undefined)?.data?.some((t) => ACTIVE.has(t.status)) ? 10_000 : false) },
  );
  const { data: elements, refetch: refetchElements } = useGetList("element", { filter: { series_id: seriesId }, sort: { field: "name", order: "ASC" }, pagination: all }, { enabled: !!seriesId });
  const { data: looks } = useGetList("look", { filter: { series_id: seriesId }, sort: { field: "name", order: "ASC" }, pagination: all }, { enabled: !!seriesId });
  const { data: rawModels } = useGetList("video_model", { pagination: all, sort: { field: "name", order: "ASC" } });
  const models = sortModels((rawModels ?? []) as VideoModel[]);
  const paid = usePaid();
  const { can } = useMe();
  const [picks, setPicksState] = useState<Pick[]>(loadPicks);
  const setPicks = (p: Pick[]) => {
    setPicksState(p);
    localStorage.setItem(PICKS_KEY, JSON.stringify(p));
  };
  const onChanged = () => {
    refetchClips();
    refetchTakes();
  };
  const [added, setAdded] = useState<number | null>(null);
  const last = clips?.at(-1);
  if (!episode) return null;
  const known = picks.filter((p) => models.some((m) => m.id === p.model));
  return (
    <div className="flex flex-col gap-4 py-4">
      <div className="flex flex-wrap items-baseline gap-3">
        {series && <SeriesCrumbs series={series} page={`E${pad(episode.number)} ${episode.title}`} />}
        <h1 className="text-2xl font-semibold">E{pad(episode.number)} · {episode.title}</h1>
        <span className="text-sm text-muted-foreground">
          {episode.clips_kept} of {episode.clips} kept · spent {money(episode.spent)}
          {series && <> · <Link to={`/series/${series.id}`} className="underline-offset-2 hover:underline"
            title="Every take in this series is made at this aspect ratio: change it on the series page">{series.aspect_ratio}</Link></>}
        </span>
        {can("edit") && (
          <span className="ml-auto flex gap-2">
            <AddClipButton seriesId={episode.series_id} episodeId={id} next={(last?.number ?? 0) + 1}
              lastDuration={last?.duration ?? null}
              locations={(elements ?? []).filter((e) => e.kind === "location").map((e) => e.name)}
              onAdded={(clipId) => {
                setAdded(clipId);
                onChanged();
                refetchEpisode();
                refetchElements(); // a new location joins the library
              }} />
            <NewEpisodeButton seriesId={episode.series_id} />
          </span>
        )}
      </div>
      {can("generate") && (
        <div className="sticky top-0 z-10 rounded-lg border bg-background/95 p-2 backdrop-blur">
          <ModelPicks models={models} paid={paid} picks={known} setPicks={setPicks} />
        </div>
      )}
      {(clips ?? []).map((c) => (
        <ClipSection key={c.id} clip={c} takes={(takes ?? []).filter((t) => t.clip_id === c.id)}
          elements={[...(elements ?? [])].sort(byPart)} looks={looks ?? []}
          models={models} paid={paid} picks={known} added={c.id === added} seriesAspect={series?.aspect_ratio ?? "9:16"}
          onChanged={onChanged} />
      ))}
    </div>
  );
};
