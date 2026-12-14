/**
 * Work 2.0 Settings → AI (Misha 14.12: "опять усложнил, понатыкал лишних
 * групп сверху"): ONE page, one list.
 *
 * - Your AI: a row per account (Claude · Max, ChatGPT, Gemini, API keys, Uno
 *   AI with the account's balance) — usage or "Resting · 14m" on the right,
 *   ⋯ for priority and Remove. One "Connect" on top: Claude / ChatGPT /
 *   Gemini / API key; where a plan's sign-in lives, Uno decides.
 * - Advanced, folded: everything that used to be on the first level and is
 *   still needed — sign-ins per computer (another computer: a quiet link at
 *   the bottom), the
 *   account's default routing (roles and Think), and models & skills (default
 *   models, new-chat access, AI plans, skills, other agents, provider keys).
 *   Nothing is mounted until Advanced is opened.
 *
 * Routing is set per bot (the bot's "How it works"); the account's default
 * stays here, in Advanced.
 *
 * @module components/uno2/UnifiedAiSettings
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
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
import { TextAction } from "./uno2Layout";
import { ComputerPicker, UnifiedSettingsHeader } from "./unifiedSettingsLayout";

export function UnifiedAiSettings(props: { readonly initialAdvancedOpen?: boolean } = {}) {
  const connect = useConnectDialog();
  const [advancedOpen, setAdvancedOpen] = useState(props.initialAdvancedOpen === true);

  return (
    <SettingsPageContainer>
      <UnifiedSettingsHeader
        testId="settings-ai"
        title="AI"
        description="Connect your AI once. Every bot on your account can use it."
        actions={<ConnectAIMenu onPick={connect.open} />}
      />

      <YourAISection inSettings onConnect={connect.open} />

      <section className="flex flex-col gap-4" data-testid="settings-ai-advanced">
        <button
          type="button"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((open) => !open)}
          data-testid="settings-ai-advanced-toggle"
          className="inline-flex w-fit cursor-pointer items-center gap-1 px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <ChevronRightIcon
            className={cn("size-3.5 transition-transform", advancedOpen && "rotate-90")}
          />
          Advanced
        </button>
        {advancedOpen ? <AdvancedAiSettings /> : null}
      </section>

      {connect.dialog}
    </SettingsPageContainer>
  );
}

/**
 * What used to be the page's first level: sign-ins on each computer, the
 * account's default routing, models and skills. They follow the active
 * computer; picking another one is a quiet link at the bottom, not the first
 * thing on the page (the web app is the account's place, not a computer's).
 */
function AdvancedAiSettings() {
  const { allEnvironments, selectScope } = useSettingsScope();
  const { environmentId, isCloud } = useSettingsTargetMachine();
  const [pickComputer, setPickComputer] = useState(false);
  const computerLabel =
    allEnvironments.find((entry) => entry.environmentId === environmentId)?.label ??
    "this computer";
  return (
    <div className="flex flex-col gap-8" data-testid="settings-ai-advanced-body">
      <AiProvidersSignInSection
        environmentId={environmentId}
        computerLabel={computerLabel}
        showBalance
      />
      <AISourcesRoutingSection inSettings />
      <ModelsAndSkills environmentId={environmentId} isCloud={isCloud} />
      {allEnvironments.length > 1 ? (
        <div
          className="flex flex-wrap items-center gap-2 px-1 text-xs text-muted-foreground"
          data-testid="settings-ai-computer-line"
        >
          <span>Sign-ins and models above are on {computerLabel}.</span>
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
    </div>
  );
}

function ModelsAndSkills(props: {
  readonly environmentId: EnvironmentId | null;
  readonly isCloud: boolean;
}) {
  const { environmentId } = props;
  return (
    <>
      <SettingsSection title="Model">
        {environmentId ? (
          <DefaultModelRoles environmentId={environmentId} />
        ) : (
          <NewChatModelRow environmentId={environmentId} />
        )}
      </SettingsSection>
      <SettingsSection title="New chats">
        <NewChatAccessRow />
      </SettingsSection>
      <AiPlansSection environmentId={environmentId} isCloud={props.isCloud} />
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
