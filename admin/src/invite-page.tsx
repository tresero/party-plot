// The page an invite link opens: https://studio.mayulienterprises.com/#/passkey-invite?token=...
// It sits outside the admin, since the person isn't signed in yet.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { APP_NAME } from "@/config";
import { passkeyRegister } from "@/lib/passkey";

export const inviteTokenFrom = (hash: string): string | null => {
  const m = /^#\/passkey-invite\?(.*)$/.exec(hash);
  return m ? new URLSearchParams(m[1]).get("token") : null;
};

export const InvitePage = ({ token, onSignedIn }: { token: string; onSignedIn: (sessionToken: string) => void }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await passkeyRegister({ invite: token }));
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "The passkey could not be created");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl font-semibold">Set up your passkey</h1>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="text-sm">
            A passkey lets you sign in to {APP_NAME} with your fingerprint, face or device PIN, with no password to
            remember. Your phone or computer will ask you to confirm.
          </p>
          <Button type="button" onClick={create} disabled={busy}>
            Create passkey
          </Button>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
};
