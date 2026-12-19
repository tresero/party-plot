// People: who works in this workspace, with which role and monthly spending limit, and the roles themselves, each a
// set of permissions from the one list (api.permission). Everyone can see them; changing them needs the members
// permission (db/migrations/006-people.sql). Nobody signs up: they are invited, and sign in with a passkey made from
// the link.
import { useState } from "react";
import { useCreate, useDataProvider, useGetList, useNotify, useUpdate, type RaRecord } from "ra-core";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { PasskeyInvite, StudioDataProvider } from "@/lib/data-provider";
import { useMe } from "@/lib/permissions";
import { DeleteButton, errorText, NativeSelect } from "@/studio/common";
import { money } from "@/studio/models";

const all = { page: 1, perPage: 1000 };

/** A sign-in link to send someone, with a Copy button. */
export const InviteLink = ({ invite }: { invite: PasskeyInvite }) => {
  const notify = useNotify();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-2">
        <Input readOnly value={invite.url} aria-label="Sign-in link" onFocus={(e) => e.currentTarget.select()} />
        <Button type="button" onClick={() => navigator.clipboard?.writeText(invite.url).then(() => notify("Link copied"))}>
          Copy
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Send this to them yourself. It works once, until {new Date(invite.expires_at).toLocaleString()}, to make a
        passkey; a new link replaces it.
      </p>
    </div>
  );
};

/** A limit field: empty means no limit. */
const limitOf = (v: string) => (v.trim() === "" ? null : Number(v));

