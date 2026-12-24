/**
 * Task detail view inside the right panel's Tasks tab (Variant B).
 *
 * First screen (П4, П11, П20, П21):
 * - Headline / outcome summary + integrated "Read report" action when `report` exists
 * - Grouped/direct "Needs you" card (with `detail` + action) or calm "Waiting" card
 * - Prominent 1-click Deliverables (`PR`, `Report`, `Site`, `File`, `Image`)
 * - NO steps, NO duration/attempts clutter, NO "Try again" on the first screen
 * - Unified bottom dock: single sleek PanelComposer (Accept / Stop live cleanly in top bar)
 *
 * Details (П19, collapsed by default):
 * - Runs & resources: models, subscriptions, computers, parts, duration, tokens & cost (never `$0`)
 * - Original request, earlier attempts, optional command trace, and subtle secondary actions
 *
 * @module components/uno2/TaskPage
 */
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CpuIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FileIcon,
  FileTextIcon,
  GitPullRequestIcon,
  GlobeIcon,
  ImageIcon,
  LaptopIcon,
  MessageSquareIcon,
  RotateCwIcon,
  ServerIcon,
  SparklesIcon,
  SquareIcon,
} from "lucide-react";
import { type ReactNode, useContext, useEffect, useMemo, useState } from "react";

import { saveBotArtifactFile, useBotArtifactImageSrc } from "../../uno2/botArtifactImage";
import { formatRelativeTime } from "../../uno2/botSchedules.logic";
import { useBotWorkPanelStore } from "../../uno2/botWorkPanelStore";
import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import { NO_QUESTION } from "../../uno2/questionNumber";
import {
  canAccept,
  fileLabel,
  hasProof,
  linkLabel,
  outcomeLabel,
  resultLead,
  type TaskAppGroup,
  type TaskOutcome,
  taskOutcome,
  taskTitle,
  textStart,
} from "../../uno2/taskApp.logic";
import type { BotActivePanelContext, BotTask, TaskRun } from "../../uno2/types";
import { useConnectedComputers } from "../../uno2/useUno2Computers";
import { useBotMutations } from "../../uno2/useUno2Data";
import {
  activeModelOf,
  computerKindLabel,
  effectiveNeedsYou,
  formatRunDuration,
  formatRunModel,
  formatTokenCount,
  formatUsageCost,
  latestModelOf,
  OTHER_WORKSTREAM_ID,
  resolveDeliverables,
  type ResolvedDeliverable,
  resolveTaskReport,
  summarizeRuns,
  workstreamOf,
  workTaskStatusLabel,
} from "../../uno2/workPanel.logic";
import { toastManager } from "../ui/toast";
import { BotInlineArtifactImage } from "./BotArtifactImage";
import { choiceAnswer } from "./BotCards";
import { BotMessageContent } from "./BotMessageContent";
import { TaskTraceTimeline } from "./BotTaskTrace";
import { BotProjectsContext } from "./botProjectsContext";
import { PanelComposer } from "./PanelComposer";
import { type TaskResultItem, TaskResultView } from "./TaskResultView";
import { PrimaryButton, QuietButton, StatusDot, TextAction } from "./uno2Layout";
import { useOpenWorkArtifact } from "./useOpenWorkArtifact";
import { openExternal } from "./usePanelOpener";
import { attempt, useTaskPageActions } from "./useTaskApp";

const NOTE_CHARS = 320;
const LINKS_SHOWN = 3;

function Quiet(props: { readonly children: ReactNode }) {
  return <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">{props.children}</p>;
}

function DeliverableKindIcon(props: { readonly kind: ResolvedDeliverable["kind"] }) {
  switch (props.kind) {
    case "pr":
      return <GitPullRequestIcon className="size-4 shrink-0" />;
    case "report":
      return <FileTextIcon className="size-4 shrink-0" />;
    case "site":
      return <GlobeIcon className="size-4 shrink-0" />;
    case "image":
      return <ImageIcon className="size-4 shrink-0" />;
    default:
      return <FileIcon className="size-4 shrink-0" />;
  }
}

