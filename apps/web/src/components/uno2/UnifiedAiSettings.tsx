/**
 * Work 2.0 Settings → AI (Misha 14.12: "опять усложнил, понатыкал лишних
 * групп сверху"): ONE page, one list.
 *
 * - Your AI: a row per account (Claude · Max, ChatGPT, Gemini, API keys, Uno
 *   AI with the account's balance) — usage or "Resting · 14m" on the right,
 *   ⋯ for priority and Remove. One "Connect" on top: Claude / ChatGPT /
 *   Gemini / API key; where a plan's sign-in lives, Uno decides.
 * - Advanced, folded. Up front inside it only the default model; the rest
 *   in folded groups with plain names (Misha 14.12: "Advanced — дохуя всего"):
 *   "Sign-ins on <computer>" (per-agent sign-in and out, the Uno AI balance,
 *   another computer), "Default routing", "Chat access and plan limits",
 *   "Skills, agents and keys". Nothing is mounted until opened.
 *
 * Routing is set per bot (the bot's "How it works"); the account's default
 * stays here, in Advanced.
 *
 * @module components/uno2/UnifiedAiSettings
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";

import { useComputersLifecycleDesktop } from "../../computersLifecycle/desktop";
import { useMachineLabels } from "../../hooks/useMachineRows";
import { AiProviderKeysSection } from "../settings/AiProviderKeysSection";
import { AiPlansSection } from "../settings/AiPlansSection";
import { AiProvidersSignInSection } from "../settings/AiProvidersSignIn";
import { DefaultModelRoles } from "../settings/DefaultModelRoles";
import { HarnessesSettingsPanel } from "../settings/HarnessesSettingsPanel";
import { NewChatAccessRow, NewChatModelRow } from "../settings/NewChatDefaultsRows";
import { useSettingsScope, useSettingsTargetMachine } from "../settings/SettingsScopeContext";
import { SkillsSettings } from "../settings/SkillsSettings";
import { SettingsPageContainer, SettingsSection } from "../settings/settingsLayout";
import {
  AISourcesRoutingSection,
  ConnectAIMenu,
  useConnectDialog,
  YourAISection,
} from "./AISourcesView";
import { SettingsFold } from "./UnifiedAppSettings";
import { TextAction } from "./uno2Layout";
import { ComputerPicker, UnifiedSettingsHeader } from "./unifiedSettingsLayout";

export function UnifiedAiSettings(
  props: {
    readonly initialAdvancedOpen?: boolean;
    /** Advanced's folded groups open too (tests, links to a group). */
    readonly initialGroupsOpen?: boolean;
  } = {},
) {
  const connect = useConnectDialog();

  return (
    <SettingsPageContainer>
      <UnifiedSettingsHeader
        testId="settings-ai"
        title="AI"
        description="Connect your AI once. Every bot on your account can use it."
        actions={<ConnectAIMenu onPick={connect.open} />}
      />

      <YourAISection inSettings onConnect={connect.open} />

      <SettingsFold
        title="Advanced"
        testId="settings-ai-advanced"
        defaultOpen={props.initialAdvancedOpen === true}
      >
        <AdvancedAiSettings groupsOpen={props.initialGroupsOpen === true} />
      </SettingsFold>

      {connect.dialog}
    </SettingsPageContainer>
  );
}

/**
 * The computer's name for sentences. In the browser never "this computer"
 * (the web app is the account's place): the Settings list, then the machine
 * rows, then "your computer"; only the desktop app may say "this computer".
 */
export function aiComputerLabel(input: {
  readonly fromSettings: string | undefined;
  readonly fromMachines: string | undefined;
  readonly desktop: boolean;
}): string {
  return (
    input.fromSettings ?? input.fromMachines ?? (input.desktop ? "this computer" : "your computer")
  );
}

/**
 * What used to be the page's first level. Up front only the default model;
 * sign-ins on a computer, the account's default routing, chat access and plan
 * limits, skills, other agents and keys wait in folded groups. Sign-ins follow
 * the active computer; picking another one is a quiet link inside that group.
 */
function AdvancedAiSettings(props: { readonly groupsOpen: boolean }) {
  const { allEnvironments, selectScope } = useSettingsScope();
  const { environmentId, isCloud } = useSettingsTargetMachine();
  const machineLabels = useMachineLabels();
  const desktop = useComputersLifecycleDesktop();
  const [pickComputer, setPickComputer] = useState(false);
  const computerLabel = aiComputerLabel({
    fromSettings: allEnvironments.find((entry) => entry.environmentId === environmentId)?.label,
    fromMachines: environmentId ? machineLabels.get(environmentId) : undefined,
    desktop,
  });
  return (
    <div className="flex flex-col gap-6" data-testid="settings-ai-advanced-body">
      <SettingsSection title="Model">
        {environmentId ? (
          <DefaultModelRoles environmentId={environmentId} />
        ) : (
          <NewChatModelRow environmentId={environmentId} />
        )}
      </SettingsSection>

      <SettingsFold
        title={`Sign-ins on ${computerLabel}`}
        testId="settings-ai-signins"
        defaultOpen={props.groupsOpen}
      >
        <AiProvidersSignInSection
          environmentId={environmentId}
          computerLabel={computerLabel}
          showBalance
        />
        {allEnvironments.length > 1 ? (
          <div
            className="flex flex-wrap items-center gap-2 px-1 text-xs text-muted-foreground"
            data-testid="settings-ai-computer-line"
          >
            {pickComputer ? (
              <ComputerPicker
                computers={allEnvironments}
                value={environmentId}
                prefix="On"
                onChange={(machine) => selectScope({ machine })}
                testId="settings-ai-computer"
              />
            ) : (
              <TextAction
                onClick={() => setPickComputer(true)}
                data-testid="settings-ai-computer-change"
              >
                Another computer
              </TextAction>
            )}
          </div>
        ) : null}
      </SettingsFold>

      <SettingsFold
        title="Default routing"
        testId="settings-ai-routing"
        defaultOpen={props.groupsOpen}
      >
        <AISourcesRoutingSection inSettings />
      </SettingsFold>

      <SettingsFold
        title="Chat access and plan limits"
        testId="settings-ai-plans"
        defaultOpen={props.groupsOpen}
      >
        <SettingsSection title="New chats">
          <NewChatAccessRow />
        </SettingsSection>
        <AiPlansSection environmentId={environmentId} isCloud={isCloud} />
      </SettingsFold>

      <SettingsFold
        title="Skills, agents and keys"
        testId="settings-ai-skills"
        defaultOpen={props.groupsOpen}
      >
        <SkillsAgentsKeys environmentId={environmentId} />
      </SettingsFold>
    </div>
  );
}

function SkillsAgentsKeys(props: { readonly environmentId: EnvironmentId | null }) {
  const { environmentId } = props;
  return (
    <>
      <SkillsSettings embedded />
      {environmentId ? (
        <>
          <HarnessesSettingsPanel environmentId={environmentId} embedded />
          <AiProviderKeysSection environmentId={environmentId} />
        </>
      ) : null}
    </>
  );
}
