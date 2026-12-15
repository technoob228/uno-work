/**
 * The choices of a bot's settings (Misha 15.12), each saved at once:
 *
 * - How it works — Talks to you / Does the work / Hard problems, every row
 *   changed by one click (the same rows as Settings → AI), "Same as account"
 *   beside them;
 * - Can use — the connectors (Gmail, Drive, Notion, GitHub) and the
 *   computers it may run things on (Uno cloud always);
 * - Projects — chips of the projects Uno knows, "All projects" by default.
 *
 * `ProjectChips` and `RoleChips` are shared with the New bot dialog (a role
 * there only fills the first instructions; the settings have no Role).
 *
 * @module components/uno2/BotSettingsChoices
 */
import { Link } from "@tanstack/react-router";
import { CheckIcon, RotateCcwIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { type AiRole, modelGroupsForRole } from "../../uno2/aiSetup.logic";
import { computerState } from "../../uno2/computerState.logic";
import type { BotProfile, UpdateBotInput } from "../../uno2/types";
import { useBotAiSetup } from "../../uno2/useAiSetup";
import { useVisibleComputers } from "../../uno2/baseHosts";
import {
  connectorName,
  handIdForComputer,
  KNOWN_CONNECTORS,
  useBotMutations,
  useKnowledgeProjects,
  useWorkConnectors,
} from "../../uno2/useUno2Data";
import { toastManager } from "../ui/toast";
import { AiSetupRows } from "./AiModelPicker";
import {
  BOT_ROLE_TEMPLATES,
  type BotRoleChoice,
  computerAllowed,
  toggleComputerAccess,
} from "./botProfile.logic";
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

// ── Role chips (the New bot dialog) ──────────────────────────────────────────

export function RoleChips(props: {
  readonly value: BotRoleChoice;
  readonly onPick: (id: BotRoleChoice) => void;
  /** Custom is offered only to a bot that has its own text. */
  readonly showCustom: boolean;
  readonly disabled?: boolean | undefined;
  readonly testIdPrefix: string;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {BOT_ROLE_TEMPLATES.map((template) => (
        <Chip
          key={template.id}
          on={props.value === template.id}
          disabled={props.disabled ?? false}
          onClick={() => props.onPick(template.id)}
          testId={`${props.testIdPrefix}-${template.id}`}
        >
          {template.label}
        </Chip>
      ))}
      {props.showCustom ? (
        <Chip
          on={props.value === "custom"}
          disabled={props.disabled ?? false}
          onClick={() => props.onPick("custom")}
          testId={`${props.testIdPrefix}-custom`}
        >
          Custom
        </Chip>
      ) : null}
    </div>
  );
}

// ── Projects ──────────────────────────────────────────────────────────────

/** "All projects" + the projects Uno knows (and any the bot already has). */
export function ProjectChips(props: {
  readonly selected: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
  readonly disabled?: boolean | undefined;
  readonly testIdPrefix: string;
}) {
  const knowledge = useKnowledgeProjects(true);
  const discovered = (knowledge.data?.projects ?? []).slice(0, 12);
  const slugs = [...new Set([...discovered.map((project) => project.slug), ...props.selected])];
  const toggle = (slug: string) =>
    props.onChange(
      props.selected.includes(slug)
        ? props.selected.filter((item) => item !== slug)
        : [...props.selected, slug],
    );
  return (
    <div className="flex flex-wrap gap-1.5" data-testid={`${props.testIdPrefix}-chips`}>
      <Chip
        on={props.selected.length === 0}
        disabled={props.disabled ?? false}
        onClick={() => props.onChange([])}
        testId={`${props.testIdPrefix}-all`}
      >
        All projects
      </Chip>
      {slugs.map((slug) => {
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
    </div>
  );
}

export function BotProjectsSection(props: { readonly bot: BotProfile }) {
  const { save, pending } = useSaveBot(props.bot.id);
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
    </Uno2Section>
  );
}

// ── How it works ─────────────────────────────────────────────────────────────

/**
 * The bot's three rows, each changed by one click — the same rows as
 * Settings → AI. A new bot follows the account ("Same as account", quiet
 * beside the title); a pick here — or under its message box — gives it its
 * own setup, saved at once. Opening this writes nothing: a bot whose rows
 * differ from the account's offers "Same as account" and waits for a click.
 */
export function BotModelsSection(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const ai = useBotAiSetup(bot);
  const groupsFor = (role: AiRole) => modelGroupsForRole(role, ai.account.plans);
  const run = (task: Promise<void>) =>
    void task.catch((error: unknown) =>
      toastManager.add({ type: "error", title: "Not saved", description: errorText(error) }),
    );

  return (
    <Uno2Section
      label="How it works"
      testId="bot-settings-routing"
      aside={
        ai.follows ? (
          <span data-testid="bot-routing-follows" title="The account's setup, from Settings → AI">
            <Link to="/settings/ai" className="transition-colors hover:text-foreground">
              Same as account
            </Link>
          </span>
        ) : (
          <TextAction
            disabled={ai.pending}
            onClick={() => run(ai.followAccount())}
            title={
              ai.state === "behind"
                ? "The account's setup changed since this bot took it"
                : "Use the account's setup again"
            }
            className="text-foreground"
            data-testid="bot-routing-same-as-account"
          >
            <RotateCcwIcon />
            Same as account
          </TextAction>
        )
      }
    >
      <AiSetupRows
        setup={ai.setup}
        groupsFor={groupsFor}
        onPick={(role, pick) => run(ai.pick(role, pick))}
        disabled={ai.pending}
        testIdPrefix="bot-routing"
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
  const providers = [...new Set([...KNOWN_CONNECTORS, ...connectors.map((item) => item.provider)])];
  // The machine that only keeps AI sign-ins is the account's base, not a choice.
  const computers = useVisibleComputers();
  const handIds = computers.map(handIdForComputer);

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
        className="flex flex-wrap items-center gap-1.5 border-t border-border/60 px-5 py-3.5"
        data-testid="bot-settings-run-on"
      >
        {/* Not a choice: a plain line, not a chip that looks switchable. */}
        <span
          className="me-1 inline-flex h-7 items-center text-xs text-muted-foreground"
          data-testid="bot-run-on-cloud"
        >
          Computers · Uno cloud always
        </span>
        {computers.map((computer) => {
          const handId = handIdForComputer(computer);
          const on = computerAllowed(bot.allowed_computers, handId);
          const state = computerState({ status: computer.status });
          return (
            <Chip
              key={computer.id}
              on={on}
              disabled={pending}
              title={state.word}
              onClick={() =>
                void save({
                  allowed_computers: toggleComputerAccess(
                    bot.allowed_computers,
                    handIds,
                    handId,
                    !on,
                  ),
                })
              }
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
    </Uno2Section>
  );
}
