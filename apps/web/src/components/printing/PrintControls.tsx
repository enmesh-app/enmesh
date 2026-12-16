import {
  Button, Dialog, DialogContent, DialogDescription, DialogTitle,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@enmesh/ui";

export interface SelectOption { value: string; label: string }

export function PrintSelect({
  label, value, options, onChange, disabled,
}: {
  label: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger aria-label={label} className="w-full">
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

export function RemovePrintRecord({
  title, description, pending, error, onClose, onRemove,
}: {
  title: string;
  description: string;
  pending: boolean;
  error: string | undefined;
  onClose: () => void;
  onRemove: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
      <DialogContent className="space-y-4 p-5">
        <DialogTitle className="break-words pr-10">{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button autoFocus variant="outline" disabled={pending} onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={pending} onClick={onRemove}>Remove</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
