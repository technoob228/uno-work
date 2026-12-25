/**
 * "Keys: 7 of 9 · Choose": the one line about keys before a project goes to
 * the cloud, and the list behind it. The same line everywhere a project can
 * start going. Names only, a value is never on the screen.
 *
 * @module components/projectKeys/KeysChoice
 */
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import {
  countIn,
  isTicked,
  type KeysDraft,
  keysLine,
  type KeysProject,
  keysReading,
  putOff,
  tickAll,
  tickKey,
} from "../../projectKeys/keysDraft";
import { Checkbox } from "../ui/checkbox";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { TextAction } from "../uno2/uno2Layout";

const LINE_ACTION =
  "align-baseline text-[length:inherit] text-foreground underline decoration-border underline-offset-4";

export function KeysChoice(props: {
  readonly projects: readonly KeysProject[];
  readonly draft: KeysDraft;
  readonly onChange: (draft: KeysDraft) => void;
  readonly disabled?: boolean | undefined;
  /** The screen's text is centered (the entry); the list itself never is. */
  readonly centered?: boolean | undefined;
  /** By the button at the bottom: the list opens over the screen instead of pushing it away. */
  readonly over?: boolean | undefined;
}) {
  const { projects, draft, onChange } = props;
  const [open, setOpen] = useState(false);
  const listId = useId();
  const lineRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const line = keysLine(draft, projects);
  const shown = open && !props.disabled && line !== null;
  // In a dialog the list opens below the fold.
  useEffect(() => {
    if (shown) listRef.current?.scrollIntoView({ block: "nearest" });
  }, [shown]);
  const reading = keysReading(projects);
  const unknown = projects.filter((project) => project.look === null);
  if (line === null && unknown.length === 0) {
    return reading ? <p data-testid="keys-reading">Keys: looking…</p> : null;
  }
  const list = (
    <KeysList
      projects={projects}
      draft={draft}
      onChange={onChange}
      onLater={() => {
        onChange(putOff(draft));
        setOpen(false);
      }}
    />
  );
  const action = (
    <TextAction
      {...(props.over ? {} : { onClick: () => setOpen((was) => !was) })}
      aria-expanded={shown}
      aria-controls={listId}
      className={LINE_ACTION}
      data-testid="keys-choose"
    >
      {shown ? "Done" : "Choose"}
    </TextAction>
  );
  return (
    <div
      ref={lineRef}
      className={cn("flex w-full min-w-0 flex-col gap-2", props.centered && "items-center")}
      data-testid="keys-choice"
    >
      {line ? (
        <p data-testid="keys-line">
          {line}
          {props.disabled ? null : (
            <>
              {" · "}
              {props.over ? (
                <Popover open={shown} onOpenChange={setOpen}>
                  <PopoverTrigger render={action} />
                  <PopoverPopup
                    id={listId}
                    anchor={lineRef}
                    side="top"
                    align="start"
                    sideOffset={8}
                    className="w-(--anchor-width) rounded-xl [&_[data-slot=popover-viewport]]:p-0"
                  >
                    {list}
                  </PopoverPopup>
                </Popover>
              ) : (
                action
              )}
            </>
          )}
        </p>
      ) : null}
      {shown && !props.over ? (
        <div
          ref={listRef}
          id={listId}
          className="w-full min-w-0 overflow-hidden rounded-xl border border-border bg-background"
        >
          {list}
        </div>
      ) : null}
      {unknown.length > 0 ? (
        <p className="text-muted-foreground" data-testid="keys-unknown">
          {unknown.length === 1
            ? `Couldn’t read the keys of ${unknown[0]!.title}. An older Uno Work sends all of them.`
            : `Couldn’t read the keys of ${unknown.length} projects. An older Uno Work sends all of them.`}
        </p>
      ) : null}
    </div>
  );
}

