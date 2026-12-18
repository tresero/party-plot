import { CustomRoutes, Resource } from "ra-core";
import { Route } from "react-router-dom";
import { Clapperboard, Database, Film, Users } from "lucide-react";
import { Admin } from "@/components/admin";
import { APP_NAME } from "@/config";
import { authProvider } from "@/lib/auth-provider";
import { dataProvider } from "@/lib/data-provider";
import { StudioLayout } from "@/layout";
import { LoginPage } from "@/login-page";
import { Dashboard } from "@/dashboard";
import { WorkspaceCreate, WorkspaceEdit, WorkspaceList } from "@/workspaces";
import { UserCreate, UserEdit, UserList } from "@/users";
import { StoragePage } from "@/storage";
import { SeriesCreate, SeriesList, SeriesPage } from "@/studio/series";
import { EpisodePage } from "@/studio/episode-page";
import { LibraryPage } from "@/studio/library";

export const App = () => (
  <Admin
    title={APP_NAME}
    authProvider={authProvider}
    dataProvider={dataProvider}
    layout={StudioLayout}
    loginPage={LoginPage}
    dashboard={Dashboard}
    requireAuth
    disableTelemetry
  >
    {(permissions) => (
      <>
        <Resource name="series" options={{ label: "Series" }} list={SeriesList} create={SeriesCreate} edit={SeriesPage} icon={Film}
          recordRepresentation="title" />
        <Resource name="episode" recordRepresentation={(e) => `E${String(e.number).padStart(2, "0")} ${e.title}`} />
        <Resource name="clip" />
        <Resource name="take" />
        <Resource name="element" recordRepresentation="name" />
        <Resource name="element_image" />
        <Resource name="image_job" />
        <Resource name="video_model" />
        <Resource name="image_model" />
        <Resource name="model_stats" />
        <CustomRoutes>
          <Route path="/series/:id/library" element={<LibraryPage />} />
          <Route path="/episode/:id" element={<EpisodePage />} />
        </CustomRoutes>
        {permissions === "partyplot_superadmin" && (
          <>
            <Resource name="storage" options={{ label: "Storage" }} list={StoragePage} icon={Database} />
            <Resource name="workspace" options={{ label: "Workspaces" }} list={WorkspaceList} edit={WorkspaceEdit}
              create={WorkspaceCreate} icon={Clapperboard} recordRepresentation="name" />
            <Resource name="users" options={{ label: "Users" }} list={UserList} edit={UserEdit} create={UserCreate}
              icon={Users} recordRepresentation="email" />
          </>
        )}
      </>
    )}
  </Admin>
);

export default App;
