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
  /** For a setup that also reads rules, skills, memory and first messages. */
  readonly description?: string | undefined;
}) {
  const merged = useMemo(() => mergeScanAudits(props.manifests), [props.manifests]);
  const kb = Math.max(0, Math.round((merged.totalPayloadBytes / 1024) * 10) / 10);

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-[540px]" data-testid="onboarding-audit-dialog">
        <DialogHeader>
          <DialogTitle>What setup read</DialogTitle>
          <DialogDescription>
            {props.description ?? (
              <>
                Only short metadata is sent: session titles, projects, recent commits.{" "}
                <code>.env</code> files, keys, passwords, and full chats are never read.
              </>
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 py-2 text-xs">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg border border-border bg-muted/30 p-2.5">
              <div className="text-2xs text-muted-foreground">Sessions</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                {merged.totalSessionFilesPeeked}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-muted/30 p-2.5">
              <div className="text-2xs text-muted-foreground">Projects</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                {merged.totalProjectsInspected}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-muted/30 p-2.5">
              <div className="text-2xs text-muted-foreground">Secrets skipped</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                {merged.totalSensitiveSkipped + merged.totalSecretsRedacted}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-muted/30 p-2.5">
              <div className="text-2xs text-muted-foreground">Sent</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                {kb} KB
              </div>
            </div>
          </div>

          {merged.environments.length === 0 ? (
            <p className="rounded-lg border border-border bg-muted/25 px-3 py-2.5 text-muted-foreground">
              Nothing was scanned. The setup uses only your answers and connected apps.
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
                      {Math.max(1, Math.round(env.duration_ms / 100) / 10)} s
                    </span>
                  </div>
                  <div className="text-2xs text-muted-foreground">
                    Folders: {env.audit.roots_checked.join(", ") || "—"}
                  </div>
                  <div className="text-2xs text-muted-foreground">
                    Sessions: {env.audit.session_files_peeked} · Projects:{" "}
                    {env.audit.project_dirs_inspected} · Sensitive files skipped:{" "}
                    {env.audit.sensitive_files_skipped}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <DialogFooter>
          <QuietButton onClick={() => props.onOpenChange(false)}>Close</QuietButton>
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
  { value: "09:00", label: "09:00 (recommended)" },
  { value: "08:00", label: "08:00" },
  { value: "10:00", label: "10:00" },
  { value: "off", label: "Off" },
];

const QUIET_OPTIONS: readonly { readonly value: QuietHoursPreset; readonly label: string }[] = [
  { value: "22:30-08:30", label: "22:30–08:30 (recommended)" },
  { value: "21:00-09:00", label: "21:00–09:00" },
  { value: "weekends", label: "Quiet weekends" },
  { value: "none", label: "No quiet hours" },
];

const SPLIT_OPTIONS: readonly { readonly value: TeamSplitPreference; readonly label: string }[] = [
  { value: "auto", label: "Let AI decide (recommended)" },
  { value: "by_project", label: "By project" },
  { value: "by_role", label: "By role (code, product, research)" },
  { value: "lean", label: "Small (main + 2 bots)" },
];

const FOCUS_OPTIONS: readonly { readonly value: FocusStylePreference; readonly label: string }[] = [
  { value: "deep_focus", label: "Deep focus: updates wait for me (recommended)" },
  { value: "active_pair", label: "Pairing: message me when you need an answer" },
];

const COMM_OPTIONS: readonly {
  readonly value: CommunicationStylePreference;
  readonly label: string;
}[] = [
  { value: "direct_brief", label: "Short and to the point" },
  { value: "detailed", label: "Detailed, with reasoning" },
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
            Set up in a couple of minutes
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            AI looks at the names of your projects and recent CLI sessions, then suggests bots,
            starter docs, and schedules. Secrets and <code>.env</code> files are never read.
          </p>
        </div>

        <Uno2Section label="What setup may read" testId="onboarding-consent-card">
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
                <div className="text-sm font-medium text-foreground">Recent CLI sessions</div>
                <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                  Only titles, folders, and session counts from <code>~/.claude/projects</code>,{" "}
                  <code>~/.codex/sessions</code>, and <code>~/.gemini/antigravity-cli/brain</code>.
                  Full chats and sign-in files are skipped.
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
                  Project folders (top level only)
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                  Repo names, stack, last 8 commits, and a short README excerpt from{" "}
                  <code>~/projects</code>, <code>~/code</code>, <code>~/Developer</code>.{" "}
                  <code>.env</code> files, keys, and personal folders (<code>~/Downloads</code>,{" "}
                  <code>~/Desktop</code>) are not touched.
                </p>
              </div>
            </label>

            <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-2xs text-muted-foreground">
              <ShieldCheckIcon className="size-3.5 shrink-0 text-foreground/75" />
              <span>
                {props.scanTargetCount > 0
                  ? `${props.scanTargetCount} ${props.scanTargetCount === 1 ? "computer" : "computers"} to check. You can see what was read once it starts.`
                  : "No computers selected. Setup will use your answers and connected apps."}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <QuietButton
                onClick={() => props.onStartAutoSetup("quiz_only")}
                data-testid="onboarding-setup-manually"
              >
                Questions only
              </QuietButton>
              <PrimaryButton
                onClick={() => props.onStartAutoSetup("scan_and_quiz")}
                data-testid="onboarding-start-autosetup"
              >
                <SparklesIcon />
                Start setup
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
            Building your workspace
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            While it works, answer 4 quick questions. It takes under a minute.
          </p>
        </div>
        <TextAction
          onClick={() => setAuditOpen(true)}
          data-testid="onboarding-open-audit"
          className="text-xs"
        >
          <EyeIcon />
          What was read
        </TextAction>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left/Top Status Rail */}
        <div className="flex flex-col gap-4 lg:col-span-5" data-testid="onboarding-status-rail">
          <Uno2Section
            label="Progress"
            aside={<span className="tabular-nums">{progressPct}%</span>}
          >
            <div className="flex flex-col gap-3 px-4 py-3.5">
              <div
                className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label="Setup progress"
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
                      ? "Scan skipped (questions only)"
                      : "Reading CLI session titles",
                    extra:
                      totalSessions > 0
                        ? `${props.providerUsage.claude} Claude · ${props.providerUsage.codex} Codex · ${props.providerUsage.antigravity} Antigravity`
                        : null,
                  },
                  {
                    label: "Picking key projects",
                    extra: null,
                  },
                  {
                    label: "Designing bots and layout",
                    extra: null,
                  },
                  {
                    label: "Ready to review",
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
                    Review the setup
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
                    aria-label="Dismiss"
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
                    Connect {name}
                  </QuietButton>
                </div>
              </div>
            );
          })}
        </div>

        {/* Right/Main 4-Question Interactive Quiz */}
        <div className="flex flex-col gap-4 lg:col-span-7" data-testid="onboarding-parallel-quiz">
          <Uno2Section
            label="Quick questions"
            aside={props.quizSubmitted ? "Answers saved" : "4 questions"}
          >
            <div className="flex flex-col gap-5 px-5 py-4">
              {/* Q1: Morning Brief */}
              <div className="flex flex-col gap-2">
                <div className="text-xs font-medium text-foreground">1. Morning brief</div>
                <div
                  className="flex flex-wrap gap-1.5"
                  role="radiogroup"
                  aria-label="Morning brief time"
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
                      Morning brief from the main bot (runs on Uno AI Fast)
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
                  2. Quiet hours (no non-urgent alerts)
                </div>
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Quiet hours">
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
                  3. How should bots split the work?
                </div>
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Bot split">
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
                <div className="text-xs font-medium text-foreground">4. Focus and reply style</div>
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Focus style">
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
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Reply style">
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
                  placeholder="Main goal this week (optional)"
                  aria-label="Main goal this week"
                  data-testid="quiz-weekly-goal"
                />
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-border/60 pt-3">
                <QuietButton onClick={props.onSubmitQuiz} data-testid="onboarding-quiz-apply">
                  {props.quizSubmitted ? "Update answers" : "Apply answers"}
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
