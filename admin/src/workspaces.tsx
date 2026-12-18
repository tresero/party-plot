// Workspaces (api.workspace), superadmin only: separate studios. Series, libraries, takes and storage never mix
// between them; an editor sees only their own.
import { required } from "ra-core";
import { Create, DataTable, Edit, List, SimpleForm, TextInput } from "@/components/admin";

export const WorkspaceList = () => (
  <List sort={{ field: "name", order: "ASC" }} perPage={50}>
    <DataTable rowClick="edit" bulkActionButtons={false}>
      <DataTable.Col source="name" />
      <DataTable.Col source="notes" />
    </DataTable>
  </List>
);

const WorkspaceForm = () => (
  <SimpleForm>
    <TextInput source="name" validate={required()} helperText="Shown in the workspace switcher" />
    <TextInput source="notes" multiline />
  </SimpleForm>
);

export const WorkspaceEdit = () => (
  <Edit mutationMode="pessimistic">
    <WorkspaceForm />
  </Edit>
);

export const WorkspaceCreate = () => (
  <Create>
    <WorkspaceForm />
  </Create>
);
