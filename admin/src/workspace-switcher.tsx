// The workspace being worked in, at the top of every screen. The superadmin picks another here (api.switch_workspace);
// an editor sees their own workspace's name only.
import { useState } from "react";
import { useGetIdentity, useGetList, useNotify } from "ra-core";
import { Clapperboard, Check, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { switchWorkspace } from "@/lib/auth-provider";

export const WorkspaceSwitcher = () => {
  const { data: identity } = useGetIdentity();
  const superadmin = identity?.role === "partyplot_superadmin";
  const { data: workspaces } = useGetList("workspace", { sort: { field: "name", order: "ASC" }, pagination: { page: 1, perPage: 100 } }, { enabled: superadmin });
  const notify = useNotify();
  const [busy, setBusy] = useState(false);

  if (!identity) return null;
  const label = (
    <>
      <Clapperboard className="size-4" />
      <span className="font-medium">{identity.workspace ?? "No workspace"}</span>
    </>
  );
  if (!superadmin) return <div className="flex items-center gap-2 text-sm">{label}</div>;

  const pick = async (id: number) => {
    if (id === identity.workspaceId) return;
    setBusy(true);
    try {
      await switchWorkspace(id);
    } catch (e) {
      notify(e instanceof Error ? e.message : "Could not switch", { type: "error" });
      setBusy(false);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" disabled={busy} aria-label="Workspace" />}>
        {label}
        <ChevronDown className="size-4 opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Work in</DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        {(workspaces ?? []).map((c) => (
          <DropdownMenuItem key={c.id} onClick={() => pick(c.id)} className="cursor-pointer">
            <Check className={c.id === identity.workspaceId ? "size-4" : "size-4 invisible"} />
            {c.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
