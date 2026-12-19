// Running the server (platform admins only, api.all_workspaces and api.account in db/migrations/006-people.sql):
// every workspace and account, to start a workspace for someone, turn an account off, or delete either. A platform
// admin never sees inside a workspace they are not a member of.
import { useState } from "react";
import { useDataProvider, useGetList, useNotify, useUpdate, type RaRecord } from "ra-core";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { PasskeyInvite, StudioDataProvider } from "@/lib/data-provider";
import { useMe } from "@/lib/permissions";
import { InviteLink } from "@/people";
import { DeleteButton, errorText } from "@/studio/common";

const all = { page: 1, perPage: 1000 };
const date = (v: string | null) => (v ? new Date(v).toLocaleDateString() : "never");

const NewWorkspace = ({ onAdded }: { onAdded: () => void }) => {
  const dp = useDataProvider<StudioDataProvider>();
  const notify = useNotify();
  const [invite, setInvite] = useState<PasskeyInvite | null>(null);
  const add = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    try {
      const added = await dp.createWorkspace(String(f.get("name")), String(f.get("email")), String(f.get("owner")));
      setInvite(added.invite);
      if (!added.invite) notify("Started: they already have a passkey and will find it in their list");
      form.reset();
      onAdded();
    } catch (err) {
      notify(errorText(err, "Could not start it"), { type: "error" });
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Start a workspace</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          For someone with their own studio: they own it, invite their own people, and bring their own OpenRouter key
          and bucket.
        </p>
        <form onSubmit={add} className="flex flex-wrap gap-2">
          <Input name="name" placeholder="Workspace name" required className="w-52" />
          <Input name="email" type="email" placeholder="Owner's email" required className="w-60" />
          <Input name="owner" placeholder="Owner's name" required className="w-44" />
          <Button type="submit">Start</Button>
        </form>
        {invite && <InviteLink invite={invite} />}
      </CardContent>
    </Card>
  );
};

export const WorkspacesPage = () => {
  const { data, refetch } = useGetList("all_workspaces", { sort: { field: "name", order: "ASC" }, pagination: all });
  return (
    <div className="flex max-w-5xl flex-col gap-4 py-4">
      <h1 className="text-xl font-semibold">All workspaces</h1>
      <NewWorkspace onAdded={refetch} />
      <Card>
        <CardContent>
          <table className="w-full text-sm">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="font-normal">Workspace</th><th className="font-normal">People</th>
                <th className="font-normal">Managed by</th><th className="font-normal">Started</th><th />
              </tr>
            </thead>
            <tbody>
              {(data ?? []).map((w) => (
                <tr key={w.id} className="border-b last:border-0">
                  <td className="py-2 font-medium">{w.name}</td>
                  <td>{w.members}</td>
                  <td>{w.managers.join(", ")}</td>
                  <td>{date(w.created_at)}</td>
                  <td className="text-right">
                    <DeleteButton resource="all_workspaces" record={w} allowed onDeleted={refetch}
                      what={`the workspace ${w.name}, with every series, take and setting in it (its files stay in its bucket)`} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
};

const AccountRow = ({ account, onChanged }: { account: RaRecord; onChanged: () => void }) => {
  const dp = useDataProvider<StudioDataProvider>();
  const notify = useNotify();
  const [update] = useUpdate();
  const { me } = useMe();
  const [invite, setInvite] = useState<PasskeyInvite | null>(null);
  const onError = (e: unknown) => {
    notify(errorText(e, "Could not save"), { type: "error" });
    onChanged();
  };
  const toggle = (field: "platform_admin" | "active") =>
    update("account", { id: account.id, data: { ...account, [field]: !account[field] }, previousData: account },
      { mutationMode: "pessimistic", onSuccess: onChanged, onError });
  const act = async (f: () => Promise<unknown>) => {
    try {
      await f();
      onChanged();
    } catch (e) {
      onError(e);
    }
  };
  const removePasskeys = () => {
    if (!window.confirm(`Remove ${account.email}'s ${account.passkeys} passkey(s)? They sign in again only with a new link.`)) return;
    act(() => dp.removePasskeys(String(account.id)));
  };
  return (
    <>
      <tr className="border-b last:border-0">
        <td className="py-2 pr-4">
          <div className="font-medium">{account.name}</div>
          <div className="text-xs text-muted-foreground">{account.email}</div>
        </td>
        <td>{account.workspaces.join(", ") || "none"}</td>
        <td>{account.passkeys}</td>
        <td>{date(account.last_login)}</td>
        <td>
          <input type="checkbox" checked={account.platform_admin} onChange={() => toggle("platform_admin")}
            aria-label={`${account.email} is a platform admin`} />
        </td>
        <td>
          <input type="checkbox" checked={account.active} onChange={() => toggle("active")} disabled={account.id === me?.id}
            aria-label={`${account.email} can sign in`} />
        </td>
        <td className="text-right whitespace-nowrap">
          <Button size="xs" variant="outline" onClick={() => act(async () => setInvite(await dp.accountInviteLink(String(account.id))))}
            title="A link to make a passkey, say for a new device or a lost one">
            New link
          </Button>
          {account.passkeys > 0 && <Button size="xs" variant="ghost" onClick={removePasskeys}>Remove passkeys</Button>}
          {account.id !== me?.id && (
            <DeleteButton resource="account" record={account} allowed onDeleted={onChanged}
              what={`${account.email}'s account (they are taken out of every workspace; what they made stays)`} />
          )}
        </td>
      </tr>
      {invite && (
        <tr>
          <td colSpan={7} className="pb-3"><InviteLink invite={invite} /></td>
        </tr>
      )}
    </>
  );
};

export const AccountsPage = () => {
  const { data, refetch } = useGetList("account", { sort: { field: "email", order: "ASC" }, pagination: all });
  return (
    <div className="flex max-w-6xl flex-col gap-4 py-4">
      <h1 className="text-xl font-semibold">Accounts</h1>
      <p className="text-sm text-muted-foreground">
        Everyone who can sign in to this server. People are added by inviting them to a workspace (People) or by
        starting one for them (All workspaces). Turning an account off stops it at once.
      </p>
      <Card>
        <CardContent>
          <table className="w-full text-sm">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="font-normal">Person</th><th className="font-normal">Workspaces</th>
                <th className="font-normal">Passkeys</th><th className="font-normal">Last sign-in</th>
                <th className="font-normal">Platform admin</th><th className="font-normal">Can sign in</th><th />
              </tr>
            </thead>
            <tbody>
              {(data ?? []).map((a) => <AccountRow key={a.id} account={a} onChanged={refetch} />)}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
};
