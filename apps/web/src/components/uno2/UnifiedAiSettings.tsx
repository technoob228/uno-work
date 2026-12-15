/**
 * Work 2.0 Settings → AI, redone from scratch (Misha 14.12: "Половину из
 * этого нахер… роутинг — настройка, которую человек, если не хочет, не
 * должен настраивать"). One screen, three parts, nothing else:
 *
 * A. **Your AI** — Uno AI and every plan the person has, with its account,
 *    limits and state; one "Add AI plan" (`AISourcesView`).
 * B. **How Uno uses them** — who talks to you and who does the work, picked
 *    by Uno from those plans, in two lines. With two plans or more, one
 *    question: how to juggle them. "Change" opens the three rows — the only
 *    routing editor in the product (a bot's settings use the same one).
 * C. **Usage**, folded — threads and bot tasks by model, plan, bot and
 *    project, from what is really stored.
 *
 * What used to sit here moved or went away: sign-ins per computer (one way
 * in now — "Add AI plan", in the personal cloud session), default routing
 * and the default model rows (B), plan limits and switching (A and B), keys
 * (a quiet link inside "Add AI plan"), skills and other agents (their own
 * pages). The account's juggle choice is kept in this browser
 * (`uno2/useAiSetup.ts`); bots carry what they run on themselves.
 *
 * @module components/uno2/UnifiedAiSettings
 */
import { PlusIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import {
  AI_ROLE_LABEL,
  type AiRole,
  JUGGLE_LABEL,
  type JuggleMode,
  modelGroupsForRole,
  plansInOrder,
  planSourceLabel,
  slotLine,
  summarizeUsage,
  type UsageCount,
} from "../../uno2/aiSetup.logic";
import {
  useAccountAiSetup,
  useComputerSignIns,
  useFollowingBotsWriter,
  useYourAi,
} from "../../uno2/useAiSetup";
import { useAllBotTasksMap, useFluidBots } from "../../uno2/useUno2Data";
import {
  selectProjectsAcrossEnvironments,
  selectThreadShellsAcrossEnvironments,
  useStore,
} from "../../store";
import { SettingsPageContainer, SettingsSection } from "../settings/settingsLayout";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { AiSetupRows } from "./AiModelPicker";
import { useAddAiPlanDialog, YourAISection } from "./AISourcesView";
import { SettingsFold } from "./UnifiedAppSettings";
import { QuietButton, TextAction, Uno2Row } from "./uno2Layout";
import { SegmentedTabs, UnifiedSettingsHeader } from "./unifiedSettingsLayout";

export function UnifiedAiSettings(props: { readonly initialUsageOpen?: boolean } = {}) {
  const add = useAddAiPlanDialog();
  return (
    <SettingsPageContainer>
      <UnifiedSettingsHeader
        testId="settings-ai"
        title="AI"
        description="Your AI plans and how Uno uses them."
        actions={
          <QuietButton onClick={() => add.open()} data-testid="add-ai-plan-btn">
            <PlusIcon />
            Add AI plan
          </QuietButton>
        }
      />
      <YourAISection onAdd={add.open} />
      <HowUnoUsesThem />
      <SettingsFold
        title="Usage"
        testId="settings-ai-usage"
        defaultOpen={props.initialUsageOpen === true}
      >
        <UsageSection />
      </SettingsFold>
      {add.dialog}
    </SettingsPageContainer>
  );
}

// ── B. How Uno uses them ─────────────────────────────────────────────────────

const JUGGLE_HINT: Readonly<Record<JuggleMode, string>> = {
  best: "The strongest plan does each job. When its limit runs out, the next one steps in.",
  spread: "The plan with the most room left goes first, so no limit runs out early.",
  prefer: "One plan goes first. The others step in only when it runs out.",
};

/** Two lines, a juggle question with two plans or more, and "Change". */
export function HowUnoUsesThem() {
  // Bots put on the account's setup take a change the person makes here —
  // only then: opening this screen writes nothing.
  const { bots } = useFluidBots();
  const writeFollowingBots = useFollowingBotsWriter(bots);
  const account = useAccountAiSetup({ onChange: writeFollowingBots });
  const [editing, setEditing] = useState(false);
  const usable = plansInOrder(account.plans, { mode: "best", prefer: null });
  const handSet = Object.keys(account.prefs.overrides).length > 0;
  const groupsFor = (role: AiRole) => modelGroupsForRole(role, account.plans);

  return (
    <div data-testid="ai-how-uno-uses">
      <SettingsSection
        title="How Uno uses them"
        headerAction={
          <TextAction
            onClick={() => setEditing((open) => !open)}
            aria-expanded={editing}
            data-testid="ai-setup-change"
          >
            {editing ? "Done" : "Change"}
          </TextAction>
        }
      >
        <div className="divide-y divide-border/60">
          {editing ? (
            <AiSetupRows
              setup={account.setup}
              groupsFor={groupsFor}
              onPick={account.pick}
              testIdPrefix="ai-setup"
            />
          ) : (
            <div className="flex flex-col gap-1 px-5 py-3.5" data-testid="ai-setup-summary">
              {(["chat", "work"] as const).map((role) => (
                <p
                  key={role}
                  className="text-sm text-foreground"
                  data-testid={`ai-setup-line-${role}`}
                >
                  <span className="text-muted-foreground">{AI_ROLE_LABEL[role]}: </span>
                  {slotLine(account.setup[role])}
                </p>
              ))}
            </div>
          )}
          {usable.length >= 2 ? (
            <Uno2Row
              testId="ai-juggle"
              variant="setting"
              title="With more than one plan"
              description={JUGGLE_HINT[account.prefs.mode]}
              trailing={
                <div className="flex flex-wrap items-center gap-2">
                  <SegmentedTabs
                    label="With more than one plan"
                    testId="ai-juggle-mode"
                    tabs={(["best", "spread", "prefer"] as const).map((mode) => ({
                      id: mode,
                      label: JUGGLE_LABEL[mode],
                    }))}
                    value={account.prefs.mode}
                    onChange={(mode) =>
                      account.setMode(mode, account.prefs.prefer ?? usable[0]?.key ?? null)
                    }
                  />
                  {account.prefs.mode === "prefer" ? (
                    <Select
                      value={account.prefs.prefer ?? usable[0]?.key ?? ""}
                      onValueChange={(value) => {
                        if (typeof value === "string") account.setMode("prefer", value);
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label="Plan to use first"
                        data-testid="ai-juggle-prefer"
                      >
                        <SelectValue>
                          {(value: string) =>
                            planSourceLabel(
                              usable.find((plan) => plan.key === value) ??
                                usable[0] ?? { title: "", account: null },
                            )
                          }
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="end" alignItemWithTrigger={false}>
                        {usable.map((plan) => (
                          <SelectItem key={plan.key} value={plan.key}>
                            {planSourceLabel(plan)}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  ) : null}
                </div>
              }
            />
          ) : null}
          {editing && handSet ? (
            <Uno2Row
              title="Set by you"
              description="Uno picks again for a row whose plan is out."
              trailing={
                <TextAction onClick={account.resetPicks} data-testid="ai-setup-reset">
                  Let Uno pick
                </TextAction>
              }
            />
          ) : null}
        </div>
      </SettingsSection>
    </div>
  );
}

// ── C. Usage ─────────────────────────────────────────────────────────────────

type UsagePeriod = "7" | "30";

const DAY_MS = 24 * 60 * 60 * 1000;

function CountRows(props: { readonly title: string; readonly rows: readonly UsageCount[] }) {
  if (props.rows.length === 0) return null;
  return (
    <Uno2Row
      title={props.title}
      description={
        <span className="flex flex-col gap-0.5">
          {props.rows.slice(0, 6).map((row) => (
            <span key={row.label} className="flex justify-between gap-4 tabular-nums">
              <span className="truncate">{row.label}</span>
              <span>{row.count}</span>
            </span>
          ))}
        </span>
      }
    />
  );
}

/** Threads and bot tasks by model, plan, bot and project — only stored facts. */
export function UsageSection() {
  const [period, setPeriod] = useState<UsagePeriod>("7");
  const signIns = useComputerSignIns();
  const plans = useYourAi().plans;
  const threads = useStore(useShallow(selectThreadShellsAcrossEnvironments));
  const projects = useStore(useShallow(selectProjectsAcrossEnvironments));
  const { bots } = useFluidBots();
  const tasksByBot = useAllBotTasksMap(bots).data;
  const [nowMs] = useState(() => Date.now());

  const summary = useMemo(() => {
    const projectName = new Map(projects.map((project) => [String(project.id), project.name]));
    return summarizeUsage({
      sinceMs: nowMs - Number(period) * DAY_MS,
      signIns,
      plans,
      threads: threads.map((thread) => ({
        createdAt: thread.createdAt,
        environmentId: String(thread.environmentId),
        instanceId: String(thread.modelSelection.instanceId),
        model: thread.modelSelection.model,
        project: projectName.get(String(thread.projectId)) ?? null,
      })),
      tasks: bots.flatMap((bot) =>
        (tasksByBot?.[bot.id] ?? []).map((task) => ({
          createdAt: task.created_at,
          bot: bot.name,
          project: task.project ?? null,
        })),
      ),
    });
  }, [bots, nowMs, period, plans, projects, signIns, tasksByBot, threads]);

  return (
    <div className="flex flex-col gap-3" data-testid="ai-usage">
      <SegmentedTabs
        label="Period"
        testId="ai-usage-period"
        tabs={[
          { id: "7", label: "7 days" },
          { id: "30", label: "30 days" },
        ]}
        value={period}
        onChange={setPeriod}
      />
      <SettingsSection title={`${summary.threads} threads · ${summary.tasks} bot tasks`}>
        <div className="divide-y divide-border/60">
          <CountRows title="Threads by model and plan" rows={summary.threadsByModel} />
          <CountRows title="Threads by project" rows={summary.threadsByProject} />
          <CountRows title="Bot tasks by bot" rows={summary.tasksByBot} />
          <CountRows title="Bot tasks by project" rows={summary.tasksByProject} />
          {summary.threads + summary.tasks === 0 ? (
            <Uno2Row title="Nothing in this period yet." />
          ) : null}
        </div>
      </SettingsSection>
    </div>
  );
}
