import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@enmesh/ui";
import type { Allocation, BuildPlan, GuideData } from "@enmesh/shared";

export type Editor = {
  held?: Allocation[];
  plan: BuildPlan; data: GuideData; save: (plan: BuildPlan, onSaved?: () => void) => void; disabled: boolean;
};
export const field = "min-w-0 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm";
export const card = "grid min-w-0 gap-2 rounded-lg border border-border p-3 text-sm";
export function Choice({ label, value, options, onChange, empty, disabled }: {
  label: string; value?: string; options: [string, string][]; onChange: (value: string) => void;
  empty?: string; disabled?: boolean;
}) {
  return (
    <div className="grid min-w-0 gap-1 text-xs">
      {label}
      <Select value={value ? "item:" + value : "_"} disabled={disabled} onValueChange={v => onChange(v === "_" ? "" : v.slice(5))}>
        <SelectTrigger aria-label={label} className="min-w-0 w-full [&>span]:truncate">
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="max-w-[min(90vw,38rem)]">
          {empty && <SelectItem value="_">{empty}</SelectItem>}
          {options.map(([id, title]) => <SelectItem key={id} value={"item:" + id}>{title}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}
