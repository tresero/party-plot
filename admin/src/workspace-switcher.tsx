// The workspace being worked in, at the top of every screen, with the person's role in it. Someone in more than one
// picks another here (api.switch_workspace); the list is theirs, from api.me.
import { useState } from "react";
import { useNotify } from "ra-core";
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
import { useMe } from "@/lib/permissions";

export const WorkspaceSwitcher = () => {
  const { me } = useMe();
  const notify = useNotify();
  const [busy, setBusy] = useState(false);

  if (!me) return null;
  const current = me.workspaces.find((w) => w.id === me.workspace_id);
  const label = (
    <>
      <Clapperboard className="size-4" />
      <span className="font-medium">{current?.name ?? "No workspace"}</span>
      {current && <span className="text-xs text-muted-foreground">{current.role}</span>}
    </>
  );
  if (me.workspaces.length < 2) return <div className="flex items-center gap-2 text-sm">{label}</div>;

  const pick = async (id: number) => {
    if (id === me.workspace_id) return;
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
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Work in</DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        {me.workspaces.map((w) => (
          <DropdownMenuItem key={w.id} onClick={() => pick(w.id)} className="cursor-pointer">
            <Check className={w.id === me.workspace_id ? "size-4" : "size-4 invisible"} />
            <span className="flex-1">{w.name}</span>
            <span className="text-xs text-muted-foreground">{w.role}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
