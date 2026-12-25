// The one way files go to the bucket from the studio: a place that takes files picked, dropped or pasted (or dragged
// from another tab), showing a tile with a progress bar for each while it uploads. Uploads are kept in one store by
// target ("element 5, general images"), not in the component, so they carry on and stay shown when the place they
// were dropped on is replaced: a folded card opens, and its general gallery shows them.
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { useDataProvider, useNotify } from "ra-core";
import { Upload as UploadIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import type { StudioDataProvider } from "@/lib/data-provider";
import { carriesFiles, droppedFiles, FILE_KINDS, type FileKind } from "@/lib/dropped-files";
import { uploadFile } from "@/lib/upload";
import { cn } from "@/lib/utils";
import { errorText } from "./common";

type Upload = { id: number; target: string; name: string; share: number | null }; // share null: still being read
let uploads: Upload[] = [];
let nextId = 0;
const listeners = new Set<() => void>();
const change = (next: Upload[]) => {
  uploads = next;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

type Props = {
  /** Where the files go, e.g. "element 5 look general": uploads show on every Uploader with this target. */
  target: string;
  kind: FileKind;
  multiple?: boolean;
  /** Whether it takes files at all (permission); when not, it shows its children only. */
  enabled?: boolean;
  /** Said instead of uploading, while it can't take files yet (nothing picked to save to). */
  refuse?: string;
  /** Called first, with the files about to go. */
  onStart?: () => void;
  /** What to do with each file once in the bucket (add it to the library, set the voice), in order. */
  onUploaded: (key: string) => Promise<unknown>;
  /** After all of them, or a failure. */
  onDone?: () => void;
  /** A drop of something else this place takes (a library image), with its drag type; true when it took it. */
  other?: { type: string; drop: (data: DataTransfer) => boolean };
  /** How files are picked: a tile like an image's, an icon button, or a text link; none: drop and paste only. */
  picker?: "tile" | "icon" | "link";
  /** The picker's words. */
  label: string;
  /** What the place is, for screen readers ("School images"); the label when not given. */
  name?: string;
  className?: string;
  /** Its contents; a function places the picker itself. */
  children?: ReactNode | ((picker: ReactNode) => ReactNode);
};

export const Uploader = ({ target, kind, multiple, enabled = true, refuse, onStart, onUploaded, onDone, other, picker,
  label, name, className, children }: Props) => {
  const dp = useDataProvider<StudioDataProvider>();
  const notify = useNotify();
  const [over, setOver] = useState(false);
  const mine = useSyncExternalStore(subscribe, () => uploads).filter((u) => u.target === target);

  const start = async (files: () => Promise<File[]>) => {
    if (refuse) return notify(refuse, { type: "warning" });
    let list: File[];
    try {
      list = await files();
    } catch (e) {
      return notify(errorText(e, "Could not take that"), { type: "error" });
    }
    if (!list.length) return;
    onStart?.();
    const batch = list.map((f) => ({ id: nextId++, target, name: f.name, share: null }));
    change([...uploads, ...batch]);
    const set = (id: number, share: number) => change(uploads.map((u) => (u.id === id ? { ...u, share } : u)));
    try {
      for (const [i, f] of list.entries()) {
        await onUploaded(await uploadFile(dp, f, (s) => set(batch[i].id, s)));
        change(uploads.filter((u) => u.id !== batch[i].id));
      }
    } catch (e) {
      notify(errorText(e, "The upload failed"), { type: "error" });
    } finally {
      change(uploads.filter((u) => !batch.some((b) => b.id === u.id)));
      onDone?.();
    }
  };

  const zone = enabled ? {
    tabIndex: 0,
    "aria-label": `${name ?? label}: drop or paste here`,
    onDragOver: (e: React.DragEvent) => {
      if (carriesFiles(e.dataTransfer) || (other && e.dataTransfer.types.includes(other.type))) {
        e.preventDefault();
        setOver(true);
      }
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setOver(false);
      if (!other?.drop(e.dataTransfer)) start(() => droppedFiles(e.dataTransfer, kind));
    },
    onPaste: (e: React.ClipboardEvent) => {
      if (!e.clipboardData.files.length) return;
      e.preventDefault();
      start(() => droppedFiles(e.clipboardData, kind));
    },
  } : {};
  const input = (
    <input type="file" accept={FILE_KINDS[kind].types.join(",")} multiple={multiple} hidden
      onChange={(e) => {
        const files = [...(e.target.files ?? [])];
        e.target.value = "";
        start(async () => files);
      }} />
  );
  const pick = !enabled || !picker ? null : picker === "tile" ? (
    <label className="flex size-24 cursor-pointer items-center justify-center rounded border border-dashed p-1 text-center text-xs text-muted-foreground hover:bg-muted">
      {label}{input}
    </label>
  ) : picker === "icon" ? (
    <label className={cn(buttonVariants({ size: "xs", variant: "ghost" }), "cursor-pointer")} title={label}>
      <UploadIcon /><span className="sr-only">{label}</span>{input}
    </label>
  ) : (
    <label className="cursor-pointer text-sm text-muted-foreground underline">{label}{input}</label>
  );
  return (
    <div {...zone} className={cn("rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring", className,
      over && "bg-primary/5 ring-2 ring-primary")}>
      {typeof children === "function" ? children(pick) : children}
      {mine.map((u) => (
        <div key={u.id} className="flex size-24 flex-col items-center justify-center gap-1.5 rounded border border-dashed p-2 text-center text-[10px] text-muted-foreground">
          <span className="w-full truncate" title={u.name}>{u.name}</span>
          <Progress value={u.share === null ? null : Math.round(u.share * 100)} aria-label={`Uploading ${u.name}`} />
          <span>{u.share === null ? "Preparing…" : `${Math.round(u.share * 100)}%`}</span>
        </div>
      ))}
      {typeof children !== "function" && pick}
    </div>
  );
};
