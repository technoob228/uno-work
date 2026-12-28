/**
 * The permission & model choices of a bot's settings, each saved at once:
 *
 * - Models (`BotModelsSection`) — two-step Model + Reasoning rows with provider icons;
 * - Projects (`BotProjectsSection`) — All projects or specific projects + per-project keys;
 * - Connectors (`BotConnectorsSection`) — ALL account connectors (preserving multiple accounts
 *   of the same service, e.g. two Gmail accounts) AND custom MCP servers;
 * - Computers (`BotComputersSection`) — persistent computers the bot may work on, with a
 *   direct drill-in to each computer's detailed settings and a return link back here.
 *
 * @module components/uno2/BotSettingsChoices
 */
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowUpRightIcon, CheckIcon, KeyRoundIcon, ServerIcon, Settings2Icon } from "lucide-react";
import { isAssistantProjectId } from "@t3tools/contracts";
import { type ReactNode, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { HOME_FOLDER_TITLE } from "../../lib/homeFolder";
import { useSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { selectProjectsAcrossEnvironments, useStore } from "../../store";
import { type AiRole, modelGroupsForRole } from "../../uno2/aiSetup.logic";
import { botErrorText as errorText } from "../../uno2/botErrorText";
import { computerState } from "../../uno2/computerState.logic";
import {
  useBotSecrets,
  useBotSecretsMutations,
  useProjectSecretsAccess,
} from "../../uno2/humanTasksApi";
import type { BotProfile, UpdateBotInput } from "../../uno2/types";
import { useBotAiSetup } from "../../uno2/useAiSetup";
import { useVisibleComputers } from "../../uno2/baseHosts";
import { botHandIdForComputer, classifyComputerForBot } from "../../uno2/useUno2Computers";
import {
  connectorName,
  KNOWN_CONNECTORS,
  type WorkConnector,
  useBotMutations,
  useKnowledgeProjects,
  useWorkConnectors,
} from "../../uno2/useUno2Data";
import { Badge } from "../ui/badge";
import { Checkbox } from "../ui/checkbox";
import { toastManager } from "../ui/toast";
import { AiSetupRows, botDefaultPick, modelSaveErrorText } from "./AiModelPicker";
import { computerAllowed, toggleComputerAccess, togglePersonalMacAccess } from "./botProfile.logic";
import { TextAction, Uno2Section } from "./uno2Layout";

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

/** Explicit wildcard sent for "All projects" under the D1 fail-closed contract (`[]` = 0 projects). */
export const ALL_BOT_PROJECTS_WILDCARD = "*";

/** True when the bot has explicit `"*"` wildcard access to all projects. */
export function isAllBotProjectsSelected(projects: readonly string[]): boolean {
  return projects.includes(ALL_BOT_PROJECTS_WILDCARD);
}

/** Specific project slugs excluding the `"*"` wildcard. */
export function specificBotProjects(projects: readonly string[]): string[] {
  return projects.filter((slug) => slug !== ALL_BOT_PROJECTS_WILDCARD);
}

/** Next `projects` array when picking "All projects": always explicit `["*"]`, never `[]`. */
export function selectAllBotProjects(): readonly string[] {
  return [ALL_BOT_PROJECTS_WILDCARD];
}

/** Toggles a single specific project slug (dropping `"*"` when narrowing from All projects). */
export function toggleBotProject(
  selected: readonly string[],
  slug: string,
): readonly string[] {
  const specific = specificBotProjects(selected);
  return specific.includes(slug)
    ? specific.filter((item) => item !== slug)
    : [...specific, slug];
}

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
    if (!key || key === ALL_BOT_PROJECTS_WILDCARD || seen.has(key)) continue;
    seen.add(key);
    out.push(name.trim());
  }
  return out.slice(0, 30);
}

