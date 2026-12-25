// Small pieces the studio pages share.
import { Link } from "react-router-dom";
import { useDelete, useGetList, useGetOne, useNotify, type Identifier } from "ra-core";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMe } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { money, price, type Paid } from "./models";

export const pad = (n: number) => String(n).padStart(2, "0");

export const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/** How big a part an element plays (plot.element.part): main ones first. */
export const PARTS = [["main", "Main"], ["supporting", "Supporting"], ["extra", "Extra"]] as const;
const partRank = (part: string) => PARTS.findIndex(([p]) => p === part);
/** Main parts first, then by name. */
export const byPart = (a: { part: string; name: string }, b: { part: string; name: string }) =>
  partRank(a.part) - partRank(b.part) || a.name.localeCompare(b.name);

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

/** Asks before anything is sent to OpenRouter: what it is and roughly what it costs, and how much of the person's
 *  monthly limit is spent (api.member), if they have one. */
export const useConfirmSpend = () => {
  const { me } = useMe();
  const { data: mine } = useGetOne("member", { id: me?.id }, { enabled: !!me });
  const limit = mine?.monthly_limit == null ? ""
    : ` You have spent ${money(mine.spent_this_month)} of your ${money(mine.monthly_limit)} this month.`;
  return (what: string) => window.confirm(`${what}\n\nIt is paid with this workspace's OpenRouter key.${limit}`);
};

/** What this workspace has really paid per model (api.model_cost), for estimates the price list can't give. */
export const usePaid = (): Paid[] =>
  (useGetList("model_cost", { pagination: { page: 1, perPage: 1000 }, sort: { field: "id", order: "ASC" } }).data ?? []) as Paid[];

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
