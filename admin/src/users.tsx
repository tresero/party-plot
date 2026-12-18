// Sign-in accounts (api.users), superadmin only. Accounts have no password: each person sets up a passkey from an
// invite link made here. An editor belongs to one workspace; the superadmin works in any (workspace switcher).
import { useState } from "react";
import { email, required, useDataProvider, useNotify, useRecordContext, useRefresh } from "ra-core";
import { useWatch } from "react-hook-form";
import {
  BooleanField, BooleanInput, Create, DataTable, DateField, Edit, EmailField, List, NumberField, ReferenceField,
  ReferenceInput, SelectField, SelectInput, SimpleForm, TextInput,
} from "@/components/admin";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { StudioDataProvider } from "@/lib/data-provider";

const roles = [
  { id: "editor", name: "Editor (one workspace; adds and changes, never deletes)" },
  { id: "superadmin", name: "Superadmin (every workspace, users, storage, deleting)" },
];
const roleNames = [
  { id: "editor", name: "Editor" },
  { id: "superadmin", name: "Superadmin" },
];

export const UserList = () => (
  <List sort={{ field: "email", order: "ASC" }} perPage={50}>
    <DataTable rowClick="edit" bulkActionButtons={false}>
      <DataTable.Col source="email" field={EmailField} />
      <DataTable.Col source="name" />
      <DataTable.Col source="role">
        <SelectField source="role" choices={roleNames} />
      </DataTable.Col>
      <DataTable.Col source="workspace_id" label="Workspace">
        <ReferenceField source="workspace_id" reference="workspace" link={false} />
      </DataTable.Col>
      <DataTable.Col source="active">
        <BooleanField source="active" />
      </DataTable.Col>
      <DataTable.Col source="passkeys" label="Passkeys">
        <NumberField source="passkeys" />
      </DataTable.Col>
      <DataTable.Col source="last_login" label="Last sign-in">
        <DateField source="last_login" showTime />
      </DataTable.Col>
    </DataTable>
  </List>
);

/** An editor's workspace is required; for the superadmin it is only the workspace they're working in now. */
const WorkspaceInput = () => {
  const role = useWatch({ name: "role" });
  if (role !== "editor") return null;
  return (
    <ReferenceInput source="workspace_id" reference="workspace">
      <SelectInput optionText="name" validate={required()} label="Workspace"
        helperText="The only workspace this person can see. Editors never see another workspace's series." />
    </ReferenceInput>
  );
};

/** Makes a one-time passkey invite link (24 hours) and shows it to copy and send. */
export const InviteButton = ({ userId }: { userId: string }) => {
  const dataProvider = useDataProvider<StudioDataProvider>();
  const notify = useNotify();
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    try {
      setUrl((await dataProvider.createPasskeyInvite(userId)).url);
    } catch (e) {
      notify(e instanceof Error ? e.message : "Could not create the invite", { type: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <Button type="button" variant="outline" onClick={create} disabled={busy}>
        Create passkey invite link
      </Button>
      {url && (
        <div className="flex flex-col gap-1">
          <div className="flex gap-2">
            <Input readOnly value={url} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} />
            <Button type="button" onClick={() => navigator.clipboard?.writeText(url).then(() => notify("Link copied"))}>
              Copy
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">
            Send this link to the person. It works once, for 24 hours. A new link replaces the old one.
          </p>
        </div>
      )}
    </div>
  );
};

const RemovePasskeysButton = ({ userId }: { userId: string }) => {
  const dataProvider = useDataProvider<StudioDataProvider>();
  const notify = useNotify();
  const refresh = useRefresh();
  return (
    <Button
      type="button"
      variant="ghost"
      onClick={async () => {
        if (!window.confirm("Remove all of this person's passkeys? They will need a new invite link.")) return;
        const { removed } = await dataProvider.removePasskeys(userId);
        notify(`${removed} passkey(s) removed`);
        refresh();
      }}
    >
      Remove passkeys
    </Button>
  );
};

const Passkeys = () => {
  const record = useRecordContext();
  if (!record) return null;
  return (
    <div className="flex flex-col gap-2 border-t pt-4">
      <h2 className="font-medium">Passkeys</h2>
      <p className="text-sm text-muted-foreground">This person has {record.passkeys ?? 0} passkey(s).</p>
      <InviteButton userId={String(record.id)} />
      {record.passkeys > 0 && <RemovePasskeysButton userId={String(record.id)} />}
    </div>
  );
};

export const UserEdit = () => (
  <Edit mutationMode="pessimistic">
    <SimpleForm>
      <TextInput source="email" type="email" validate={[required(), email()]} />
      <TextInput source="name" />
      <SelectInput source="role" choices={roles} validate={required()} />
      <WorkspaceInput />
      <BooleanInput source="active" helperText="Turn off to block sign-in at once, without deleting the account" />
      <Passkeys />
    </SimpleForm>
  </Edit>
);

export const UserCreate = () => (
  <Create redirect="edit">
    <SimpleForm defaultValues={{ role: "editor", active: true }}>
      <TextInput source="email" type="email" validate={[required(), email()]}
        helperText="Where you'll send the passkey invite link" />
      <TextInput source="name" />
      <SelectInput source="role" choices={roles} validate={required()} />
      <WorkspaceInput />
    </SimpleForm>
  </Create>
);
