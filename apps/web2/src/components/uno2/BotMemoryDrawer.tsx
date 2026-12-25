/**
 * A bot's editable memory: notes grouped by scope (General, then each
 * project), a quiet `Add note` composer, hover-reveal delete per note and a
 * `Distill` action that tidies duplicates. Used as a slide-over on the bot
 * screen and as the Memory tab of Bot Settings.
 *
 * @module components/uno2/BotMemoryDrawer
 */
import { ChevronDownIcon, ChevronRightIcon, PlusIcon, SparklesIcon, XIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useMemo, useState } from "react";

import { botErrorText } from "../../uno2/botErrorText";
import type { BotDiaryDay, BotWorkspacePulse, MemoryFact, MemoryFactKind } from "../../uno2/types";
import { useBotMemory, useBotMemoryMutations } from "../../uno2/useUno2Data";
import { cn } from "../../lib/utils";
import { toastManager } from "../ui/toast";
import { BotMessageContent } from "./BotMessageContent";
import { QuietButton, TextAction } from "./uno2Layout";

/** `bot` → General, `project:uno-2.0` → uno-2.0. */
export function memoryScopeLabel(scope: string): string {
  if (scope === "bot") return "General";
  if (scope === "uno-1.x:assistant") return "From your assistant in Uno 1.x";
  if (scope.startsWith("project:")) return scope.slice("project:".length);
  return scope;
}

const KIND_OPTIONS: readonly { readonly id: MemoryFactKind; readonly label: string }[] = [
  { id: "fact", label: "Fact" },
  { id: "decision", label: "Decision" },
  { id: "preference", label: "Preference" },
  { id: "convention", label: "Rule" },
];

const FIELD_CLASS =
  "h-8 rounded-lg border border-border bg-background px-2.5 text-[13px] text-foreground outline-none focus:border-foreground/25";

/** General first, then projects in name order. */
export function sortMemoryScopes<T>(
  entries: readonly (readonly [string, T])[],
): (readonly [string, T])[] {
  return entries.toSorted(([a], [b]) => {
    if (a === "bot") return -1;
    if (b === "bot") return 1;
    return a.localeCompare(b);
  });
}

function AddNoteForm(props: {
  readonly scopes: readonly string[];
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onSave: (input: { scope: string; kind: MemoryFactKind; text: string }) => Promise<void>;
}) {
  const [scope, setScope] = useState(props.scopes[0] ?? "bot");
  const [kind, setKind] = useState<MemoryFactKind>("fact");
  const [text, setText] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    await props.onSave({ scope, kind, text: text.trim() });
    setText("");
  };

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-3"
      data-testid="bot-memory-add-form"
    >
      <textarea
        autoFocus
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="Something worth remembering"
        rows={2}
        aria-label="Note"
        className="w-full resize-none bg-transparent px-1 text-[13px] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/70"
      />
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Where it applies"
          value={scope}
          onChange={(event) => setScope(event.target.value)}
          className={FIELD_CLASS}
        >
          {props.scopes.map((item) => (
            <option key={item} value={item}>
              {memoryScopeLabel(item)}
            </option>
          ))}
        </select>
        <select
          aria-label="Kind"
          value={kind}
          onChange={(event) => setKind(event.target.value as MemoryFactKind)}
          className={FIELD_CLASS}
        >
          {KIND_OPTIONS.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
        <div className="ms-auto flex items-center gap-2">
          <TextAction onClick={props.onCancel}>Cancel</TextAction>
          <QuietButton type="submit" disabled={props.busy || !text.trim()}>
            Save
          </QuietButton>
        </div>
      </div>
    </form>
  );
}

const KIND_LABEL: Readonly<Record<MemoryFactKind, string>> = {
  fact: "Fact",
  decision: "Decision",
  preference: "Preference",
  convention: "Rule",
};

