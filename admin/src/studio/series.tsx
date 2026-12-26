// Series: the list, a new one, and a series' own page with its episodes, script import and cost per kept take.
// Changing, importing and deleting follow the person's role (useMe).
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { required, useDataProvider, useGetList, useGetOne, useNotify, useUpdate } from "ra-core";
import { Create, DataTable, List, NumberField, SelectInput, SimpleForm, TextInput } from "@/components/admin";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { StudioDataProvider } from "@/lib/data-provider";
import { useMe } from "@/lib/permissions";
import { money } from "./models";
import { parseScript } from "./script";
import { DeleteButton, pad, SeriesCrumbs, SeriesTabs } from "./common";

export const ASPECTS = ["9:16", "16:9", "1:1", "4:5", "3:4", "4:3", "21:9"].map((a) => ({ id: a, name: a }));

export const SeriesList = () => {
  const { can } = useMe();
  return (
    <List sort={{ field: "updated_at", order: "DESC" }} perPage={50} actions={can("edit") ? undefined : false}>
      <DataTable rowClick={(id) => `/series/${id}`} bulkActionButtons={false}>
        <DataTable.Col source="title" />
        <DataTable.Col source="aspect_ratio" label="Aspect" />
        <DataTable.Col source="episodes">
          <NumberField source="episodes" />
        </DataTable.Col>
        <DataTable.Col source="spent" render={(r) => money(r.spent)} />
      </DataTable>
    </List>
  );
};

export const SeriesCreate = () => (
  <Create redirect={(_r: unknown, id: unknown) => `series/${id}`}>
    <SimpleForm defaultValues={{ aspect_ratio: "9:16" }}>
      <TextInput source="title" validate={required()} />
      <SelectInput source="aspect_ratio" label="Aspect ratio" choices={ASPECTS} validate={required()}
        helperText="Every take of this series is made in this shape. 9:16 for phones." />
      <TextInput source="notes" multiline helperText="Genre, tone, anything to remember. Not sent to models." />
    </SimpleForm>
  </Create>
);

const ImportScript = ({ seriesId }: { seriesId: number }) => {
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
      return { error: e instanceof Error ? e.message : String(e) } as const;
    }
  }, [text]);

  const load = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) setText(await file.text());
  };

  const save = async () => {
    if (!parsed || !("ok" in parsed) || !parsed.ok) return;
    setBusy(true);
    try {
      const { number, title, script, cast, clips } = parsed.ok;
      const episode = { number, title, script, cast, clips };
      const id = await dp.importScript(seriesId, episode);
      notify(`Episode ${episode.number} imported`);
      navigate(`/episode/${id}`);
    } catch (e) {
      notify(e instanceof Error ? e.message : "The import failed", { type: "error" });
    } finally {
      setBusy(false);
    }
  };

  const ep = parsed && "ok" in parsed ? parsed.ok : null;
  const locations = ep ? new Set(ep.clips.flatMap((c) => (c.location ? [c.location.name.toLowerCase()] : []))).size : 0;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Import an episode's script</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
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
      </CardContent>
    </Card>
  );
};

const Stats = ({ seriesId }: { seriesId: number }) => {
  const { data } = useGetList("model_stats", { filter: { series_id: seriesId }, sort: { field: "spent", order: "DESC" } });
  if (!data?.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>What a kept clip costs, by model</CardTitle>
      </CardHeader>
      <CardContent>
        <table className="w-full text-sm">
          <thead className="text-left text-muted-foreground">
            <tr><th className="font-normal">Model</th><th className="font-normal">Takes</th><th className="font-normal">Kept</th>
              <th className="font-normal">Spent</th><th className="font-normal">Per kept take</th></tr>
          </thead>
          <tbody>
            {data.map((r) => (
              <tr key={r.id}><td>{r.model}</td><td>{r.takes}</td><td>{r.kept}</td><td>{money(r.spent)}</td>
                <td className="font-medium">{money(r.cost_per_kept)}</td></tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
};

/** A series' own page: its title and shape, its episodes, script import and costs. */
export const SeriesPage = () => {
  const id = Number(useParams().id);
  const { data: series, refetch } = useGetOne("series", { id });
  const { data: episodes, refetch: refetchEpisodes } = useGetList("episode", {
    filter: { series_id: id }, sort: { field: "number", order: "ASC" }, pagination: { page: 1, perPage: 500 },
  });
  const [update] = useUpdate();
  const navigate = useNavigate();
  const { can } = useMe();
  const edit = can("edit");
  if (!series) return null;
  const save = (field: string) => (e: React.FocusEvent<HTMLInputElement | HTMLSelectElement>) => {
    if (edit && e.target.value !== series[field]) {
      update("series", { id, data: { [field]: e.target.value }, previousData: series }, { onSuccess: () => refetch() });
    }
  };
  return (
    <div className="flex flex-col gap-4 py-4">
      <div className="flex flex-wrap items-center gap-3">
        <input defaultValue={series.title} onBlur={save("title")} aria-label="Title" readOnly={!edit}
          className="min-w-0 flex-1 bg-transparent text-2xl font-semibold outline-none" />
        <select defaultValue={series.aspect_ratio} onBlur={save("aspect_ratio")} onChange={save("aspect_ratio") as never}
          aria-label="Aspect ratio" disabled={!edit} className="rounded border bg-background px-2 py-1 text-sm">
          {ASPECTS.map((a) => <option key={a.id}>{a.id}</option>)}
        </select>
        <span className="text-sm text-muted-foreground" title="What OpenRouter charged for this series' takes and library images">
          spent {money(series.spent)} (takes {money(series.spent_on_takes)} · library {money(series.spent_on_library)})
        </span>
        <DeleteButton resource="series" record={series}
          what={`the series ${series.title}, with every episode, clip, take and library entry in it, and their files in the bucket`}
          onDeleted={() => navigate("/series")} />
      </div>
      <SeriesCrumbs series={series} />
      <SeriesTabs seriesId={id} active="episodes" />
      <Card>
        <CardContent>
          {episodes?.length ? (
            <table className="w-full text-sm">
              <tbody>
                {episodes.map((e) => (
                  <tr key={e.id} className="border-b last:border-0">
                    <td className="py-2 pr-4">
                      <Link to={`/episode/${e.id}`} className="font-medium hover:underline">E{pad(e.number)} {e.title}</Link>
                    </td>
                    <td className="text-muted-foreground">{e.clips_kept} of {e.clips} clips kept</td>
                    <td className="text-right text-muted-foreground">{money(e.spent)}</td>
                    <td className="w-8 text-right">
                      <DeleteButton resource="episode" record={e} what={`episode ${e.number} and its clips and takes`}
                        onDeleted={() => refetchEpisodes()} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-sm text-muted-foreground">No episodes yet{edit ? ": import a script below" : ""}.</p>
          )}
        </CardContent>
      </Card>
      {edit && <ImportScript seriesId={id} />}
      <Stats seriesId={id} />
    </div>
  );
};