function Words(props: { readonly text: string; readonly chars: number }) {
  const [all, setAll] = useState(false);
  const start = textStart(props.text, props.chars);
  return (
    <div>
      <BotMessageContent
        text={all ? props.text : (start ?? props.text)}
        className="text-[0.875rem] leading-6 break-words text-foreground/90"
      />
      {start ? (
        <TextAction onClick={() => setAll((value) => !value)} className="mt-1">
          {all ? "Less" : "Read all"}
        </TextAction>
      ) : null}
    </div>
  );
}

function download(url: string) {
  saveBotArtifactFile(url, fileLabel(url)).catch(() =>
    toastManager.add({ type: "error", title: "Couldn't save this file." }),
  );
}

function ResultVideo(props: { readonly url: string }) {
  const { src, error } = useBotArtifactImageSrc(props.url);
  if (error) return <Quiet>Video unavailable: {fileLabel(props.url)}</Quiet>;
  return (
    <video
      src={src ?? undefined}
      controls
      playsInline
      preload="metadata"
      aria-label={`Video: ${fileLabel(props.url)}`}
      data-testid="task-proof-video"
      className="aspect-video w-full rounded-xl border border-border bg-muted"
    />
  );
}

/** Legacy research sources list inside OutcomeBlock when no structured deliverables exist. */
function ResearchLinks(props: {
  readonly outcome: TaskOutcome;
  readonly onOpenItem: (item: TaskResultItem) => void;
}) {
  const { links, names, state } = props.outcome;
  const [open, setOpen] = useState(false);
  if (links.length === 0) return null;
  const folds = links.length > LINKS_SHOWN && state !== "ready";
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <div className="flex flex-col gap-1.5">
      {folds ? (
        <div>
          <TextAction
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            data-testid="task-sources-toggle"
          >
            <Chevron />
            Sources · {links.length}
          </TextAction>
        </div>
      ) : null}
      {(folds && !open ? [] : links).map((url) => {
        const name = names[url];
        return (
          <button
            key={url}
            type="button"
            data-testid="task-proof-link"
            onClick={() =>
              props.onOpenItem({ kind: "page", url, name: name ?? linkLabel(url), fileName: "" })
            }
            className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg border border-border/70 bg-muted/35 px-3 py-2 text-left transition-colors hover:bg-muted/70"
          >
            <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium text-foreground">
                {name ?? linkLabel(url)}
              </span>
              {name ? (
                <span className="block truncate text-xs text-muted-foreground">
                  {linkLabel(url)}
                </span>
              ) : null}
            </span>
            <span className="shrink-0 text-xs font-medium text-muted-foreground">Open</span>
          </button>
        );
      })}
    </div>
  );
}

function scrollToChatCard(cardId: string) {
  if (typeof document === "undefined") return;
  const el =
    document.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(cardId)}"]`) ??
    document.querySelector<HTMLElement>(`[data-testid*="${CSS.escape(cardId)}"]`);
  if (el) {
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("ring-2", "ring-primary/50");
    window.setTimeout(() => el.classList.remove("ring-2", "ring-primary/50"), 1800);
  }
}

