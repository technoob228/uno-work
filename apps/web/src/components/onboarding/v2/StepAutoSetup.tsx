/**
 * Step 4 of Canonical Onboarding: Frontier-Model Auto-Setup (≤ 5 min) +
 * Parallel 4-Question Interactive Quiz.
 *
 * - Explicit pre-scan consent card BEFORE touching any local/cloud disk or CLI
 *   history, with a clean "Set up manually (Quiz only)" escape hatch.
 * - Parallel split view once started: live 4-stage progress rail (with
 *   provider session counts, project chips, subtle "What was read" audit
 *   disclosure, and inline missing-subscription nudge opening `AddAISourceDialog`)
 *   right alongside the 4-question Interactive Quiz.
 *
 * Zero colored side stripes; Light & Dark theme ready.
 *
 * @module components/onboarding/v2/StepAutoSetup
 */
import {
  CheckCircle2Icon,
  CheckIcon,
  EyeIcon,
  Loader2Icon,
  ShieldCheckIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";
import { useMemo, useState } from "react";

import { cn } from "../../../lib/utils";
import {
  cliProviderDisplayName,
  type CommunicationStylePreference,
  type FocusStylePreference,
  mapCliProviderToFamily,
  mergeScanAudits,
  type MorningBriefTimeOption,
  type OnboardingCliProvider,
  type OnboardingMissingAiSuggestion,
  type OnboardingQuizAnswers,
  type OnboardingScanConsent,
  type OnboardingScanManifestV1,
  type QuietHoursPreset,
  type TeamSplitPreference,
} from "../../../uno2/onboarding/onboardingContract";
import type { AutoSetupStatus } from "../../../uno2/onboarding/useOnboardingWizard";
import { Checkbox } from "../../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Switch } from "../../ui/switch";
import { AddAISourceDialog, type ConnectChoice } from "../../uno2/AddAISourceDialog";
import { PrimaryButton, QuietButton, TextAction, Uno2Section } from "../../uno2/uno2Layout";

// ── Reusable Quiz Pill ───────────────────────────────────────────────────────

function QuizPill<T extends string>(props: {
  readonly value: T;
  readonly selected: boolean;
  readonly label: string;
  readonly onSelect: (value: T) => void;
  readonly testId?: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.selected}
      data-testid={props.testId}
      onClick={() => props.onSelect(props.value)}
      className={cn(
        "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
        props.selected
          ? "border-primary bg-primary/12 text-primary"
          : "border-border bg-background text-foreground/85 hover:bg-muted/60 hover:text-foreground",
      )}
    >
      {props.selected ? <CheckIcon className="size-3 shrink-0" /> : null}
      <span>{props.label}</span>
    </button>
  );
}

// ── "What was read" Audit Dialog ─────────────────────────────────────────────

