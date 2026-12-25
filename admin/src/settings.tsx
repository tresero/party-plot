// Settings (the settings permission): the workspace's name, the OpenRouter key that pays for its generations, and the
// S3-compatible bucket its files go to. Secrets are sent once and never shown again (api.set_openrouter_key and
// api.set_storage return nothing; api.workspace and api.storage only say one is saved).
import { useState } from "react";
import { useDataProvider, useGetList, useGetOne, useNotify, useUpdate } from "ra-core";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { refreshSignIn } from "@/lib/auth-provider";
import type { Storage, StudioDataProvider } from "@/lib/data-provider";
import { useMe } from "@/lib/permissions";
import { uploadFile } from "@/lib/upload";
import { errorText } from "@/studio/common";

const EMPTY: Storage = {
  endpoint: "https://s3.us-east-1.amazonaws.com", region: "us-east-1", bucket: "", prefix: "", path_style: false,
  access_key_id: "", secret_access_key: "",
};

// A 1×1 PNG, uploaded and read back by Test.
const PIXEL = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

const Field = ({ id, label, help, ...props }: { id: string; label: string; help?: string } & React.ComponentProps<typeof Input>) => (
  <div className="flex flex-col gap-1">
    <Label htmlFor={id}>{label}</Label>
    <Input id={id} {...props} />
    {help && <p className="text-xs text-muted-foreground">{help}</p>}
  </div>
);

/** Runs a save with a message either way; busy while it runs. */
const useSaving = () => {
  const notify = useNotify();
  const [busy, setBusy] = useState(false);
  const saving = async (done: string, f: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await f();
      notify(done);
    } catch (err) {
      notify(errorText(err, "Could not save"), { type: "error" });
    } finally {
      setBusy(false);
    }
  };
  return { busy, saving };
};

const Workspace = () => {
  const { me } = useMe();
  const { data: ws } = useGetOne("workspace", { id: me?.workspace_id }, { enabled: !!me?.workspace_id });
  const [update] = useUpdate();
  const { busy, saving } = useSaving();
  if (!ws) return null;
  const save = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    saving("Saved", async () => {
      await update("workspace", { id: ws.id, data: { name: f.get("name"), notes: f.get("notes") }, previousData: ws },
        { mutationMode: "pessimistic", returnPromise: true });
      // The new name is in the workspace switcher too.
      if (await refreshSignIn(true)) window.location.reload();
    });
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1 className="text-xl font-semibold">Workspace</h1>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="flex flex-col gap-4">
          <Field id="name" name="name" label="Name" defaultValue={ws.name} required />
          <div className="flex flex-col gap-1">
            <Label htmlFor="notes">Notes</Label>
            <Textarea id="notes" name="notes" defaultValue={ws.notes} rows={2} />
          </div>
          <div>
            <Button type="submit" disabled={busy}>Save</Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
};

