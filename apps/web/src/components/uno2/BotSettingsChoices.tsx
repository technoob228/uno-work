/**
 * The choices of a bot's settings (Misha 15.12), each saved at once:
 *
 * - Models — Talks to you / Does the work / Hard problems, every row
 *   changed by one click (the same rows as Settings → AI), "Default" first
 *   in each row's menu;
 * - Can use — the connectors (Gmail, Drive, Notion, GitHub) and the
 *   computers it may run things on (Uno cloud always);
 * - Projects — chips of the projects Uno knows, "All projects" by default.
 *
 * New bot asks only for a name (Misha 15.12 on roles: "зачем"); its projects
 * and everything else are changed here.
 *
 * @module components/uno2/BotSettingsChoices
 */
import { Link } from "@tanstack/react-router";
import { CheckIcon, KeyRoundIcon } from "lucide-react";
import { isAssistantProjectId } from "@t3tools/contracts";
import { type ReactNode, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { HOME_FOLDER_TITLE } from "../../lib/homeFolder";
import { cn } from "../../lib/utils";
import { selectProjectsAcrossEnvironments, useStore } from "../../store";
import { type AiRole, modelGroupsForRole } from "../../uno2/aiSetup.logic";
import { computerState } from "../../uno2/computerState.logic";
import {
  useBotSecrets,
  useBotSecretsMutations,
  useProjectSecretsAccess,
} from "../../uno2/humanTasksApi";
import type { BotProfile, UpdateBotInput } from "../../uno2/types";
import { useBotAiSetup } from "../../uno2/useAiSetup";
import { useVisibleComputers } from "../../uno2/baseHosts";
import {
  botHandIdForComputer,
  classifyComputerForBot,
} from "../../uno2/useUno2Computers";
import {
  connectorName,
  KNOWN_CONNECTORS,
  useBotMutations,
  useKnowledgeProjects,
  useWorkConnectors,
} from "../../uno2/useUno2Data";
import { toastManager } from "../ui/toast";
import { AiSetupRows, botDefaultPick, modelSaveErrorText } from "./AiModelPicker";
import { computerAllowed, toggleComputerAccess } from "./botProfile.logic";
import { TextAction, Uno2Section } from "./uno2Layout";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const CHIP_CLASS =
  "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors disabled:cursor-default disabled:opacity-60";
export const CHIP_ON_CLASS = "border-primary bg-primary/12 text-primary";
export const CHIP_OFF_CLASS =
  "border-border bg-background text-foreground/85 hover:bg-muted/60 hover:text-foreground";

export function Chip(props: {
  readonly on: boolean;
  readonly onClick?: (() => void) | undefined;
  readonly disabled?: boolean | undefined;
  readonly title?: string | undefined;
  readonly testId?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={props.on}
      disabled={props.disabled}
      onClick={props.onClick}
      title={props.title}
      data-testid={props.testId}
      className={cn(CHIP_CLASS, props.on ? CHIP_ON_CLASS : CHIP_OFF_CLASS)}
    >
      {props.on ? <CheckIcon className="size-3" /> : null}
      {props.children}
    </button>
  );
}

/** The bot's own setting saved at once; a toast only when it didn't save. */
export function useSaveBot(botId: string) {
  const { updateBot } = useBotMutations();
  const save = async (patch: UpdateBotInput) => {
    try {
      await updateBot.mutateAsync({ botId, patch });
      return true;
    } catch (error) {
      toastManager.add({ type: "error", title: "Not saved", description: errorText(error) });
      return false;
    }
  };
  return { save, pending: updateBot.isPending };
}

// ── Projects ──────────────────────────────────────────────────────────────

/**
 * The projects a bot can be given, each once (case aside): the bot's own,
 * the person's projects in Work, the ones the bot service has notes on.
 */
export function botProjectChoices(input: {
  readonly selected: readonly string[];
  readonly workProjects: readonly string[];
  readonly knowledge: readonly string[];
}): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const name of [...input.selected, ...input.workProjects, ...input.knowledge]) {
    const key = name.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(name.trim());
  }
  return out.slice(0, 30);
}

