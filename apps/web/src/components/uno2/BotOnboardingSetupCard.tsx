/**
 * Interactive setup card shown right inside a new bot's chat during onboarding:
 * instead of plain Q&A only, the person can click through the bot's real
 * settings (model & reasoning, projects, connectors, computers) directly in
 * chat, saved immediately to the bot profile and editable later in Settings.
 *
 * @module components/uno2/BotOnboardingSetupCard
 */
import { SlidersHorizontalIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { useSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { modelGroupsForRole } from "../../uno2/aiSetup.logic";
import { useVisibleComputers } from "../../uno2/baseHosts";
import { computerState } from "../../uno2/computerState.logic";
import type { BotProfile } from "../../uno2/types";
import { useBotAiSetup } from "../../uno2/useAiSetup";
import { botHandIdForComputer, classifyComputerForBot } from "../../uno2/useUno2Computers";
import { useBotStream, useWorkConnectors } from "../../uno2/useUno2Data";
import { toastManager } from "../ui/toast";
import { AiRolePicker, botDefaultPick, modelSaveErrorText } from "./AiModelPicker";
import { computerAllowed, toggleComputerAccess } from "./botProfile.logic";
import { buildBotConnectorChoices, Chip, ProjectChips, useSaveBot } from "./BotSettingsChoices";
import { TextAction } from "./uno2Layout";

export function BotOnboardingSetupCard(props: {
  readonly bot: BotProfile;
  readonly skipping?: boolean | undefined;
  readonly onSkip: () => void;
  readonly onOpenSettings: () => void;
}) {
  const { bot } = props;
  const { save, pending } = useSaveBot(bot.id);
  const ai = useBotAiSetup(bot);
  const { connectors, isLoading: connectorsLoading } = useWorkConnectors();
  const settings = useSettings();
  const enabledConnectors = new Set((bot.connectors ?? []).map((item) => item.toLowerCase()));
  const connectorChoices = useMemo(
    () =>
      buildBotConnectorChoices(connectors, settings.mcpServers ?? [], bot.connectors ?? []).filter(
        (item) => item.connected,
      ),
    [connectors, settings.mcpServers, bot.connectors],
  );

  const computers = useVisibleComputers();
  const cloudComputers = computers.filter((comp) => classifyComputerForBot(comp) === "cloud");
  const cloudHandIds = cloudComputers.flatMap((comp) => {
    const id = botHandIdForComputer(comp);
    return id ? [id] : [];
  });
  const personalMacHandIds = computers
    .filter((comp) => classifyComputerForBot(comp) === "personal_mac")
    .flatMap((comp) => {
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

  const runModelSave = (task: Promise<void>) =>
    void task.catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: "Not saved",
        description: modelSaveErrorText(error),
      }),
    );

  const toggleConnector = (key: string) => {
    const next = enabledConnectors.has(key)
      ? [...enabledConnectors].filter((item) => item !== key)
      : [...enabledConnectors, key];
    void save({ connectors: next });
  };

  // Once the person talks to the bot the card folds to one line: it sits under
  // the newest message, and at full size it pushed the conversation off the
  // screen (night QA 18.12). The same stream query as the chat — no new fetch.
  const stream = useBotStream(bot.id);
  const personTalked = (stream.data?.messages ?? []).some((message) => message.sender === "user");
  const [expanded, setExpanded] = useState(false);
  // "Skip setup" lives here only: the card is in the chat in every layout (the
  // copy by the message box was gone with the panel in focus — review 18.12).
  const skipAction = (
    <TextAction
      disabled={props.skipping === true}
      onClick={props.onSkip}
      data-testid="bot-onboarding-card-skip"
      className="shrink-0 text-xs text-muted-foreground hover:text-foreground"
    >
      {props.skipping ? "Skipping…" : "Skip setup"}
    </TextAction>
  );
  if (personTalked && !expanded) {
    return (
      <section
        className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-2.5"
        data-testid="bot-onboarding-setup-card-folded"
        aria-label={`Quick setup for ${bot.name}`}
      >
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          {bot.name}'s setup is saved. Change it any time.
        </span>
        <span className="flex shrink-0 items-center gap-3">
          <TextAction
            onClick={() => setExpanded(true)}
            data-testid="bot-onboarding-setup-card-expand"
            className="text-xs"
          >
            Edit
          </TextAction>
          {skipAction}
        </span>
      </section>
    );
  }

  return (
    <section
      className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4"
      data-testid="bot-onboarding-setup-card"
      aria-label={`Quick setup for ${bot.name}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">Set up {bot.name}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Click what {bot.name} should use — saved automatically and editable anytime in Settings.
          </p>
        </div>
        {skipAction}
      </div>

      <div className="flex flex-col gap-3.5 border-t border-border/60 pt-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">Model</span>
          <AiRolePicker
            role="chat"
            slot={ai.setup.chat}
            groups={modelGroupsForRole("chat", ai.account.plans)}
            onPick={(pick) => runModelSave(ai.pick("chat", pick))}
            defaultPick={botDefaultPick(ai, "chat", runModelSave)}
            disabled={ai.pending}
            testId="bot-onboarding-model-pick"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Projects</span>
          <ProjectChips
            selected={bot.projects}
            onChange={(next) => void save({ projects: next })}
            disabled={pending}
            testIdPrefix="bot-onboarding-project"
          />
        </div>

        {connectorChoices.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Connectors</span>
            <div className="flex flex-wrap gap-1.5" data-testid="bot-onboarding-connectors">
              {connectorChoices.map((choice) => {
                const on = enabledConnectors.has(choice.key);
                return (
                  <Chip
                    key={choice.key}
                    on={on}
                    disabled={pending || connectorsLoading}
                    onClick={() => toggleConnector(choice.key)}
                    title={choice.account ?? undefined}
                    testId={`bot-onboarding-connector-${choice.key}`}
                  >
                    <span>{choice.label}</span>
                    {choice.account && !choice.custom ? (
                      <span className="max-w-32 truncate font-normal opacity-75">
                        · {choice.account}
                      </span>
                    ) : null}
                  </Chip>
                );
              })}
            </div>
          </div>
        ) : null}

        {cloudComputers.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Computers</span>
            <div className="flex flex-wrap gap-1.5" data-testid="bot-onboarding-computers">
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
                        (entry) => !localOnlyBlockedIds.has(entry) && !isLocalUuid(entry),
                      );
                      const next = toggleComputerAccess(
                        sanitized,
                        cloudHandIds,
                        handId,
                        !on,
                        personalMacHandIds,
                      );
                      void save({ allowed_computers: next });
                    }}
                    testId={`bot-onboarding-computer-${computer.id}`}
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
          </div>
        ) : null}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2.5">
        <span className="text-2xs text-muted-foreground">
          Tell {bot.name} what you want it to do below, or open all settings.
        </span>
        <TextAction
          onClick={props.onOpenSettings}
          data-testid="bot-onboarding-open-settings"
          className="shrink-0 gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <SlidersHorizontalIcon className="size-3" />
          All settings
        </TextAction>
      </div>
    </section>
  );
}
