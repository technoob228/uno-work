/**
 * Fluid Bot screen (CONTRACTS.md §2.3):
 * - Continuous message stream (`BotMessage[]`) with model route badges
 *   (e.g. `gemini · gemini-3-flash · voice`) and clickable spawned task chips
 * - Compact "В работе сейчас" shelf inside the bot screen for active `BotTask`s
 *   (`queued | running | waiting_user`) with inline `steer`, `cancel`, and
 *   expandable details + S3 trace URL
 * - Memory inspector panel (`memory:index` + `bot` / `project:*` scopes)
 *
 * Strictly zero colored side stripes: cards use full borders and surface fill.
 *
 * @module components/uno2/FluidBotView
 */
import { useNavigate } from "@tanstack/react-router";
import {
  ActivityIcon,
  ArrowUpRightIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  CpuIcon,
  ExternalLinkIcon,
  FolderIcon,
  LayersIcon,
  PlusIcon,
  SendIcon,
  SparklesIcon,
  SquareXIcon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import { isActiveBotTask } from "../../uno2/fluidBotsClient";
import type { BotMessage, BotProfile, BotTask, MemoryFactKind } from "../../uno2/types";
import {
  useBotMemory,
  useBotMutations,
  useBotStream,
  useBotTasks,
  useFluidBots,
} from "../../uno2/useUno2Data";
import { SidebarShowButton } from "../sidebar/SidebarShowButton";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { CreateBotDialog, ImportHermesDialog } from "./BotDialogs";

const TASK_STATUS_META: Readonly<
  Record<
    BotTask["status"],
    {
      readonly label: string;
      readonly variant: "info" | "warning" | "success" | "error" | "secondary";
    }
  >
> = {
  queued: { label: "В очереди", variant: "secondary" },
  running: { label: "В работе", variant: "info" },
  waiting_user: { label: "Ждёт тебя", variant: "warning" },
  done: { label: "Готово", variant: "success" },
  failed: { label: "Ошибка", variant: "error" },
  cancelled: { label: "Отменено", variant: "secondary" },
};

const FACT_KIND_LABEL: Readonly<Record<MemoryFactKind, string>> = {
  decision: "Решение",
  preference: "Предпочтение",
  fact: "Факт",
  convention: "Правило",
};

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatRouteLabel(msg: BotMessage): string | null {
  if (!msg.route) return null;
  const provider = msg.route.provider.charAt(0).toUpperCase() + msg.route.provider.slice(1);
  const rolePart = msg.route.role ? ` · ${msg.route.role}` : "";
  return `${provider} · ${msg.route.model}${rolePart}`;
}

function TaskCard(props: {
  readonly task: BotTask;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onSteer: (text: string) => Promise<void>;
  readonly onCancel: () => Promise<void>;
  readonly busy: boolean;
}) {
  const [steeringOpen, setSteeringOpen] = useState(false);
  const [steerText, setSteerText] = useState("");
  const meta = TASK_STATUS_META[props.task.status];
  const active = isActiveBotTask(props.task);

  const submitSteer = async () => {
    if (!steerText.trim()) return;
    await props.onSteer(steerText.trim());
    setSteerText("");
    setSteeringOpen(false);
  };

  return (
    <div
      data-testid={`bot-task-card-${props.task.id}`}
      className={cn(
        "flex flex-col gap-2 rounded-xl border bg-card p-3 transition-colors",
        props.selected ? "border-primary/60 bg-primary/5" : "border-border hover:bg-accent/30",
      )}
    >
      <div className="flex items-start gap-2">
        <button
          type="button"
          onClick={props.onSelect}
          className="min-w-0 flex-1 cursor-pointer text-left"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={meta.variant} size="sm">
              {meta.label}
            </Badge>
            <Badge variant="outline" size="sm">
              {props.task.mode} · {props.task.role_tier}
            </Badge>
            {props.task.target_hand ? (
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                {props.task.target_hand}
              </span>
            ) : null}
          </div>
          <p className="mt-1.5 text-[13px] font-medium leading-snug text-foreground">
            {props.task.title}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">{props.task.summary}</p>
        </button>
      </div>

      {active ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <Button
            size="xs"
            variant="outline"
            disabled={props.busy}
            onClick={() => setSteeringOpen((prev) => !prev)}
            data-testid={`steer-toggle-${props.task.id}`}
          >
            Уточнить
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={props.busy}
            onClick={() => void props.onCancel()}
            data-testid={`cancel-task-${props.task.id}`}
          >
            <SquareXIcon className="size-3.5" />
            Отменить
          </Button>
          <button
            type="button"
            onClick={props.onSelect}
            className="ms-auto inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
          >
            Детали и трейс
            <ArrowUpRightIcon className="size-3" />
          </button>
        </div>
      ) : null}

      {steeringOpen ? (
        <div className="flex items-center gap-1.5 pt-1">
          <Input
            value={steerText}
            onChange={(event) => setSteerText(event.target.value)}
            placeholder="Уточнение в живую задачу (steer)…"
            className="h-7 text-xs"
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void submitSteer();
              }
            }}
          />
          <Button
            size="xs"
            disabled={props.busy || !steerText.trim()}
            onClick={() => void submitSteer()}
          >
            Отправить
          </Button>
        </div>
      ) : null}

      {props.selected ? (
        <div className="mt-1 flex flex-col gap-2 rounded-lg border border-border/80 bg-background/80 p-2.5 text-xs">
          {props.task.rules.length > 0 ? (
            <div>
              <p className="text-[11px] font-semibold text-muted-foreground">
                Узкие правила задачи ({props.task.rules.length})
              </p>
              <ul className="mt-1 flex flex-col gap-1 text-foreground/90">
                {props.task.rules.map((rule) => (
                  <li key={rule} className="flex items-start gap-1.5">
                    <CheckCircle2Icon className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
                    <span>{rule}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {props.task.steering_queue && props.task.steering_queue.length > 0 ? (
            <div>
              <p className="text-[11px] font-semibold text-muted-foreground">
                Очередь уточнений (steer)
              </p>
              <ul className="mt-1 flex flex-col gap-1">
                {props.task.steering_queue.map((item) => (
                  <li
                    key={item}
                    className="rounded-md bg-muted/60 px-2 py-1 text-[11px] text-foreground"
                  >
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {props.task.artifact_urls && props.task.artifact_urls.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {props.task.artifact_urls.map((url) => (
                <a
                  key={url}
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] font-medium text-primary hover:bg-accent"
                >
                  <ExternalLinkIcon className="size-3" />
                  Полный трейс в S3 / Drive
                </a>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function BotMemoryDrawer(props: { readonly botId: string; readonly onClose: () => void }) {
  const memoryQuery = useBotMemory(props.botId);
  const [selectedScope, setSelectedScope] = useState<string>("bot");

  const memory = memoryQuery.data;
  const scopeKeys = useMemo(() => {
    if (!memory) return ["bot"];
    const keys = Object.keys(memory.scopes);
    return keys.length > 0 ? keys : ["bot"];
  }, [memory]);

  const activeScope = scopeKeys.includes(selectedScope) ? selectedScope : (scopeKeys[0] ?? "bot");
  const currentScopeData = memory?.scopes[activeScope];

  return (
    <aside
      data-testid="bot-memory-panel"
      className="flex w-full shrink-0 flex-col border-t border-border bg-card/60 lg:w-88 lg:border-t-0 lg:border-s"
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <BookOpenIcon className="size-4 text-primary" />
          <h2 className="text-sm font-semibold">Память бота (KV)</h2>
        </div>
        <Button size="icon-xs" variant="ghost" aria-label="Закрыть память" onClick={props.onClose}>
          <XIcon className="size-4" />
        </Button>
      </div>

      <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              memory:index (Слой 1 · кэш Голоса)
            </span>
            <Badge variant="outline" size="sm">
              {memory?.index.length ?? 0} скоупов
            </Badge>
          </div>
          <div className="flex flex-col gap-1.5">
            {(memory?.index ?? []).map((entry) => (
              <button
                key={entry.scope}
                type="button"
                onClick={() => setSelectedScope(entry.scope)}
                className={cn(
                  "flex flex-col gap-0.5 rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer",
                  activeScope === entry.scope
                    ? "border-primary/50 bg-primary/10"
                    : "border-border bg-card hover:bg-accent/40",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-medium text-foreground">
                    {entry.scope}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {entry.fact_count} фактов
                  </span>
                </div>
                <p className="line-clamp-2 text-[11px] text-muted-foreground">{entry.summary}</p>
              </button>
            ))}
          </div>
        </section>

        <section className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-1.5">
            {scopeKeys.map((scope) => (
              <Button
                key={scope}
                size="xs"
                variant={activeScope === scope ? "default" : "outline"}
                onClick={() => setSelectedScope(scope)}
              >
                {scope}
              </Button>
            ))}
          </div>

          <div className="flex flex-col gap-2">
            {(currentScopeData?.facts ?? []).length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                Дистиллятор ещё не записал фактов в скоуп «{activeScope}».
              </p>
            ) : (
              (currentScopeData?.facts ?? []).map((fact) => (
                <div
                  key={fact.id}
                  className="flex flex-col gap-1 rounded-xl border border-border bg-card p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant="secondary" size="sm">
                      {FACT_KIND_LABEL[fact.kind]}
                    </Badge>
                    {fact.source_seq !== undefined ? (
                      <span className="font-mono text-[10px] text-muted-foreground">
                        seq #{fact.source_seq}
                      </span>
                    ) : null}
                  </div>
                  <p className="text-xs leading-relaxed text-foreground">{fact.text}</p>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </aside>
  );
}

export function FluidBotView(props: { readonly botId?: string | undefined }) {
  const navigate = useNavigate();
  const { bots, mode, isLoading } = useFluidBots();
  const activeBot: BotProfile | null = useMemo(() => {
    if (bots.length === 0) return null;
    if (props.botId) {
      return bots.find((bot) => bot.id === props.botId) ?? bots[0] ?? null;
    }
    return bots.find((bot) => bot.id === "jarvis") ?? bots[0] ?? null;
  }, [bots, props.botId]);

  const botId = activeBot?.id ?? null;
  const streamQuery = useBotStream(botId);
  const tasksQuery = useBotTasks(botId);
  const { sendMessage, steerTask } = useBotMutations();

  const [draft, setDraft] = useState("");
  const [projectHint, setProjectHint] = useState<string>("");
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [shelfExpanded, setShelfExpanded] = useState(true);
  const [showCompletedTasks, setShowCompletedTasks] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const messages = streamQuery.data?.messages ?? [];
  const allTasks = useMemo(
    () => tasksQuery.data ?? streamQuery.data?.active_tasks ?? [],
    [streamQuery.data?.active_tasks, tasksQuery.data],
  );
  const activeTasks = useMemo(() => allTasks.filter(isActiveBotTask), [allTasks]);
  const completedTasks = useMemo(
    () => allTasks.filter((task) => !isActiveBotTask(task)),
    [allTasks],
  );
  const visibleTasks = showCompletedTasks ? allTasks : activeTasks;

  const taskById = useMemo(
    () => new Map(allTasks.map((task) => [task.id, task] as const)),
    [allTasks],
  );

  const handleSend = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!botId || !draft.trim() || sendMessage.isPending) return;
    const text = draft.trim();
    setDraft("");
    try {
      const result = await sendMessage.mutateAsync({
        botId,
        input: {
          text,
          ...(projectHint ? { project_hint: projectHint } : {}),
        },
      });
      if (result.spawned_tasks.length > 0) {
        setShelfExpanded(true);
        setSelectedTaskId(result.spawned_tasks[0]!.id);
      }
    } catch (error) {
      setDraft(text);
      toastManager.add({
        type: "error",
        title: "Не удалось отправить сообщение боту",
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden bg-background text-foreground">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="fluid-bot-view">
        {/* Top bar */}
        <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2.5 sm:px-6">
          <SidebarShowButton />
          {activeBot ? (
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-border bg-card text-lg">
                {activeBot.emoji}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="truncate text-sm font-semibold">{activeBot.name}</h1>
                  <Badge variant="info" size="sm">
                    engine: fluid
                  </Badge>
                  {activeBot.telegram?.connected ? (
                    <Badge variant="success" size="sm">
                      Telegram {activeBot.telegram.username ?? "подключён"}
                    </Badge>
                  ) : null}
                  {mode === "demo" ? (
                    <Badge variant="outline" size="sm">
                      Локальный предпросмотр (/v1/bots)
                    </Badge>
                  ) : null}
                </div>
                <p className="truncate text-xs text-muted-foreground">{activeBot.role}</p>
              </div>
            </div>
          ) : (
            <h1 className="text-sm font-semibold">Флюидные Боты</h1>
          )}

          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              variant={memoryOpen ? "default" : "outline"}
              onClick={() => setMemoryOpen((prev) => !prev)}
              data-testid="toggle-bot-memory"
            >
              <BookOpenIcon className="size-3.5" />
              Память
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => setImportOpen(true)}
              data-testid="open-import-hermes"
            >
              <UploadIcon className="size-3.5" />
              Из Hermes
            </Button>
            <Button size="xs" onClick={() => setCreateOpen(true)} data-testid="open-create-bot">
              <PlusIcon className="size-3.5" />
              Новый бот
            </Button>
          </div>
        </header>

        {/* Main body: Stream + Active Tasks shelf + optional Memory panel */}
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {/* Compact "В работе сейчас" shelf */}
            <section
              data-testid="bot-active-tasks-shelf"
              className="shrink-0 border-b border-border bg-muted/25 px-4 py-2.5 sm:px-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShelfExpanded((prev) => !prev)}
                  className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-foreground"
                >
                  <ActivityIcon className="size-3.5 text-primary" />
                  <span>В работе сейчас</span>
                  <Badge variant={activeTasks.length > 0 ? "info" : "secondary"} size="sm">
                    {activeTasks.length}
                  </Badge>
                  {shelfExpanded ? (
                    <ChevronUpIcon className="size-3.5 text-muted-foreground" />
                  ) : (
                    <ChevronDownIcon className="size-3.5 text-muted-foreground" />
                  )}
                </button>
                <div className="flex items-center gap-2">
                  {completedTasks.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setShowCompletedTasks((prev) => !prev)}
                      className="cursor-pointer text-[11px] font-medium text-muted-foreground hover:text-foreground"
                    >
                      {showCompletedTasks
                        ? "Скрыть завершённые"
                        : `Показать завершённые (${completedTasks.length})`}
                    </button>
                  ) : null}
                  {activeBot ? (
                    <span className="hidden items-center gap-1 text-[11px] text-muted-foreground sm:inline-flex">
                      <CpuIcon className="size-3" />
                      руки: {activeBot.allowed_computers.join(", ")}
                    </span>
                  ) : null}
                </div>
              </div>

              {shelfExpanded ? (
                visibleTasks.length === 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Сейчас нет активных фоновых задач. Напишите боту поручение — он ответит Голосом
                    за 1–2 с и выделит чистую задачу без компактов.
                  </p>
                ) : (
                  <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                    {visibleTasks.map((task) => (
                      <TaskCard
                        key={task.id}
                        task={task}
                        selected={selectedTaskId === task.id}
                        busy={steerTask.isPending}
                        onSelect={() =>
                          setSelectedTaskId((prev) => (prev === task.id ? null : task.id))
                        }
                        onSteer={async (text) => {
                          if (!botId) return;
                          await steerTask.mutateAsync({
                            botId,
                            taskId: task.id,
                            input: { text },
                          });
                          toastManager.add({
                            type: "success",
                            title: "Уточнение отправлено в задачу",
                          });
                        }}
                        onCancel={async () => {
                          if (!botId) return;
                          await steerTask.mutateAsync({
                            botId,
                            taskId: task.id,
                            input: { text: "Отменено пользователем", cancel: true },
                          });
                          toastManager.add({
                            type: "info",
                            title: `Задача «${task.title}» отменена`,
                          });
                        }}
                      />
                    ))}
                  </div>
                )
              ) : null}
            </section>

            {/* Continuous stream */}
            <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6" data-testid="bot-stream">
              {isLoading ? (
                <p className="text-xs text-muted-foreground">Загрузка ленты бота…</p>
              ) : messages.length === 0 ? (
                <div className="mx-auto max-w-xl rounded-2xl border border-border bg-card p-6 text-center">
                  <p className="text-sm font-semibold">Непрерывная лента {activeBot?.name}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Больше не нужно выбирать тред: пиши идеи и задачи прямо сюда.
                  </p>
                </div>
              ) : (
                <div className="mx-auto flex max-w-3xl flex-col gap-3">
                  {messages.map((message) => {
                    const isUser = message.sender === "user";
                    const isSystem = message.sender === "system";
                    const routeLabel = formatRouteLabel(message);
                    return (
                      <div
                        key={message.id}
                        className={cn(
                          "flex flex-col gap-1",
                          isUser ? "items-end" : isSystem ? "items-center" : "items-start",
                        )}
                      >
                        <div
                          className={cn(
                            "max-w-[85%] rounded-2xl border px-4 py-2.5 text-sm leading-relaxed",
                            isUser
                              ? "border-primary/25 bg-primary/10 text-foreground"
                              : isSystem
                                ? "border-border/70 bg-muted/40 text-xs text-muted-foreground"
                                : "border-border bg-card text-foreground",
                          )}
                        >
                          <p className="whitespace-pre-wrap">{message.text}</p>

                          {message.task_ids && message.task_ids.length > 0 ? (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {message.task_ids.map((taskId) => {
                                const task = taskById.get(taskId);
                                return (
                                  <button
                                    key={taskId}
                                    type="button"
                                    onClick={() => {
                                      setShelfExpanded(true);
                                      setSelectedTaskId(taskId);
                                    }}
                                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1 text-xs font-medium text-foreground hover:bg-accent"
                                  >
                                    <LayersIcon className="size-3 text-primary" />
                                    <span className="max-w-56 truncate">
                                      {task?.title ?? taskId}
                                    </span>
                                    {task ? (
                                      <Badge
                                        variant={TASK_STATUS_META[task.status].variant}
                                        size="sm"
                                      >
                                        {TASK_STATUS_META[task.status].label}
                                      </Badge>
                                    ) : null}
                                  </button>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 px-1 text-[11px] text-muted-foreground">
                          <span className="inline-flex items-center gap-1">
                            <ClockIcon className="size-3" />
                            {formatTime(message.created_at)}
                          </span>
                          {routeLabel ? (
                            <span
                              data-testid="bot-message-route"
                              className="inline-flex items-center gap-1 rounded-full bg-muted/70 px-2 py-0.5 text-[10px] font-medium text-foreground/80"
                            >
                              <SparklesIcon className="size-2.5 text-primary" />
                              {routeLabel}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Composer */}
            <form
              onSubmit={(event) => void handleSend(event)}
              className="shrink-0 border-t border-border bg-card/50 px-4 py-3 sm:px-6"
            >
              <div className="mx-auto flex max-w-3xl flex-col gap-2">
                {activeBot && activeBot.projects.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                      <FolderIcon className="size-3" />
                      Проект:
                    </span>
                    <button
                      type="button"
                      onClick={() => setProjectHint("")}
                      className={cn(
                        "cursor-pointer rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                        projectHint === ""
                          ? "border-primary/40 bg-primary/10 font-medium text-foreground"
                          : "border-border bg-card text-muted-foreground hover:text-foreground",
                      )}
                    >
                      Авто
                    </button>
                    {activeBot.projects.map((slug) => (
                      <button
                        key={slug}
                        type="button"
                        onClick={() => setProjectHint(slug)}
                        className={cn(
                          "cursor-pointer rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                          projectHint === slug
                            ? "border-primary/40 bg-primary/10 font-medium text-foreground"
                            : "border-border bg-card text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {slug}
                      </button>
                    ))}
                  </div>
                ) : null}

                <div className="flex items-end gap-2">
                  <Textarea
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    placeholder={`Написать ${activeBot?.name ?? "боту"}… (Enter — отправить, Shift+Enter — перенос)`}
                    rows={2}
                    className="min-h-11 resize-none"
                    data-testid="bot-message-input"
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        void handleSend();
                      }
                    }}
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={sendMessage.isPending || !draft.trim() || !botId}
                    data-testid="bot-message-send"
                  >
                    <SendIcon className="size-3.5" />
                    {sendMessage.isPending ? "…" : "Отправить"}
                  </Button>
                </div>
              </div>
            </form>
          </div>

          {memoryOpen && botId ? (
            <BotMemoryDrawer botId={botId} onClose={() => setMemoryOpen(false)} />
          ) : null}
        </div>
      </div>

      <CreateBotDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(newBotId) => {
          void navigate({ to: "/bots/$botId", params: { botId: newBotId } });
        }}
      />
      <ImportHermesDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={(newBotId) => {
          void navigate({ to: "/bots/$botId", params: { botId: newBotId } });
        }}
      />
    </SidebarInset>
  );
}
