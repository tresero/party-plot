// The home screen: the workspace's series, and what's missing before anything can be generated.
import { Link } from "react-router-dom";
import { useGetList, useGetOne } from "ra-core";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useMe } from "@/lib/permissions";
import { money } from "@/studio/models";

export const Dashboard = () => {
  const { me, can } = useMe();
  const { data: ws } = useGetOne("workspace", { id: me?.workspace_id }, { enabled: !!me?.workspace_id });
  const { data: series } = useGetList("series", { sort: { field: "updated_at", order: "DESC" }, pagination: { page: 1, perPage: 20 } });
  if (me && !me.workspace_id) {
    return (
      <div className="flex flex-col gap-4 py-4">
        <h1 className="text-xl font-semibold">Party Plot</h1>
        <p className="text-sm text-muted-foreground">
          You aren't in any workspace yet.{me.platform_admin ? " Start one under All workspaces." : " Ask its owner to invite you."}
        </p>
      </div>
    );
  }
  const missing = ws ? [!ws.has_openrouter_key && "an OpenRouter key to pay for generations", !ws.has_storage && "a bucket to keep the files in"].filter(Boolean) : [];
  return (
    <div className="flex flex-col gap-4 py-4">
      <h1 className="text-xl font-semibold">{ws?.name ?? "Party Plot"}</h1>
      {missing.length > 0 && (
        <Card className="border-amber-500">
          <CardContent className="flex items-center justify-between gap-4 text-sm">
            <p>
              Nothing can be generated until this workspace has {missing.join(" and ")}.
              {can("settings") ? "" : " Someone who manages its settings can add them."}
            </p>
            {can("settings") && <Button render={<Link to="/settings" />}>Settings</Button>}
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
        {can("edit") && (
          <Link to="/series/create">
            <Card className="border-dashed hover:border-primary">
              <CardHeader>
                <CardTitle>New series</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-muted-foreground">Then import an episode's script.</CardContent>
            </Card>
          </Link>
        )}
      </div>
    </div>
  );
};
