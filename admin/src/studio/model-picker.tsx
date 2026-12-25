// Picking a model, video or image: a searchable list with each one's price, marked Free when it costs nothing and
// "Trains on your data" when every host OpenRouter has for it may keep and train on what it is sent (the worker learns
// that the first time a model is used, worker/src/openrouter.ts). Free models come first, and "Free only" hides the
// rest. As in books-admin.
import { useState } from "react";
import { Check, ChevronsUpDown, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";

/** A model as the picker shows it; the page works out its price. */
export type Choice = { id: string; name: string; free: boolean; trains?: boolean | null; price: string };

const FREE_ONLY_KEY = "partyplot.freeOnly";

export const FreeBadge = () => <Badge className="bg-emerald-600/15 text-emerald-700 dark:text-emerald-400">Free</Badge>;
export const TrainsBadge = () => (
  <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-400"
    title="Every host OpenRouter has for this model may keep and train on what it is sent: the prompt and the reference images and voices.">
    Trains on your data
  </Badge>
);
const Badges = ({ c }: { c: Choice }) => (
  <>
    {c.free && <FreeBadge />}
    {c.trains && <TrainsBadge />}
  </>
);

export const ModelPicker = ({ choices, value, onPick, onRemove, placeholder, label }: {
  choices: Choice[]; value: string; onPick: (id: string) => void; onRemove?: () => void; placeholder: string; label: string;
}) => {
  const [open, setOpen] = useState(false);
  const [freeOnly, setFreeOnly] = useState(() => localStorage.getItem(FREE_ONLY_KEY) === "true");
  const chooseFreeOnly = (on: boolean) => {
    setFreeOnly(on);
    localStorage.setItem(FREE_ONLY_KEY, String(on));
  };
  const chosen = choices.find((c) => c.id === value);
  const free = choices.filter((c) => c.free);
  const paid = choices.filter((c) => !c.free);
  const item = (c: Choice) => (
    <CommandItem key={c.id} value={`${c.name} ${c.id}${c.free ? " free" : ""}${c.trains ? " trains" : ""}`}
      onSelect={() => { onPick(c.id); setOpen(false); }}>
      <Check className={`size-4 ${c.id === value ? "opacity-100" : "opacity-0"}`} />
      <span className="flex flex-col">
        <span className="flex flex-wrap items-center gap-2">{c.name}<Badges c={c} /></span>
        {!c.free && <span className="text-xs text-muted-foreground">{c.price}</span>}
      </span>
    </CommandItem>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="outline" role="combobox" aria-expanded={open} aria-label={label}
        className="h-auto max-w-sm justify-between py-1 font-normal" />}>
        <span className="flex min-w-0 flex-col items-start text-left">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate">{chosen?.name ?? (value || placeholder)}</span>
            {chosen && <Badges c={chosen} />}
          </span>
          {chosen && !chosen.free && <span className="text-xs text-muted-foreground">{chosen.price}</span>}
        </span>
        <ChevronsUpDown className="ml-2 size-4 shrink-0 opacity-50" />
      </PopoverTrigger>
      <PopoverContent className="w-[min(36rem,90vw)] p-0" align="start">
        <Command>
          <CommandInput placeholder={`Search ${freeOnly ? free.length : choices.length} models`} />
          {free.length > 0 && (
            <label className="flex items-center gap-2 border-b px-3 py-2 text-sm">
              <Switch checked={freeOnly} onCheckedChange={chooseFreeOnly} />
              Free only ({free.length})
            </label>
          )}
          <CommandList className="max-h-96">
            <CommandEmpty>No model by that name.</CommandEmpty>
            {onRemove && value && (
              <CommandGroup>
                <CommandItem value="remove this model" onSelect={() => { onRemove(); setOpen(false); }}>
                  <X className="size-4" />Remove this model
                </CommandItem>
              </CommandGroup>
            )}
            {free.length > 0 && <CommandGroup heading={`Free (${free.length})`}>{free.map(item)}</CommandGroup>}
            {!(freeOnly && free.length) && paid.length > 0 && (
              <CommandGroup heading={free.length ? `Paid (${paid.length})` : undefined}>{paid.map(item)}</CommandGroup>
            )}
          </CommandList>
          <p className="border-t px-3 py-2 text-xs text-muted-foreground">
            Hosts that don't train on your data are always asked first. A model is marked “Trains on your data” once a
            request shows it has no other host.
          </p>
        </Command>
      </PopoverContent>
    </Popover>
  );
};
