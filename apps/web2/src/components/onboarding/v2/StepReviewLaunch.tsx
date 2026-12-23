/**
 * Review & Launch Screen (Final step of Canonical Onboarding & Auto-Setup).
 *
 * - Sticky summary bar: "1 main + N specialist bots · M projects" + Primary CTA
 *   "Launch workspace".
 * - Bot cards (1 Main locked ON + up to 5 Specialists toggleable) with the 2
 *   primary choices ALWAYS visible upfront in the card header:
 *     1) Model Picker (`AiRolePicker`)
 *     2) Desktop Shortcut key-capture pill (hidden on Web, live conflict check)
 * - Expandable per-bot editor: Name, Role, Projects, Environments, Connectors,
 *   Secret policy badge (`Secrets on request · none copied`),
 *   Starter routines.
 * - Projects (Auto-Unigit) checklist + Starter Workspace preview (Pinned items
 *   & Starter Widgets) + "What was read" audit modal.
 *
 * Zero colored side stripes; Light & Dark theme ready.
 *
 * @module components/onboarding/v2/StepReviewLaunch
 */
import {
  ChevronDownIcon,
  EyeIcon,
  FolderGit2Icon,
  KeyboardIcon,
  LayoutGridIcon,
  PinIcon,
  RocketIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { isElectron } from "../../../env";
import { cn } from "../../../lib/utils";
import {
  type AiPick,
  type AiSetup,
  modelGroupsForRole,
  withPick,
  type YourAiPlan,
} from "../../../uno2/aiSetup.logic";
import type {
  OnboardingApplyProgress,
  OnboardingBotReviewOverride,
  OnboardingReviewSelections,
} from "../../../uno2/onboarding/onboardingApply";
import {
  onboardingPinSelectionKey,
  onboardingProjectSelectionKey,
  type OnboardingProposalV1,
  type OnboardingProposedBot,
  type OnboardingScanManifestV1,
} from "../../../uno2/onboarding/onboardingContract";
import { normalizeOnboardingProjectPath } from "../../../uno2/onboarding/onboardingPaths";
import { shortcutFromKeyboardEvent } from "../../../uno2/onboarding/useOnboardingWizard";
import { Checkbox } from "../../ui/checkbox";
import { Input } from "../../ui/input";
import { Kbd } from "../../ui/kbd";
import { Skeleton } from "../../ui/skeleton";
import { Switch } from "../../ui/switch";
import { AiRolePicker } from "../../uno2/AiModelPicker";
import { formatSummonShortcutLabel } from "../../uno2/summonBar.logic";
import {
  BotMonogram,
  PrimaryButton,
  QuietButton,
  TextAction,
  Uno2Section,
} from "../../uno2/uno2Layout";
import { NewBotsComputers, type OwnComputersGrant } from "../../uno2/OwnComputersChoice";
import { ScanAuditDialog } from "./StepAutoSetup";

// ── Desktop Shortcut Capture Pill ────────────────────────────────────────────

export function ShortcutCapturePill(props: {
  readonly botName: string;
  readonly value: string | null;
  readonly hasConflict: boolean;
  readonly onChange: (next: string | null) => void;
  readonly testId: string;
}) {
  const [recording, setRecording] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!recording) return;
    btnRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecording(false);
        return;
      }
      if (event.key === "Backspace" || event.key === "Delete") {
        props.onChange(null);
        setRecording(false);
        return;
      }
      const captured = shortcutFromKeyboardEvent(event);
      if (captured) {
        props.onChange(captured);
        setRecording(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [props, recording]);

  return (
    <div className="inline-flex items-center gap-1.5">
      <button
        ref={btnRef}
        type="button"
        role="switch"
        aria-checked={recording}
        aria-label={`Shortcut for ${props.botName}`}
        data-testid={props.testId}
        onClick={() => setRecording((prev) => !prev)}
        onBlur={() => setRecording(false)}
        className={cn(
          "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border px-2 text-xs transition-colors",
          props.hasConflict
            ? "border-warning bg-warning/10 text-foreground"
            : recording
              ? "border-primary bg-primary/10 text-primary"
              : "border-border bg-background text-muted-foreground hover:text-foreground",
        )}
      >
        <KeyboardIcon className="size-3 shrink-0" />
        {recording ? (
          <span>Press keys…</span>
        ) : props.value ? (
          <Kbd>{formatSummonShortcutLabel(props.value)}</Kbd>
        ) : (
          <span>None</span>
        )}
      </button>
      {props.hasConflict ? (
        <span
          className="inline-flex items-center gap-1 text-2xs text-warning-foreground"
          title="Another bot uses this shortcut"
        >
          <TriangleAlertIcon className="size-3" />
          In use
        </span>
      ) : null}
    </div>
  );
}