function NeedsYouBlock(props: {
  readonly group: TaskAppGroup;
  readonly onAnswered: () => void;
}) {
  const queryClient = useContext(QueryClientContext);
  const { group } = props;
  const { bot, task } = group;
  const need = effectiveNeedsYou(task);
  const actions = useTaskPageActions(group);
  const mutations = queryClient ? useBotMutations() : null;
  const markResolved = useBotWorkPanelStore((s) => s.markNeedsYouResolved);
  const [busy, setBusy] = useState(false);

  if (!need) return null;

  const action = need.action;

  const pressCard = async (cardId: string, value: string, allow: boolean) => {
    if (!mutations) return;
    setBusy(true);
    const ok = await attempt("Couldn't send response", () =>
      mutations.sendMessage.mutateAsync({ botId: bot.id, input: { text: value, card_id: cardId } }),
    );
    setBusy(false);
    if (ok && allow) {
      markResolved(`${bot.id}:${need.id}`, true);
      props.onAnswered();
    }
  };

  return (
    <section
      aria-label="Needs you"
      data-testid="task-needs-you"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3.5"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-1.5">
          <StatusDot tone="attention" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
            Needs you
          </p>
          <p className="mt-0.5 text-sm font-medium leading-snug text-foreground">{need.text}</p>
          {need.detail ? (
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{need.detail}</p>
          ) : null}
        </div>
      </div>

      {action?.type === "press_card" ? (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <PrimaryButton
            disabled={busy}
            data-testid="task-needs-you-allow"
            onClick={() => void pressCard(action.card_id, action.value, true)}
          >
            {action.label}
          </PrimaryButton>
          {action.decline ? (
            <QuietButton
              disabled={busy}
              data-testid="task-needs-you-decline"
              onClick={() => void pressCard(action.card_id, action.decline!.value, false)}
            >
              {action.decline.label}
            </QuietButton>
          ) : null}
        </div>
      ) : action?.type === "show_card" ? (
        <div>
          <PrimaryButton
            data-testid="task-needs-you-show-card"
            onClick={() => scrollToChatCard(action.card_id)}
          >
            <MessageSquareIcon />
            {action.label}
          </PrimaryButton>
        </div>
      ) : action?.type === "answer" && (action.options?.length ?? 0) > 0 ? (
        <div className="flex flex-col gap-1.5" data-testid="task-options">
          {action.options!.map((option) => (
            <QuietButton
              key={option.label}
              disabled={actions.busy}
              title={option.description}
              onClick={() =>
                void actions
                  .tell(choiceAnswer(option), action.question_id ?? task.question_id ?? NO_QUESTION)
                  .then((sent) => {
                    if (sent === "sent") props.onAnswered();
                  })
              }
              className="h-auto min-h-8 justify-between py-1.5 text-left whitespace-normal"
            >
              <span>{option.label}</span>
              {option.recommended ? (
                <span className="text-[11px] font-normal text-muted-foreground">Recommended</span>
              ) : null}
            </QuietButton>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function WaitingBlock(props: { readonly task: BotTask }) {
  const { waiting } = props.task;
  if (!waiting) return null;
  return (
    <section
      aria-label="Waiting"
      data-testid="task-waiting"
      className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/35 px-3.5 py-3"
    >
      <ClockIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-foreground">{waiting.text}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Resumes automatically. Nothing needed from you.
        </p>
      </div>
    </section>
  );
}

function DeliverablesSection(props: {
  readonly deliverables: readonly ResolvedDeliverable[];
  readonly onOpenDeliverable: (item: ResolvedDeliverable) => void;
}) {
  const { deliverables } = props;
  if (deliverables.length === 0) return null;

  return (
    <section aria-label="Deliverables" data-testid="task-deliverables" className="flex flex-col gap-2">
      <div className="flex items-center justify-between px-0.5">
        <h4 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
          Deliverables
        </h4>
        <span className="text-[11px] tabular-nums text-muted-foreground">{deliverables.length}</span>
      </div>
      <div className="overflow-hidden rounded-xl border border-border bg-card divide-y divide-border/60">
        {deliverables.map((item) => {
          const openable = Boolean(item.docId || item.url);
          return (
            <button
              key={item.id}
              type="button"
              disabled={!openable}
              data-testid={`task-deliverable-${item.id}`}
              onClick={() => openable && props.onOpenDeliverable(item)}
              className="flex w-full min-w-0 cursor-pointer items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/50 disabled:cursor-default disabled:opacity-60"
            >
              <span className="grid size-7 shrink-0 place-items-center rounded-lg border border-border bg-background text-foreground/80">
                <DeliverableKindIcon kind={item.kind} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-foreground">
                  {item.title}
                </span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {item.kindLabel}
                  {item.external
                    ? " · Opens in browser"
                    : item.docId || item.url
                      ? " · Opens in tab"
                      : ""}
                </span>
              </span>
              {openable ? (
                <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground">
                  {item.external ? <ArrowUpRightIcon className="size-3.5" /> : "Open"}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function RunRow(props: { readonly run: TaskRun }) {
  const { run } = props;
  const model = formatRunModel(run.model) ?? run.model;
  const duration = formatRunDuration(run.started_at, run.ended_at);
  const tokensIn = formatTokenCount(run.usage?.tokens_in);
  const tokensOut = formatTokenCount(run.usage?.tokens_out);
  const cost = formatUsageCost(run.usage?.cost_usd);
  const statusTone =
    run.status === "done" || run.status === "running"
      ? "ok"
      : run.status === "failed" || run.status === "waiting"
        ? "attention"
        : "off";

  return (
    <li className="flex flex-col gap-1 px-3 py-2.5 text-xs" data-testid={`task-run-${run.id}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <StatusDot tone={statusTone} />
          <span className="truncate font-medium text-foreground">{model}</span>
          {run.subscription ? (
            <span className="truncate text-[11px] text-muted-foreground">
              · {run.subscription.label}
            </span>
          ) : null}
        </div>
        {duration ? (
          <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground">{duration}</span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground">
        {run.part ? <span className="text-foreground/80">{run.part}</span> : null}
        {run.computer ? (
          <span className="inline-flex items-center gap-1">
            {run.computer.kind === "own" ? (
              <LaptopIcon className="size-3" />
            ) : (
              <ServerIcon className="size-3" />
            )}
            {run.computer.name} · {computerKindLabel(run.computer.kind)}
          </span>
        ) : (
          <span>No computer commands</span>
        )}
        {tokensIn || tokensOut ? (
          <span className="tabular-nums">
            {tokensIn ?? "0"} in / {tokensOut ?? "0"} out
          </span>
        ) : null}
        {cost ? <span className="font-medium tabular-nums text-foreground/80">{cost}</span> : null}
      </div>

      {run.note ? <p className="mt-0.5 text-[11.5px] text-muted-foreground">{run.note}</p> : null}
    </li>
  );
}

function DetailsPart(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <div>
      <h4 className="mb-1.5 text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
        {props.title}
      </h4>
      {props.children}
    </div>
  );
}

function DetailsBodyWithQuery(props: {
  readonly group: TaskAppGroup;
  readonly onRetry: () => void;
  readonly onClose: () => void;
  readonly busy: boolean;
}) {
  const { task, bot, attempts, parts, outcome } = props.group;
  const computers = useConnectedComputers();
  const [showTrace, setShowTrace] = useState((task.runs?.length ?? 0) === 0);

  const fullQuery = useQuery({
    queryKey: ["uno2", "bots", bot.id, "task-detail", task.id],
    queryFn: () => getSharedFluidBotsClient().getTask(bot.id, task.id),
    staleTime: 10_000,
    retry: 0,
  });

  const detailTask = fullQuery.data?.task ?? task;
  const runs = detailTask.runs ?? task.runs ?? [];
  const summary = useMemo(
    () => summarizeRuns(runs, detailTask.usage_summary ?? task.usage_summary),
    [detailTask.usage_summary, runs, task.usage_summary],
  );

  const asked = task.wish?.trim() || task.goal?.trim() || "";
  const tokensIn = formatTokenCount(summary.totalTokensIn);
  const tokensOut = formatTokenCount(summary.totalTokensOut);
  const totalCost = formatUsageCost(summary.totalCostUsd);
  const single = parts.length === 0;
  const canRetryInDetails =
    single &&
    !task.closed_at &&
    !effectiveNeedsYou(task) &&
    (outcome.state === "failed" || outcome.state === "no_proof");

  return (
    <div className="mt-3 flex flex-col gap-4" data-testid="task-details">
      {/* P19: Models, Computers, Parts & Resource Usage */}
      <DetailsPart title="Models, computers & usage">
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <div className="grid grid-cols-2 gap-2.5 border-b border-border/60 bg-muted/25 px-3 py-2.5 text-xs">
            <div>
              <span className="block text-[10.5px] text-muted-foreground">Models</span>
              <span className="mt-0.5 block font-medium text-foreground">
                {summary.models.length > 0 ? summary.models.join(", ") : "Not recorded"}
              </span>
            </div>
            <div>
              <span className="block text-[10.5px] text-muted-foreground">Computers</span>
              <span className="mt-0.5 block font-medium text-foreground">
                {summary.computers.length > 0
                  ? summary.computers.map((c) => `${c.name} (${c.kind})`).join(", ")
                  : "No computer commands"}
              </span>
            </div>
            {tokensIn || tokensOut || totalCost || summary.usedSubscription ? (
              <div className="col-span-2 flex flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-border/50 pt-2 text-[11.5px] text-muted-foreground">
                {tokensIn || tokensOut ? (
                  <span className="tabular-nums">
                    Tokens: {tokensIn ?? "0"} in · {tokensOut ?? "0"} out
                  </span>
                ) : null}
                {totalCost ? (
                  <span className="font-medium tabular-nums text-foreground">Spend: {totalCost}</span>
                ) : summary.usedSubscription ? (
                  <span>Covered by subscription</span>
                ) : null}
              </div>
            ) : null}
          </div>

          {runs.length > 0 ? (
            <ul className="divide-y divide-border/60" data-testid="task-runs-list">
              {runs.map((run) => (
                <RunRow key={run.id} run={run} />
              ))}
            </ul>
          ) : (
            <p className="px-3 py-2.5 text-xs text-muted-foreground">
              No individual run records reported yet.
            </p>
          )}
        </div>
      </DetailsPart>

      {asked ? (
        <DetailsPart title="Original request">
          <p className="text-[13px] whitespace-pre-wrap break-words text-foreground/90">{asked}</p>
        </DetailsPart>
      ) : null}

      {attempts.length > 0 ? (
        <DetailsPart title="Earlier attempts">
          <ul className="flex flex-col gap-1.5" data-testid="task-attempts">
            {attempts.map((earlier) => {
              const before = taskOutcome(earlier);
              return (
                <li key={earlier.id} className="text-xs break-words text-foreground/85">
                  <span className="text-muted-foreground">
                    {outcomeLabel(before, true)} · {formatRelativeTime(earlier.updated_at)}
                  </span>
                  {before.text ? (
                    <span className="mt-0.5 block line-clamp-2">{before.text}</span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </DetailsPart>
      ) : null}

      {parts.length === 0 ? (
        <div>
          <TextAction
            aria-expanded={showTrace}
            onClick={() => setShowTrace((v) => !v)}
            className="text-[11px] uppercase tracking-wider"
          >
            {showTrace ? <ChevronDownIcon /> : <ChevronRightIcon />}
            Command log
          </TextAction>
          {showTrace ? (
            <div className="mt-2">
              <TaskTraceTimeline
                botId={bot.id}
                taskId={task.id}
                active={task.status === "running" || task.status === "queued"}
                computers={computers}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {canRetryInDetails || (!task.closed_at && outcome.state === "failed") ? (
        <div className="flex items-center gap-2 border-t border-border/60 pt-2.5">
          {canRetryInDetails ? (
            <QuietButton
              disabled={props.busy}
              onClick={props.onRetry}
              data-testid="task-retry-details"
              className="h-7 px-2.5 text-xs"
            >
              <RotateCwIcon className="size-3" />
              Run again
            </QuietButton>
          ) : null}
          {!task.closed_at ? (
            <TextAction
              disabled={props.busy}
              onClick={props.onClose}
              data-testid="task-drop"
              className="px-1.5 text-xs"
            >
              Dismiss task
            </TextAction>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Details(props: {
  readonly group: TaskAppGroup;
  readonly onRetry: () => void;
  readonly onClose: () => void;
  readonly busy: boolean;
}) {
  const queryClient = useContext(QueryClientContext);
  const { task } = props.group;
  const [open, setOpen] = useState(false);
  const summary = useMemo(
    () => summarizeRuns(task.runs, task.usage_summary),
    [task.runs, task.usage_summary],
  );
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;

  return (
    <section className="border-t border-border/60 pt-3">
      <TextAction
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        data-testid="task-details-toggle"
      >
        <Chevron />
        Details
        {summary.models.length > 0 ? (
          <span className="font-normal text-muted-foreground">· {summary.models.join(", ")}</span>
        ) : null}
      </TextAction>
      {open && queryClient ? <DetailsBodyWithQuery {...props} /> : null}
    </section>
  );
}

function PartsList(props: {
  readonly parts: readonly BotTask[];
  readonly onOpenPart: (taskId: string) => void;
}) {
  return (
    <section aria-label="Workers" className="flex flex-col gap-2">
      <div className="flex items-center justify-between px-0.5">
        <h4 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
          Workers
        </h4>
        <span className="text-[11px] tabular-nums text-muted-foreground">{props.parts.length}</span>
      </div>
      <ul
        className="overflow-hidden rounded-xl border border-border bg-card divide-y divide-border/60"
        data-testid="task-parts"
      >
        {props.parts.map((part) => {
          const outcome = taskOutcome(part);
          const model = activeModelOf(part) ?? latestModelOf(part);
          const lastRun = part.runs?.at(-1);
          const duration = lastRun ? formatRunDuration(lastRun.started_at, lastRun.ended_at) : null;
          const tone =
            part.status === "running" || outcome.state === "ready" || outcome.state === "answered"
              ? "ok"
              : part.status === "waiting_user" || outcome.state === "failed"
                ? "attention"
                : "off";
          return (
            <li key={part.id}>
              <button
                type="button"
                onClick={() => props.onOpenPart(part.id)}
                className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-muted/50"
              >
                <StatusDot tone={tone} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-foreground">
                    {lastRun?.part || taskTitle(part)}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {part.headline || outcomeLabel(outcome, Boolean(part.closed_at))}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {model ? (
                    <span className="rounded-md border border-border/80 bg-muted/40 px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground">
                      {model}
                    </span>
                  ) : null}
                  {duration ? (
                    <span className="text-[11px] tabular-nums text-muted-foreground">
                      {duration}
                    </span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

type LaterMark = "parked" | "old" | null;

export function TaskPage(props: {
  readonly group: TaskAppGroup;
  readonly backLabel: string;
  readonly later: LaterMark;
  readonly onBack: () => void;
  readonly onOpenPart: (taskId: string) => void;
  readonly onOpenChat: (botId: string) => void;
  readonly onPark: (parked: boolean) => Promise<boolean>;
}) {
  const { group } = props;
  const { task, bot, outcome, title } = group;
  const [viewing, setViewing] = useState<TaskResultItem | null>(null);
  const actions = useTaskPageActions(group);
  const { openDeliverable, openTaskReport } = useOpenWorkArtifact();
  const setActiveTaskTitle = useBotWorkPanelStore((s) => s.setActiveTaskTitle);

  useEffect(() => {
    setActiveTaskTitle(bot.id, title);
  }, [bot.id, setActiveTaskTitle, title]);

  const projects = useMemo(
    () => [...new Set([task.project ?? "", ...bot.projects])].filter(Boolean),
    [task.project, bot.projects],
  );

  const ws = workstreamOf(task);
  const statusInfo = workTaskStatusLabel(group);
  const liveModel = activeModelOf(task) ?? latestModelOf(task);
  const hasStructuredDeliverables = (task.deliverables?.length ?? 0) > 0;
  const isResearchAnswer = !hasStructuredDeliverables && (task.only_looked || outcome.state === "answered");
  const deliverables = useMemo(
    () => (isResearchAnswer ? [] : resolveDeliverables(group)),
    [group, isResearchAnswer],
  );
  const hasReport = Boolean(resolveTaskReport(task.report) || task.report);
  const need = effectiveNeedsYou(task);
  const acceptable = canAccept(group);

  const summaryText = task.headline?.trim() || outcome.text || "";
  const { lead, rest } = resultLead(summaryText);
  const made = hasStructuredDeliverables || hasProof({ ...outcome, links: [] });

  const panelContext: BotActivePanelContext = useMemo(
    () => ({
      source: "task",
      task_id: task.id,
      title,
    }),
    [task.id, title],
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" data-testid="task-page">
      {/* Compact breadcrumb header + calm primary task action */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3.5 py-2">
        {viewing ? (
          <>
            <TextAction
              onClick={() => setViewing(null)}
              data-testid="task-result-back"
              className="min-w-0 shrink"
            >
              <ArrowLeftIcon className="shrink-0" />
              <span className="truncate">{title}</span>
            </TextAction>
            {viewing.kind === "page" ? (
              <TextAction onClick={() => openExternal(viewing.url)}>
                <ExternalLinkIcon />
                Browser
              </TextAction>
            ) : (
              <TextAction onClick={() => download(viewing.url)}>
                <DownloadIcon />
                Save
              </TextAction>
            )}
          </>
        ) : (
          <>
            <div className="flex min-w-0 items-center gap-2">
              <TextAction onClick={props.onBack} data-testid="task-back">
                <ArrowLeftIcon />
                {props.backLabel}
              </TextAction>
              {ws.id !== OTHER_WORKSTREAM_ID ? (
                <span className="truncate rounded-md border border-border/70 bg-muted/40 px-1.5 py-0.5 text-[11px] text-muted-foreground">
                  {ws.title}
                </span>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1.5" data-testid="task-decision">
              {acceptable ? (
                <>
                  <TextAction
                    disabled={actions.busy}
                    onClick={() =>
                      void props.onPark(props.later === null).then((ok) => ok && props.onBack())
                    }
                    data-testid="task-later"
                    className="px-1.5 text-xs"
                  >
                    {props.later === "parked" ? "Active" : "Later"}
                  </TextAction>
                  <PrimaryButton
                    disabled={actions.busy}
                    onClick={() => void actions.close().then((ok) => ok && props.onBack())}
                    data-testid="task-accept"
                    className="h-7 px-2.5 text-xs"
                  >
                    <CheckIcon className="size-3" />
                    Accept
                  </PrimaryButton>
                </>
              ) : outcome.state === "working" ? (
                <QuietButton
                  disabled={actions.busy}
                  onClick={() => void actions.stop().then((ok) => ok && props.onBack())}
                  data-testid="task-stop"
                  className="h-7 px-2.5 text-xs"
                >
                  <SquareIcon className="size-3" />
                  Stop
                </QuietButton>
              ) : null}
            </div>
          </>
        )}
      </div>

      {viewing ? (
        <TaskResultView item={viewing} />
      ) : (
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-4">
          <div className="mx-auto flex max-w-2xl flex-col gap-4">
            {/* Clean title & live status (no attempts / steps / timestamps clutter) */}
            <header className="flex flex-col gap-1.5">
              <h3 className="text-[15px] leading-snug font-semibold break-words text-foreground">
                {title}
              </h3>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5" data-testid="task-status">
                  <StatusDot
                    tone={
                      statusInfo.tone === "working" || statusInfo.tone === "done"
                        ? "ok"
                        : statusInfo.tone === "needs_you" || statusInfo.tone === "failed"
                          ? "attention"
                          : "off"
                    }
                  />
                  <span className="font-medium text-foreground/85">{statusInfo.label}</span>
                </span>
                {liveModel ? (
                  <span
                    data-testid="task-active-model"
                    className="inline-flex items-center gap-1 rounded-md border border-border/80 bg-muted/40 px-1.5 py-0.5 text-[11px] font-medium text-foreground/80"
                  >
                    <CpuIcon className="size-3 text-muted-foreground" />
                    {liveModel}
                  </span>
                ) : null}
              </div>
            </header>

            <BotProjectsContext.Provider value={projects}>
              {/* Needs you (if blocked on user) OR Calm Waiting (limit/queue) */}
              {need ? (
                <NeedsYouBlock group={group} onAnswered={() => setViewing(null)} />
              ) : (
                <WaitingBlock task={task} />
              )}

              {/* Outcome headline, summary, and integrated Report opener */}
              {!need &&
              (lead ||
                rest ||
                hasReport ||
                outcome.images.length > 0 ||
                outcome.videos.length > 0 ||
                (isResearchAnswer && outcome.links.length > 0)) ? (
                <section
                  aria-label="Outcome"
                  data-testid="task-outcome"
                  className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3.5"
                >
                  {lead ? (
                    <div data-testid="task-lead">
                      <BotMessageContent
                        text={lead}
                        className="text-sm leading-6 font-medium break-words text-foreground"
                      />
                    </div>
                  ) : null}
                  {rest ? (
                    <Words text={rest} chars={made ? NOTE_CHARS : Number.POSITIVE_INFINITY} />
                  ) : null}
                  {outcome.images.map((src) => (
                    <div key={src} data-testid="task-proof-image" className="-my-1">
                      <BotInlineArtifactImage src={src} alt="Task artifact" />
                    </div>
                  ))}
                  {outcome.videos.map((url) => (
                    <ResultVideo key={url} url={url} />
                  ))}
                  {isResearchAnswer ? (
                    <ResearchLinks outcome={outcome} onOpenItem={setViewing} />
                  ) : null}
                  {hasReport ? (
                    <div className="border-t border-border/60 pt-2.5">
                      <button
                        type="button"
                        data-testid="task-open-report-btn"
                        onClick={() => void openTaskReport(bot.id, task)}
                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/80 bg-muted/35 px-3 py-2 text-left transition-colors hover:bg-muted/70"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="truncate text-[13px] font-medium text-foreground">
                            {task.report?.title || "Read full report"}
                          </span>
                        </span>
                        <span className="shrink-0 text-xs font-medium text-muted-foreground">
                          Open in tab
                        </span>
                      </button>
                    </div>
                  ) : null}
                </section>
              ) : !need && !task.waiting && outcome.state === "working" ? (
                <section
                  data-testid="task-outcome"
                  className="flex items-center gap-2.5 rounded-xl border border-border bg-card px-3.5 py-3 text-[13px] text-muted-foreground"
                >
                  <SparklesIcon className="size-4 shrink-0" />
                  <span>Working on it. Results and deliverables will appear here.</span>
                </section>
              ) : null}

              {/* Prominent 1-click Deliverables */}
              <DeliverablesSection
                deliverables={deliverables}
                onOpenDeliverable={(item) => void openDeliverable(bot.id, task, item)}
              />

              {/* Parallel workers (burst) */}
              {group.parts.length > 0 ? (
                <PartsList parts={group.parts} onOpenPart={props.onOpenPart} />
              ) : null}

              {/* Details (models, computers, runs, usage, trace) */}
              <Details
                group={group}
                busy={actions.busy}
                onRetry={() => void actions.retry()}
                onClose={() => void actions.close().then((ok) => ok && props.onBack())}
              />
            </BotProjectsContext.Provider>
          </div>
        </div>
      )}

      {/* Single grounded contextual composer at the bottom */}
      <PanelComposer
        botId={bot.id}
        botName={bot.name}
        context={panelContext}
        placeholder={
          need?.action?.type === "answer"
            ? "Write your answer…"
            : `Ask ${bot.name} to adjust or follow up…`
        }
        {...(need?.action?.type === "answer"
          ? {
              onCustomSend: async (text) => {
                const sent = await actions.tell(
                  text,
                  need.action && need.action.type === "answer"
                    ? (need.action.question_id ?? task.question_id ?? NO_QUESTION)
                    : NO_QUESTION,
                );
                return sent === "sent";
              },
            }
          : {})}
        onSent={() => setViewing(null)}
      />
    </div>
  );
}