function formatSyncAge(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "Synced";
  const mins = Math.max(0, Math.floor((Date.now() - ms) / 60_000));
  if (mins < 1) return "Synced just now";
  if (mins < 60) return `Synced ${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `Synced ${hrs}h ago`;
  return `Synced ${Math.floor(hrs / 24)}d ago`;
}

function WorkspacePulseSection(props: { readonly pulse: BotWorkspacePulse }) {
  const [expanded, setExpanded] = useState(false);
  const firstLine =
    props.pulse.summary
      .split("\n")
      .map((l) => l.replace(/^#+\s*|^-\s*/g, "").trim())
      .find(Boolean) ?? "Workspace summary synced automatically";
  return (
    <section className="flex flex-col gap-2" data-testid="memory-workspace-pulse">
      <div className="flex items-center justify-between px-1">
        <h3 className="text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
          What it knows right now
        </h3>
        <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <span aria-hidden className="size-1.5 rounded-full bg-emerald-500" />
          {formatSyncAge(props.pulse.updated_at)}
        </span>
      </div>
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="flex w-full cursor-pointer items-center gap-2 px-4 py-3 text-left transition-colors hover:bg-accent/40"
        >
          {expanded ? (
            <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">{firstLine}</span>
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {expanded ? "Hide" : "Show"}
          </span>
        </button>
        {expanded ? (
          <div className="max-h-72 overflow-y-auto border-t border-border px-4 py-3">
            <BotMessageContent
              text={props.pulse.summary}
              className="text-xs leading-relaxed text-muted-foreground"
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}

function RecentDiarySection(props: { readonly days: readonly BotDiaryDay[] }) {
  const [expanded, setExpanded] = useState(false);
  const totalEntries = props.days.reduce((sum, d) => sum + d.entries.length, 0);
  if (totalEntries === 0) return null;
  const ordered = props.days.toReversed();
  return (
    <section className="flex flex-col gap-2" data-testid="memory-recent-diary">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="flex cursor-pointer items-center gap-1.5 px-1 text-left"
      >
        {expanded ? (
          <ChevronDownIcon className="size-3 text-muted-foreground" />
        ) : (
          <ChevronRightIcon className="size-3 text-muted-foreground" />
        )}
        <h3 className="text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
          {props.days.length === 1 ? "Last day" : `Last ${props.days.length} days`}
        </h3>
      </button>
      {expanded ? (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {ordered.map((day) => (
            <div key={day.date} className="px-4 py-3">
              <p className="mb-1.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                {day.date}
              </p>
              <ul className="flex flex-col gap-1.5">
                {day.entries.map((entry) => (
                  <li key={entry.id} className="text-xs leading-relaxed text-foreground/90">
                    {entry.text}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function FactRow(props: {
  readonly fact: MemoryFact;
  readonly busy: boolean;
  /** Where the note applies, said on the row when it stands outside its own section. */
  readonly scope?: string;
  readonly onConfirm?: () => void;
  readonly onDelete: () => void;
}) {
  const kind = KIND_LABEL[props.fact.kind] ?? props.fact.kind;
  return (
    <div
      className="group flex items-start gap-3 px-4 py-3"
      data-testid={`memory-fact-${props.fact.id}`}
    >
      <div className="min-w-0 flex-1">
        <p className="text-[13px] leading-relaxed whitespace-pre-line text-foreground">{props.fact.text}</p>
        <span className="mt-0.5 block text-[11px] text-muted-foreground">
          {props.scope ? `${memoryScopeLabel(props.scope)} · ${kind}` : kind}
        </span>
      </div>
      {props.onConfirm ? (
        <QuietButton disabled={props.busy} onClick={props.onConfirm}>
          Confirm
        </QuietButton>
      ) : null}
      <button
        type="button"
        aria-label="Forget this note"
        disabled={props.busy}
        onClick={props.onDelete}
        className={cn(
          "-me-1 mt-0.5 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:cursor-default",
          props.onConfirm
            ? null
            : "opacity-0 focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100",
        )}
      >
        <XIcon className="size-3.5" />
      </button>
    </div>
  );
}

function NoteBox(props: { readonly children: ReactNode }) {
  return (
    <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
      {props.children}
    </div>
  );
}

/** The memory list with add, delete and distill; no frame of its own. */
export function BotMemoryList(props: {
  readonly botId: string;
  readonly botName: string;
  readonly projects: readonly string[];
  /** Show the Distill action in this list's own header row. */
  readonly showDistill?: boolean;
}) {
  const memoryQuery = useBotMemory(props.botId);
  const { add, remove, confirm, distill } = useBotMemoryMutations(props.botId);
  const [adding, setAdding] = useState(false);

  const scopes = useMemo(
    () => sortMemoryScopes(Object.entries(memoryQuery.data?.scopes ?? {})),
    [memoryQuery.data],
  );
  const scopeChoices = useMemo(() => {
    const all = new Set<string>([
      "bot",
      ...props.projects.filter((slug) => slug !== "*").map((slug) => `project:${slug}`),
    ]);
    for (const [scope] of scopes) all.add(scope);
    return [...all];
  }, [props.projects, scopes]);
  const totalFacts = useMemo(
    () => scopes.reduce((sum, [, data]) => sum + data.facts.length, 0),
    [scopes],
  );

  const waiting = useMemo(
    () =>
      scopes.flatMap(([scope, data]) =>
        data.facts.filter((fact) => fact.awaits_confirmation).map((fact) => ({ scope, fact })),
      ),
    [scopes],
  );

  // A section whose notes all wait stands only above.
  const inForce = useMemo(
    () =>
      scopes
        .map(([scope, data]) => ({
          scope,
          facts: data.facts.filter((fact) => !fact.awaits_confirmation),
          empty: data.facts.length === 0,
        }))
        .filter((section) => section.empty || section.facts.length > 0),
    [scopes],
  );

  const failed = (title: string) => (error: unknown) => {
    toastManager.add({
      type: "error",
      title,
      description: botErrorText(error),
    });
  };
  const forget = (factId: string, scope: string) =>
    void remove.mutateAsync({ factId, scope }).catch(failed("Couldn't forget note"));

  const runDistill = async () => {
    try {
      const result = await distill.mutateAsync();
      const removed = result.facts_removed ?? 0;
      toastManager.add({
        type: "success",
        title: removed > 0 ? `Tidied ${removed} duplicate notes` : "Memory is already tidy",
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't tidy memory",
        description: botErrorText(error),
      });
    }
  };

  return (
    <div className="flex flex-col gap-6" data-testid="bot-memory-list">
      <div className="flex items-center gap-4">
        <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">
          What {props.botName} remembers. It updates as you talk.
        </p>
        {props.showDistill && totalFacts >= 2 ? (
          <TextAction disabled={distill.isPending} onClick={() => void runDistill()}>
            <SparklesIcon />
            {distill.isPending ? "Tidying…" : "Tidy up"}
          </TextAction>
        ) : null}
        {!adding ? (
          <TextAction onClick={() => setAdding(true)} data-testid="bot-memory-add">
            <PlusIcon />
            Add note
          </TextAction>
        ) : null}
      </div>

      {adding ? (
        <AddNoteForm
          scopes={scopeChoices}
          busy={add.isPending}
          onCancel={() => setAdding(false)}
          onSave={async (input) => {
            try {
              await add.mutateAsync(input);
              setAdding(false);
            } catch (error) {
              toastManager.add({
                type: "error",
                title: "Note not saved",
                description: botErrorText(error),
              });
            }
          }}
        />
      ) : null}

      {memoryQuery.data?.workspace_pulse?.summary ? (
        <WorkspacePulseSection pulse={memoryQuery.data.workspace_pulse} />
      ) : null}

      {memoryQuery.data?.diary && memoryQuery.data.diary.length > 0 ? (
        <RecentDiarySection days={memoryQuery.data.diary} />
      ) : null}

      {waiting.length > 0 ? (
        <section className="flex flex-col gap-2" data-testid="bot-memory-waiting">
          <h3 className="px-1 text-2xs font-medium uppercase tracking-[0.06em] text-muted-foreground">
            Waiting for your OK
          </h3>
          <p className="px-1 text-xs leading-relaxed text-muted-foreground">
            With these old notes {props.botName} would ask you less before paying, deleting, sending
            or publishing. They aren't used until you confirm.
          </p>
          <NoteBox>
            {waiting.map(({ scope, fact }) => (
              <FactRow
                key={`${scope}:${fact.id}`}
                fact={fact}
                scope={scope}
                busy={remove.isPending || confirm.isPending}
                onConfirm={() =>
                  void confirm
                    .mutateAsync({ factId: fact.id, scope })
                    .catch(failed("Couldn't confirm note"))
                }
                onDelete={() => forget(fact.id, scope)}
              />
            ))}
          </NoteBox>
        </section>
      ) : null}

      {memoryQuery.isLoading ? null : scopes.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">Nothing saved yet.</p>
      ) : (
        inForce.map(({ scope, facts }) => (
          <section key={scope} className="flex flex-col gap-2">
            <h3 className="px-1 text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
              {memoryScopeLabel(scope)}
            </h3>
            <NoteBox>
              {facts.length === 0 ? (
                <p className="px-4 py-3 text-[13px] text-muted-foreground">Nothing saved yet.</p>
              ) : (
                facts.map((fact) => (
                  <FactRow
                    key={fact.id}
                    fact={fact}
                    busy={remove.isPending}
                    onDelete={() => forget(fact.id, scope)}
                  />
                ))
              )}
            </NoteBox>
          </section>
        ))
      )}
    </div>
  );
}

/** Slide-over on the right of the bot screen; Escape or backdrop click closes it. */
export function BotMemoryDrawer(props: {
  readonly botId: string;
  readonly botName: string;
  readonly projects: readonly string[];
  readonly onClose: () => void;
}) {
  const { onClose } = props;
  const memoryQuery = useBotMemory(props.botId);
  const { distill } = useBotMemoryMutations(props.botId);
  const totalFacts = useMemo(
    () =>
      Object.values(memoryQuery.data?.scopes ?? {}).reduce(
        (sum, scope) => sum + scope.facts.length,
        0,
      ),
    [memoryQuery.data],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <>
      <div
        aria-hidden
        data-testid="bot-memory-backdrop"
        onClick={onClose}
        className="absolute inset-0 z-10 bg-background/40 backdrop-blur-[1px]"
      />
      <aside
        data-testid="bot-memory-panel"
        aria-label="Memory"
        className="absolute inset-y-0 right-0 z-20 flex w-full max-w-[min(380px,100%)] flex-col border-s border-border bg-background shadow-float"
      >
        <div className="flex h-12 shrink-0 items-center gap-2 px-5">
          <h2 className="min-w-0 flex-1 text-sm font-medium">Memory</h2>
          {totalFacts >= 2 ? (
            <TextAction
              disabled={distill.isPending}
              onClick={() =>
                void distill.mutateAsync().then(
                  () => toastManager.add({ type: "success", title: "Memory tidied" }),
                  () => toastManager.add({ type: "error", title: "Couldn't tidy memory" }),
                )
              }
              data-testid="bot-memory-distill"
            >
              <SparklesIcon />
              Tidy up
            </TextAction>
          ) : null}
          <button
            type="button"
            aria-label="Close memory"
            onClick={onClose}
            className="ms-1 inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <XIcon className="size-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-1 pb-8">
          <BotMemoryList botId={props.botId} botName={props.botName} projects={props.projects} />
        </div>
      </aside>
    </>
  );
}