function KeysList(props: {
  readonly projects: readonly KeysProject[];
  readonly draft: KeysDraft;
  readonly onChange: (draft: KeysDraft) => void;
  readonly onLater: () => void;
}) {
  const { projects, draft, onChange } = props;
  const withKeys = projects.filter((project) => (project.look?.keys.length ?? 0) > 0);
  return (
    <div className="w-full min-w-0 text-left text-[0.8125rem]" data-testid="keys-list">
      <div className="flex items-center gap-4 border-b border-border px-3.5 py-2">
        <TextAction
          onClick={() => onChange(tickAll(draft, projects, projects, true))}
          data-testid="keys-all"
        >
          All
        </TextAction>
        <TextAction
          onClick={() => onChange(tickAll(draft, projects, projects, false))}
          data-testid="keys-none"
        >
          None
        </TextAction>
        <TextAction onClick={props.onLater} className="ml-auto" data-testid="keys-later">
          Later
        </TextAction>
      </div>
      <div className="max-h-[min(20rem,40dvh)] overflow-y-auto overscroll-contain py-1">
        {withKeys.map((project) => (
          <ProjectKeys
            key={project.key}
            project={project}
            alone={withKeys.length === 1}
            draft={draft}
            onTick={(name, on) => onChange(tickKey(draft, projects, project.key, name, on))}
            onTickAll={(on) => onChange(tickAll(draft, projects, [project], on))}
          />
        ))}
      </div>
      <p className="border-t border-border px-3.5 py-2 text-xs text-muted-foreground">
        Keys without a tick stay on the computer. Send them any time from the project’s settings.
      </p>
    </div>
  );
}

function ProjectKeys(props: {
  readonly project: KeysProject;
  /** The only one: its name is on the screen already, and it is open. */
  readonly alone: boolean;
  readonly draft: KeysDraft;
  readonly onTick: (name: string, on: boolean) => void;
  readonly onTickAll: (on: boolean) => void;
}) {
  const { project, alone, draft } = props;
  const [opened, setOpened] = useState(false);
  const listId = useId();
  const open = alone || opened;
  const count = countIn(draft, project);
  const { keys, stay } = project.look!;
  return (
    <div data-testid={`keys-project-${project.key}`}>
      {alone ? null : (
        <div className="flex min-h-9 items-center gap-2.5 px-3.5">
          <Checkbox
            aria-label={`All keys of ${project.title}`}
            checked={count.on === count.total}
            indeterminate={count.on > 0 && count.on < count.total}
            onCheckedChange={(next) => props.onTickAll(next === true)}
          />
          {/* ui-primitives-ok: the row opens its list */}
          <button
            type="button"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpened((was) => !was)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 text-left"
          >
            <span className="min-w-0 flex-1 truncate font-medium text-foreground">{project.title}</span>
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {count.on} of {count.total}
            </span>
            <ChevronRightIcon
              aria-hidden
              className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}
            />
          </button>
        </div>
      )}
      <div id={listId} hidden={!open} className={cn("pb-1", !alone && "pl-7")}>
        <FileName>.env</FileName>
        {keys.map((key) => (
          <label
            key={key.name}
            className="flex min-h-8 cursor-pointer items-center gap-2.5 px-3.5 py-1 hover:bg-muted/40"
          >
            <Checkbox
              checked={isTicked(draft, project.key, key)}
              onCheckedChange={(next) => props.onTick(key.name, next === true)}
              data-testid={`keys-key-${key.name}`}
            />
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground" title={key.name}>
              {key.name}
            </span>
          </label>
        ))}
        {stay.map((one) => (
          <FileName key={one.file} note={`${one.keys === 1 ? "1 key stays" : `${one.keys} keys stay`} here`}>
            {one.file}
          </FileName>
        ))}
      </div>
    </div>
  );
}

function FileName(props: { readonly children: string; readonly note?: string | undefined }) {
  return (
    <p className="flex min-h-7 items-center gap-2 px-3.5 text-xs text-muted-foreground">
      <span className="min-w-0 truncate font-mono">{props.children}</span>
      {props.note ? <span className="ml-auto shrink-0">{props.note}</span> : null}
    </p>
  );
}
