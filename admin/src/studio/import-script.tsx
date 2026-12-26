// Scripts in: an episode's whole script (on the series page, and "New episode" on an episode's), and one more clip's
// ("Add another clip"). Importing a revised draft updates the clips and keeps their takes.
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useDataProvider, useGetList, useNotify } from "ra-core";
import { FilePlus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ParsedEpisode, StudioDataProvider } from "@/lib/data-provider";
import { errorText, pad } from "./common";
import { notKnown, parseClip, parseScript } from "./script";

/** What to look at before saving: who the library doesn't have (add them, or save without them), and clips with no
 *  place. label is the save button's, e.g. "Import". */
const Checks = ({ unknown, noPlace, busy, label, save }: {
  unknown: string[]; noPlace: string | null; busy: boolean; label: string; save: (addNew: boolean) => void;
}) => (
  <>
    {noPlace && (
      <p className="rounded border border-amber-500/50 bg-amber-500/10 p-2 text-sm">
        No location: {noPlace}. Add one to the script, or pick it on the clip afterwards.
      </p>
    )}
    {unknown.length > 0 ? (
      <div className="flex flex-col gap-2 rounded border border-amber-500/50 bg-amber-500/10 p-2 text-sm">
        <p>Not in the library: <strong>{unknown.join(", ")}</strong>.</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy} onClick={() => save(true)}>Add them to the library and {label.toLowerCase()}</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => save(false)}>{label} without them</Button>
        </div>
      </div>
    ) : (
      <div><Button type="button" disabled={busy} onClick={() => save(false)}>{label}</Button></div>
    )}
  </>
);

/** The series' characters, by name. */
const useCharacters = (seriesId: number) => {
  const { data } = useGetList("element", { filter: { series_id: seriesId }, pagination: { page: 1, perPage: 1000 }, sort: { field: "name", order: "ASC" } });
  return useMemo(() => (data ?? []).filter((e) => e.kind === "character").map((e) => e.name as string), [data]);
};

const lowerSet = (names: string[]) => new Set(names.map((n) => n.toLowerCase()));

/** Paste or open a script, see what it holds, import it and go to its episode. */
export const ImportScript = ({ seriesId, onImported }: { seriesId: number; onImported?: () => void }) => {
  const dp = useDataProvider<StudioDataProvider>();
  const notify = useNotify();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const library = useCharacters(seriesId);
  const parsed = useMemo(() => {
    if (!text.trim()) return null;
    try {
      return { ok: parseScript(text, library) } as const;
    } catch (e) {
      return { error: errorText(e, String(e)) } as const;
    }
  }, [text, library]);

  const load = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) setText(await file.text());
  };

  const ep = parsed && "ok" in parsed ? parsed.ok : null;
  const unknown = ep ? notKnown(ep.clips.flatMap((c) => c.characters), [...ep.cast.map((c) => c.name), ...library]) : [];
  const noPlace = ep?.clips.filter((c) => !c.location).map((c) => `C${pad(c.number)}`) ?? [];
  // Everyone a clip keeps must be in the cast sent, so the import finds them: the library's by name (its descriptions
  // stay), and the new ones if they are added.
  const save = async (addNew: boolean) => {
    if (!ep) return;
    setBusy(true);
    try {
      const { number, title, script } = ep;
      const dropped = lowerSet(addNew ? [] : unknown);
      const clips = ep.clips.map((c) => ({ ...c, characters: c.characters.filter((n) => !dropped.has(n.toLowerCase())) }));
      const inCast = lowerSet(ep.cast.map((c) => c.name));
      const extra = notKnown(clips.flatMap((c) => c.characters), [...inCast]).map((name) => ({ name, description: "" }));
      const cast: ParsedEpisode["cast"] = [...ep.cast, ...extra];
      const id = await dp.importScript(seriesId, { number, title, script, cast, clips });
      notify(`Episode ${number} imported`);
      setText("");
      onImported?.();
      navigate(`/episode/${id}`);
    } catch (e) {
      notify(errorText(e, "The import failed"), { type: "error" });
    } finally {
      setBusy(false);
    }
  };

  const locations = ep ? new Set(ep.clips.flatMap((c) => (c.location ? [c.location.name.toLowerCase()] : []))).size : 0;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        Paste reading copy in the vertical-microdrama-script format, or open the file. Importing a revised draft
        updates the clips and keeps their takes; the cast and locations go into the library.
      </p>
      <Input type="file" accept=".txt,.md,text/plain,text/markdown" onChange={load} />
      <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={8} placeholder="SERIES — EPISODE 1: TITLE …" />
      {parsed && "error" in parsed && <p className="text-sm text-destructive">{parsed.error}</p>}
      {ep && (
        <p className="text-sm">
          Episode {ep.number}: <strong>{ep.title}</strong> · {ep.clips.length} clip{ep.clips.length === 1 ? "" : "s"} ·{" "}
          {ep.cast.length} character{ep.cast.length === 1 ? "" : "s"} · {locations} location{locations === 1 ? "" : "s"}
        </p>
      )}
      {ep && (
        <Checks unknown={unknown} busy={busy} label="Import" save={save}
          noPlace={noPlace.length ? `${noPlace.join(", ")} ${noPlace.length === 1 ? "has" : "have"} no place line (INT./EXT.)` : null} />
      )}
    </div>
  );
};