/**
 * "All projects" + the projects to pick from (Misha 15.12: "All projects
 * нельзя выбрать" — the bot service knew none, so nothing else was there):
 * the person's Work projects too. Picking one gives the bot only those.
 */
export function ProjectChips(props: {
  readonly selected: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
  readonly disabled?: boolean | undefined;
  readonly testIdPrefix: string;
}) {
  const knowledge = useKnowledgeProjects(true);
  const discovered = knowledge.data?.projects ?? [];
  const projects = useStore(useShallow(selectProjectsAcrossEnvironments));
  const workNames = useMemo(
    () =>
      projects
        .filter(
          (project) => !isAssistantProjectId(project.id) && project.name !== HOME_FOLDER_TITLE,
        )
        .map((project) => project.name)
        .toSorted((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })),
    [projects],
  );
  const slugs = botProjectChoices({
    selected: props.selected,
    workProjects: workNames,
    knowledge: discovered.map((project) => project.slug),
  });
  const [pickerOpen, setPickerOpen] = useState(false);
  const toggle = (slug: string) =>
    props.onChange(
      props.selected.includes(slug)
        ? props.selected.filter((item) => item !== slug)
        : [...props.selected, slug],
    );
  const collapseList = props.selected.length === 0 && slugs.length > 6 && !pickerOpen;
  const visibleSlugs = collapseList
    ? []
    : pickerOpen || slugs.length <= 6
      ? slugs
      : slugs.filter((slug) => props.selected.includes(slug));
  const hiddenCount = slugs.length - visibleSlugs.length;
  return (
    <div className="flex flex-wrap gap-1.5" data-testid={`${props.testIdPrefix}-chips`}>
      <Chip
        on={props.selected.length === 0}
        disabled={props.disabled ?? false}
        onClick={() => {
          props.onChange([]);
          setPickerOpen(false);
        }}
        testId={`${props.testIdPrefix}-all`}
      >
        All projects
      </Chip>
      {visibleSlugs.map((slug) => {
        const info = discovered.find((project) => project.slug === slug);
        return (
          <Chip
            key={slug}
            on={props.selected.includes(slug)}
            disabled={props.disabled ?? false}
            onClick={() => toggle(slug)}
            title={info?.summary || info?.label || slug}
            testId={`${props.testIdPrefix}-${slug}`}
          >
            {slug}
          </Chip>
        );
      })}
      {hiddenCount > 0 ? (
        <TextAction
          disabled={props.disabled ?? false}
          onClick={() => setPickerOpen(true)}
          data-testid={`${props.testIdPrefix}-expand`}
          className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
        >
          {props.selected.length === 0 ? `Pick specific (${slugs.length})…` : `+${hiddenCount} more`}
        </TextAction>
      ) : pickerOpen && slugs.length > 6 ? (
        <TextAction
          onClick={() => setPickerOpen(false)}
          className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
        >
          Show less
        </TextAction>
      ) : null}
      {slugs.length === 0 ? (
        <span className="inline-flex h-7 items-center text-xs text-muted-foreground">
          Your projects show here once you have one
        </span>
      ) : null}
    </div>
  );
}

function BotProjectSecretsRow(props: {
  readonly botId: string;
  readonly project: string;
  readonly allowedKeys: readonly string[];
}) {
  const access = useProjectSecretsAccess(props.project);
  const { grant, revoke } = useBotSecretsMutations(props.botId);
  const keys = access.data?.project_keys ?? [];
  if (keys.length === 0) return null;

  const allowedSet = new Set(props.allowedKeys.map((item) => item.toUpperCase()));
  const busy = grant.isPending || revoke.isPending;

  const toggleKey = async (keyName: string, currentlyOn: boolean) => {
    try {
      if (currentlyOn) {
        await revoke.mutateAsync({ project: props.project, names: [keyName] });
      } else {
        await grant.mutateAsync({ project: props.project, names: [keyName] });
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't update key access",
        description: errorText(error),
      });
    }
  };

  return (
    <div
      className="flex flex-col gap-2 border-t border-border/60 px-5 py-3"
      data-testid={`bot-project-secrets-${props.project}`}
    >
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <KeyRoundIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="font-medium text-foreground">{props.project}</span>
        <span>· keys this bot can see</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {keys.map((keyName) => {
          const on = allowedSet.has(keyName.toUpperCase());
          return (
            <Chip
              key={keyName}
              on={on}
              disabled={busy}
              onClick={() => void toggleKey(keyName, on)}
              testId={`bot-secret-key-${props.project}-${keyName}`}
            >
              <span className="font-mono text-2xs">{keyName}</span>
            </Chip>
          );
        })}
      </div>
    </div>
  );
}

