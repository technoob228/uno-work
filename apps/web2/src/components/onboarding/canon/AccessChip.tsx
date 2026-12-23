import { CheckIcon, PlusIcon } from "lucide-react";

import { cn } from "../../../lib/utils";

/** One thing a bot or the cloud gets. On: a check, a click takes it away. Off: a plus, a click brings it back. */
export function AccessChip(props: {
  readonly label: string;
  readonly on: boolean;
  readonly disabled?: boolean | undefined;
  readonly title?: string | undefined;
  readonly testId: string;
  readonly onToggle: (on: boolean) => void;
}) {
  const Icon = props.on ? CheckIcon : PlusIcon;
  return (
    <button
      type="button"
      aria-pressed={props.on}
      disabled={props.disabled}
      title={props.title}
      data-testid={props.testId}
      onClick={() => props.onToggle(!props.on)}
      className={cn(
        "inline-flex h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors disabled:cursor-default disabled:opacity-60",
        props.on
          ? "border-border bg-background text-foreground hover:bg-muted/60"
          : "border-dashed border-border bg-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      <Icon className={cn("size-3 shrink-0", props.on && "text-success")} aria-hidden />
      <span className="truncate">{props.label}</span>
    </button>
  );
}
