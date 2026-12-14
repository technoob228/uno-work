/**
 * "Memory & models" on the assistant page (assistants MVP, 0.0.106; spec
 * reports/day_2026-10-02/assistants/spec-projects/SPEC-memory-models.md):
 *
 * - Memory — NOTES.md as editable lines, USER.md and SOUL.md as text, and
 *   "Instructions" (AGENTS.md: shown, edited behind "Edit instructions
 *   (advanced)", Uno's newer versions offered with "Update and keep my
 *   edits");
 * - Models — ROUTING.md as a table "kind of task → model, thinking", with the
 *   assistant's proposals to change the person's rows (Yes / No);
 * - Chats it started — model, status, tokens per chat (no $, decision 02.10);
 * - Computers it can use — the place for cross-machine chats (Soon).
 *
 * Every block takes the assistant's `projectId`: several assistants live on
 * one computer since 02.10 evening (the default one when absent).
 *
 * Files live on the assistant's computer: the blocks need it awake. Every
 * save sends the content it started from (`base`), so a line the assistant
 * wrote meanwhile is kept, not overwritten.
 */
import {
  ASSISTANT_PROJECT_ID,
  type AssistantChatSummary,
  type AssistantEditableFileName,
  type EnvironmentId,
  type ModelSelection,
} from "@t3tools/contracts";
import { simpleTaskRule, withSimpleTask } from "@t3tools/shared/modelRoles";
import {
  merge3,
  splitAgentsProfile,
  type ConflictChoice,
  type MergeChunk,
} from "@t3tools/shared/assistantInstructions";
import {
  acceptProposal,
  addNote,
  declineProposal,
  editNote,
  parseNotes,
  parseProposals,
  parseRouting,
  proposalFor,
  removeLine,
  ROUTING_SELF_HARNESS,
  ROUTING_THINKING,
  thinkingOf,
  writeRouting,
  type RoutingProposal,
  type RoutingRule,
  type RoutingThinking,
} from "@t3tools/shared/assistantMemory";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { FileTextIcon, LoaderCircleIcon, TableIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { waitForThreadInStore } from "../../assistant/useAssistantChat";
import { useEnvironmentProviders } from "../../environments/settings/serverSettings";
import { useMachineRows } from "../../hooks/useMachineRows";
import {
  getAssistantInstructions,
  listAssistantChats,
  readAssistantFile,
  resolveAssistantInstructions,
  writeAssistantFile,
} from "../../lib/managerApi";
import { cn } from "../../lib/utils";
import { useStore } from "../../store";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { Block } from "./AssistantBits";
import {
  appliedPersonRules,
  chatCostText,
  chatTokensNote,
  choiceValue,
  formatTokens,
  formatUsd,
  modelChoices,
  weekTotals,
  type ModelChoice,
} from "./assistantMemoryModels.logic";

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** "2 Oct" for a `YYYY-MM-DD` date. */
function shortDate(date: string): string {
  const parsed = new Date(`${date}T12:00:00`);
  return Number.isNaN(parsed.getTime())
    ? date
    : parsed.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function SavedHint({ at }: { at: number }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (at === 0) return;
    setVisible(true);
    const timer = window.setTimeout(() => setVisible(false), 1_500);
    return () => window.clearTimeout(timer);
  }, [at]);
  return (
    <span
      aria-live="polite"
      className={cn(
        "text-xs text-success-foreground transition-opacity",
        visible ? "opacity-100" : "opacity-0",
      )}
    >
      Saved
    </span>
  );
}

/** One assistant file: its content, and a save that keeps crossing writes. */
export function useAssistantFile(
  environmentId: EnvironmentId,
  projectId: string,
  name: AssistantEditableFileName,
) {
  const queryClient = useQueryClient();
  const key = ["uno-assistant-file", environmentId, projectId, name] as const;
  const file = useQuery({
    queryKey: key,
    retry: false,
    queryFn: () =>
      readAssistantFile({ environmentId, projectId, name }).then((result) => result.content),
  });
  const [savedAt, setSavedAt] = useState(0);
  const save = async (next: string, base: string) => {
    if (next === base) return;
    try {
      const result = await writeAssistantFile({
        environmentId,
        projectId,
        name,
        content: next,
        base,
      });
      queryClient.setQueryData(key, result.content ?? next);
      setSavedAt(Date.now());
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: "Couldn't save",
        description: errorText(cause, "The assistant's computer didn't answer."),
      });
      void queryClient.invalidateQueries({ queryKey: key });
    }
  };
  return { file, save, savedAt, key };
}

// ── Memory ───────────────────────────────────────────────────────────

type MemoryTab = "notes" | "user" | "soul" | "instructions";

export function MemoryBlock({
  name,
  environmentId,
  projectId = ASSISTANT_PROJECT_ID,
  waking,
  onWake,
  jobFirst = false,
}: {
  name: string;
  environmentId: EnvironmentId | null;
  projectId?: string;
  waking: boolean;
  onWake: () => void;
  /** Opens on what it should do, for the page's Role & instructions. */
  jobFirst?: boolean;
}) {
  if (!environmentId) {
    return (
      <Block title="Memory" testId="assistant-memory">
        <AsleepLine name={name} waking={waking} onWake={onWake} what="Its memory" />
      </Block>
    );
  }
  return (
    <AwakeMemory
      name={name}
      environmentId={environmentId}
      projectId={projectId}
      jobFirst={jobFirst}
    />
  );
}

