// Storage (superadmin): the S3-compatible bucket this workspace's files go to. The secret key is sent once and never
// shown again (api.set_storage returns nothing; api.storage only says one is saved).
import { useState } from "react";
import { useDataProvider, useGetList, useNotify } from "ra-core";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Storage, StudioDataProvider } from "@/lib/data-provider";
import { uploadFile } from "@/lib/upload";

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

export const StoragePage = () => {
  const dp = useDataProvider<StudioDataProvider>();
  const notify = useNotify();
  const { data, refetch } = useGetList("storage", { pagination: { page: 1, perPage: 1 } });
  const saved = data?.[0];
  const [s, setS] = useState<Storage>(EMPTY);
  const [busy, setBusy] = useState(false);
  // Fill the form once the saved settings arrive (the secret never comes back).
  const [loadedFor, setLoadedFor] = useState<unknown>(null);
  if (saved && loadedFor !== saved) {
    setLoadedFor(saved);
    setS({ ...EMPTY, ...saved, secret_access_key: "" });
  }
  const set = (k: keyof Storage) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setS({ ...s, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await dp.setStorage(s);
      notify("Storage saved");
      setS({ ...s, secret_access_key: "" });
      refetch();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not save", { type: "error" });
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    try {
      const key = await uploadFile(dp, new File([PIXEL], "test.png", { type: "image/png" }));
      notify(`Upload works: ${key}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The test upload failed", { type: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex max-w-2xl flex-col gap-4 py-4">
      <Card>
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl font-semibold">Storage</h1>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={save} className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">
              Takes, last frames, library images and voice samples go to this workspace's own bucket, named by their
              contents. Any S3-compatible store works: AWS S3, Cloudflare R2, Backblaze B2, Hetzner Object Storage.
            </p>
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
          <p>The key needs to read and write objects in the bucket (s3:GetObject, s3:PutObject), nothing else.</p>
        </CardContent>
      </Card>
    </div>
  );
};