/** "New episode" on an episode's page: the same import, in a dialog. */
export const NewEpisodeButton = ({ seriesId }: { seriesId: number }) => {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" variant="outline" />}>
        <FilePlus /> New episode
      </DialogTrigger>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import an episode's script</DialogTitle>
        </DialogHeader>
        <ImportScript seriesId={seriesId} onImported={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
};

/** "Add another clip" on an episode's page: paste its script, see what was read, add it after the last clip. */
export const AddClipButton = ({ seriesId, episodeId, next, locations, lastDuration, onAdded }: {
  seriesId: number; episodeId: number; next: number; locations: string[]; lastDuration: number | null;
  onAdded: (clipId: number) => void;
}) => {
  const characters = useCharacters(seriesId);
  const dp = useDataProvider<StudioDataProvider>();
  const notify = useNotify();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const parsed = useMemo(() => {
    if (!text.trim()) return null;
    try {
      const clip = parseClip(text, characters, next);
      return { ok: { ...clip, duration: clip.duration ?? lastDuration ?? 25 } } as const;
    } catch (e) {
      return { error: errorText(e, String(e)) } as const;
    }
  }, [text, characters, next, lastDuration]);
  const clip = parsed && "ok" in parsed ? parsed.ok : null;
  const newPlace = clip?.location && !locations.some((l) => l.toLowerCase() === clip.location!.name.toLowerCase());
  const unknown = clip ? notKnown(clip.characters, characters) : [];

  const save = async (addNew: boolean) => {
    if (!clip) return;
    setBusy(true);
    try {
      const { title, duration, prompt, location, characters: inClip, cast } = clip;
      const dropped = lowerSet(addNew ? [] : unknown);
      const id = await dp.addClip(episodeId, {
        title, duration, prompt, location, characters: inClip.filter((n) => !dropped.has(n.toLowerCase())),
        cast: addNew ? unknown.map((name) => ({ name, description: cast.find((c) => c.name.toLowerCase() === name.toLowerCase())?.description ?? "" })) : [],
      });
      setText("");
      setOpen(false);
      onAdded(id);
    } catch (e) {
      notify(errorText(e, "Could not add the clip"), { type: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" variant="outline" />}>
        <Plus /> Add another clip
      </DialogTrigger>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Add another clip</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          Paste the clip's script in the vertical-microdrama-script format: its CLIP line (for the title and length),
          place line, action and dialogue. It goes after the last clip.
        </p>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={12} autoFocus
          placeholder={"CLIP — BRADY CALLS IT — (about 25 s)\nINT. VELVET LOUNGE — BAR — NIGHT\n…"} />
        {parsed && "error" in parsed && <p className="text-sm text-destructive">{parsed.error}</p>}
        {clip && (
          <p className="text-sm">
            Clip {next}: <strong>{clip.title}</strong> · {clip.duration} s ·{" "}
            {clip.characters.length ? clip.characters.join(", ") : "no one"}
            {clip.location && <> · {clip.location.name}{newPlace && " (new to the library)"}</>}
          </p>
        )}
        {clip && (
          <Checks unknown={unknown} busy={busy} label={`Add clip ${next}`} save={save}
            noPlace={clip.location ? null : "this clip has no place line (INT./EXT.)"} />
        )}
      </DialogContent>
    </Dialog>
  );
};