function AsleepLine({
  name,
  waking,
  onWake,
  what,
}: {
  name: string;
  waking: boolean;
  onWake: () => void;
  what: string;
}) {
  return (
    <div className="flex items-center gap-3 py-1">
      <p className="min-w-0 flex-1 text-sm text-muted-foreground">
        {name} is asleep. {what} lives on its computer.
      </p>
      <Button size="xs" variant="outline" onClick={onWake} disabled={waking}>
        {waking ? <LoaderCircleIcon className="size-3.5 animate-spin" /> : null}
        Wake to see it
      </Button>
    </div>
  );
}

function AwakeMemory({
  name,
  environmentId,
  projectId,
  jobFirst,
}: {
  name: string;
  environmentId: EnvironmentId;
  projectId: string;
  jobFirst: boolean;
}) {
  const [tab, setTab] = useState<MemoryTab>(jobFirst ? "soul" : "notes");
  const notes = useAssistantFile(environmentId, projectId, "NOTES.md");
  const user = useAssistantFile(environmentId, projectId, "USER.md");
  const soul = useAssistantFile(environmentId, projectId, "SOUL.md");
  const agents = useAssistantFile(environmentId, projectId, "AGENTS.md");
  const savedAt = Math.max(notes.savedAt, user.savedAt, soul.savedAt, agents.savedAt);

  return (
    <Block title="Memory" action={<SavedHint at={savedAt} />} testId="assistant-memory">
      <p className="pb-2 text-sm text-muted-foreground">
        What {name} knows in every chat, including the chats it starts.
      </p>
      <div
        role="tablist"
        className="mb-3 inline-flex rounded-lg border border-border bg-muted/40 p-0.5"
      >
        {(jobFirst
          ? ([
              ["soul", "What it should do"],
              ["instructions", "Instructions"],
              ["notes", `What ${name} remembers`],
              ["user", "About you"],
            ] as const)
          : ([
              ["notes", `What ${name} remembers`],
              ["user", "About you"],
              ["soul", `Who ${name} is`],
              ["instructions", "Instructions"],
            ] as const)
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={cn(
              "cursor-pointer rounded-md px-2.5 py-1 text-xs transition-colors",
              tab === id
                ? "bg-background font-medium text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
            data-testid={`assistant-memory-tab-${id}`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "notes" ? (
        <NotesList name={name} file={notes} />
      ) : tab === "user" ? (
        <TextFile
          file={user}
          placeholder="Who you are, how you like answers, what matters to you."
          testId="assistant-memory-user"
        />
      ) : tab === "soul" ? (
        <TextFile
          file={soul}
          placeholder={`${name}'s job and its rules, in your words.`}
          testId="assistant-memory-soul"
        />
      ) : (
        <InstructionsTab
          name={name}
          environmentId={environmentId}
          projectId={projectId}
          file={agents}
        />
      )}
    </Block>
  );
}

// ── Instructions (AGENTS.md) ──────────────────────────────────────────

/**
 * AGENTS.md: the person may edit all of it (decision 02.10), but editing sits
 * behind "Edit instructions (advanced)" — a broken system prompt breaks the
 * assistant, and most rules fit better in "Who … is". Uno's newer versions:
 * an untouched file is updated by the computer itself; an edited one gets
 * the banner "Uno has newer instructions".
 */
function InstructionsTab({
  name,
  environmentId,
  projectId,
  file,
}: {
  name: string;
  environmentId: EnvironmentId;
  projectId: string;
  file: AssistantFile;
}) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const statusKey = ["uno-assistant-instructions", environmentId, projectId] as const;
  const status = useQuery({
    queryKey: statusKey,
    retry: false,
    queryFn: () => getAssistantInstructions({ environmentId, projectId }),
  });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: statusKey });
    void queryClient.invalidateQueries({ queryKey: file.key });
  };
  const text = file.file.data ?? "";
  return (
    <div className="flex flex-col gap-2" data-testid="assistant-memory-instructions">
      {status.data?.state === "update-available" ? (
        <InstructionsUpdate
          environmentId={environmentId}
          projectId={projectId}
          status={status.data}
          onDone={refresh}
        />
      ) : null}
      <p className="text-xs text-muted-foreground">
        How {name} works: written by Uno for every assistant
        {status.data?.state === "edited" ? ", with your changes" : ""}. Your own rules fit better in
        “Who {name} is”.
      </p>
      {editing ? (
        <>
          <p className="text-xs text-warning-foreground">
            A broken instruction can stop {name} from working. Uno keeps its own version: you can
            always go back to it.
          </p>
          <TextFile file={file} placeholder="" testId="assistant-memory-agents" rows={14} mono />
          <div className="flex gap-2">
            <Button size="xs" variant="ghost" onClick={() => setEditing(false)}>
              Done
            </Button>
            {status.data && status.data.state !== "current" ? (
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  void resolveAssistantInstructions({ environmentId, projectId, action: "replace" })
                    .then(refresh)
                    .catch(() => undefined)
                }
              >
                Go back to Uno's version
              </Button>
            ) : null}
          </div>
        </>
      ) : (
        <>
          <pre className="max-h-64 overflow-auto rounded-lg bg-muted/50 px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
            {file.file.isLoading ? "Loading…" : text}
          </pre>
          <div>
            <Button
              size="xs"
              variant="outline"
              onClick={() => setEditing(true)}
              data-testid="assistant-instructions-edit"
            >
              Edit instructions (advanced)
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function InstructionsUpdate({
  environmentId,
  projectId,
  status,
  onDone,
}: {
  environmentId: EnvironmentId;
  projectId: string;
  status: { readonly current: string; readonly base: string; readonly next: string };
  onDone: () => void;
}) {
  const [showChanges, setShowChanges] = useState(false);
  const [busy, setBusy] = useState(false);
  const chunks = useMemo(
    () => merge3(status.base, splitAgentsProfile(status.current).body, status.next),
    [status],
  );
  const conflicts = chunks.filter(
    (chunk): chunk is Extract<MergeChunk, { kind: "conflict" }> => chunk.kind === "conflict",
  );
  const [choices, setChoices] = useState<ConflictChoice[]>(() => conflicts.map(() => "both"));
  const [resolving, setResolving] = useState(false);
  const changes = useMemo(() => lineChanges(status.base, status.next), [status]);
  const act = async (action: "update" | "keep") => {
    setBusy(true);
    try {
      await resolveAssistantInstructions({
        environmentId,
        projectId,
        action,
        ...(action === "update" ? { choices } : {}),
      });
      onDone();
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: "Couldn't update the instructions",
        description: errorText(cause, "The computer didn't answer."),
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="rounded-xl bg-warning/8 px-3 py-2.5 text-sm"
      data-testid="assistant-instructions-update"
    >
      <p className="font-medium">Uno has newer instructions</p>
      <p className="text-xs text-muted-foreground">
        You changed these instructions, so Uno didn't replace them.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="xs" variant="ghost" onClick={() => setShowChanges((open) => !open)}>
          {showChanges ? "Hide changes" : "See changes"}
        </Button>
        <Button
          size="xs"
          disabled={busy}
          onClick={() =>
            conflicts.length > 0 && !resolving ? setResolving(true) : void act("update")
          }
          data-testid="assistant-instructions-merge"
        >
          Update and keep my edits
        </Button>
        <Button size="xs" variant="outline" disabled={busy} onClick={() => void act("keep")}>
          Keep mine
        </Button>
      </div>
      {showChanges ? (
        <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-background px-2 py-1.5 font-mono text-[11px] whitespace-pre-wrap">
          {changes.map((change) => (
            <span
              key={`${change.kind}:${change.text}`}
              className={
                change.kind === "added"
                  ? "text-success-foreground"
                  : "text-destructive line-through"
              }
            >
              {change.kind === "added" ? "+ " : "- "}
              {change.text}
              {"\n"}
            </span>
          ))}
        </pre>
      ) : null}
      {resolving ? (
        <div className="mt-2 flex flex-col gap-2">
          <p className="text-xs">
            You and Uno changed the same {conflicts.length === 1 ? "place" : "places"}. Pick what
            stays:
          </p>
          {conflicts.map((conflict, index) => (
            <div
              key={`${conflict.base.join("\n")}|${conflict.mine.join("\n")}`}
              className="rounded-lg bg-background p-2 text-xs"
            >
              <div className="grid gap-2 sm:grid-cols-2">
                <pre className="font-mono whitespace-pre-wrap">
                  {conflict.mine.join("\n") || "(removed)"}
                </pre>
                <pre className="font-mono whitespace-pre-wrap">
                  {conflict.theirs.join("\n") || "(removed)"}
                </pre>
              </div>
              <div className="mt-1 flex gap-1" role="radiogroup">
                {(
                  [
                    ["mine", "Mine"],
                    ["theirs", "Uno's"],
                    ["both", "Both"],
                  ] as const
                ).map(([value, label]) => (
                  <Button
                    key={value}
                    size="xs"
                    variant={choices[index] === value ? "default" : "ghost"}
                    onClick={() =>
                      setChoices((current) =>
                        current.map((choice, at) => (at === index ? value : choice)),
                      )
                    }
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </div>
          ))}
          <div>
            <Button size="xs" disabled={busy} onClick={() => void act("update")}>
              Apply
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Lines Uno removed and added between two versions, in order (for "See changes"). */
function lineChanges(
  before: string,
  after: string,
): ReadonlyArray<{ readonly kind: "added" | "removed"; readonly text: string }> {
  const out: Array<{ kind: "added" | "removed"; text: string }> = [];
  const beforeLines = new Set(before.split("\n"));
  const afterLines = new Set(after.split("\n"));
  for (const line of before.split("\n")) {
    if (!afterLines.has(line) && line.trim().length > 0) out.push({ kind: "removed", text: line });
  }
  for (const line of after.split("\n")) {
    if (!beforeLines.has(line) && line.trim().length > 0) out.push({ kind: "added", text: line });
  }
  return out;
}

type AssistantFile = ReturnType<typeof useAssistantFile>;

function NotesList({ name, file }: { name: string; file: AssistantFile }) {
  const [draft, setDraft] = useState("");
  const content = file.file.data ?? "";
  const notes = useMemo(() => parseNotes(content), [content]);
  if (file.file.isLoading) return <p className="py-1 text-sm text-muted-foreground">Loading…</p>;
  if (file.file.isError) {
    return (
      <p className="py-1 text-sm text-muted-foreground">
        Couldn't read the notes: {errorText(file.file.error, "the computer didn't answer.")}
      </p>
    );
  }
  const remember = () => {
    const text = draft.trim();
    if (text.length === 0) return;
    setDraft("");
    void file.save(addNote(content, text, today()), content);
  };
  return (
    <div data-testid="assistant-memory-notes">
      {notes.length === 0 ? (
        <p className="py-1 text-sm text-muted-foreground">Nothing yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border/50">
          {notes.map((note) => (
            <li key={`${note.line}-${note.text}`} className="group flex items-start gap-2 py-1.5">
              <span
                contentEditable
                suppressContentEditableWarning
                role="textbox"
                aria-label="Note"
                className="min-w-0 flex-1 rounded px-1 text-sm outline-none focus:bg-muted/60"
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    event.currentTarget.blur();
                  }
                }}
                onBlur={(event) => {
                  const text = event.currentTarget.textContent ?? "";
                  if (text.trim() === note.text) return;
                  void file.save(editNote(content, note.line, text, today()), content);
                }}
              >
                {note.text}
              </span>
              <span className="shrink-0 pt-0.5 text-xs whitespace-nowrap text-muted-foreground">
                {note.fromPerson ? "You told me" : name}
                {note.date ? ` · ${shortDate(note.date)}` : ""}
              </span>
              <button
                type="button"
                aria-label="Forget this"
                title="Forget this"
                onClick={() => void file.save(removeLine(content, note.line), content)}
                className="cursor-pointer rounded p-0.5 text-muted-foreground opacity-60 hover:bg-accent hover:text-foreground group-hover:opacity-100"
              >
                <XIcon className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="mt-2 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          remember();
        }}
      >
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Remember something…"
          className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm outline-none focus:border-ring"
          data-testid="assistant-memory-add"
        />
        <Button size="sm" variant="outline" type="submit" disabled={draft.trim().length === 0}>
          Remember
        </Button>
      </form>
      <p className="pt-1.5 text-xs text-muted-foreground">
        Or say “remember that…” in any chat with {name}.
      </p>
    </div>
  );
}

function TextFile({
  file,
  placeholder,
  testId,
  rows = 6,
  mono = false,
}: {
  file: AssistantFile;
  placeholder: string;
  testId: string;
  rows?: number;
  mono?: boolean;
}) {
  const content = file.file.data;
  const [text, setText] = useState<string | null>(null);
  // A fresh read replaces the local text only when nothing is being typed.
  const [base, setBase] = useState<string | null>(null);
  useEffect(() => {
    if (content !== undefined && (text === null || text === base)) {
      setText(content);
      setBase(content);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content]);
  if (file.file.isLoading || text === null || base === null) {
    return <p className="py-1 text-sm text-muted-foreground">Loading…</p>;
  }
  return (
    <textarea
      value={text}
      rows={rows}
      placeholder={placeholder}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        if (text === base) return;
        const sent = text;
        void file.save(sent, base).then(() => setBase(sent));
      }}
      className={cn(
        "w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm leading-relaxed outline-none focus:border-ring",
        mono && "font-mono text-xs",
      )}
      data-testid={testId}
    />
  );
}

// ── Models ───────────────────────────────────────────────────────────

const SOURCE_LABEL: Record<RoutingRule["source"], string> = {
  you: "You set",
  learned: "Learned",
  default: "Starting point",
};

export function ModelsBlock({
  name,
  environmentId,
  projectId = ASSISTANT_PROJECT_ID,
  waking,
  onWake,
}: {
  name: string;
  environmentId: EnvironmentId | null;
  projectId?: string;
  waking: boolean;
  onWake: () => void;
}) {
  if (!environmentId) {
    return (
      <Block title="Models" testId="assistant-models">
        <AsleepLine name={name} waking={waking} onWake={onWake} what="Its model table" />
      </Block>
    );
  }
  return <AwakeModels name={name} environmentId={environmentId} projectId={projectId} />;
}

/** ROUTING.md with what its editors need: the rules, the model choices, a save. */
export function useRouting(environmentId: EnvironmentId, projectId: string, name: string) {
  const routing = useAssistantFile(environmentId, projectId, "ROUTING.md");
  const providers = useEnvironmentProviders(environmentId);
  const choices = useMemo(() => modelChoices(providers, name), [providers, name]);
  const content = routing.file.data ?? "";
  const parsed = useMemo(() => parseRouting(content), [content]);
  const saveRules = (rules: ReadonlyArray<RoutingRule>) =>
    void routing.save(writeRouting(content, rules), content);
  return { routing, providers, choices, content, parsed, saveRules };
}

export type Routing = ReturnType<typeof useRouting>;

function AwakeModels({
  name,
  environmentId,
  projectId,
}: {
  name: string;
  environmentId: EnvironmentId;
  projectId: string;
}) {
  const routing = useRouting(environmentId, projectId, name);
  return (
    <Block
      title="Models"
      action={<SavedHint at={routing.routing.savedAt} />}
      testId="assistant-models"
    >
      <p className="pb-2 text-sm text-muted-foreground">
        Which AI {name} uses for which task. {name} tunes the rows you didn't set when a cheaper
        model keeps doing the job.
      </p>
      <RoutingTable name={name} routing={routing} />
    </Block>
  );
}

function RoutingTable({ name, routing: r }: { name: string; routing: Routing }) {
  const { routing, choices, content, parsed, saveRules } = r;
  const [newTask, setNewTask] = useState("");
  const proposals = useMemo(() => parseProposals(content), [content]);
  const updateRule = (index: number, patch: Partial<RoutingRule>) =>
    saveRules(
      parsed.rules.map((rule, at) => (at === index ? { ...rule, ...patch, source: "you" } : rule)),
    );

  return routing.file.isLoading ? (
    <p className="py-1 text-sm text-muted-foreground">Loading…</p>
  ) : routing.file.isError ? (
    <p className="py-1 text-sm text-muted-foreground">
      Couldn't read the table: {errorText(routing.file.error, "the computer didn't answer.")}
    </p>
  ) : (
    <>
      <div className="overflow-x-auto">
        <table className="w-full text-sm" data-testid="assistant-models-table">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th className="py-1.5 pr-2 font-normal">Kind of task</th>
              <th className="py-1.5 pr-2 font-normal">Model</th>
              <th className="py-1.5 pr-2 font-normal">Thinking</th>
              <th className="py-1.5 font-normal" />
              <th className="w-6" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {parsed.rules.map((rule, index) => (
              <RuleRow
                key={`${rule.taskType}|${rule.harness}|${rule.model}`}
                name={name}
                rule={rule}
                choices={choices}
                proposal={rule.source === "you" ? proposalFor(proposals, rule) : null}
                onAnswer={(proposal, yes) =>
                  void routing.save(
                    yes
                      ? acceptProposal(content, proposal)
                      : declineProposal(content, proposal, today()),
                    content,
                  )
                }
                onChange={(patch) => updateRule(index, patch)}
                onRemove={() => saveRules(parsed.rules.filter((_, at) => at !== index))}
              />
            ))}
          </tbody>
        </table>
      </div>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const taskType = newTask.trim();
          if (taskType.length === 0) return;
          setNewTask("");
          const first = choices.find((choice) => choice.reason === null && choice.model !== "");
          saveRules([
            ...parsed.rules,
            {
              taskType,
              harness: first?.harness ?? ROUTING_SELF_HARNESS,
              model: first?.model ?? "",
              effort: "",
              source: "you",
              note: "",
            },
          ]);
        }}
      >
        <input
          value={newTask}
          onChange={(event) => setNewTask(event.target.value)}
          placeholder="New kind of task, e.g. Emails to clients"
          className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm outline-none focus:border-ring"
          data-testid="assistant-models-add"
        />
        <Button size="sm" variant="outline" type="submit" disabled={newTask.trim().length === 0}>
          Add
        </Button>
      </form>
      <p className="pt-1.5 text-xs text-muted-foreground">
        Or tell {name} in chat: “remember: UI — Opus, high”. Rows you set stay as you set them:{" "}
        {name} only suggests a change when one keeps failing, and changes it after your Yes.
      </p>
      {parsed.outcomes.length > 0 ? (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-muted-foreground">
            What happened last time ({parsed.outcomes.length})
          </summary>
          <ul className="mt-1.5 flex flex-col gap-0.5 pl-1 text-xs text-muted-foreground">
            {parsed.outcomes
              .slice(-10)
              .toReversed()
              .map((outcome) => (
                <li key={outcome.text}>{outcome.text}</li>
              ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

// ── By kind of task (13.11 v2) ───────────────────────────────────────

/**
 * Settings → AI → "Simple tasks" (14.11): the "Simple tasks" row of each
 * assistant's ROUTING.md on this computer, set as the person's own row.
 */
export async function saveSimpleTaskRow(input: {
  readonly environmentId: EnvironmentId;
  readonly projectIds: ReadonlyArray<string>;
  readonly selection: Pick<ModelSelection, "instanceId" | "model">;
  readonly queryClient: QueryClient;
  /**
   * Uno applying its set by itself (useAutoModelRoles): an assistant whose
   * row the person set is skipped — unless it is still this, what Uno set.
   */
  readonly auto?: { readonly unoSet: Pick<ModelSelection, "instanceId" | "model"> | null };
}): Promise<void> {
  for (const projectId of input.projectIds) {
    const target = { environmentId: input.environmentId, projectId, name: "ROUTING.md" as const };
    const base = (await readAssistantFile(target)).content ?? "";
    const rules = parseRouting(base).rules;
    if (input.auto) {
      if (base.trim() === "") continue; // no assistant set up here yet
      const row = simpleTaskRule(rules);
      if (row?.source === "you") {
        const unoSet = input.auto.unoSet;
        if (!unoSet || row.harness !== unoSet.instanceId || row.model !== unoSet.model) continue;
      }
    }
    const next = writeRouting(
      base,
      withSimpleTask(
        rules,
        input.selection,
        input.auto ? "Uno's set for your plans" : "Settings → AI → Simple tasks",
      ),
    );
    if (next !== base) await writeAssistantFile({ ...target, content: next, base });
    await input.queryClient.invalidateQueries({
      queryKey: ["uno-assistant-file", input.environmentId, projectId, "ROUTING.md"],
    });
  }
}

/**
 * "Your rules from ROUTING.md · applied": the person's own rows and whether
 * each can start here (Misha 14.11: rules edited in the file must show up in
 * the interface as applied). `compact`: one line, for the top of Settings → AI.
 */
export function AppliedRules({
  name,
  routing,
  compact = false,
}: {
  name: string;
  routing: Routing;
  compact?: boolean;
}) {
  const applied = useMemo(
    () => appliedPersonRules(routing.parsed.rules, routing.choices),
    [routing.parsed.rules, routing.choices],
  );
  if (applied.length === 0) return null;
  const title = (
    <span className="font-medium text-foreground">
      Your rules from ROUTING.md · <span className="text-success-foreground">applied</span>
    </span>
  );
  if (compact) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="routing-applied-rules-line">
        {title}
        {": "}
        {applied.map((rule, index) => (
          <span key={rule.taskType}>
            {index > 0 ? "; " : null}
            <span className="text-foreground">{rule.taskType}</span> → {rule.model}
            {rule.notReady ? (
              <span className="text-warning-foreground"> ({rule.notReady})</span>
            ) : null}
          </span>
        ))}
      </p>
    );
  }
  return (
    <div
      className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs"
      data-testid="routing-applied-rules"
    >
      <p>{title}</p>
      <p className="text-muted-foreground">
        {name} starts these kinds of task on your pick, before the default model:
      </p>
      <ul className="mt-1 flex flex-col gap-0.5">
        {applied.map((rule) => (
          <li key={rule.taskType} className="flex flex-wrap gap-x-1.5">
            <span className="text-foreground">{rule.taskType}</span>
            <span className="text-muted-foreground">→ {rule.model}</span>
            {rule.notReady ? (
              <span className="text-warning-foreground">
                · {rule.notReady} — {name} asks you first
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * An assistant's rows by kind of task (its ROUTING.md), folded inside
 * Settings → AI → "Default model": a row the person set beats the default
 * model for that kind of task; the table's own rows ("Starting point",
 * "Learned") apply only on Auto (personRouting.ts).
 */
export function KindOfTaskTable({
  name,
  environmentId,
  projectId = ASSISTANT_PROJECT_ID,
}: {
  name: string;
  environmentId: EnvironmentId;
  projectId?: string;
}) {
  const routing = useRouting(environmentId, projectId, name);
  // The table, or ROUTING.md itself as text (Misha 13.11: "editable with
  // buttons and in the file itself"): the same file, saved on blur.
  const [asFile, setAsFile] = useState(false);
  const file = routing.routing.file;
  return (
    <div className="flex flex-col gap-1" data-testid="settings-kind-of-task">
      <div className="flex items-center justify-end gap-2">
        <SavedHint at={routing.routing.savedAt} />
        <Button
          size="xs"
          variant="ghost"
          onClick={() => setAsFile((value) => !value)}
          disabled={file.isLoading || file.isError}
          data-testid="assistant-models-file-toggle"
        >
          {asFile ? <TableIcon /> : <FileTextIcon />}
          {asFile ? "Table" : "Edit file"}
        </Button>
      </div>
      <AppliedRules name={name} routing={routing} />
      {asFile ? (
        <div className="flex flex-col gap-2" data-testid="assistant-models-file">
          <p className="text-xs text-muted-foreground">
            This is ROUTING.md, the file {name} reads before it starts a chat. A row with{" "}
            <code>you</code> in the Source column is your rule: chats for that kind of task start on
            it, and {name} never changes it. Saved when you click outside the text.
          </p>
          <TextFile
            file={routing.routing}
            placeholder=""
            testId="assistant-models-file-text"
            rows={16}
            mono
          />
        </div>
      ) : (
        <RoutingTable name={name} routing={routing} />
      )}
    </div>
  );
}

function RuleRow({
  name,
  rule,
  choices,
  proposal,
  onAnswer,
  onChange,
  onRemove,
}: {
  name: string;
  rule: RoutingRule;
  choices: ReadonlyArray<ModelChoice>;
  /** The assistant's proposal to change this row of the person's. */
  proposal: RoutingProposal | null;
  onAnswer: (proposal: RoutingProposal, yes: boolean) => void;
  onChange: (patch: Partial<RoutingRule>) => void;
  onRemove: () => void;
}) {
  const value = choiceValue(rule);
  const current = choices.find((choice) => choice.value === value) ?? null;
  const thinking = thinkingOf(rule.effort);
  const canThink = current
    ? current.driver === "claudeAgent" || current.driver === "codex"
    : rule.harness === "claudeAgent" || rule.harness === "codex";
  const proposed = proposal
    ? (choices.find(
        (choice) => choice.harness === proposal.harness && choice.model === proposal.model,
      )?.label ??
      (proposal.model || proposal.harness))
    : null;
  return (
    <>
      <tr className="align-middle">
        <td className="py-1.5 pr-2">
          <input
            defaultValue={rule.taskType}
            aria-label="Kind of task"
            className="w-full min-w-32 rounded bg-transparent px-1 py-0.5 outline-none focus:bg-muted/60"
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            onBlur={(event) => {
              const taskType = event.currentTarget.value.trim();
              if (taskType.length > 0 && taskType !== rule.taskType) onChange({ taskType });
            }}
          />
        </td>
        <td className="py-1.5 pr-2">
          <select
            value={value}
            aria-label="Model"
            className="max-w-56 rounded-md border border-border bg-background px-1.5 py-1 text-xs"
            onChange={(event) => {
              const next = choices.find((choice) => choice.value === event.target.value);
              if (!next) return;
              onChange({
                harness: next.harness,
                model: next.model,
                effort: next.harness === ROUTING_SELF_HARNESS ? "" : rule.effort,
              });
            }}
          >
            {current ? null : (
              <option value={value}>{rule.model || rule.harness} (not on this computer)</option>
            )}
            {choices.map((choice) => (
              <option key={choice.value} value={choice.value} disabled={choice.reason !== null}>
                {choice.label}
                {choice.reason ? ` — ${choice.reason}` : ""}
              </option>
            ))}
          </select>
        </td>
        <td className="py-1.5 pr-2">
          {canThink ? (
            <Select
              value={thinking ?? ""}
              onValueChange={(value) => {
                if (value !== null) onChange({ effort: (value as RoutingThinking | "") || "" });
              }}
            >
              <SelectTrigger size="sm" aria-label="Thinking" className="min-w-24">
                <SelectValue>{(value: string) => (value ? value : "default")}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="">default</SelectItem>
                {ROUTING_THINKING.map((level) => (
                  <SelectItem key={level} value={level}>
                    {level}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          )}
        </td>
        <td className="py-1.5 pr-1">
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-[11px] whitespace-nowrap",
              rule.source === "you"
                ? "bg-primary/10 text-primary"
                : rule.source === "learned"
                  ? "bg-success/12 text-success-foreground"
                  : "bg-muted text-muted-foreground",
            )}
          >
            {SOURCE_LABEL[rule.source]}
          </span>
        </td>
        <td className="py-1.5">
          <button
            type="button"
            aria-label="Remove this rule"
            title="Remove this rule"
            onClick={onRemove}
            className="cursor-pointer rounded p-0.5 text-muted-foreground opacity-60 hover:bg-accent hover:text-foreground hover:opacity-100"
          >
            <XIcon className="size-3.5" />
          </button>
        </td>
      </tr>
      {proposal ? (
        <tr data-testid="assistant-models-proposal">
          <td colSpan={5} className="pb-2">
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-warning/10 px-2.5 py-1.5 text-xs">
              <span className="min-w-0 flex-1">
                {proposal.why ? `${proposal.why}. ` : ""}
                {name} suggests {proposed}
                {proposal.effort ? `, ${proposal.effort}` : ""}. Change your rule?
              </span>
              <Button size="xs" onClick={() => onAnswer(proposal, true)}>
                Yes
              </Button>
              <Button size="xs" variant="ghost" onClick={() => onAnswer(proposal, false)}>
                No
              </Button>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

// ── Chats it started ─────────────────────────────────────────────────

const CHAT_STATUS: Record<AssistantChatSummary["status"], { label: string; tone: string }> = {
  working: { label: "Working", tone: "text-primary" },
  waiting: { label: "Waiting for you", tone: "text-warning-foreground" },
  done: { label: "Done", tone: "text-success-foreground" },
  failed: { label: "Failed", tone: "text-destructive" },
};

/**
 * The price in $ of each chat (decision 02.10: keep the code, hide the money
 * in the UI). Tokens per chat are shown (and "in your Claude plan" for a
 * subscription chat); flip to true to bring back the Cost column and the
 * "This week" line. The daemon and the console keep counting either way.
 */
export const SHOW_CHAT_COST = false;

export function ChatsBlock({
  name,
  environmentId,
  projectId = ASSISTANT_PROJECT_ID,
  whereLabel,
  waking,
  onWake,
}: {
  name: string;
  environmentId: EnvironmentId | null;
  projectId?: string;
  /** Where its chats run, e.g. "Ana's computer" or "This computer". */
  whereLabel?: string;
  waking: boolean;
  onWake: () => void;
}) {
  const navigate = useNavigate();
  const setActiveEnvironmentId = useStore((state) => state.setActiveEnvironmentId);
  const where = whereLabel ?? `${name}'s computer`;
  const chats = useQuery({
    queryKey: ["uno-assistant-chats", environmentId, projectId],
    enabled: environmentId !== null,
    retry: false,
    refetchInterval: 20_000,
    queryFn: () => listAssistantChats({ environmentId: environmentId!, projectId }),
  });

  const open = async (threadId: AssistantChatSummary["threadId"]) => {
    if (!environmentId) return;
    setActiveEnvironmentId(environmentId);
    await waitForThreadInStore(environmentId, threadId, 5_000);
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({ environmentId, threadId }),
    });
  };

  let body: ReactNode;
  if (!environmentId) {
    body = <AsleepLine name={name} waking={waking} onWake={onWake} what="Its chat list" />;
  } else if (chats.isLoading) {
    body = <p className="py-1 text-sm text-muted-foreground">Loading…</p>;
  } else if (chats.isError) {
    body = (
      <p className="py-1 text-sm text-muted-foreground">
        This list needs Uno Work 0.0.106 on {name}'s computer. Update it from Settings.
      </p>
    );
  } else if ((chats.data?.chats.length ?? 0) === 0) {
    body = (
      <p className="py-1 text-sm text-muted-foreground">
        No chats yet. When {name} hands a task to another AI, it shows up here.
      </p>
    );
  } else {
    const data = chats.data!;
    const totals = SHOW_CHAT_COST ? weekTotals(data.chats, Date.now()) : null;
    body = (
      <>
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="assistant-chats-table">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="py-1.5 pr-2 font-normal">Chat</th>
                <th className="py-1.5 pr-2 font-normal">Where</th>
                <th className="py-1.5 pr-2 font-normal">Model</th>
                <th className="py-1.5 pr-2 font-normal">Status</th>
                <th className="py-1.5 pr-2 text-right font-normal">Tokens</th>
                {SHOW_CHAT_COST ? <th className="py-1.5 text-right font-normal">Cost</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {data.chats.map((chat) => (
                <tr key={chat.threadId}>
                  <td className="max-w-56 py-1.5 pr-2">
                    <button
                      type="button"
                      className="block w-full cursor-pointer truncate text-left font-medium hover:underline"
                      onClick={() => void open(chat.threadId)}
                    >
                      {chat.title}
                    </button>
                  </td>
                  <td className="py-1.5 pr-2 text-xs whitespace-nowrap text-muted-foreground">
                    {where}
                    {chat.projectTitle ? ` · ${chat.projectTitle}` : ""}
                  </td>
                  <td className="py-1.5 pr-2 text-xs whitespace-nowrap">
                    {chat.harness} · {chat.model}
                    {chat.effort ? ` · ${chat.effort}` : ""}
                  </td>
                  <td
                    className={cn(
                      "py-1.5 pr-2 text-xs whitespace-nowrap",
                      CHAT_STATUS[chat.status].tone,
                    )}
                  >
                    {CHAT_STATUS[chat.status].label}
                  </td>
                  <td
                    className="py-1.5 pr-2 text-right text-xs whitespace-nowrap tabular-nums"
                    data-testid="assistant-chat-tokens"
                  >
                    {formatTokens(chat.tokens)}
                    {chatTokensNote(chat) ? (
                      <span className="block text-[11px] text-muted-foreground">
                        {chatTokensNote(chat)}
                      </span>
                    ) : null}
                  </td>
                  {SHOW_CHAT_COST ? (
                    <td className="py-1.5 text-right text-xs whitespace-nowrap tabular-nums">
                      {chatCostText(chat, data.gateway)}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {totals ? (
          <p className="pt-2 text-xs text-muted-foreground">
            This week: {totals.count} chats · {formatUsd(totals.usd)} from your balance
            {totals.aiHoursChats > 0 ? ` · ${totals.aiHoursChats} in AI time` : ""}
            {totals.planChats > 0 ? ` · ${totals.planChats} in your plan` : ""}
          </p>
        ) : null}
        {SHOW_CHAT_COST && data.gateway === "unavailable" ? (
          <p className="pt-1 text-xs text-muted-foreground">
            Prices of Uno AI chats aren't on for your account yet. Billing shows the computer's
            total.
          </p>
        ) : null}
      </>
    );
  }

  return (
    <Block title={`Chats ${name} started`} testId="assistant-chats">
      <p className="pb-2 text-sm text-muted-foreground">
        Each task runs as its own chat. Open one to step in: {name} sees what you write.
      </p>
      {body}
    </Block>
  );
}

// ── Computers (Soon) ─────────────────────────────────────────────────

export function ComputersBlock({ name, boxId }: { name: string; boxId: number }) {
  const rows = useMachineRows();
  const others = rows.filter((row) => row.box?.id !== boxId);
  return (
    <Block
      title={`Computers ${name} can use`}
      action={
        <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
          Soon
        </span>
      }
      testId="assistant-computers"
    >
      <p className="pb-1 text-sm text-muted-foreground">
        A chat runs where its project lives. Only you can allow a computer, and Uno checks it on
        every chat.
      </p>
      <ul className="flex flex-col divide-y divide-border/50">
        <li className="flex items-center gap-3 py-2 text-sm">
          <span className="min-w-0 flex-1">{name}'s computer</span>
          <span className="text-xs text-muted-foreground">Always</span>
        </li>
        {others.map((row) => (
          <li key={row.key} className="flex items-center gap-3 py-2 text-sm">
            <span className="min-w-0 flex-1">
              <span className="block truncate">{row.label}</span>
              {row.projects.length > 0 ? (
                <span className="block truncate text-xs text-muted-foreground">
                  {row.projects.slice(0, 3).join(", ")}
                </span>
              ) : null}
            </span>
            <span className="text-xs text-muted-foreground">Off</span>
          </li>
        ))}
      </ul>
      <p className="pt-1 text-xs text-muted-foreground">
        For now {name} starts chats only on its own computer. If a bad email tricks {name}, the
        damage stays on the computers you allow here.
      </p>
    </Block>
  );
}
