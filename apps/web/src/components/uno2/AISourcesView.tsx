/**
 * AI Sources screen (CONTRACTS.md §1):
 * - Unified token & subscription pool owned by the Uno account (auth once!)
 * - Multi-accounts per provider (personal + work) with priority ordering
 * - Three connection kinds: API-ключ, OAuth, Харнесс-узел (explicit no-local-exec
 *   invariant explained clearly)
 * - Live status badges (`ready` / `cooldown` with live ticking spillover countdown)
 * - Role routing policy editor (`voice` / `coder` / `deep` / `distill`)
 *
 * Strictly zero colored side stripes.
 *
 * @module components/uno2/AISourcesView
 */
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ClockIcon,
  CpuIcon,
  FlameIcon,
  KeyRoundIcon,
  LayersIcon,
  PlusIcon,
  ShieldCheckIcon,
  SparklesIcon,
  Trash2Icon,
  ZapIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import {
  AI_SOURCE_KIND_LABELS,
  AI_SOURCE_PROVIDER_LABELS,
  AI_SOURCE_PROVIDERS,
  AI_SOURCE_ROLE_META,
  AI_SOURCES_ROLES,
  DEFAULT_ROUTING_POLICY,
  effectiveSourceStatus,
  formatCooldownRemaining,
  groupSourcesByProvider,
  selectSourcesForRole,
  validateCreateAISourceInput,
} from "../../uno2/aiSourcesClient";
import type {
  AISource,
  AISourceKind,
  AISourceProvider,
  AISourceReasoning,
  AISourceRole,
  RoutingPolicy,
} from "../../uno2/types";
import { useAISources, useAISourcesMutations, useConnectedComputers } from "../../uno2/useUno2Data";
import { SidebarShowButton } from "../sidebar/SidebarShowButton";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";

const REASONING_LEVELS: readonly AISourceReasoning[] = ["none", "low", "medium", "high"];

const DEFAULT_MODEL_BY_PROVIDER: Readonly<Record<AISourceProvider, string>> = {
  gemini: "gemini-3-flash",
  anthropic: "claude-sonnet-4.5",
  openai: "gpt-5.3-codex",
  openrouter: "google/gemini-3-flash",
  uno: "uno-smart",
  custom: "qwen3-coder-32b",
};

function AddAISourceDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialKind?: AISourceKind;
}) {
  const { createSource } = useAISourcesMutations();
  const computers = useConnectedComputers();

  const [kind, setKind] = useState<AISourceKind>(props.initialKind ?? "api_key");
  const [provider, setProvider] = useState<AISourceProvider>("gemini");
  const [label, setLabel] = useState("");
  const [accountTag, setAccountTag] = useState("personal");
  const [priority, setPriority] = useState("10");
  const [defaultModel, setDefaultModel] = useState(DEFAULT_MODEL_BY_PROVIDER.gemini);
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [computerId, setComputerId] = useState<string>(computers[0]?.id ?? "harness-box");
  const [roles, setRoles] = useState<readonly AISourceRole[]>(["voice", "coder"]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (props.open && props.initialKind) {
      setKind(props.initialKind);
      if (props.initialKind === "harness_host") {
        setProvider("anthropic");
        setDefaultModel(DEFAULT_MODEL_BY_PROVIDER.anthropic);
        setRoles(["coder", "deep"]);
      }
    }
  }, [props.initialKind, props.open]);

  const toggleRole = (role: AISourceRole) => {
    setRoles((prev) =>
      prev.includes(role) ? prev.filter((item) => item !== role) : [...prev, role],
    );
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const chosenComputer = computers.find((c) => c.id === computerId);
    const payload = {
      label: label.trim() || `${AI_SOURCE_PROVIDER_LABELS[provider]} · ${accountTag}`,
      provider,
      kind,
      account_tag: accountTag.trim(),
      priority: Math.max(1, Number(priority) || 10),
      roles,
      default_model: defaultModel.trim(),
      ...(baseUrl.trim() ? { base_url: baseUrl.trim() } : {}),
      ...(kind === "api_key" ? { api_key: apiKey.trim() } : {}),
      ...(kind === "harness_host"
        ? {
            harness_host_box_id: chosenComputer?.boxId ?? 101,
            computer_id: computerId,
            harness_host_label: chosenComputer
              ? `${chosenComputer.name} (без локального исполнения)`
              : computerId,
          }
        : {}),
    };

    const validationError = validateCreateAISourceInput(payload);
    if (validationError) {
      setError(validationError);
      return;
    }
    setError(null);

    try {
      const created = await createSource.mutateAsync(payload);
      toastManager.add({
        type: "success",
        title: `Источник «${created.label}» подключён`,
        description:
          kind === "harness_host"
            ? "Харнесс-узел авторизуется 1 раз и работает без локального исполнения кода."
            : "Доступен всем ботам и приложениям на аккаунте Uno.",
      });
      props.onOpenChange(false);
      setLabel("");
      setApiKey("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-xl" data-testid="add-ai-source-dialog">
        <DialogHeader>
          <DialogTitle>Подключить AI Source</DialogTitle>
          <DialogDescription>
            Добавьте API-ключ, OAuth-провайдер или выделенный Харнесс-узел. Поддерживаются несколько
            аккаунтов одного провайдера (personal + work).
          </DialogDescription>
        </DialogHeader>

        <form
          id="uno2-add-ai-source-form"
          className="flex flex-col gap-3.5 px-6 pb-4"
          onSubmit={(event) => void handleSubmit(event)}
        >
          <div className="grid grid-cols-3 gap-2">
            {(["api_key", "oauth_gateway", "harness_host"] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setKind(option)}
                className={cn(
                  "flex cursor-pointer flex-col gap-0.5 rounded-xl border px-3 py-2 text-left transition-colors",
                  kind === option
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border bg-card text-muted-foreground hover:bg-accent/50",
                )}
                data-testid={`source-kind-${option}`}
              >
                <span className="text-xs font-semibold">{AI_SOURCE_KIND_LABELS[option]}</span>
                <span className="text-[10px]">
                  {option === "api_key"
                    ? "Прямой облачный шлюз"
                    : option === "oauth_gateway"
                      ? "Разрешённый OAuth"
                      : "Подписка CLI 1 раз"}
                </span>
              </button>
            ))}
          </div>

          {kind === "harness_host" ? (
            <div className="flex items-start gap-2.5 rounded-xl border border-primary/30 bg-primary/8 p-3 text-xs">
              <ShieldCheckIcon className="mt-0.5 size-4 shrink-0 text-primary" />
              <div className="space-y-1">
                <p className="font-semibold text-foreground">
                  Принцип Харнесс-узла: авторизация 1 раз, без локального исполнения
                </p>
                <p className="text-muted-foreground">
                  Официальный CLI-харнесс (Claude Code / Codex) авторизуется один раз на выделенном
                  компьютере. Локальный shell для пользовательского кода на нём отключён — узел
                  вызывает только инструменты Uno API (compute_hand, KV, S3, коннекторы).
                </p>
              </div>
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium" htmlFor="aisrc-provider">
                Провайдер
              </label>
              <select
                id="aisrc-provider"
                value={provider}
                onChange={(event) => {
                  const next = event.target.value as AISourceProvider;
                  setProvider(next);
                  setDefaultModel(DEFAULT_MODEL_BY_PROVIDER[next]);
                }}
                className="h-9 rounded-lg border border-input bg-background px-2.5 text-sm"
              >
                {AI_SOURCE_PROVIDERS.map((p) => (
                  <option key={p} value={p}>
                    {AI_SOURCE_PROVIDER_LABELS[p]}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium" htmlFor="aisrc-tag">
                Тег аккаунта (мультиаккаунт)
              </label>
              <Input
                id="aisrc-tag"
                value={accountTag}
                onChange={(event) => setAccountTag(event.target.value)}
                placeholder="personal / work / team"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <label className="text-xs font-medium" htmlFor="aisrc-label">
                Название источника
              </label>
              <Input
                id="aisrc-label"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder="Например: Claude · рабочий Max"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium" htmlFor="aisrc-priority">
                Приоритет (меньше = выше)
              </label>
              <Input
                id="aisrc-priority"
                type="number"
                min={1}
                max={999}
                value={priority}
                onChange={(event) => setPriority(event.target.value)}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium" htmlFor="aisrc-model">
                Модель по умолчанию
              </label>
              <Input
                id="aisrc-model"
                value={defaultModel}
                onChange={(event) => setDefaultModel(event.target.value)}
                required
              />
            </div>
            {kind === "api_key" ? (
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium" htmlFor="aisrc-key">
                  API-ключ (хранится зашифрованно)
                </label>
                <Input
                  id="aisrc-key"
                  type="password"
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                  placeholder="sk-..."
                />
              </div>
            ) : kind === "harness_host" ? (
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium" htmlFor="aisrc-host">
                  Выделенный компьютер
                </label>
                <select
                  id="aisrc-host"
                  value={computerId}
                  onChange={(event) => setComputerId(event.target.value)}
                  className="h-9 rounded-lg border border-input bg-background px-2.5 text-sm"
                >
                  {computers.map((comp) => (
                    <option key={comp.id} value={comp.id}>
                      {comp.name} ({comp.status})
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium" htmlFor="aisrc-url">
                  Base URL (опционально)
                </label>
                <Input
                  id="aisrc-url"
                  value={baseUrl}
                  onChange={(event) => setBaseUrl(event.target.value)}
                  placeholder="https://..."
                />
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium">Роли интеллекта</span>
            <div className="flex flex-wrap gap-1.5">
              {AI_SOURCES_ROLES.map((role) => {
                const active = roles.includes(role);
                return (
                  <button
                    key={role}
                    type="button"
                    onClick={() => toggleRole(role)}
                    className={cn(
                      "cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                      active
                        ? "border-primary bg-primary/12 text-foreground"
                        : "border-border bg-card text-muted-foreground hover:bg-accent/50",
                    )}
                  >
                    {role}
                  </button>
                );
              })}
            </div>
          </div>

          {error ? (
            <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </form>

        <DialogFooter>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => props.onOpenChange(false)}
            disabled={createSource.isPending}
          >
            Отмена
          </Button>
          <Button
            size="sm"
            type="submit"
            form="uno2-add-ai-source-form"
            disabled={createSource.isPending}
          >
            {createSource.isPending ? "Сохраняю…" : "Добавить источник"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function SourceRow(props: {
  readonly source: AISource;
  readonly nowMs: number;
  readonly onToggleEnabled: (enabled: boolean) => void;
  readonly onShiftPriority: (delta: number) => void;
  readonly onSimulateCooldown: () => void;
  readonly onDelete: () => void;
  readonly busy: boolean;
}) {
  const status = effectiveSourceStatus(props.source, props.nowMs);
  const cooldownText = formatCooldownRemaining(props.source.cooldown_until, props.nowMs);

  return (
    <div
      data-testid={`ai-source-row-${props.source.id}`}
      className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-3.5 sm:flex-row sm:items-center"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={cn(
              "size-2 shrink-0 rounded-full",
              status === "ready"
                ? "bg-success"
                : status === "cooldown"
                  ? "bg-warning"
                  : status === "auth_required"
                    ? "bg-destructive"
                    : "bg-muted-foreground/40",
            )}
          />
          <span className="text-sm font-semibold text-foreground">{props.source.label}</span>
          <Badge variant="outline" size="sm">
            {AI_SOURCE_KIND_LABELS[props.source.kind]}
          </Badge>
          <Badge variant="secondary" size="sm">
            {props.source.account_tag}
          </Badge>
          <Badge variant="outline" size="sm">
            приоритет #{props.source.priority}
          </Badge>
          {props.source.secret_hint ? (
            <span className="font-mono text-[11px] text-muted-foreground">
              ключ {props.source.secret_hint}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="font-mono text-[11px] text-foreground/85">
            {props.source.default_model}
          </span>
          <span>·</span>
          <span>роли: {props.source.roles.join(", ")}</span>
          {props.source.kind === "harness_host" && props.source.harness_host_label ? (
            <>
              <span>·</span>
              <span className="inline-flex items-center gap-1 text-foreground/80">
                <CpuIcon className="size-3" />
                {props.source.harness_host_label}
              </span>
            </>
          ) : null}
        </div>

        {status === "cooldown" ? (
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <Badge variant="warning" size="sm" data-testid={`cooldown-timer-${props.source.id}`}>
              <ClockIcon className="size-3" />
              Перелив · cooldown {cooldownText ?? "активен"}
            </Badge>
            {props.source.last_error ? (
              <span className="text-[11px] text-muted-foreground">{props.source.last_error}</span>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
        <Button
          size="icon-xs"
          variant="outline"
          aria-label="Повысить приоритет"
          disabled={props.busy || props.source.priority <= 1}
          onClick={() => props.onShiftPriority(-5)}
        >
          <ArrowUpIcon className="size-3.5" />
        </Button>
        <Button
          size="icon-xs"
          variant="outline"
          aria-label="Понизить приоритет"
          disabled={props.busy}
          onClick={() => props.onShiftPriority(5)}
        >
          <ArrowDownIcon className="size-3.5" />
        </Button>
        {status === "ready" ? (
          <Button
            size="xs"
            variant="outline"
            disabled={props.busy}
            onClick={props.onSimulateCooldown}
            title="Пометить квоту исчерпанной (POST /report-quota)"
          >
            <FlameIcon className="size-3" />
            Перелив
          </Button>
        ) : null}
        <Switch
          checked={props.source.enabled}
          disabled={props.busy}
          onCheckedChange={(checked) => props.onToggleEnabled(checked === true)}
          aria-label={`Включить ${props.source.label}`}
        />
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={`Удалить ${props.source.label}`}
          disabled={props.busy}
          onClick={props.onDelete}
        >
          <Trash2Icon className="size-3.5 text-muted-foreground" />
        </Button>
      </div>
    </div>
  );
}

export function AISourcesView() {
  const { sources, policy, mode } = useAISources();
  const { updateSource, deleteSource, updatePolicy, reportQuota } = useAISourcesMutations();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [addOpen, setAddOpen] = useState(false);
  const [addInitialKind, setAddInitialKind] = useState<AISourceKind>("api_key");

  // Tick every second so cooldown spillover timers stay live.
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  const activePolicy: RoutingPolicy = policy ?? DEFAULT_ROUTING_POLICY;
  const groups = useMemo(() => groupSourcesByProvider(sources), [sources]);

  const handleUpdateRolePolicy = async (
    role: AISourceRole,
    patch: Partial<RoutingPolicy[AISourceRole]>,
  ) => {
    const next: RoutingPolicy = {
      ...activePolicy,
      [role]: {
        ...activePolicy[role],
        ...patch,
      },
    };
    await updatePolicy.mutateAsync(next);
    toastManager.add({
      type: "success",
      title: `Политика роли «${role}» обновлена`,
    });
  };

  const rotatePreferredProvider = (role: AISourceRole) => {
    const current = [...activePolicy[role].prefer_providers];
    if (current.length <= 1) return;
    const [first, ...rest] = current;
    void handleUpdateRolePolicy(role, { prefer_providers: [...rest, first!] });
  };

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden bg-background text-foreground">
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto"
        data-testid="ai-sources-view"
      >
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <SidebarShowButton />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base font-semibold">AI Sources — единый пул токенов</h1>
                <Badge variant="outline" size="sm">
                  {sources.length} источников
                </Badge>
                {mode === "demo" ? (
                  <Badge variant="secondary" size="sm">
                    Локальный предпросмотр (/api/v1/ai/sources)
                  </Badge>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">
                Авторизация 1 раз на аккаунт Uno. Автоматический перелив квот между личными и
                рабочими аккаунтами.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setAddInitialKind("harness_host");
                setAddOpen(true);
              }}
              data-testid="connect-harness-host-btn"
            >
              <ShieldCheckIcon className="size-4" />
              Подключить Харнесс-узел
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setAddInitialKind("api_key");
                setAddOpen(true);
              }}
              data-testid="add-ai-source-btn"
            >
              <PlusIcon className="size-4" />
              Добавить источник
            </Button>
          </div>
        </header>

        <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-5 sm:px-6">
          {/* Role Routing Policy */}
          <section className="flex flex-col gap-3" data-testid="ai-sources-policy-section">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold">Политика маршрутизации по ролям</h2>
                <p className="text-xs text-muted-foreground">
                  Боты запрашивают класс интеллекта, а роутер сам выбирает лучший готовый источник и
                  переливает при 429.
                </p>
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              {AI_SOURCES_ROLES.map((role) => {
                const rule = activePolicy[role];
                const meta = AI_SOURCE_ROLE_META[role];
                const resolved = selectSourcesForRole(sources, activePolicy, role, nowMs);
                return (
                  <div
                    key={role}
                    data-testid={`policy-role-${role}`}
                    className="flex flex-col gap-2.5 rounded-2xl border border-border bg-card p-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold">{meta.label}</p>
                        <p className="text-xs text-muted-foreground">{meta.description}</p>
                      </div>
                      <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span>Перелив</span>
                        <Switch
                          checked={rule.fallback}
                          onCheckedChange={(checked) =>
                            void handleUpdateRolePolicy(role, { fallback: checked === true })
                          }
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-muted-foreground">Порядок:</span>
                      {rule.prefer_providers.map((prov, index) => (
                        <Badge key={prov} variant={index === 0 ? "info" : "outline"} size="sm">
                          {index + 1}. {AI_SOURCE_PROVIDER_LABELS[prov]}
                        </Badge>
                      ))}
                      {rule.prefer_providers.length > 1 ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => rotatePreferredProvider(role)}
                        >
                          Сменить приоритет
                        </Button>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-muted-foreground">Reasoning:</span>
                      {REASONING_LEVELS.map((level) => (
                        <button
                          key={level}
                          type="button"
                          onClick={() => void handleUpdateRolePolicy(role, { reasoning: level })}
                          className={cn(
                            "cursor-pointer rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                            rule.reasoning === level
                              ? "border-primary/50 bg-primary/12 font-medium text-foreground"
                              : "border-border bg-background text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {level}
                        </button>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/70 bg-muted/30 px-3 py-2 text-xs">
                      <ZapIcon className="size-3.5 shrink-0 text-primary" />
                      {resolved.primary ? (
                        <span className="min-w-0 flex-1 truncate">
                          Сейчас: <strong>{resolved.primary.label}</strong>
                          {resolved.spillover
                            ? ` → резерв: ${resolved.spillover.label}`
                            : " (без резерва)"}
                        </span>
                      ) : (
                        <span className="text-warning">Нет готового источника для роли {role}</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Connected Sources grouped by Provider */}
          <section className="flex flex-col gap-3" data-testid="ai-sources-list-section">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold">Подключённые источники и мультиаккаунты</h2>
                <p className="text-xs text-muted-foreground">
                  Можно держать личный и рабочий аккаунт одного провайдера — роутер соблюдает
                  приоритет и переливает нагрузку при cooldown.
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-4">
              {groups.map((group) => (
                <div key={group.provider} className="flex flex-col gap-2">
                  <div className="flex items-center gap-2 px-1">
                    <SparklesIcon className="size-3.5 text-muted-foreground" />
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {group.label}
                    </h3>
                    {group.hasMultiAccount ? (
                      <Badge variant="info" size="sm">
                        <LayersIcon className="size-3" />
                        Мультиаккаунт ({group.sources.length})
                      </Badge>
                    ) : null}
                  </div>

                  <div className="flex flex-col gap-2">
                    {group.sources.map((source) => (
                      <SourceRow
                        key={source.id}
                        source={source}
                        nowMs={nowMs}
                        busy={
                          updateSource.isPending || deleteSource.isPending || reportQuota.isPending
                        }
                        onToggleEnabled={(enabled) =>
                          void updateSource.mutateAsync({ id: source.id, patch: { enabled } })
                        }
                        onShiftPriority={(delta) =>
                          void updateSource.mutateAsync({
                            id: source.id,
                            patch: { priority: Math.max(1, source.priority + delta) },
                          })
                        }
                        onSimulateCooldown={() =>
                          void reportQuota
                            .mutateAsync({
                              id: source.id,
                              input: {
                                cooldown_seconds: 900,
                                reason: "429 quota window — автоматический перелив квоты",
                              },
                            })
                            .then(() => {
                              toastManager.add({
                                type: "info",
                                title: `Источник «${source.label}» переведён в cooldown (15 мин)`,
                                description:
                                  "Запросы автоматически переливаются в следующий источник.",
                              });
                            })
                        }
                        onDelete={() =>
                          void deleteSource.mutateAsync(source.id).then(() => {
                            toastManager.add({
                              type: "info",
                              title: `Источник «${source.label}» удалён`,
                            });
                          })
                        }
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Harness host architectural explainer */}
          <section className="rounded-2xl border border-border bg-card p-4">
            <div className="flex items-start gap-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                <KeyRoundIcon className="size-4" />
              </span>
              <div className="space-y-1 text-xs">
                <p className="text-sm font-semibold">
                  Как работают подписки (Claude Code / Codex) без разбрасывания токенов
                </p>
                <p className="leading-relaxed text-muted-foreground">
                  Потребительские подписки не выносятся в сырой API-шлюз. Вы один раз авторизуете
                  официальный CLI на одном выделенном узле (Always-On ВМ или свой Mac) в режиме
                  Харнесс-узла. На нём отключено локальное исполнение чужого кода — он выступает
                  только как «мозг» и вызывает ваши компьютеры и песочницы через Uno API.
                </p>
              </div>
            </div>
          </section>
        </div>
      </div>

      <AddAISourceDialog open={addOpen} onOpenChange={setAddOpen} initialKind={addInitialKind} />
    </SidebarInset>
  );
}