// ── Single Proposed Bot Review Card ──────────────────────────────────────────

function ProposedBotCard(props: {
  readonly bot: OnboardingProposedBot;
  readonly override: OnboardingBotReviewOverride;
  readonly accountSetup: AiSetup;
  readonly aiPlans: readonly YourAiPlan[];
  /** The person's plans are still loading: no model to show yet. */
  readonly modelsLoading?: boolean | undefined;
  readonly showDesktopShortcuts: boolean;
  readonly hasShortcutConflict: boolean;
  /** Names of the computers this bot may use (its environments). */
  readonly computerNames?: readonly string[];
  readonly onUpdate: (patch: Partial<OnboardingBotReviewOverride>) => void;
  readonly onPickModel: (pick: AiPick | null) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { bot, override } = props;
  const groups = modelGroupsForRole("work", props.aiPlans);
  const activeSlot = override.modelPick
    ? withPick(props.accountSetup, "work", override.modelPick, props.aiPlans).work
    : props.accountSetup.work;

  return (
    <article
      data-testid={`review-bot-card-${bot.temp_id}`}
      className={cn(
        "rounded-xl border border-border bg-card transition-opacity",
        !override.included && !bot.is_main && "opacity-60",
      )}
    >
      {/* Header row with Name + Main badge + Upfront Model & Shortcut + Include toggle */}
      <div className="flex flex-col gap-3 px-4 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <BotMonogram
              name={override.name}
              bot={{ id: bot.temp_id, emoji: bot.emoji }}
              size="md"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-semibold text-foreground">
                  {override.name}
                </span>
                {bot.is_main ? (
                  <span className="rounded-md border border-border bg-muted/50 px-1.5 py-px text-2xs font-medium text-muted-foreground">
                    Main
                  </span>
                ) : null}
              </div>
              <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{override.role}</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {bot.is_main ? (
              <span className="text-2xs text-muted-foreground">Required</span>
            ) : (
              <Switch
                checked={override.included}
                onCheckedChange={(checked) => props.onUpdate({ included: Boolean(checked) })}
                aria-label={`Include ${override.name}`}
                data-testid={`review-bot-toggle-${bot.temp_id}`}
              />
            )}
          </div>
        </div>

        {/* 2 Primary Upfront Choices always visible without expanding */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/25 px-3 py-2">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2">
              <span className="text-2xs font-medium text-muted-foreground">Model:</span>
              {props.modelsLoading ? (
                <Skeleton
                  className="h-7 w-36 rounded-lg"
                  role="status"
                  aria-label="Loading your AI plans"
                  data-testid={`review-bot-model-loading-${bot.temp_id}`}
                />
              ) : (
                <AiRolePicker
                  role="work"
                  slot={activeSlot}
                  groups={groups}
                  onPick={(pick) => props.onPickModel(pick)}
                  disabled={!override.included && !bot.is_main}
                  testId={`review-bot-model-${bot.temp_id}`}
                />
              )}
            </div>

            {props.showDesktopShortcuts ? (
              <div className="flex items-center gap-2">
                <span className="text-2xs font-medium text-muted-foreground">Shortcut:</span>
                <ShortcutCapturePill
                  botName={override.name}
                  value={override.shortcut}
                  hasConflict={props.hasShortcutConflict}
                  onChange={(shortcut) => props.onUpdate({ shortcut })}
                  testId={`review-bot-shortcut-${bot.temp_id}`}
                />
              </div>
            ) : null}
          </div>

          <TextAction
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            data-testid={`review-bot-expand-${bot.temp_id}`}
            className="text-xs"
          >
            <span>{expanded ? "Hide" : "Details"}</span>
            <ChevronDownIcon className={cn("transition-transform", expanded && "rotate-180")} />
          </TextAction>
        </div>

        {/* Compact Summary Strip */}
        <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
          {override.projects.slice(0, 4).map((slug) => (
            <span
              key={slug}
              className="rounded-full border border-border bg-background px-2 py-0.5 text-foreground/85"
            >
              {slug}
            </span>
          ))}
          {(props.computerNames ?? []).map((name) => (
            <span
              key={`computer:${name}`}
              className="rounded-full border border-border bg-background px-2 py-0.5"
            >
              {name}
            </span>
          ))}
          <span className="rounded-full border border-border bg-muted/35 px-2 py-0.5">
            Temporary cloud computers
          </span>
          {override.connectors.map((conn) => (
            <span
              key={conn}
              className="rounded-full border border-border bg-background px-2 py-0.5"
            >
              {conn}
            </span>
          ))}
          <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/35 px-2 py-0.5">
            <ShieldCheckIcon className="size-3" />
            Secrets on request · none copied
          </span>
          {bot.starter_schedules
            .filter((s) => s.enabled === true)
            .map((sch) => (
              <span
                key={sch.name}
                className="rounded-full border border-border bg-background px-2 py-0.5"
              >
                {sch.name} · {sch.label} (Uno AI Fast)
              </span>
            ))}
        </div>
      </div>

      {/* Expanded Inline Editor */}
      {expanded ? (
        <div className="flex flex-col gap-3 border-t border-border/70 px-4 py-3.5 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-2xs font-medium text-muted-foreground">Name</span>
              <Input
                value={override.name}
                onChange={(e) => props.onUpdate({ name: e.target.value })}
                aria-label="Bot name"
                data-testid={`review-bot-name-${bot.temp_id}`}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-2xs font-medium text-muted-foreground">Role</span>
              <Input
                value={override.role}
                onChange={(e) => props.onUpdate({ role: e.target.value })}
                aria-label="Bot role"
                data-testid={`review-bot-role-${bot.temp_id}`}
              />
            </label>
          </div>
          {bot.duties.length > 0 ? (
            <div>
              <div className="text-2xs font-medium text-muted-foreground">Duties</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
                {bot.duties.map((duty) => (
                  <li key={duty}>{duty}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

// ── Main Review & Launch Screen ──────────────────────────────────────────────

export function formatScannedComputersLine(
  manifests: readonly OnboardingScanManifestV1[],
  skippedProjectNames: readonly string[] = [],
  skippedBotNames: readonly string[] = [],
): string {
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const manifest of manifests) {
    const label =
      typeof manifest?.environment_label === "string" ? manifest.environment_label.trim() : "";
    if (!label || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  const parts = [
    labels.length > 0 ? `Scanned from ${labels.join(", ")}` : "Built from your answers",
  ];
  const skippedBots = skippedBotNames.map((n) => n.trim()).filter(Boolean);
  if (skippedBots.length > 0) {
    parts.push(`Kept existing ${skippedBots.join(", ")}`);
  }
  const skipped = skippedProjectNames.map((n) => n.trim()).filter(Boolean);
  if (skipped.length > 0) {
    parts.push(`Sync skipped for ${skipped.join(", ")}`);
  }
  return parts.join(" · ");
}

export function StepReviewLaunch(props: {
  readonly proposal: OnboardingProposalV1;
  readonly selections: OnboardingReviewSelections;
  readonly manifests: readonly OnboardingScanManifestV1[];
  readonly computerLabels?: Readonly<Record<string, string>>;
  readonly unavailableSyncProjects?: readonly string[];
  readonly skippedBotNames?: readonly string[];
  readonly accountSetup: AiSetup;
  readonly aiPlans: readonly YourAiPlan[];
  /** The person's plans are still loading: models show a placeholder and Launch waits. */
  readonly modelsLoading?: boolean | undefined;
  readonly shortcutConflicts: Readonly<Record<string, readonly string[]>>;
  readonly showDesktopShortcuts?: boolean;
  /** The person's own computers the new bots get, each with one press to take it off. */
  readonly ownComputers?: Pick<OwnComputersGrant, "computers" | "off" | "setOff"> | undefined;
  readonly launching: boolean;
  readonly applyProgress: OnboardingApplyProgress | null;
  readonly applyError?: string | null;
  readonly onUpdateBot: (tempId: string, patch: Partial<OnboardingBotReviewOverride>) => void;
  readonly onPickBotModel: (tempId: string, pick: AiPick | null) => void;
  readonly onToggleProject: (slug: string, enabled: boolean) => void;
  readonly onToggleWidget: (key: string, enabled: boolean) => void;
  readonly onTogglePin: (key: string, enabled: boolean) => void;
  readonly onLaunch: () => void;
}) {
  const [auditOpen, setAuditOpen] = useState(false);
  const [previewWidgetKey, setPreviewWidgetKey] = useState<string | null>(null);
  const showDesktopShortcuts = props.showDesktopShortcuts ?? isElectron;

  const computerLabelById = new Map<string, string>();
  for (const [id, label] of Object.entries(props.computerLabels ?? {})) {
    if (id.trim() && label.trim()) computerLabelById.set(id.trim(), label.trim());
  }
  for (const manifest of props.manifests) {
    const id = typeof manifest?.environment_id === "string" ? manifest.environment_id.trim() : "";
    const label =
      typeof manifest?.environment_label === "string" ? manifest.environment_label.trim() : "";
    if (id && label && !computerLabelById.has(id)) {
      computerLabelById.set(id, label);
    }
  }

  const projectPathCounts = new Map<string, number>();
  for (const project of props.proposal.projects) {
    const pathKey = (
      normalizeOnboardingProjectPath(project.path) || project.path.trim()
    ).toLowerCase();
    projectPathCounts.set(pathKey, (projectPathCounts.get(pathKey) ?? 0) + 1);
  }

  const pinnedFolderPathCounts = new Map<string, number>();
  for (const pin of props.proposal.workspace_ui.pinned_items) {
    if (pin.kind !== "folder" || !pin.path) continue;
    const pathKey = (normalizeOnboardingProjectPath(pin.path) || pin.path.trim()).toLowerCase();
    pinnedFolderPathCounts.set(pathKey, (pinnedFolderPathCounts.get(pathKey) ?? 0) + 1);
  }

  const includedBotsCount = props.proposal.bots.filter(
    (b) => b.is_main || props.selections.bots[b.temp_id]?.included !== false,
  ).length;
  const specialistCount = Math.max(0, includedBotsCount - 1);
  const includedProjectsCount = props.proposal.projects.filter((p) => {
    const key = onboardingProjectSelectionKey(p);
    return key in props.selections.projectAutoUnigit
      ? props.selections.projectAutoUnigit[key] === true
      : props.selections.projectAutoUnigit[p.slug] === true;
  }).length;

  return (
    <div className="flex flex-col gap-6" data-testid="onboarding-step-review">
      {/* Sticky Top Summary Bar */}
      <div className="sticky top-0 z-10 flex flex-col gap-2.5 rounded-xl border border-border bg-card/95 px-4 py-3 backdrop-blur-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div
              className="text-sm font-semibold text-foreground"
              data-testid="review-summary-title"
            >
              1 main + {specialistCount}{" "}
              {specialistCount === 1 ? "specialist bot" : "specialist bots"}
              {props.proposal.projects.length > 0
                ? ` · ${includedProjectsCount} ${includedProjectsCount === 1 ? "project" : "projects"}`
                : ""}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {props.launching && props.applyProgress
                ? `${props.applyProgress.label} (${props.applyProgress.completedSteps}/${props.applyProgress.totalSteps})`
                : "These are normal settings. You can change any bot or widget later."}
            </p>
            <p
              className="mt-0.5 text-2xs text-muted-foreground"
              data-testid="review-scanned-computers"
            >
              {formatScannedComputersLine(
                props.manifests,
                props.unavailableSyncProjects,
                props.skippedBotNames,
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <TextAction onClick={() => setAuditOpen(true)} data-testid="review-open-audit">
              <EyeIcon />
              What was read
            </TextAction>
            <PrimaryButton
              disabled={props.launching || props.modelsLoading === true}
              onClick={props.onLaunch}
              data-testid="onboarding-launch-workspace"
            >
              <RocketIcon />
              {props.launching ? "Launching…" : "Launch workspace"}
            </PrimaryButton>
          </div>
        </div>
        {props.applyError && !props.launching ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2.5 text-xs text-muted-foreground"
            role="status"
            data-testid="review-apply-error"
          >
            <span>{props.applyError}</span>
            <QuietButton onClick={props.onLaunch} data-testid="review-apply-retry">
              Retry
            </QuietButton>
          </div>
        ) : null}
      </div>

      {props.ownComputers ? (
        <NewBotsComputers grant={props.ownComputers} disabled={props.launching} />
      ) : null}

      {/* Bot Cards */}
      <section className="flex flex-col gap-3" data-testid="review-bots-list">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-2xs font-medium tracking-wider text-muted-foreground uppercase">
            Bots
          </h3>
          <span className="text-xs text-muted-foreground">
            {showDesktopShortcuts
              ? "Pick a model and shortcut for each bot"
              : "Pick a model for each bot"}
          </span>
        </div>
        {props.proposal.bots.map((bot) => {
          const override = props.selections.bots[bot.temp_id];
          if (!override) return null;
          return (
            <ProposedBotCard
              key={bot.temp_id}
              bot={bot}
              override={override}
              accountSetup={props.accountSetup}
              aiPlans={props.aiPlans}
              modelsLoading={props.modelsLoading}
              showDesktopShortcuts={showDesktopShortcuts}
              hasShortcutConflict={Boolean(props.shortcutConflicts[bot.temp_id]?.length)}
              computerNames={[
                ...new Set(
                  override.allowed_computers.flatMap((id) => {
                    const label = computerLabelById.get(id.trim());
                    return label ? [label] : [];
                  }),
                ),
              ]}
              onUpdate={(patch) => props.onUpdateBot(bot.temp_id, patch)}
              onPickModel={(pick) => props.onPickBotModel(bot.temp_id, pick)}
            />
          );
        })}
      </section>

      {/* Projects (Auto-Unigit) Strip */}
      {props.proposal.projects.length > 0 ? (
        <Uno2Section
          label="Projects to sync"
          aside="Without .env files"
          testId="review-projects-section"
        >
          <div className="flex flex-col gap-2.5 px-4 py-3.5">
            <p className="text-xs text-muted-foreground">
              Checked projects sync automatically. <code>.env</code> files are not copied; keys from
              them go to your private Uno vault and your other computers. Bots on your cloud
              computer can use them without asking. Temporary computers don’t get them.
            </p>
            <div className="flex flex-col gap-2">
              {props.proposal.projects.map((project) => {
                const projectKey = onboardingProjectSelectionKey(project);
                const checked =
                  projectKey in props.selections.projectAutoUnigit
                    ? props.selections.projectAutoUnigit[projectKey] === true
                    : props.selections.projectAutoUnigit[project.slug] === true;
                const pathKey = (
                  normalizeOnboardingProjectPath(project.path) || project.path.trim()
                ).toLowerCase();
                const showComputer = (projectPathCounts.get(pathKey) ?? 0) > 1;
                const computerLabel =
                  computerLabelById.get(project.environment_id) ?? project.environment_id;
                return (
                  <label
                    key={projectKey}
                    className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-border/70 bg-background px-3 py-2"
                    data-testid={`review-project-${project.slug}`}
                    data-project-key={projectKey}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Checkbox
                        checked={checked}
                        onCheckedChange={(val) => props.onToggleProject(projectKey, Boolean(val))}
                      />
                      <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 truncate text-xs font-medium text-foreground">
                          <span className="truncate">{project.name}</span>
                          {showComputer ? (
                            <span
                              className="shrink-0 text-2xs font-normal text-muted-foreground"
                              data-testid={`review-project-computer-${project.environment_id}`}
                            >
                              · {computerLabel}
                            </span>
                          ) : null}
                        </div>
                        <div className="truncate text-2xs text-muted-foreground">
                          {project.path} · {project.reason}
                        </div>
                      </div>
                    </div>
                    <span className="shrink-0 text-2xs text-muted-foreground">
                      Secrets on request
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        </Uno2Section>
      ) : null}

      {/* Starter Workspace Preview (Pins + Starter Widgets) */}
      <Uno2Section label="Starter layout" testId="review-workspace-section">
        <div className="grid grid-cols-1 gap-4 px-4 py-3.5 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <PinIcon className="size-3.5 text-muted-foreground" />
              <span>Pinned</span>
            </div>
            {props.proposal.workspace_ui.pinned_items.map((pin, idx) => {
              const key = onboardingPinSelectionKey(pin, idx);
              const checked = props.selections.includedPins[key] !== false;
              const folderPathKey =
                pin.kind === "folder" && pin.path
                  ? (normalizeOnboardingProjectPath(pin.path) || pin.path.trim()).toLowerCase()
                  : null;
              const showPinComputer =
                folderPathKey !== null &&
                (pinnedFolderPathCounts.get(folderPathKey) ?? 0) > 1 &&
                Boolean(pin.env_id);
              const pinComputerLabel = pin.env_id
                ? (computerLabelById.get(pin.env_id) ?? pin.env_id)
                : null;
              return (
                <label
                  key={key}
                  data-pin-key={key}
                  className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/70 bg-background px-2.5 py-2 text-xs"
                >
                  <Checkbox
                    checked={checked}
                    onCheckedChange={(val) => props.onTogglePin(key, Boolean(val))}
                  />
                  <span className="truncate font-medium text-foreground">{pin.label}</span>
                  {showPinComputer && pinComputerLabel ? (
                    <span className="truncate text-2xs text-muted-foreground">
                      · {pinComputerLabel}
                    </span>
                  ) : null}
                  {pin.subtitle ? (
                    <span className="truncate text-2xs text-muted-foreground">
                      · {pin.subtitle}
                    </span>
                  ) : null}
                </label>
              );
            })}
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <LayoutGridIcon className="size-3.5 text-muted-foreground" />
              <span>Home widgets</span>
            </div>
            {props.proposal.workspace_ui.starter_widgets.map((widget, idx) => {
              const key = widget.html_doc?.key ?? `${widget.block_type}:${idx}`;
              const checked = props.selections.includedWidgets[key] !== false;
              const showingPreview = previewWidgetKey === key && Boolean(widget.html_doc);
              return (
                <div
                  key={key}
                  className="flex flex-col gap-2 rounded-lg border border-border/70 bg-background px-2.5 py-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex cursor-pointer items-center gap-2">
                      <Checkbox
                        checked={checked}
                        onCheckedChange={(val) => props.onToggleWidget(key, Boolean(val))}
                      />
                      <span className="font-medium text-foreground">{widget.label}</span>
                    </label>
                    {widget.html_doc ? (
                      <QuietButton
                        onClick={() => setPreviewWidgetKey(showingPreview ? null : key)}
                        className="h-6 px-2 text-2xs"
                      >
                        {showingPreview ? "Hide" : "Preview"}
                      </QuietButton>
                    ) : null}
                  </div>
                  {showingPreview && widget.html_doc ? (
                    <iframe
                      title={widget.html_doc.title}
                      sandbox=""
                      srcDoc={widget.html_doc.html}
                      className="h-24 w-full rounded-md border border-border bg-muted/20"
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </Uno2Section>

      <ScanAuditDialog open={auditOpen} onOpenChange={setAuditOpen} manifests={props.manifests} />
    </div>
  );
}
