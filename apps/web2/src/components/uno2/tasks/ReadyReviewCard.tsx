/**
 * Calm "Ready to review" Action Card for the unified Review queue.
 *
 * Follows Misha's §5.2 spec + Apple-grade craft:
 * - One-line summary + owner/team origin (`from you` or clickable `from Anna ↗` → Talks)
 * - Clickable artifact chips opening reports/docs/sites/images directly in the right panel
 * - `Accept` (solid primary ONLY on the single top actionable card, quiet on all others)
 *   collapses in place to `Accepted · Undo` for 5s so the list never jumps under the pointer
 * - `Not quite` expands inline with a calm note box (`Fix this`) and one-click `Re-do`
 *
 * Zero colored side stripes; semantic tokens only.
 *
 * @module components/uno2/tasks/ReadyReviewCard
 */
import { ArrowUpRightIcon, CheckIcon, RotateCwIcon, Undo2Icon } from "lucide-react";
import { useState } from "react";
import { create } from "zustand";

import { formatRelativeTime } from "../../../uno2/botSchedules.logic";
import { useBotReviewPanelStore } from "../../../uno2/botReviewPanelStore";
import type { TaskAppGroup } from "../../../uno2/taskApp.logic";
import { artifactsOf, makerOf, rowLine } from "../../../uno2/taskBoard.logic";
import type { TaskArtifact } from "../../../uno2/taskWork.logic";
import type { BotTask } from "../../../uno2/types";
import { BotMonogram, PrimaryButton, QuietButton, TextAction } from "../uno2Layout";
import { useTaskPageActions } from "../useTaskApp";
import { ArtifactChips } from "./ArtifactList";

const ACCEPT_UNDO_MS = 5_000;

interface PendingAcceptEntry {
  readonly timerId: number;
  readonly commit: () => Promise<boolean>;
}

/**
 * Keeps 5-second Accept undo state across scope/tab switches so switching views
 * during the Undo window neither loses Undo nor cancels a deliberate Accept.
 */
const usePendingAcceptStore = create<{
  readonly pending: Readonly<Record<string, PendingAcceptEntry>>;
  readonly schedule: (key: string, commit: () => Promise<boolean>) => void;
  readonly cancel: (key: string) => void;
  readonly clear: (key: string) => void;
}>((set, get) => ({
  pending: {},
  schedule: (key, commit) => {
    const existing = get().pending[key];
    if (existing) window.clearTimeout(existing.timerId);
    const timerId = window.setTimeout(() => {
      const current = get().pending[key];
      if (!current || current.timerId !== timerId) return;
      get().clear(key);
      void current.commit();
    }, ACCEPT_UNDO_MS);
    set((state) => ({
      pending: { ...state.pending, [key]: { timerId, commit } },
    }));
  },
  cancel: (key) => {
    const existing = get().pending[key];
    if (existing) window.clearTimeout(existing.timerId);
    get().clear(key);
  },
  clear: (key) =>
    set((state) => {
      if (!(key in state.pending)) return state;
      const { [key]: _removed, ...rest } = state.pending;
      return { pending: rest };
    }),
}));

export function OriginMetaLine(props: {
  readonly group: TaskAppGroup;
  readonly showBot: boolean;
  readonly canOpenTalks: boolean;
}) {
  const { group, showBot, canOpenTalks } = props;
  const { origin } = group.task;
  const time = formatRelativeTime(new Date(group.updatedMs).toISOString());

  return (
    <div className="flex min-w-0 items-center justify-between gap-2 text-2xs text-muted-foreground">
      <div className="flex min-w-0 items-center gap-1.5 truncate">
        {showBot ? (
          <>
            <BotMonogram name={group.bot.name} bot={group.bot} size="sm" />
            <span className="truncate font-medium text-foreground/80">{group.bot.name}</span>
            <span aria-hidden>·</span>
          </>
        ) : null}
        {origin ? (
          canOpenTalks ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                useBotReviewPanelStore.getState().showTalks({
                  botId: group.bot.id,
                  talkId: origin.talk_id,
                  seq: origin.seq,
                });
              }}
              data-testid={`origin-talk-link-${group.task.id}`}
              // ui-primitives-ok: inline origin link to Talks
              className="inline-flex min-w-0 cursor-pointer items-center gap-0.5 truncate text-2xs text-muted-foreground transition-colors hover:text-foreground"
            >
              <span className="truncate">from {origin.who}</span>
              <ArrowUpRightIcon className="size-3 shrink-0" />
            </button>
          ) : (
            <span className="truncate" data-testid={`origin-team-${group.task.id}`}>
              from {origin.who}
            </span>
          )
        ) : (
          <span className="truncate" data-testid={`origin-owner-${group.task.id}`}>
            from you
          </span>
        )}
      </div>
      {time ? <span className="shrink-0 tabular-nums">{time}</span> : null}
    </div>
  );
}

