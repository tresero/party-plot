// Sign-in page: passkeys only. A new person gets a link when they are invited to a workspace (People).
import { useState } from "react";
import { useLogin } from "ra-core";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { APP_NAME } from "@/config";
import { passkeySignIn } from "@/lib/passkey";

export const LoginPage = () => {
  const login = useLogin();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signIn = async () => {
    setBusy(true);
    setError(null);
    try {
      await login({ token: await passkeySignIn() });
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Sign-in failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl font-semibold">{APP_NAME}</h1>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Button type="button" disabled={busy} onClick={signIn}>
            Sign in with a passkey
          </Button>
          <p className="text-sm text-muted-foreground">
            Invite only. Your first passkey is set up from the invite link you were sent.
          </p>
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
