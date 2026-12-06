import * as React from "react";
import { cn } from "./utils.js";

export type BadgeTone = "neutral" | "accent" | "success" | "warning" | "danger";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
}

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: "bg-secondary text-secondary-foreground border-border",
  accent: "bg-primary/12 text-primary border-primary/25",
  success: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border-emerald-500/25",
  warning: "bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/25",
  danger: "bg-rose-500/12 text-rose-600 dark:text-rose-400 border-rose-500/25",
};

export function Badge({ className, tone = "neutral", ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium leading-tight tracking-tight",
        TONE_CLASSES[tone],
        className,
      )}
      {...props}
    />
  );
}