export function BotProjectsSection(props: { readonly bot: BotProfile }) {
  const { save, pending } = useSaveBot(props.bot.id);
  const secretsQuery = useBotSecrets(props.bot.projects.length > 0 ? props.bot.id : null);
  const allowedByProject = secretsQuery.data?.allowed_secrets ?? props.bot.allowed_secrets ?? {};
  return (
    <Uno2Section label="Projects" testId="bot-settings-projects">
      <div className="px-5 py-3.5">
        <ProjectChips
          selected={props.bot.projects}
          onChange={(next) => void save({ projects: next })}
          disabled={pending}
          testIdPrefix="bot-project"
        />
      </div>
      {props.bot.projects.map((project) => (
        <BotProjectSecretsRow
          key={project}
          botId={props.bot.id}
          project={project}
          allowedKeys={allowedByProject[project] ?? []}
        />
      ))}
    </Uno2Section>
  );
}

// ── Models ──────────────────────────────────────────────────────────────────

/**
 * The bot's three rows, each changed by one click — the same rows as
 * Settings → AI. Each row's menu starts with "Default · <the account's
 * model>" (Misha 15.12: a separate "Same as account" was a riddle); a pick
 * below gives the row the bot's own, saved at once. Opening this writes
 * nothing.
 */
export function BotModelsSection(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const ai = useBotAiSetup(bot);
  const groupsFor = (role: AiRole) => modelGroupsForRole(role, ai.account.plans);
  const run = (task: Promise<void>) =>
    void task.catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: "Not saved",
        description: modelSaveErrorText(error),
      }),
    );

  return (
    <Uno2Section label="Models" testId="bot-settings-routing">
      <AiSetupRows
        setup={ai.setup}
        groupsFor={groupsFor}
        onPick={(role, pick) => run(ai.pick(role, pick))}
        defaultFor={(role) => botDefaultPick(ai, role, run)}
        disabled={ai.pending}
        testIdPrefix="bot-routing"
        caption={() => null}
      />
    </Uno2Section>
  );
}

// ── Can use ───────────────────────────────────────────────────────────────

const CONNECTOR_SHORT: Readonly<Record<string, string>> = {
  gmail: "Gmail",
  "google-drive": "Drive",
  notion: "Notion",
  github: "GitHub",
};

