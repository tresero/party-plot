import { CustomRoutes, Resource } from "ra-core";
import { Route } from "react-router-dom";
import { Building2, Film, Settings, UserCog, Users } from "lucide-react";
import { Admin } from "@/components/admin";
import { APP_NAME } from "@/config";
import { authProvider } from "@/lib/auth-provider";
import { dataProvider } from "@/lib/data-provider";
import { StudioLayout } from "@/layout";
import { LoginPage } from "@/login-page";
import { Dashboard } from "@/dashboard";
import { PeoplePage } from "@/people";
import { SettingsPage } from "@/settings";
import { AccountsPage, WorkspacesPage } from "@/platform";
import { SeriesCreate, SeriesList, SeriesPage } from "@/studio/series";
import { EpisodePage } from "@/studio/episode-page";
import { LibraryPage } from "@/studio/library";

// Who sees which menu item and screen is decided in one place, lib/permissions.ts (canAccess).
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
    <Resource name="series" options={{ label: "Series" }} list={SeriesList} create={SeriesCreate} edit={SeriesPage} icon={Film}
      recordRepresentation="title" />
    <Resource name="member" options={{ label: "People" }} list={PeoplePage} icon={Users} />
    <Resource name="settings" options={{ label: "Settings" }} list={SettingsPage} icon={Settings} />
    <Resource name="all_workspaces" options={{ label: "All workspaces" }} list={WorkspacesPage} icon={Building2} />
    <Resource name="account" options={{ label: "Accounts" }} list={AccountsPage} icon={UserCog} />
    <Resource name="episode" recordRepresentation={(e) => `E${String(e.number).padStart(2, "0")} ${e.title}`} />
    <Resource name="clip" />
    <Resource name="take" />
    <Resource name="element" recordRepresentation="name" />
    <Resource name="element_image" />
    <Resource name="look" />
    <Resource name="image_job" />
    <Resource name="video_model" />
    <Resource name="image_model" />
    <Resource name="model_stats" />
    <Resource name="model_cost" />
    <Resource name="role" />
    <Resource name="permission" />
    <Resource name="workspace" />
    <Resource name="storage" />
    <CustomRoutes>
      <Route path="/series/:id/library" element={<LibraryPage />} />
      <Route path="/episode/:id" element={<EpisodePage />} />
    </CustomRoutes>
  </Admin>
);

export default App;