export function ScanAuditDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly manifests: readonly OnboardingScanManifestV1[];
}) {
  const merged = useMemo(() => mergeScanAudits(props.manifests), [props.manifests]);
  const kb = Math.max(0, Math.round((merged.totalPayloadBytes / 1024) * 10) / 10);

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-[540px]" data-testid="onboarding-audit-dialog">
        <DialogHeader>
          <DialogTitle>Что было прочитано при автонастройке</DialogTitle>
          <DialogDescription>
            Передаются только короткие метаданные (названия сессий, проекты, последние коммиты).
            Файлы <code>.env</code>, ключи, пароли и полные тексты переписок не читаются никогда.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 py-2 text-xs">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg border border-border bg-muted/30 p-2.5">
              <div className="text-2xs text-muted-foreground">Сессий просмотрено</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                {merged.totalSessionFilesPeeked}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-muted/30 p-2.5">
              <div className="text-2xs text-muted-foreground">Проектов</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                {merged.totalProjectsInspected}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-muted/30 p-2.5">
              <div className="text-2xs text-muted-foreground">Секретов пропущено</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                {merged.totalSensitiveSkipped + merged.totalSecretsRedacted}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-muted/30 p-2.5">
              <div className="text-2xs text-muted-foreground">Отправлено</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                {kb} КБ
              </div>
            </div>
          </div>

          {merged.environments.length === 0 ? (
            <p className="rounded-lg border border-border bg-muted/25 px-3 py-2.5 text-muted-foreground">
              Диски и локальные истории не сканировались — конфигурация собрана только по ответам
              квиза и подключённым сервисам.
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {merged.environments.map((env) => (
                <div
                  key={env.id}
                  className="flex flex-col gap-1 rounded-lg border border-border bg-card p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-foreground">{env.label}</span>
                    <span className="text-2xs tabular-nums text-muted-foreground">
                      {Math.max(1, Math.round(env.duration_ms / 100) / 10)} сек
                    </span>
                  </div>
                  <div className="text-2xs text-muted-foreground">
                    Папки: {env.audit.roots_checked.join(", ") || "—"}
                  </div>
                  <div className="text-2xs text-muted-foreground">
                    Сессий: {env.audit.session_files_peeked} · Проектов:{" "}
                    {env.audit.project_dirs_inspected} · Пропущено чувствительных файлов:{" "}
                    {env.audit.sensitive_files_skipped}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <DialogFooter>
          <QuietButton onClick={() => props.onOpenChange(false)}>Закрыть</QuietButton>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

// ── Main Step 4 Component ────────────────────────────────────────────────────

const MORNING_OPTIONS: readonly {
  readonly value: MorningBriefTimeOption;
  readonly label: string;
}[] = [
  { value: "09:00", label: "09:00 (Рекомендуем)" },
  { value: "08:00", label: "08:00" },
  { value: "10:00", label: "10:00" },
  { value: "off", label: "Выкл" },
];

const QUIET_OPTIONS: readonly { readonly value: QuietHoursPreset; readonly label: string }[] = [
  { value: "22:30-08:30", label: "22:30–08:30 (Рекомендуем)" },
  { value: "21:00-09:00", label: "21:00–09:00" },
  { value: "weekends", label: "Тихие выходные" },
  { value: "none", label: "Без тихих часов" },
];

const SPLIT_OPTIONS: readonly { readonly value: TeamSplitPreference; readonly label: string }[] = [
  { value: "auto", label: "Доверить ИИ (Рекомендуем)" },
  { value: "by_project", label: "По проектам" },
  { value: "by_role", label: "По ролям (Код · Продукт · Аналитика)" },
  { value: "lean", label: "Компактно (Главный + 2 бота)" },
];

const FOCUS_OPTIONS: readonly { readonly value: FocusStylePreference; readonly label: string }[] = [
  { value: "deep_focus", label: "Глубокий фокус — всё в Приёмку (Рекомендуем)" },
  { value: "active_pair", label: "Активная пара — писать, если нужен ответ" },
];

const COMM_OPTIONS: readonly {
  readonly value: CommunicationStylePreference;
  readonly label: string;
}[] = [
  { value: "direct_brief", label: "Коротко и по делу" },
  { value: "detailed", label: "Подробно с разбором" },
];

export function StepAutoSetup(props: {
  readonly consent: OnboardingScanConsent;
  readonly onChangeConsent: (next: OnboardingScanConsent) => void;
  readonly scanTargetCount: number;
  readonly status: AutoSetupStatus;
  readonly manifests: readonly OnboardingScanManifestV1[];
  readonly providerUsage: Readonly<Record<OnboardingCliProvider, number>>;
  readonly missingAiNudges: readonly OnboardingMissingAiSuggestion[];
  readonly onDismissNudge: (provider: OnboardingCliProvider) => void;
  readonly onAiConnected: () => void;
  readonly quiz: OnboardingQuizAnswers;
  readonly quizSubmitted: boolean;
  readonly onUpdateQuiz: (patch: Partial<OnboardingQuizAnswers>) => void;
  readonly onSubmitQuiz: () => void;
  readonly onStartAutoSetup: (mode: "scan_and_quiz" | "quiz_only") => void;
  readonly onOpenReview: () => void;
}) {
  const [auditOpen, setAuditOpen] = useState(false);
  const [nudgeConnectChoice, setNudgeConnectChoice] = useState<ConnectChoice | null>(null);

  const discoveredProjects = useMemo(() => {
    const names = new Set<string>();
    for (const manifest of props.manifests) {
      for (const proj of manifest.projects) {
        names.add(proj.name);
      }
    }
    return Array.from(names).slice(0, 8);
  }, [props.manifests]);

  const stageDone = (index: number): "done" | "active" | "pending" => {
    const { stage, phase } = props.status;
    if (phase === "ready") return "done";
    const order = ["scanning", "selecting_projects", "synthesizing", "ready"];
    const currentIdx = order.indexOf(stage);
    if (currentIdx < 0) return "pending";
    if (index < currentIdx) return "done";
    if (index === currentIdx) return "active";
    return "pending";
  };

  if (props.status.phase === "consent") {
    return (
      <div className="flex flex-col gap-6" data-testid="onboarding-step-autosetup-consent">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-foreground">
            Автонастройка за пару минут
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Модель проанализирует названия ваших проектов и недавних CLI-сессий, чтобы предложить
            готовый состав ботов, стартовые документы и расписания. Секреты и <code>.env</code>{" "}
            никогда не читаются.
          </p>
        </div>

        <Uno2Section label="Явное согласие на чтение метаданных" testId="onboarding-consent-card">
          <div className="flex flex-col gap-4 px-5 py-4">
            <label className="flex cursor-pointer items-start gap-3">
              <Checkbox
                checked={props.consent.read_cli_history}
                onCheckedChange={(val) =>
                  props.onChangeConsent({
                    ...props.consent,
                    read_cli_history: Boolean(val),
                  })
                }
                data-testid="consent-cli-history"
                className="mt-0.5"
              />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-foreground">
                  Метаданные сессий CLI-агентов
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                  Только заголовки, рабочие папки и количество сессий из{" "}
                  <code>~/.claude/projects</code>, <code>~/.codex/sessions</code> и{" "}
                  <code>~/.gemini/antigravity-cli/brain</code>. Полные переписки и файлы логинов
                  пропускаются.
                </p>
              </div>
            </label>

            <label className="flex cursor-pointer items-start gap-3 border-t border-border/70 pt-4">
              <Checkbox
                checked={props.consent.scan_projects}
                onCheckedChange={(val) =>
                  props.onChangeConsent({
                    ...props.consent,
                    scan_projects: Boolean(val),
                  })
                }
                data-testid="consent-scan-projects"
                className="mt-0.5"
              />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-foreground">
                  Верхний уровень папок с проектами
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                  Названия репозиториев, стек, последние 8 коммитов и короткий фрагмент README из{" "}
                  <code>~/projects</code>, <code>~/code</code>, <code>~/Developer</code>. Файлы{" "}
                  <code>.env</code>, ключи и личные папки (<code>~/Downloads</code>,{" "}
                  <code>~/Desktop</code>) не затрагиваются.
                </p>
              </div>
            </label>

            <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-2xs text-muted-foreground">
              <ShieldCheckIcon className="size-3.5 shrink-0 text-foreground/75" />
              <span>
                {props.scanTargetCount > 0
                  ? `Будет проверено сред: ${props.scanTargetCount}. После старта вы сможете посмотреть отчёт «Что было прочитано».`
                  : "Локальные среды не выбраны — автонастройка соберёт команду по вашим ответам в квизе и подключённым сервисам."}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <QuietButton
                onClick={() => props.onStartAutoSetup("quiz_only")}
                data-testid="onboarding-setup-manually"
              >
                Настроить вручную (только квиз)
              </QuietButton>
              <PrimaryButton
                onClick={() => props.onStartAutoSetup("scan_and_quiz")}
                data-testid="onboarding-start-autosetup"
              >
                <SparklesIcon />
                Запустить автонастройку
              </PrimaryButton>
            </div>
          </div>
        </Uno2Section>
      </div>
    );
  }

  const totalSessions =
    props.providerUsage.claude + props.providerUsage.codex + props.providerUsage.antigravity;
  const progressPct =
    props.status.phase === "ready" || props.status.stage === "ready"
      ? 100
      : Math.min(100, Math.max(8, Math.round(props.status.pct)));

  return (
    <div className="flex flex-col gap-5" data-testid="onboarding-step-autosetup-live">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-foreground">
            Собираем ваше рабочее пространство
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Пока идёт анализ, ответьте на 4 быстрых вопроса — это займёт меньше минуты и настроит
            ритм ботов под вас.
          </p>
        </div>
        <TextAction
          onClick={() => setAuditOpen(true)}
          data-testid="onboarding-open-audit"
          className="text-xs"
        >
          <EyeIcon />
          Что было прочитано
        </TextAction>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left/Top Status Rail */}
        <div className="flex flex-col gap-4 lg:col-span-5" data-testid="onboarding-status-rail">
          <Uno2Section
            label="Ход настройки"
            aside={<span className="tabular-nums">{progressPct}%</span>}
          >
            <div className="flex flex-col gap-3 px-4 py-3.5">
              <div
                className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label="Ход настройки"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPct}
              >
                <div
                  data-testid="onboarding-progress-bar"
                  className={cn(
                    "h-full rounded-full bg-primary",
                    progressPct < 100 && "transition-[width] duration-150",
                  )}
                  style={{ width: `${progressPct}%` }}
                />
              </div>

              <ol className="flex flex-col gap-2 text-xs">
                {[
                  {
                    label: props.status.scanSkipped
                      ? "Сканирование пропущено (только квиз)"
                      : "Чтение метаданных CLI-историй",
                    extra:
                      totalSessions > 0
                        ? `${props.providerUsage.claude} Claude · ${props.providerUsage.codex} Codex · ${props.providerUsage.antigravity} Antigravity`
                        : null,
                  },
                  {
                    label: "Выбор ключевых проектов",
                    extra: null,
                  },
                  {
                    label: "Проектирование команды ботов и интерфейса",
                    extra: null,
                  },
                  {
                    label: "Готово к проверке",
                    extra: null,
                  },
                ].map((item, idx) => {
                  const st = stageDone(idx);
                  return (
                    <li key={item.label} className="flex items-start gap-2">
                      {st === "done" ? (
                        <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-success" />
                      ) : st === "active" ? (
                        <Loader2Icon className="mt-0.5 size-3.5 shrink-0 animate-spin text-primary" />
                      ) : (
                        <span className="mt-1.5 inline-block size-2 shrink-0 rounded-full bg-muted-foreground/30" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div
                          className={cn(
                            st === "pending"
                              ? "text-muted-foreground"
                              : "font-medium text-foreground",
                          )}
                        >
                          {item.label}
                        </div>
                        {item.extra ? (
                          <div className="mt-0.5 text-2xs tabular-nums text-muted-foreground">
                            {item.extra}
                          </div>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ol>

              {discoveredProjects.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 border-t border-border/60 pt-2.5">
                  {discoveredProjects.map((name) => (
                    <span
                      key={name}
                      className="rounded-full border border-border bg-muted/40 px-2 py-0.5 text-2xs text-foreground"
                    >
                      {name}
                    </span>
                  ))}
                </div>
              ) : null}

              {props.status.phase === "ready" ? (
                <div className="pt-1">
                  <PrimaryButton
                    onClick={props.onOpenReview}
                    data-testid="onboarding-view-proposal"
                    className="w-full"
                  >
                    Перейти к проверке предложения
                  </PrimaryButton>
                </div>
              ) : null}
            </div>
          </Uno2Section>

          {/* Smart Missing-Subscription Nudges */}
          {props.missingAiNudges.map((nudge) => {
            const family = mapCliProviderToFamily(nudge.provider);
            const name = cliProviderDisplayName(nudge.provider);
            return (
              <div
                key={nudge.provider}
                data-testid={`onboarding-nudge-${nudge.provider}`}
                className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-3.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="text-xs leading-relaxed text-foreground">{nudge.reason}</p>
                  <button
                    type="button"
                    aria-label="Скрыть подсказку"
                    onClick={() => props.onDismissNudge(nudge.provider)}
                    className="shrink-0 cursor-pointer rounded-md p-0.5 text-muted-foreground hover:text-foreground"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                </div>
                <div>
                  <QuietButton
                    onClick={() => setNudgeConnectChoice(family)}
                    data-testid={`onboarding-nudge-connect-${nudge.provider}`}
                  >
                    Подключить {name}
                  </QuietButton>
                </div>
              </div>
            );
          })}
        </div>

        {/* Right/Main 4-Question Interactive Quiz */}
        <div className="flex flex-col gap-4 lg:col-span-7" data-testid="onboarding-parallel-quiz">
          <Uno2Section
            label="Быстрая настройка под ваш ритм"
            aside={props.quizSubmitted ? "Ответы учтены" : "4 вопроса"}
          >
            <div className="flex flex-col gap-5 px-5 py-4">
              {/* Q1: Morning Brief */}
              <div className="flex flex-col gap-2">
                <div className="text-xs font-medium text-foreground">
                  1. Утренний бриф и пульс дня
                </div>
                <div
                  className="flex flex-wrap gap-1.5"
                  role="radiogroup"
                  aria-label="Время утреннего брифа"
                >
                  {MORNING_OPTIONS.map((opt) => (
                    <QuizPill
                      key={opt.value}
                      value={opt.value}
                      label={opt.label}
                      selected={props.quiz.morning_brief_time === opt.value}
                      testId={`quiz-morning-${opt.value}`}
                      onSelect={(val) =>
                        props.onUpdateQuiz({
                          morning_brief_time: val,
                          enable_morning_brief: val !== "off",
                        })
                      }
                    />
                  ))}
                </div>
                {props.quiz.morning_brief_time !== "off" ? (
                  <label className="mt-1 flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/25 px-3 py-2">
                    <span className="text-xs text-muted-foreground">
                      Включить утренний бриф и сводку на главном боте (на Uno AI Fast)
                    </span>
                    <Switch
                      checked={props.quiz.enable_morning_brief}
                      onCheckedChange={(checked) =>
                        props.onUpdateQuiz({ enable_morning_brief: Boolean(checked) })
                      }
                    />
                  </label>
                ) : null}
              </div>

              {/* Q2: Quiet Hours */}
              <div className="flex flex-col gap-2 border-t border-border/60 pt-4">
                <div className="text-xs font-medium text-foreground">
                  2. Тихие часы (без несрочных уведомлений)
                </div>
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Тихие часы">
                  {QUIET_OPTIONS.map((opt) => (
                    <QuizPill
                      key={opt.value}
                      value={opt.value}
                      label={opt.label}
                      selected={props.quiz.quiet_hours === opt.value}
                      testId={`quiz-quiet-${opt.value}`}
                      onSelect={(val) => props.onUpdateQuiz({ quiet_hours: val })}
                    />
                  ))}
                </div>
              </div>

              {/* Q3: Bot Split Style */}
              <div className="flex flex-col gap-2 border-t border-border/60 pt-4">
                <div className="text-xs font-medium text-foreground">
                  3. Как разделить команду ботов?
                </div>
                <div
                  className="flex flex-wrap gap-1.5"
                  role="radiogroup"
                  aria-label="Разделение ботов"
                >
                  {SPLIT_OPTIONS.map((opt) => (
                    <QuizPill
                      key={opt.value}
                      value={opt.value}
                      label={opt.label}
                      selected={props.quiz.team_split === opt.value}
                      testId={`quiz-split-${opt.value}`}
                      onSelect={(val) => props.onUpdateQuiz({ team_split: val })}
                    />
                  ))}
                </div>
              </div>

              {/* Q4: Focus & Communication Style */}
              <div className="flex flex-col gap-2.5 border-t border-border/60 pt-4">
                <div className="text-xs font-medium text-foreground">
                  4. Режим фокуса и стиль ответов
                </div>
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Стиль фокуса">
                  {FOCUS_OPTIONS.map((opt) => (
                    <QuizPill
                      key={opt.value}
                      value={opt.value}
                      label={opt.label}
                      selected={props.quiz.focus_style === opt.value}
                      testId={`quiz-focus-${opt.value}`}
                      onSelect={(val) => props.onUpdateQuiz({ focus_style: val })}
                    />
                  ))}
                </div>
                <div
                  className="flex flex-wrap gap-1.5"
                  role="radiogroup"
                  aria-label="Стиль общения"
                >
                  {COMM_OPTIONS.map((opt) => (
                    <QuizPill
                      key={opt.value}
                      value={opt.value}
                      label={opt.label}
                      selected={props.quiz.communication_style === opt.value}
                      testId={`quiz-comm-${opt.value}`}
                      onSelect={(val) => props.onUpdateQuiz({ communication_style: val })}
                    />
                  ))}
                </div>
                <Input
                  value={props.quiz.weekly_goal ?? ""}
                  onChange={(e) => props.onUpdateQuiz({ weekly_goal: e.target.value })}
                  placeholder="Главная цель на эту неделю? (необязательно)"
                  aria-label="Главная цель на эту неделю"
                  data-testid="quiz-weekly-goal"
                />
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-border/60 pt-3">
                <QuietButton onClick={props.onSubmitQuiz} data-testid="onboarding-quiz-apply">
                  {props.quizSubmitted ? "Обновить по ответам" : "Применить ответы"}
                </QuietButton>
              </div>
            </div>
          </Uno2Section>
        </div>
      </div>

      <ScanAuditDialog open={auditOpen} onOpenChange={setAuditOpen} manifests={props.manifests} />

      <AddAISourceDialog
        open={nudgeConnectChoice !== null}
        initialChoice={nudgeConnectChoice ?? "claude"}
        onOpenChange={(open) => {
          if (!open) {
            setNudgeConnectChoice(null);
            props.onAiConnected();
          }
        }}
      />
    </div>
  );
}
