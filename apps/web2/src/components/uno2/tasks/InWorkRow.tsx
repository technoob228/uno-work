/**
 * Calm borderless row for a running/queued task in "In work", with quiet
 * inline `Steer` and `Stop` controls revealed on hover/focus (always on touch).
 *
 * @module components/uno2/tasks/InWorkRow
 */
import { ArrowUpRightIcon, MessageSquarePlusIcon, SquareIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../../lib/utils";
import { useBotReviewPanelStore } from "../../../uno2/botReviewPanelStore";
import { NO_QUESTION } from "../../../uno2/questionNumber";
import { groupLabel, type TaskAppGroup } from "../../../uno2/taskApp.logic";
import {
  artifactsOf,
  makerOf,
  rowLine,
  rowMakers,
  rowModel,
  workMark,
} from "../../../uno2/taskBoard.logic";
import type { TaskArtifact } from "../../../uno2/taskWork.logic";
import type { BotTask } from "../../../uno2/types";
import { BotMonogram, PrimaryButton, TextAction } from "../uno2Layout";
import { useTaskPageActions } from "../useTaskApp";
import { ArtifactChips } from "./ArtifactList";
import { ModelMark, WorkDot } from "./ModelMark";

export function InWorkRow(props: {
  readonly group: TaskAppGroup;
  readonly showBot: boolean;
  readonly canOpenTalks: boolean;
  readonly onOpen: () => void;
  readonly onOpenArtifact?: ((task: BotTask, artifact: TaskArtifact) => void) | undefined;
}) {
  const { group, showBot, canOpenTalks } = props;
  const { task, title, outcome } = group;
  const actions = useTaskPageActions(group);
  const line = rowLine(group);
  const model = rowModel(group);
  const mark = workMark(group);
  const artifacts = props.onOpenArtifact ? artifactsOf(group) : [];

  const [steerOpen, setSteerOpen] = useState(false);
  const [steerText, setSteerText] = useState("");

  const handleSteer = async () => {
    const trimmed = steerText.trim();
    if (!trimmed || actions.busy) return;
    const sent = await actions.tell(trimmed, NO_QUESTION);
    if (sent === "sent") {
      setSteerText("");
      setSteerOpen(false);
    }
  };

  return (
    <li className="group/inwork min-w-0">
      <div className="flex min-w-0 items-start gap-1 rounded-lg transition-colors hover:bg-muted/50">
        <button
          type="button"
          onClick={props.onOpen}
          data-testid={`task-row-${task.id}`}
          data-state={outcome.state}
          // ui-primitives-ok: borderless list row in "In work"
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 px-2 py-2 text-left outline-none"
        >
          {showBot ? (
            <span className="relative inline-flex shrink-0">
              <BotMonogram name={group.bot.name} bot={group.bot} size="md" />
              <WorkDot
                mark={mark}
                className="absolute -right-0.5 -bottom-0.5 size-2.5 border-2 border-background"
              />
            </span>
          ) : (
            <ModelMark makers={rowMakers(group)} mark={mark} />
          )}

          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="min-w-0 flex-1 truncate text-[0.8125rem] leading-snug font-medium text-foreground">
                {title}
              </span>
              <span className="sr-only">{groupLabel(group, false)}</span>
              {model?.name ? (
                <span
                  className="max-w-[38%] shrink-0 truncate text-2xs text-muted-foreground"
                  data-testid="task-row-end"
                >
                  {model.name}
                </span>
              ) : null}
            </span>

            {showBot || task.origin ? (
              <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
                {showBot ? <span className="truncate">{group.bot.name}</span> : null}
                {showBot && task.origin ? <span aria-hidden>·</span> : null}
                {task.origin ? (
                  <span className="truncate">from {task.origin.who}</span>
                ) : null}
              </span>
            ) : null}

            {line ? (
              <span className="mt-0.5 line-clamp-2 block text-xs leading-relaxed break-words text-muted-foreground">
                {line}
              </span>
            ) : null}
          </span>
        </button>

        {/* Quiet Steer & Stop revealed on hover/focus, always visible on touch */}
        <div
          className={cn(
            "flex shrink-0 items-center gap-1 self-start pt-1.5 pe-1.5 transition-opacity",
            steerOpen
              ? "opacity-100"
              : "opacity-0 group-hover/inwork:opacity-100 group-focus-within/inwork:opacity-100 [@media(hover:none)]:opacity-100",
          )}
        >
          {task.origin && canOpenTalks ? (
            <TextAction
              title={`Open ${task.origin.who}'s talk`}
              onClick={() =>
                useBotReviewPanelStore.getState().showTalks({
                  botId: group.bot.id,
                  talkId: task.origin!.talk_id,
                  seq: task.origin!.seq,
                })
              }
              className="h-6 px-1.5 text-2xs"
            >
              <ArrowUpRightIcon />
            </TextAction>
          ) : null}
          <TextAction
            disabled={actions.busy}
            aria-expanded={steerOpen}
            onClick={() => setSteerOpen((prev) => !prev)}
            data-testid={`inwork-steer-${task.id}`}
            className="h-6 px-1.5 text-2xs"
          >
            <MessageSquarePlusIcon />
            Steer
          </TextAction>
          <TextAction
            disabled={actions.busy}
            onClick={() => void actions.stop()}
            data-testid={`inwork-stop-${task.id}`}
            className="h-6 px-1.5 text-2xs hover:text-destructive"
          >
            <SquareIcon />
            Stop
          </TextAction>
        </div>
      </div>

      {steerOpen ? (
        <div
          className="ms-11.5 me-2 mt-1 mb-2 flex items-center gap-1.5"
          data-testid={`inwork-steer-box-${task.id}`}
        >
          <input
            type="text"
            value={steerText}
            onChange={(event) => setSteerText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void handleSteer();
              } else if (event.key === "Escape") {
                setSteerOpen(false);
              }
            }}
            placeholder="Send a note to adjust course…"
            data-testid={`inwork-steer-input-${task.id}`}
            className="h-7 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none"
          />
          <PrimaryButton
            disabled={actions.busy || steerText.trim().length === 0}
            onClick={() => void handleSteer()}
            data-testid={`inwork-steer-send-${task.id}`}
            className="h-7 px-2.5 text-xs"
          >
            Send
          </PrimaryButton>
        </div>
      ) : null}

      {artifacts.length > 0 ? (
        <div className="-mt-0.5 ps-11.5 pe-2 pb-2">
          <ArtifactChips
            artifacts={artifacts}
            onOpen={(artifact) => props.onOpenArtifact?.(makerOf(group, artifact), artifact)}
            onMore={props.onOpen}
          />
        </div>
      ) : null}
    </li>
  );
}
