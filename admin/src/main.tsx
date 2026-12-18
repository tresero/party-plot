import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router-dom";

import "./index.css";
import App from "./App.tsx";
import { InvitePage, inviteTokenFrom } from "@/invite-page";
import { refreshWhenBack, setToken } from "@/lib/auth-provider";

// An invite link (#/passkey-invite?token=...) opens outside the admin, since the person isn't signed in yet.
const inviteToken = inviteTokenFrom(window.location.hash);

const signedIn = (token: string) => {
  setToken(token);
  window.location.replace("/");
};

// A change made elsewhere (another tab switched workspace, a role changed) shows when this tab is opened again.
if (!inviteToken) refreshWhenBack();

const router = createBrowserRouter([{ path: "*", element: <App /> }]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {inviteToken ? <InvitePage token={inviteToken} onSignedIn={signedIn} /> : <RouterProvider router={router} />}
  </StrictMode>,
);