export function BotCanUseSection(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const { save, pending } = useSaveBot(bot.id);
  const { connectors, isLoading } = useWorkConnectors();
  const enabled = new Set(bot.connectors ?? []);
  const providers = [...new Set([...KNOWN_CONNECTORS, ...connectors.map((item) => item.provider)])]
    .filter((provider) => {
      const account = connectors.find((item) => item.provider === provider);
      return !(account && account.available === false && !account.connected);
    });
  // The machine that only keeps AI sign-ins is the account's base, not a choice.
  const computers = useVisibleComputers();
  const cloudComputers = computers.filter((comp) => classifyComputerForBot(comp) === "cloud");
  const personalSoonComputers = computers.filter(
    (comp) => classifyComputerForBot(comp) === "personal_soon",
  );
  const cloudHandIds = cloudComputers.flatMap((comp) => {
    const id = botHandIdForComputer(comp);
    return id ? [id] : [];
  });
  // Strip any stale local-UUID or personal-helper IDs from allowed_computers on write
  // so cloud bots never try to reach an unconfigured `computer:<helperId|uuid>`.
  const nonCloudBlockedIds = new Set(
    computers
      .filter((comp) => classifyComputerForBot(comp) !== "cloud")
      .flatMap((comp) => [
        comp.id,
        `computer:${comp.id}`,
        ...(comp.environmentId ? [comp.environmentId, `computer:${comp.environmentId}`] : []),
        ...(comp.aliasIds ?? []).flatMap((alias) => [alias, `computer:${alias}`]),
      ]),
  );

  return (
    <Uno2Section label="Can use" testId="bot-settings-can-use">
      <div className="flex flex-wrap gap-1.5 px-5 py-3.5" data-testid="bot-can-use-connectors">
        {providers.map((provider) => {
          const account = connectors.find((item) => item.provider === provider);
          const name = CONNECTOR_SHORT[provider] ?? account?.name ?? connectorName(provider);
          // Until the account's connectors load, a switch can't be told from "Connect".
          if (!isLoading && !account?.connected) {
            return (
              <Link
                key={provider}
                to="/settings/connectors"
                className={cn(CHIP_CLASS, CHIP_OFF_CLASS, "text-muted-foreground")}
                data-testid={`bot-can-use-${provider}`}
              >
                {name}
                <span className="text-primary">Connect</span>
              </Link>
            );
          }
          const on = enabled.has(provider);
          return (
            <Chip
              key={provider}
              on={on}
              disabled={pending || isLoading}
              onClick={() =>
                void save({
                  connectors: on
                    ? [...enabled].filter((item) => item !== provider)
                    : [...enabled, provider],
                })
              }
              title={account?.account ?? undefined}
              testId={`bot-can-use-${provider}`}
            >
              {name}
            </Chip>
          );
        })}
      </div>
      <div
        className="flex flex-col gap-2 border-t border-border/60 px-5 py-3.5"
        data-testid="bot-settings-run-on"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Not a choice: a plain line, not a chip that looks switchable. */}
          <span
            className="me-1 inline-flex h-7 items-center text-xs text-muted-foreground"
            data-testid="bot-run-on-cloud"
          >
            Computers · Uno cloud always
          </span>
          {cloudComputers.map((computer) => {
            const handId = botHandIdForComputer(computer)!;
            const on = computerAllowed(bot.allowed_computers, handId);
            const state = computerState({ status: computer.status });
            return (
              <Chip
                key={computer.id}
                on={on}
                disabled={pending}
                title={state.word}
                onClick={() => {
                  const isLocalUuid = (entry: string) =>
                    /^(?:computer:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
                      entry,
                    );
                  const sanitized = bot.allowed_computers.filter(
                    (entry) => !nonCloudBlockedIds.has(entry) && !isLocalUuid(entry),
                  );
                  const next = toggleComputerAccess(sanitized, cloudHandIds, handId, !on);
                  void save({ allowed_computers: next });
                }}
                testId={`bot-run-on-${computer.id}`}
              >
                <span
                  aria-hidden
                  className={cn("inline-block size-1.5 shrink-0 rounded-full", state.dot)}
                />
                {computer.name}
              </Chip>
            );
          })}
        </div>
        {personalSoonComputers.length > 0 ? (
          <div
            className="flex flex-wrap items-center gap-1.5"
            data-testid="bot-run-on-personal-soon"
          >
            {personalSoonComputers.map((computer) => {
              const state = computerState({ status: computer.status });
              return (
                <span
                  key={computer.id}
                  aria-disabled="true"
                  title="Coming soon for bots"
                  data-testid={`bot-run-on-soon-${computer.id}`}
                  className={cn(
                    CHIP_CLASS,
                    "cursor-default border-border/70 bg-muted/40 text-muted-foreground opacity-75",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn("inline-block size-1.5 shrink-0 rounded-full", state.dot)}
                  />
                  {computer.name}
                </span>
              );
            })}
            <span className="text-2xs text-muted-foreground">Coming soon for bots</span>
          </div>
        ) : null}
      </div>
    </Uno2Section>
  );
}
