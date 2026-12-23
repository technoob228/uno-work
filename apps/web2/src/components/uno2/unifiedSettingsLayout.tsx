/**
 * The pieces every Work 2.0 Settings page shares (Pass 4, five pages in one
 * shell): a page header (title, one muted line, actions on the right), a calm
 * segmented pill bar for the page's tabs, and a compact computer picker for
 * the parts that belong to one computer (Settings → AI → Advanced, Computers).
 *
 * @module components/uno2/unifiedSettingsLayout
 */
import { ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";

export function UnifiedSettingsHeader(props: {
  readonly title: string;
  readonly description: string;
  readonly actions?: ReactNode;
  readonly testId?: string;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4 px-1" data-testid={props.testId}>
      <div className="min-w-0 flex-1">
        <h1 className="text-lg font-semibold">{props.title}</h1>
        <p className="text-sm text-muted-foreground">{props.description}</p>
      </div>
      {props.actions ? (
        <div className="flex shrink-0 items-center gap-2 max-sm:shrink max-sm:flex-wrap">
          {props.actions}
        </div>
      ) : null}
    </div>
  );
}

export interface SegmentedTab<T extends string> {
  readonly id: T;
  readonly label: ReactNode;
}

/** `General | Appearance | Keyboard`: one quiet pill bar, the active tab raised. */
export function SegmentedTabs<T extends string>(props: {
  readonly tabs: ReadonlyArray<SegmentedTab<T>>;
  readonly value: T;
  readonly onChange: (next: T) => void;
  readonly label: string;
  readonly testId?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={props.label}
      data-testid={props.testId}
      className="inline-flex w-fit max-w-full items-center gap-1 self-start overflow-x-auto rounded-lg bg-muted/60 p-1 [scrollbar-width:none]"
    >
      {props.tabs.map((tab) => {
        const active = tab.id === props.value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            data-testid={props.testId ? `${props.testId}-${tab.id}` : undefined}
            onClick={() => props.onChange(tab.id)}
            className={cn(
              "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs font-medium whitespace-nowrap max-sm:px-2 transition-colors",
              active
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

export interface PickableComputer {
  readonly environmentId: string;
  readonly label: string;
}

/** `On Office box ▾`: which computer a page is about; shown only with a choice to make. */
export function ComputerPicker(props: {
  readonly computers: ReadonlyArray<PickableComputer>;
  readonly value: string | null;
  readonly onChange: (environmentId: string) => void;
  readonly prefix?: string;
  readonly testId?: string;
}) {
  const current = props.computers.find((computer) => computer.environmentId === props.value);
  if (props.computers.length <= 1) return null;
  return (
    <Menu>
      <MenuTrigger
        data-testid={props.testId}
        aria-label="Choose a computer"
        className="inline-flex h-7 max-w-64 cursor-pointer items-center gap-1 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted/50 data-[popup-open]:bg-muted/50"
      >
        <span className="truncate">
          {props.prefix ? <span className="text-muted-foreground">{props.prefix} </span> : null}
          {current?.label ?? "Choose a computer"}
        </span>
        <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup align="start" side="bottom" className="min-w-56">
        <MenuRadioGroup
          value={props.value ?? ""}
          onValueChange={(value) => props.onChange(String(value))}
        >
          {props.computers.map((computer) => (
            <MenuRadioItem key={computer.environmentId} value={computer.environmentId}>
              {computer.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}
