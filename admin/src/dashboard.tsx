// The home screen: the workspace's series, and what's missing before anything can be generated.
import { Link } from "react-router-dom";
import { useGetIdentity, useGetList } from "ra-core";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { money } from "@/studio/models";

export const Dashboard = () => {
  const { data: identity } = useGetIdentity();
  const superadmin = identity?.role === "partyplot_superadmin";
  const { data: series } = useGetList("series", { sort: { field: "updated_at", order: "DESC" }, pagination: { page: 1, perPage: 20 } });
  const { data: storage, isPending } = useGetList("storage", { pagination: { page: 1, perPage: 1 } }, { enabled: superadmin });
  return (
    <div className="flex flex-col gap-4 py-4">
      <h1 className="text-xl font-semibold">{identity?.workspace ?? "Party Plot"}</h1>
      {superadmin && !isPending && !storage?.length && (
        <Card className="border-amber-500">
          <CardContent className="flex items-center justify-between gap-4 text-sm">
            <p>
              Set up storage first: takes and library images go to this workspace's own S3 bucket. Nothing can be
              generated until it has one.
            </p>
            <Button render={<Link to="/storage" />}>Storage</Button>
          </CardContent>
        </Card>
      )}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {(series ?? []).map((s) => (
          <Link key={s.id} to={`/series/${s.id}`}>
            <Card className="hover:border-primary">
              <CardHeader>
                <CardTitle>{s.title}</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-muted-foreground">
                {s.aspect_ratio} · {s.episodes} episode{s.episodes === 1 ? "" : "s"} · spent {money(s.spent)}
              </CardContent>
            </Card>
          </Link>
        ))}
        <Link to="/series/create">
          <Card className="border-dashed hover:border-primary">
            <CardHeader>
              <CardTitle>New series</CardTitle>
            </CardHeader>
            <CardContent className="text-sm text-muted-foreground">Then import an episode's script.</CardContent>
          </Card>
        </Link>
      </div>
    </div>
  );
};
