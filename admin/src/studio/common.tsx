// Small pieces the studio pages share.
import { Link } from "react-router-dom";
import { useEffect, useState } from "react";
import { useDelete, useGetList, useNotify, type Identifier } from "ra-core";
import { Trash2 } from "lucide-react";
import { Breadcrumb } from "@/components/admin/breadcrumb";
import { Button } from "@/components/ui/button";
import { useMe } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { price, roughly, took, typicalSeconds, type Paid } from "./models";

export const pad = (n: number) => String(n).padStart(2, "0");

export const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/** How big a part an element plays (plot.element.part): main ones first. */
export const PARTS = [["main", "Main"], ["supporting", "Supporting"], ["extra", "Extra"]] as const;
const partRank = (part: string) => PARTS.findIndex(([p]) => p === part);
/** Main parts first, then by name. */
export const byPart = (a: { part: string; name: string }, b: { part: string; name: string }) =>
  partRank(a.part) - partRank(b.part) || a.name.localeCompare(b.name);

/** The trail in the header bar, Home › Series › the series › page, where each crumb but the last links back. Without
 *  page, the series is the last crumb. */
export const SeriesCrumbs = ({ series, page }: { series: { id: Identifier; title: string }; page?: string }) => {
  const link = (to: string, label: string) => (
    <Breadcrumb.Item key={to}><Link to={to} className="hover:text-foreground">{label}</Link></Breadcrumb.Item>
  );
  const here = (label: string) => <Breadcrumb.PageItem key="here">{label}</Breadcrumb.PageItem>;
  return (
    <Breadcrumb>
      {[link("/", "Home"), link("/series", "Series"),
        ...(page ? [link(`/series/${series.id}`, series.title), here(page)] : [here(series.title)])]}
    </Breadcrumb>
  );
};

export const SeriesTabs = ({ seriesId, active }: { seriesId: number; active: "episodes" | "library" }) => (
  <nav className="flex gap-4 border-b text-sm">
    {([["episodes", `/series/${seriesId}`, "Episodes"], ["library", `/series/${seriesId}/library`, "Library"]] as const).map(
      ([key, to, label]) => (
        <Link key={key} to={to}
          className={cn("-mb-px border-b-2 px-1 pb-2", active === key ? "border-primary font-medium" : "border-transparent text-muted-foreground")}>
          {label}
        </Link>
      ),
    )}
  </nav>
);

/** Native select styled like the kit's inputs: simple and dependable for short lists. */
export const NativeSelect = ({ className, ...props }: React.ComponentProps<"select">) => (
  <select {...props} className={cn("h-8 rounded-md border bg-background px-2 text-sm", className)} />
);

/** Deletes a record after asking; shown only when allowed (by default: the person's role has the delete
 *  permission). what names it in the question, e.g. "the take v3". */
export const DeleteButton = ({ resource, record, what, allowed, onDeleted }: {
  resource: string; record: Record<string, unknown>; what: string; allowed?: boolean; onDeleted: () => void;
}) => {
  const { can } = useMe();
  const notify = useNotify();
  const [remove, { isPending }] = useDelete();
  if (!(allowed ?? can("delete"))) return null;
  const go = () => {
    if (!window.confirm(`Delete ${what}? This can't be undone.`)) return;
    remove(resource, { id: record.id as Identifier, previousData: record },
      { onSuccess: onDeleted, onError: (e) => notify(errorText(e, "Could not delete it"), { type: "error" }) });
  };
  return (
    <Button size="xs" variant="ghost" onClick={go} disabled={isPending} title={`Delete ${what}`} aria-label={`Delete ${what}`}>
      <Trash2 />
    </Button>
  );
};

/** What this workspace has really paid per model (api.model_cost), for estimates the price list can't give. */
export const usePaid = (): Paid[] =>
  (useGetList("model_cost", { pagination: { page: 1, perPage: 1000 }, sort: { field: "id", order: "ASC" } }).data ?? []) as Paid[];

/** The time now, again every `every` ms while it is set. */
const useNow = (every: number | null) => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!every) return;
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
};

/** How long a render takes, for takes and library images alike. Ended: "took 2m 14s" (render_seconds). Running (since
 *  startedAt): about how long is left, from how long renders like it usually take here (api.model_cost), or, before
 *  one has been timed, how long so far. */
export const RenderTime = ({ seconds, startedAt, like, className }: {
  seconds?: number | null;
  startedAt?: string | null;
  like?: { kind: Paid["kind"]; model: string; resolution?: string | null; length?: number | null };
  className?: string;
}) => {
  const paid = usePaid();
  const running = seconds == null && !!startedAt;
  const now = useNow(running ? 15_000 : null);
  const style = cn("text-muted-foreground", className);
  if (seconds != null) return <span className={style} title="How long it took, from Generate to done">took {took(seconds)}</span>;
  if (!running) return null;
  const soFar = Math.max(0, (now - Date.parse(startedAt)) / 1000);
  const usual = like ? typicalSeconds(paid, like.kind, like.model, like.resolution, like.length) : null;
  if (usual == null) {
    return <span className={style} title="Nothing like it has been timed here yet, so no estimate">{roughly(soFar)} so far</span>;
  }
  const left = usual - soFar;
  return (
    <span className={style} title={`Renders like this usually take about ${roughly(usual)} here`}>
      {left > 60 ? `about ${roughly(left)} left` : left > 0 ? "about a minute left" : `longer than usual (${roughly(usual)})`}
    </span>
  );
};

/** What something cost (what OpenRouter charged), with its estimate beside it; while it is being made, the estimate. */
export const Cost = ({ cost, estimate, done, className }: {
  cost?: number | null; estimate?: number | null; done: boolean; className?: string;
}) => {
  if (!done) return estimate == null ? null : <span className={cn("text-muted-foreground", className)} title="Estimated">≈ {price(estimate)}</span>;
  return (
    <span className={className}
      title={`What OpenRouter charged${cost == null ? ": not known (yet)" : ""}${estimate == null ? "" : `; estimated ${price(estimate)}`}`}>
      {cost == null ? "—" : price(cost)}
      {estimate != null && <span className="text-muted-foreground"> · est. {price(estimate)}</span>}
    </span>
  );
};
