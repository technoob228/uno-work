/**
 * Settings → Network → "Who uses what" (folded by default): each computer of
 * the account and the exit it goes out through. Everything says Automatic
 * until somebody picks otherwise.
 *
 The computer this screen talks to switches between its own proxy / configs
 * (its Uno Work does that alone); cloud computers switch between Uno
 * addresses, the data center and the account's proxies once the console
 * takes those requests (stage 1b) — before that they're shown, not picked.
 * Desktops other than this one are shown only. AI connections of this
 * computer and bots come in `extra` (`NetworkConnectionRows`): each AI
 * connection keeps its own exit (Uno Work 0.0.207+); a bot goes out the way
 * the computer it works on does (in Uno cloud — through Uno).
 *
 * @module components/uno2/NetworkAssignments
 */
import { ChevronDownIcon, ChevronRightIcon, CloudIcon, LaptopIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useComputersLifecycleDesktop } from "../../computersLifecycle/desktop";
import { cn } from "../../lib/utils";
import type { NetworkAssignment } from "../../uno2/networkExits.logic";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";

function AssignmentPicker(props: {
  readonly assignment: NetworkAssignment;
  readonly busy: boolean;
  readonly onPick: (value: string) => void;
}) {
  const { assignment } = props;
  if (!assignment.options) {
    return <span className="shrink-0 text-xs text-muted-foreground">{assignment.valueLabel}</span>;
  }
  return (
    <Menu>
      <MenuTrigger
        disabled={props.busy}
        data-testid={`network-assign-${assignment.id}`}
        aria-label={`Exit for ${assignment.name}`}
        className="inline-flex h-7 max-w-56 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted/50 disabled:opacity-50 data-[popup-open]:bg-muted/50"
      >
        <span className="truncate">{assignment.valueLabel}</span>
        <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom" className="min-w-52">
        <MenuRadioGroup
          value={assignment.value}
          onValueChange={(value) => props.onPick(String(value))}
        >
          {assignment.options.map((option) => (
            <MenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

export function NetworkAssignments(props: {
  readonly assignments: ReadonlyArray<NetworkAssignment>;
  readonly overrides: number;
  readonly busy: boolean;
  readonly onPick: (assignment: NetworkAssignment, value: string) => void;
  readonly initialOpen?: boolean;
  /** AI connections and bots, after the computers. */
  readonly extra?: ReactNode;
  readonly extraOverrides?: number;
}) {
  const [open, setOpen] = useState(props.initialOpen === true);
  // "This computer" only means something in the desktop app; a browser has none.
  const desktop = useComputersLifecycleDesktop();
  if (props.assignments.length === 0 && !props.extra) return null;
  const overrides = props.overrides + (props.extraOverrides ?? 0);
  return (
    <section className="flex flex-col gap-2.5" data-testid="network-assignments">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        data-testid="network-assignments-toggle"
        className="flex w-full cursor-pointer items-center justify-between gap-2 px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <span className="inline-flex items-center gap-1">
          <ChevronRightIcon className={cn("size-3.5 transition-transform", open && "rotate-90")} />
          Who goes out where
        </span>
        <span className="font-normal">
          {overrides === 0 ? "Automatic" : overrides === 1 ? "1 change" : `${overrides} changes`}
        </span>
      </button>
      {open ? (
        <div className="overflow-hidden rounded-xl border border-border bg-card divide-y divide-border">
          {props.assignments.map((assignment) => (
            <div
              key={assignment.id}
              className="flex items-center gap-3 px-5 py-3"
              data-testid={`network-assignment-${assignment.id}`}
            >
              <span className="grid size-6 shrink-0 place-items-center text-muted-foreground [&_svg]:size-4">
                {assignment.kind === "cloud" ? <CloudIcon /> : <LaptopIcon />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-foreground">
                  {assignment.name}
                  {assignment.current && desktop ? (
                    // this-computer-ok: desktop only — shown only when `desktop` (the app runs on it)
                    <span className="text-muted-foreground"> · this computer</span>
                  ) : null}
                </span>
                {assignment.note ? (
                  <span className="block truncate text-xs text-muted-foreground">
                    {assignment.note}
                  </span>
                ) : null}
              </span>
              <AssignmentPicker
                assignment={assignment}
                busy={props.busy}
                onPick={(value) => {
                  if (value !== assignment.value) props.onPick(assignment, value);
                }}
              />
            </div>
          ))}
          {props.extra}
          <p className="px-5 py-2.5 text-xs text-muted-foreground">
            On Automatic, AI goes out the way its computer does. Bots go out the way the computer
            they work on does; in Uno cloud, through Uno.
          </p>
        </div>
      ) : null}
    </section>
  );
}
