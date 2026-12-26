// Importing an episode's script: on the series page, and from an episode in a dialog ("New episode"), so a new one
// never means leaving the episode. Importing a revised draft updates the clips and keeps their takes.
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useDataProvider, useNotify } from "ra-core";
import { FilePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { StudioDataProvider } from "@/lib/data-provider";
import { errorText } from "./common";
import { parseScript } from "./script";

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
