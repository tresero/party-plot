// Small pieces the studio pages share.
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";

export const pad = (n: number) => String(n).padStart(2, "0");

export const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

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