const OpenRouterKey = () => {
  const dp = useDataProvider<StudioDataProvider>();
  const { me } = useMe();
  const { data: ws, refetch } = useGetOne("workspace", { id: me?.workspace_id }, { enabled: !!me?.workspace_id });
  const [key, setKey] = useState("");
  const { busy, saving } = useSaving();
  const send = (value: string, done: string) =>
    saving(done, async () => {
      await dp.setOpenRouterKey(value);
      setKey("");
      refetch();
    });
  return (
    <Card>
      <CardHeader>
        <CardTitle>OpenRouter key</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={(e) => { e.preventDefault(); send(key, "Key saved"); }} className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            Every take and library image this workspace makes is paid with this key. Make one at
            openrouter.ai/settings/keys and give it a credit limit there; each person's own monthly limit is set under
            People.
          </p>
          <Field id="openrouter" label="Key" type="password" value={key} onChange={(e) => setKey(e.target.value)} required
            autoComplete="new-password" placeholder="sk-or-v1-…"
            help={ws?.has_openrouter_key ? "Saved. A new one replaces it; it is never shown again." : "Nothing can be generated until one is saved."} />
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>Save</Button>
            {ws?.has_openrouter_key && (
              <Button type="button" variant="outline" disabled={busy}
                onClick={() => window.confirm("Remove the key? Nothing can be generated until a new one is saved.") && send("", "Key removed")}>
                Remove
              </Button>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
  );
};

export const SettingsPage = () => (
  <div className="flex max-w-2xl flex-col gap-4 py-4">
    <Workspace />
    <OpenRouterKey />
    <StorageSettings />
  </div>
);

const StorageSettings = () => {
  const dp = useDataProvider<StudioDataProvider>();
  const { data, refetch } = useGetList("storage", { pagination: { page: 1, perPage: 1 } });
  const saved = data?.[0];
  const [s, setS] = useState<Storage>(EMPTY);
  const { busy, saving } = useSaving();
  // Fill the form once the saved settings arrive (the secret never comes back).
  const [loadedFor, setLoadedFor] = useState<unknown>(null);
  if (saved && loadedFor !== saved) {
    setLoadedFor(saved);
    setS({ ...EMPTY, ...saved, secret_access_key: "" });
  }
  const set = (k: keyof Storage) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setS({ ...s, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    saving("Storage saved", async () => {
      await dp.setStorage(s);
      setS({ ...s, secret_access_key: "" });
      refetch();
    });
  };

  const test = () => saving("Upload works", () => uploadFile(dp, new File([PIXEL], "test.png", { type: "image/png" })));

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Storage</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={save} className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">
              Takes, last frames, library images and voice samples go to this workspace's own bucket, named by their
              contents. Any S3-compatible store works: AWS S3, Cloudflare R2, Backblaze B2, Hetzner Object Storage.
            </p>
            {saved?.files_not_removed > 0 && (
              <p className="text-sm text-destructive">
                {saved.files_not_removed} file(s) no longer used couldn't be deleted from the bucket ({saved.removal_error}).
                Check that the key may delete (s3:DeleteObject); they are tried again every hour.
              </p>
            )}
            <Field id="endpoint" label="Endpoint" value={s.endpoint} onChange={set("endpoint")} required
              help="Scheme and host only. AWS: https://s3.<region>.amazonaws.com" />
            <div className="grid grid-cols-2 gap-4">
              <Field id="bucket" label="Bucket" value={s.bucket} onChange={set("bucket")} required />
              <Field id="region" label="Region" value={s.region} onChange={set("region")} required />
            </div>
            <Field id="prefix" label="Folder (optional)" value={s.prefix} onChange={set("prefix")} placeholder="partyplot/"
              help="Ends with a slash. Lets the bucket hold other things too." />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={s.path_style} onChange={set("path_style")} />
              Bucket name in the path (https://host/bucket/…), for stores that need it
            </label>
            <Field id="access_key_id" label="Access key ID" value={s.access_key_id} onChange={set("access_key_id")} required
              autoComplete="off" />
            <Field id="secret" label="Secret access key" type="password" value={s.secret_access_key ?? ""}
              onChange={set("secret_access_key")} required={!saved} autoComplete="new-password"
              help={saved ? "Saved. Leave empty to keep it; it is never shown again." : "Stored in the database, never shown again."} />
            <div className="flex gap-2">
              <Button type="submit" disabled={busy}>Save</Button>
              <Button type="button" variant="outline" disabled={busy || !saved} onClick={test}>Test upload</Button>
            </div>
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="flex flex-col gap-2 text-sm text-muted-foreground">
          <p className="font-medium text-foreground">The bucket must let this site upload (CORS)</p>
          <p>Library images and voice samples go straight from your browser to the bucket. In the bucket's CORS settings allow:</p>
          <pre className="overflow-x-auto rounded bg-muted p-2 text-xs">{`[{"AllowedOrigins": ["${window.location.origin}"],
  "AllowedMethods": ["GET", "PUT"], "AllowedHeaders": ["*"], "MaxAgeSeconds": 3600}]`}</pre>
          <p>
            The key needs to read, write and delete objects in the bucket (s3:GetObject, s3:PutObject, s3:DeleteObject),
            nothing else. Files are deleted from the bucket once nothing in Party Plot uses them.
          </p>
        </CardContent>
      </Card>
    </>
  );
};