const MemberRow = ({ member, roles, manage, onChanged }: {
  member: RaRecord; roles: RaRecord[]; manage: boolean; onChanged: () => void;
}) => {
  const dp = useDataProvider<StudioDataProvider>();
  const notify = useNotify();
  const [invite, setInvite] = useState<PasskeyInvite | null>(null);
  const act = async (f: () => Promise<unknown>) => {
    try {
      await f();
      onChanged();
    } catch (e) {
      notify(errorText(e, "Could not save"), { type: "error" });
      onChanged();
    }
  };
  const set = (roleId: number, limit: number | null) => act(() => dp.setMember(String(member.id), roleId, limit));
  const remove = () => {
    if (!window.confirm(`Take ${member.name || member.email} out of this workspace? Their account and what they made stay.`)) return;
    act(() => dp.removeMember(String(member.id)));
  };
  return (
    <>
      <tr className="border-b last:border-0">
        <td className="py-2 pr-4">
          <div className="font-medium">{member.name}</div>
          <div className="text-xs text-muted-foreground">{member.email}</div>
        </td>
        <td>
          {manage ? (
            <NativeSelect value={member.role_id} aria-label="Role"
              onChange={(e) => set(Number(e.target.value), member.monthly_limit)}>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </NativeSelect>
          ) : roles.find((r) => r.id === member.role_id)?.name}
        </td>
        <td>
          {manage ? (
            <Input type="number" min={0} step="0.01" defaultValue={member.monthly_limit ?? ""} placeholder="no limit"
              aria-label="Monthly limit in dollars" className="h-8 w-28"
              onBlur={(e) => limitOf(e.target.value) !== member.monthly_limit && set(member.role_id, limitOf(e.target.value))} />
          ) : member.monthly_limit == null ? "no limit" : money(member.monthly_limit)}
        </td>
        <td>{money(member.spent_this_month)}</td>
        <td className="text-right whitespace-nowrap">
          {member.invited && <span className="mr-2 text-xs text-muted-foreground">hasn't signed in yet</span>}
          {manage && member.invited && (
            <Button size="xs" variant="outline"
              onClick={() => act(async () => setInvite(await dp.memberInviteLink(String(member.id))))}>
              New link
            </Button>
          )}
          {manage && <Button size="xs" variant="ghost" onClick={remove}>Remove</Button>}
        </td>
      </tr>
      {invite && (
        <tr>
          <td colSpan={5} className="pb-3"><InviteLink invite={invite} /></td>
        </tr>
      )}
    </>
  );
};

const Invite = ({ roles, onAdded }: { roles: RaRecord[]; onAdded: () => void }) => {
  const dp = useDataProvider<StudioDataProvider>();
  const notify = useNotify();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [roleId, setRoleId] = useState<number | null>(null);
  const [limit, setLimit] = useState("");
  const [invite, setInvite] = useState<PasskeyInvite | null>(null);
  const role = roleId ?? roles.find((r) => r.name === "Editor")?.id ?? roles[0]?.id;
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const added = await dp.inviteMember(email, name, Number(role), limitOf(limit));
      setInvite(added.invite);
      if (!added.invite) notify(`${email} already has a passkey: this workspace is now in their list`);
      setEmail("");
      setName("");
      setLimit("");
      onAdded();
    } catch (err) {
      notify(errorText(err, "Could not invite them"), { type: "error" });
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Invite someone</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <form onSubmit={add} className="flex flex-wrap items-end gap-2">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" required className="w-60" />
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" required className="w-44" />
          <NativeSelect value={role} onChange={(e) => setRoleId(Number(e.target.value))} aria-label="Role">
            {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </NativeSelect>
          <Input type="number" min={0} step="0.01" value={limit} onChange={(e) => setLimit(e.target.value)}
            placeholder="Monthly limit $" aria-label="Monthly limit in dollars" className="w-36" />
          <Button type="submit">Invite</Button>
        </form>
        {invite && <InviteLink invite={invite} />}
      </CardContent>
    </Card>
  );
};

const Roles = ({ roles, manage, onChanged }: { roles: RaRecord[]; manage: boolean; onChanged: () => void }) => {
  const { data: permissions } = useGetList("permission", { sort: { field: "position", order: "ASC" }, pagination: all });
  const [update] = useUpdate();
  const [create] = useCreate();
  const notify = useNotify();
  const [name, setName] = useState("");
  const onError = (e: unknown) => {
    notify(errorText(e, "Could not save"), { type: "error" });
    onChanged();
  };
  const save = (role: RaRecord, data: Record<string, unknown>) =>
    update("role", { id: role.id, data: { ...role, ...data }, previousData: role }, { onSuccess: onChanged, onError });
  const toggle = (role: RaRecord, p: string) =>
    save(role, { permissions: role.permissions.includes(p) ? role.permissions.filter((x: string) => x !== p) : [...role.permissions, p] });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Roles</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          Everyone can see the workspace. A role adds what its people may do.
        </p>
        <table className="w-full text-sm">
          <thead className="text-left text-muted-foreground">
            <tr>
              <th className="font-normal">Role</th>
              {(permissions ?? []).map((p) => <th key={p.id} className="font-normal" title={p.description}>{p.id}</th>)}
              <th className="font-normal">People</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {roles.map((r) => (
              <tr key={r.id} className="border-b last:border-0">
                <td className="py-2 pr-4">
                  {manage ? (
                    <Input defaultValue={r.name} aria-label="Role name" className="h-8 w-36"
                      onBlur={(e) => e.target.value.trim() !== r.name && save(r, { name: e.target.value })} />
                  ) : r.name}
                </td>
                {(permissions ?? []).map((p) => (
                  <td key={p.id}>
                    <input type="checkbox" checked={r.permissions.includes(p.id)} disabled={!manage} title={p.description}
                      aria-label={`${r.name}: ${p.id}`} onChange={() => toggle(r, String(p.id))} />
                  </td>
                ))}
                <td>{r.members}</td>
                <td className="text-right">
                  <DeleteButton resource="role" record={r} what={`the role ${r.name}`} onDeleted={onChanged}
                    allowed={manage && r.members === 0} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {manage && (
          <form className="flex gap-2" onSubmit={(e) => {
            e.preventDefault();
            create("role", { data: { name, permissions: [] } }, { onSuccess: () => { setName(""); onChanged(); }, onError });
          }}>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="New role" required className="w-48" />
            <Button type="submit" variant="outline">Add</Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
};

export const PeoplePage = () => {
  const { can } = useMe();
  const manage = can("members");
  const { data: members, refetch: refetchMembers } = useGetList("member", { sort: { field: "name", order: "ASC" }, pagination: all });
  const { data: roles, refetch: refetchRoles } = useGetList("role", { sort: { field: "name", order: "ASC" }, pagination: all });
  const refetch = () => {
    refetchMembers();
    refetchRoles();
  };
  return (
    <div className="flex max-w-5xl flex-col gap-4 py-4">
      <h1 className="text-xl font-semibold">People</h1>
      <Card>
        <CardContent>
          <table className="w-full text-sm">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="font-normal">Person</th><th className="font-normal">Role</th>
                <th className="font-normal">Monthly limit</th><th className="font-normal">Spent this month</th><th />
              </tr>
            </thead>
            <tbody>
              {(members ?? []).map((m) => (
                <MemberRow key={m.id} member={m} roles={roles ?? []} manage={manage} onChanged={refetch} />
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
      {manage && <Invite roles={roles ?? []} onAdded={refetch} />}
      <Roles roles={roles ?? []} manage={manage} onChanged={refetch} />
    </div>
  );
};
