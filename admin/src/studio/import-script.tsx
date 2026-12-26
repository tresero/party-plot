// Scripts in: an episode's whole script (on the series page, and "New episode" on an episode's), and one more clip's
// ("Add another clip"). Importing a revised draft updates the clips and keeps their takes.
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useDataProvider, useNotify } from "ra-core";
import { FilePlus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { StudioDataProvider } from "@/lib/data-provider";
import { errorText } from "./common";
import { parseClip, parseScript } from "./script";

/** Paste or open a script, see what it holds, import it and go to its episode. */
export const ImportScript = ({ seriesId, onImported }: { seriesId: number; onImported?: () => void }) => {
  const dp = useDataProvider<StudioDataProvider>();
  const notify = useNotify();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const parsed = useMemo(() => {
    if (!text.trim()) return null;
    try {
      return { ok: parseScript(text) } as const;
    } catch (e) {
      return { error: errorText(e, String(e)) } as const;
    }
  }, [text]);

  const load = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) setText(await file.text());
  };

  const ep = parsed && "ok" in parsed ? parsed.ok : null;
  const save = async () => {
    if (!ep) return;
    setBusy(true);
    try {
      const { number, title, script, cast, clips } = ep;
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
      <div>
        <Button type="button" disabled={!ep || busy} onClick={save}>Import</Button>
      </div>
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
export const AddClipButton = ({ episodeId, next, characters, locations, lastDuration, onAdded }: {
  episodeId: number; next: number; characters: string[]; locations: string[]; lastDuration: number | null;
  onAdded: (clipId: number) => void;
}) => {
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

  const save = async () => {
    if (!clip) return;
    setBusy(true);
    try {
      const id = await dp.addClip(episodeId, clip);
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
            {clip.characters.length ? clip.characters.join(", ") : "no one from the library"}
            {clip.location && <> · {clip.location.name}{newPlace && " (new to the library)"}</>}
          </p>
        )}
        <div>
          <Button type="button" disabled={!clip || busy} onClick={save}>Add clip {next}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};