export function ProjectChips(props: {
  readonly selected: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
  readonly disabled?: boolean | undefined;
  readonly testIdPrefix: string;
  /** Only projects by name, out of these when the bot itself has no others. */
  readonly byNameFrom?: readonly string[] | undefined;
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
  const allSelected = isAllBotProjectsSelected(props.selected);
  const specificSelected = specificBotProjects(props.selected);
  const own = props.byNameFrom;
  const slugs = botProjectChoices({
    selected: specificSelected,
    workProjects: own && !isAllBotProjectsSelected(own) ? own : workNames,
    knowledge:
      own && !isAllBotProjectsSelected(own) ? [] : discovered.map((project) => project.slug),
  });
  const [pickerOpen, setPickerOpen] = useState(false);
  const toggle = (slug: string) => props.onChange(toggleBotProject(props.selected, slug));
  const collapseList = (allSelected || specificSelected.length === 0) && slugs.length > 6 && !pickerOpen;
  const visibleSlugs = collapseList
    ? []
    : pickerOpen || slugs.length <= 6
      ? slugs
      : slugs.filter((slug) => specificSelected.includes(slug));
  const hiddenCount = slugs.length - visibleSlugs.length;
  return (
    <div className="flex flex-wrap gap-1.5" data-testid={`${props.testIdPrefix}-chips`}>
      {own ? null : (
        <Chip
          on={allSelected}
          disabled={props.disabled ?? false}
          onClick={() => {
            props.onChange(selectAllBotProjects());
            setPickerOpen(false);
          }}
          testId={`${props.testIdPrefix}-all`}
        >
          All projects
        </Chip>
      )}
      {visibleSlugs.map((slug) => {
        const info = discovered.find((project) => project.slug === slug);
        return (
          <Chip
            key={slug}
            on={specificSelected.includes(slug)}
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
          {allSelected || specificSelected.length === 0
            ? `Pick specific (${slugs.length})…`
            : `+${hiddenCount} more`}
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
  const specificProjects = specificBotProjects(props.bot.projects);
  const secretsQuery = useBotSecrets(specificProjects.length > 0 ? props.bot.id : null);
  const allowedByProject = secretsQuery.data?.allowed_secrets ?? props.bot.allowed_secrets ?? {};
  return (
    <Uno2Section label="Projects" testId="bot-settings-projects">
      <div className="flex flex-col gap-2 px-5 py-3.5">
        <ProjectChips
          selected={props.bot.projects}
          onChange={(next) => void save({ projects: next })}
          disabled={pending}
          testIdPrefix="bot-project"
        />
        <p className="text-xs text-muted-foreground">
          Folders added as projects sync automatically through your Uno cloud.
        </p>
      </div>
      {specificProjects.map((project) => (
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

// ── Connectors (all account connectors + multi-account + custom MCP) ────────

const CONNECTOR_SHORT: Readonly<Record<string, string>> = {
  gmail: "Gmail",
  "google-drive": "Drive",
  notion: "Notion",
  github: "GitHub",
};

export interface BotConnectorChoice {
  /** Stored in `bot.connectors`: `provider`, `provider:account`, or `mcp:<name>`. */
  readonly key: string;
  readonly provider: string;
  readonly label: string;
  readonly account: string | null;
  readonly displayLabel?: string | null;
  readonly isDefault?: boolean;
  readonly multiAccount?: boolean;
  readonly connected: boolean;
  readonly custom?: boolean;
}

/**
 * Whether the bot can use this account, as its engine decides it
 * (`remoteConnectorMatchesGrant`): by its own key (`gmail:work@uno.place`), or
 * by the whole app (`gmail`), which opens every account of it, the ones added
 * later too. The tick shows what the bot can read now, it grants nothing.
 */
export function isBotConnectorChoiceEnabled(
  enabled: ReadonlySet<string>,
  choice: Pick<BotConnectorChoice, "key" | "provider">,
): boolean {
  return enabled.has(choice.key) || enabled.has(choice.provider);
}

/**
 * The bot's connectors after the person ticks or unticks one account. A bot
 * that has the whole app (`gmail`) keeps exactly the ticks that are left,
 * written out by address.
 */
export function toggleBotConnectorChoice(
  current: readonly string[],
  allChoices: readonly BotConnectorChoice[],
  choice: BotConnectorChoice,
  nextOn: boolean,
): string[] {
  const normalized = new Set(current.map((item) => item.trim().toLowerCase()).filter(Boolean));
  if (choice.multiAccount && normalized.has(choice.provider)) {
    normalized.delete(choice.provider);
    for (const peer of allChoices) {
      if (peer.connected && peer.provider === choice.provider) normalized.add(peer.key);
    }
  }
  if (nextOn) {
    normalized.add(choice.key);
  } else {
    normalized.delete(choice.key);
  }
  return [...normalized];
}

/** Apps with several accounts the bot has as a whole: it reads them all, and the next one too. */
export function wholeAppGrants(
  enabled: ReadonlySet<string>,
  choices: readonly BotConnectorChoice[],
): readonly string[] {
  return [
    ...new Set(
      choices
        .filter((choice) => choice.multiAccount && enabled.has(choice.provider))
        .map((choice) => choice.label),
    ),
  ];
}

/**
 * The apps setup gives a bot, with two accounts of one app written out by
 * address (`gmail:a@x`, `gmail:b@y`): what the person saw at setup and nothing
 * more. A bare `gmail` would open every account added later too.
 */
export function connectorGrantsByAccount(
  ids: readonly string[],
  choices: readonly BotConnectorChoice[],
): readonly string[] {
  return [
    ...new Set(
      ids.flatMap((id) => {
        const accounts = choices.filter(
          (choice) => choice.connected && choice.multiAccount && choice.provider === id,
        );
        return accounts.length > 0 ? accounts.map((choice) => choice.key) : [id];
      }),
    ),
  ];
}

/**
 * Builds the flat selectable list of every connector in the account:
 * - Preserves multiple accounts of the same provider (e.g. 2 Gmail accounts →
 *   each gets its own key `gmail:<account>` and email/label sub-label);
 * - Includes any custom MCP servers (`mcp:<name>`);
 * - Keeps unconnected built-ins cleanly at the end as one-click Connect links.
 */
export function buildBotConnectorChoices(
  connectors: readonly WorkConnector[],
  customServers: readonly { readonly name: string; readonly url?: string }[] = [],
  botEnabled: readonly string[] = [],
): readonly BotConnectorChoice[] {
  const out: BotConnectorChoice[] = [];
  const seenKeys = new Set<string>();

  const byProvider = new Map<string, WorkConnector[]>();
  for (const item of connectors) {
    if (item.available === false && !item.connected) continue;
    const list = byProvider.get(item.provider) ?? [];
    list.push(item);
    byProvider.set(item.provider, list);
  }

  const orderedProviders = [
    ...new Set([...connectors.map((c) => c.provider), ...KNOWN_CONNECTORS]),
  ];

  const unconnected: BotConnectorChoice[] = [];

  for (const provider of orderedProviders) {
    const entries = byProvider.get(provider);
    if (!entries || entries.length === 0) {
      // Built-in provider not returned yet or disconnected
      const known = connectors.find((c) => c.provider === provider);
      if (known && known.available === false && !known.connected) continue;
      unconnected.push({
        key: provider,
        provider,
        label: CONNECTOR_SHORT[provider] ?? connectorName(provider),
        account: null,
        connected: false,
      });
      continue;
    }

    const connectedEntries = entries.filter((entry) => entry.connected);
    if (connectedEntries.length === 0) {
      const first = entries[0]!;
      unconnected.push({
        key: provider,
        provider,
        label: CONNECTOR_SHORT[provider] ?? first.name ?? connectorName(provider),
        account: null,
        connected: false,
      });
      continue;
    }

    const multi = connectedEntries.length > 1;
    const saved = new Set(botEnabled.map((item) => item.trim().toLowerCase()));
    const hasExplicitDefault = connectedEntries.some((entry) => entry.isDefault === true);
    for (const [entryIdx, entry] of connectedEntries.entries()) {
      const account = entry.account?.trim() || null;
      const accountKey = account || entry.accountKey?.trim() || null;
      const key = multi
        ? accountKey
          ? `${provider}:${accountKey.toLowerCase()}`
          : entry.id != null
            ? `${provider}#${entry.id}`
            : `${provider}:${entryIdx + 1}`
        : // The one account left may be saved on the bot by its address.
          accountKey && saved.has(`${provider}:${accountKey.toLowerCase()}`)
          ? `${provider}:${accountKey.toLowerCase()}`
          : provider;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      out.push({
        key,
        provider,
        label: CONNECTOR_SHORT[provider] ?? entry.name ?? connectorName(provider),
        account,
        displayLabel: entry.label?.trim() || null,
        isDefault: entry.isDefault === true || (multi && !hasExplicitDefault && entryIdx === 0),
        multiAccount: multi,
        connected: true,
      });
    }
  }

  // Custom MCP servers configured on the account / computer.
  for (const server of customServers) {
    const name = server.name.trim();
    if (!name) continue;
    const key = `mcp:${name.toLowerCase()}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    out.push({
      key,
      provider: key,
      label: name,
      account: server.url ?? null,
      connected: true,
      custom: true,
    });
  }

  // Keep any extra saved connector keys on the bot visible so nothing disappears silently.
  const multiProviders = new Set(
    out.filter((item) => item.multiAccount).map((item) => item.provider),
  );
  for (const raw of botEnabled) {
    const key = raw.trim().toLowerCase();
    if (
      !key ||
      seenKeys.has(key) ||
      multiProviders.has(key) ||
      unconnected.some((u) => u.key === key)
    ) {
      continue;
    }
    seenKeys.add(key);
    const isMcp = key.startsWith("mcp:");
    const colon = key.indexOf(":");
    out.push({
      key,
      provider: isMcp ? key : colon > 0 ? key.slice(0, colon) : key,
      label: isMcp
        ? key.slice(4)
        : colon > 0
          ? (CONNECTOR_SHORT[key.slice(0, colon)] ?? connectorName(key.slice(0, colon)))
          : (CONNECTOR_SHORT[key] ?? connectorName(key)),
      account: !isMcp && colon > 0 ? key.slice(colon + 1) : null,
      connected: true,
      custom: isMcp,
    });
  }

  return [...out, ...unconnected];
}

export function BotConnectorsSection(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const { save, pending } = useSaveBot(bot.id);
  const { connectors, isLoading } = useWorkConnectors();
  const settings = useSettings();
  const enabled = new Set((bot.connectors ?? []).map((item) => item.toLowerCase()));
  const choices = useMemo(
    () => buildBotConnectorChoices(connectors, settings.mcpServers ?? [], bot.connectors ?? []),
    [connectors, settings.mcpServers, bot.connectors],
  );
  const connectedChoices = choices.filter((item) => item.connected);
  const unconnectedChoices = choices.filter((item) => !item.connected);
  const wholeApps = wholeAppGrants(enabled, choices);

  const handleToggle = (choice: BotConnectorChoice, nextOn: boolean) => {
    const next = toggleBotConnectorChoice(bot.connectors ?? [], choices, choice, nextOn);
    void save({ connectors: next });
  };

  return (
    <Uno2Section
      label="Connectors"
      testId="bot-settings-connectors"
      aside={
        <Link
          to="/settings/connectors"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground [&_svg]:size-3"
          data-testid="bot-manage-connectors"
        >
          Manage
          <ArrowUpRightIcon />
        </Link>
      }
    >
      <div className="flex flex-col gap-3 px-5 py-3.5" data-testid="bot-can-use-connectors">
        <p className="text-xs text-muted-foreground" data-testid="bot-connectors-read-draft-hint">
          Read and drafts by default — sending, overwriting, and deleting always ask for your
          confirmation.
        </p>

        {connectedChoices.length > 0 ? (
          <div className="flex flex-col divide-y divide-border/50 rounded-lg border border-border/70">
            {connectedChoices.map((choice) => {
              const on = isBotConnectorChoiceEnabled(enabled, choice);
              const subLabel =
                choice.displayLabel &&
                choice.account &&
                choice.displayLabel.toLowerCase() !== choice.account.toLowerCase()
                  ? `${choice.displayLabel} · ${choice.account}`
                  : choice.account || choice.displayLabel;
              return (
                <label
                  key={choice.key}
                  className={cn(
                    "flex cursor-pointer items-center justify-between gap-3 px-3 py-2 transition-colors hover:bg-muted/35",
                    (pending || isLoading) && "cursor-default opacity-65",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Checkbox
                      checked={on}
                      disabled={pending || isLoading}
                      onCheckedChange={(checked) => handleToggle(choice, checked === true)}
                      aria-label={subLabel ? `${choice.label} (${subLabel})` : choice.label}
                      data-testid={`bot-can-use-${choice.key}`}
                    />
                    {choice.custom ? (
                      <ServerIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    ) : null}
                    <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                      <span className="font-medium text-foreground">{choice.label}</span>
                      {subLabel ? (
                        <span className="max-w-52 truncate text-muted-foreground" title={subLabel}>
                          {subLabel}
                        </span>
                      ) : null}
                    </span>
                  </span>
                  {choice.multiAccount && choice.isDefault ? (
                    <Badge variant="secondary" size="sm" className="shrink-0">
                      Default
                    </Badge>
                  ) : null}
                </label>
              );
            })}
          </div>
        ) : !isLoading ? (
          <p className="text-xs text-muted-foreground">
            No connected apps or custom tools yet. Connect one in Settings → Connectors.
          </p>
        ) : null}

        {!isLoading && wholeApps.length > 0 ? (
          <p className="text-xs text-muted-foreground" data-testid="bot-connectors-whole-app">
            {bot.name} can use all your {wholeApps.join(" and ")} accounts, and any you add later.
            Untick one to choose accounts.
          </p>
        ) : null}

        {!isLoading && unconnectedChoices.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="me-1 text-2xs text-muted-foreground">Not connected:</span>
            {unconnectedChoices.map((choice) => (
              <Link
                key={choice.key}
                to="/settings/connectors"
                className={cn(CHIP_CLASS, CHIP_OFF_CLASS, "text-muted-foreground")}
                data-testid={`bot-can-use-${choice.key}`}
              >
                {choice.label}
                <span className="text-primary">Connect</span>
              </Link>
            ))}
          </div>
        ) : null}
      </div>
    </Uno2Section>
  );
}

// ── Computers (persistent computers + personal Mac opt-in) ──────────────────

export function BotComputersSection(props: {
  readonly bot: BotProfile;
  readonly onNavigateAway?: (() => void) | undefined;
}) {
  const { bot } = props;
  const navigate = useNavigate();
  const { save, pending } = useSaveBot(bot.id);
  const computers = useVisibleComputers();
  const cloudComputers = computers.filter((comp) => classifyComputerForBot(comp) === "cloud");
  const personalMacComputers = computers.filter(
    (comp) => classifyComputerForBot(comp) === "personal_mac",
  );
  const cloudHandIds = cloudComputers.flatMap((comp) => {
    const id = botHandIdForComputer(comp);
    return id ? [id] : [];
  });
  const personalMacHandIds = personalMacComputers.flatMap((comp) => {
    const id = botHandIdForComputer(comp);
    return id ? [id] : [];
  });
  const localOnlyBlockedIds = new Set(
    computers
      .filter((comp) => classifyComputerForBot(comp) === "local_only")
      .flatMap((comp) => [
        comp.id,
        `computer:${comp.id}`,
        ...(comp.environmentId ? [comp.environmentId, `computer:${comp.environmentId}`] : []),
      ]),
  );

  const isLocalUuid = (entry: string) =>
    /^(?:computer:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entry);

  const sanitizeAllowed = (entries: readonly string[]) =>
    entries.filter((entry) => !localOnlyBlockedIds.has(entry) && !isLocalUuid(entry));

  const openComputerSettings = (environmentId?: string) => {
    props.onNavigateAway?.();
    void navigate({
      to: "/settings/computers",
      search: environmentId
        ? { tab: "selected", machine: environmentId, fromBot: bot.id, fromBotName: bot.name }
        : { fromBot: bot.id, fromBotName: bot.name },
    });
  };

  return (
    <Uno2Section
      label="Computers"
      testId="bot-settings-run-on"
      aside={
        <TextAction
          onClick={() => openComputerSettings()}
          data-testid="bot-manage-computers"
          className="text-xs text-muted-foreground hover:text-foreground"
        >
          All computers
          <ArrowUpRightIcon />
        </TextAction>
      }
    >
      <div className="flex flex-col gap-2.5 px-5 py-3.5">
        <p className="text-xs text-muted-foreground" data-testid="bot-run-on-cloud">
          Routine tasks always run in Uno cloud; your Mac is only used for macOS-specific tasks or
          when you ask directly.
        </p>

        <div className="flex flex-col divide-y divide-border/50 rounded-lg border border-border/70">
          {cloudComputers.map((computer) => {
            const handId = botHandIdForComputer(computer)!;
            const on = computerAllowed(bot.allowed_computers, handId);
            const state = computerState({ status: computer.status });
            return (
              <div
                key={computer.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Chip
                    on={on}
                    disabled={pending}
                    title={state.word}
                    onClick={() => {
                      const sanitized = sanitizeAllowed(bot.allowed_computers);
                      const next = toggleComputerAccess(
                        sanitized,
                        cloudHandIds,
                        handId,
                        !on,
                        personalMacHandIds,
                      );
                      void save({
                        allowed_computers: next,
                        ...(personalMacHandIds.length > 0
                          ? { personal_mac_ids: personalMacHandIds }
                          : {}),
                      });
                    }}
                    testId={`bot-run-on-${computer.id}`}
                  >
                    <span
                      aria-hidden
                      className={cn("inline-block size-1.5 shrink-0 rounded-full", state.dot)}
                    />
                    {computer.name}
                  </Chip>
                  <span className="text-2xs text-muted-foreground">{state.word}</span>
                </div>
                {computer.environmentId ? (
                  <TextAction
                    onClick={() => openComputerSettings(computer.environmentId ?? undefined)}
                    data-testid={`bot-computer-settings-${computer.id}`}
                    className="gap-1 text-2xs text-muted-foreground hover:text-foreground"
                  >
                    <Settings2Icon className="size-3" />
                    Settings
                  </TextAction>
                ) : null}
              </div>
            );
          })}

          {personalMacComputers.map((computer) => {
            const handId = botHandIdForComputer(computer);
            const on = handId
              ? computerAllowed(bot.allowed_computers, handId, { personalMac: true })
              : false;
            const state = computerState({ status: computer.status });
            return (
              <div
                key={computer.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                data-testid="bot-run-on-personal-mac"
              >
                <label
                  className={cn(
                    "flex min-w-0 cursor-pointer items-center gap-2.5",
                    (pending || !handId) && "cursor-default opacity-65",
                  )}
                >
                  <Checkbox
                    checked={on}
                    disabled={pending || !handId}
                    onCheckedChange={(checked) => {
                      if (!handId) return;
                      const sanitized = sanitizeAllowed(bot.allowed_computers);
                      const next = togglePersonalMacAccess(sanitized, handId, checked === true);
                      void save({
                        allowed_computers: next,
                        personal_mac_ids: personalMacHandIds,
                      });
                    }}
                    aria-label={`Allow ${bot.name} on ${computer.name}`}
                    data-testid={`bot-run-on-${computer.id}`}
                  />
                  <span
                    aria-hidden
                    className={cn("inline-block size-1.5 shrink-0 rounded-full", state.dot)}
                  />
                  <span className="truncate text-xs font-medium text-foreground">
                    {computer.name}
                  </span>
                  <span className="text-2xs text-muted-foreground">{state.word}</span>
                </label>
                {computer.environmentId ? (
                  <TextAction
                    onClick={() => openComputerSettings(computer.environmentId ?? undefined)}
                    data-testid={`bot-computer-settings-${computer.id}`}
                    className="gap-1 text-2xs text-muted-foreground hover:text-foreground"
                  >
                    <Settings2Icon className="size-3" />
                    Settings
                  </TextAction>
                ) : null}
              </div>
            );
          })}

          {cloudComputers.length === 0 && personalMacComputers.length === 0 ? (
            <p className="px-3 py-2.5 text-xs text-muted-foreground">
              No persistent computers connected yet.
            </p>
          ) : null}
        </div>
      </div>
    </Uno2Section>
  );
}

/** Combined Access block (kept exported for legacy callers/tests). */
export function BotCanUseSection(props: {
  readonly bot: BotProfile;
  readonly onNavigateAway?: (() => void) | undefined;
}) {
  return (
    <div className="flex flex-col gap-6" data-testid="bot-settings-can-use">
      <BotConnectorsSection bot={props.bot} />
      <BotComputersSection bot={props.bot} onNavigateAway={props.onNavigateAway} />
    </div>
  );
}