export function ReadyReviewCard(props: {
  readonly group: TaskAppGroup;
  readonly showBot: boolean;
  /** True only for the single topmost actionable card in the panel (prevents CTA wall). */
  readonly isFirstPrimary: boolean;
  readonly canOpenTalks: boolean;
  readonly onOpen: () => void;
  readonly onOpenArtifact?: ((task: BotTask, artifact: TaskArtifact) => void) | undefined;
}) {
  const { group, showBot, isFirstPrimary, canOpenTalks } = props;
  const { task, title } = group;
  const actions = useTaskPageActions(group);
  const line = rowLine(group);
  const artifacts = props.onOpenArtifact ? artifactsOf(group) : [];

  const [notQuiteOpen, setNotQuiteOpen] = useState(false);
  const [note, setNote] = useState("");
  const acceptKey = `${group.bot.id}:${task.id}`;
  const pendingAccept = usePendingAcceptStore((state) => acceptKey in state.pending);

  const handleAccept = () => {
    if (actions.busy || pendingAccept) return;
    setNotQuiteOpen(false);
    usePendingAcceptStore.getState().schedule(acceptKey, actions.close);
  };

  const handleUndoAccept = () => {
    usePendingAcceptStore.getState().cancel(acceptKey);
  };

  const handleFix = async () => {
    const trimmed = note.trim();
    if (!trimmed || actions.busy) return;
    const sent = await actions.tell(trimmed);
    if (sent === "sent") {
      setNote("");
      setNotQuiteOpen(false);
    }
  };

  const handleRedo = async () => {
    if (actions.busy) return;
    const ok = await actions.retry();
    if (ok) {
      setNote("");
      setNotQuiteOpen(false);
    }
  };

  if (pendingAccept) {
    return (
      <li
        data-testid={`ready-card-accepted-${task.id}`}
        className="flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/35 px-3.5 py-2.5 text-xs text-muted-foreground"
      >
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          <CheckIcon className="size-3.5 shrink-0 text-success" />
          <span className="truncate">Accepted · {title}</span>
        </span>
        <TextAction
          onClick={handleUndoAccept}
          data-testid={`ready-card-undo-${task.id}`}
          className="text-foreground"
        >
          <Undo2Icon />
          Undo
        </TextAction>
      </li>
    );
  }

  const AcceptBtn = isFirstPrimary ? PrimaryButton : QuietButton;

  return (
    <li
      data-testid={`task-row-${task.id}`}
      data-state={group.outcome.state}
      className="rounded-xl border border-border bg-card p-3 transition-colors"
    >
      <OriginMetaLine group={group} showBot={showBot} canOpenTalks={canOpenTalks} />

      <button
        type="button"
        onClick={props.onOpen}
        data-testid={`ready-card-open-${task.id}`}
        // ui-primitives-ok: clickable card header opening full task detail
        className="mt-1.5 block w-full cursor-pointer text-left outline-none focus-visible:underline"
      >
        <span className="block truncate text-[0.8125rem] leading-snug font-medium text-foreground">
          {title}
        </span>
        {line ? (
          <span className="mt-0.5 line-clamp-2 block text-xs leading-relaxed break-words text-muted-foreground">
            {line}
          </span>
        ) : null}
      </button>

      {artifacts.length > 0 ? (
        <div className="mt-2">
          <ArtifactChips
            artifacts={artifacts}
            onOpen={(artifact) => props.onOpenArtifact?.(makerOf(group, artifact), artifact)}
            onMore={props.onOpen}
          />
        </div>
      ) : null}

      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <AcceptBtn
          disabled={actions.busy}
          onClick={handleAccept}
          data-testid={`ready-accept-${task.id}`}
          className="h-7 px-2.5 text-xs"
        >
          <CheckIcon />
          Accept
        </AcceptBtn>

        <QuietButton
          disabled={actions.busy}
          aria-expanded={notQuiteOpen}
          onClick={() => setNotQuiteOpen((prev) => !prev)}
          data-testid={`ready-not-quite-${task.id}`}
          className="h-7 px-2.5 text-xs"
        >
          Not quite
        </QuietButton>
      </div>

      {notQuiteOpen ? (
        <div
          className="mt-2.5 flex flex-col gap-2 border-t border-border/60 pt-2.5"
          data-testid={`ready-feedback-box-${task.id}`}
        >
          <textarea
            rows={2}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                void handleFix();
              }
            }}
            placeholder="Say what to change, or re-do from scratch…"
            data-testid={`ready-feedback-input-${task.id}`}
            className="w-full resize-none rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none"
          />
          <div className="flex flex-wrap items-center gap-2">
            <PrimaryButton
              disabled={actions.busy || note.trim().length === 0}
              onClick={() => void handleFix()}
              data-testid={`ready-fix-${task.id}`}
              className="h-7 px-2.5 text-xs"
            >
              Fix this
            </PrimaryButton>
            <QuietButton
              disabled={actions.busy}
              onClick={() => void handleRedo()}
              data-testid={`ready-redo-${task.id}`}
              className="h-7 px-2.5 text-xs"
            >
              <RotateCwIcon />
              Re-do
            </QuietButton>
            <TextAction
              onClick={() => setNotQuiteOpen(false)}
              className="ms-auto px-1.5 py-1 text-xs"
            >
              Cancel
            </TextAction>
          </div>
        </div>
      ) : null}
    </li>
  );
}
