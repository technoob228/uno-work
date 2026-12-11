/**
 * Work 2.0 Settings → AI (Pass 4): ONE page for every way AI reaches Uno.
 *
 * - Providers & routing: first the two rails, in one screen — "API & Uno AI"
 *   (keys and Uno AI, no always-on computer; the picked computer's Uno AI
 *   balance on top) and "Personal subscription" (Claude / ChatGPT on a Sterile
 *   Token VM or a Mac) — then the four routing roles, then the real per-computer
 *   sign-in rows (Claude, ChatGPT, Antigravity, Grok, OpenCode, Cursor — the
 *   same code as v1 Settings → AI).
 * - Models & skills: default models, new-chat access, AI plans, skills, other
 *   harnesses and provider keys.
 *
 * Sign-in and models belong to one computer: the picker in the tab bar picks
 * it (the Settings scope `?machine=`), so every block below follows it.
 *
 * @module components/uno2/UnifiedAiSettings
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { AiProviderKeysSection } from "../settings/AiProviderKeysSection";
import { AiPlansSection } from "../settings/AiPlansSection";
import { AiProvidersSignInSection, useUnoAiKey } from "../settings/AiProvidersSignIn";
import { DefaultModelRoles } from "../settings/DefaultModelRoles";
import { HarnessesSettingsPanel } from "../settings/HarnessesSettingsPanel";
import { NewChatAccessRow, NewChatModelRow } from "../settings/NewChatDefaultsRows";
import { useSettingsScope, useSettingsTargetMachine } from "../settings/SettingsScopeContext";
import { UnoGatewayBalance } from "../settings/SettingsPanels";
import { SkillsSettings } from "../settings/SkillsSettings";
import { SettingsPageContainer, SettingsSection } from "../settings/settingsLayout";
import {
  AddAISourceDialog,
  AISourcesAccountsSection,
  AISourcesRoutingSection,
} from "./AISourcesView";
import type { AISourceRail } from "../../uno2/aiSourcesClient";
import { QuietButton, Uno2Row } from "./uno2Layout";
import { ComputerPicker, SegmentedTabs, UnifiedSettingsHeader } from "./unifiedSettingsLayout";

export type UnifiedAiTab = "providers" | "models";

const AI_TABS = [
  { id: "providers", label: "Providers & routing" },
  { id: "models", label: "Models & skills" },
] as const;

export function UnifiedAiSettings() {
  const [tab, setTab] = useState<UnifiedAiTab>("providers");
  const [addOpen, setAddOpen] = useState(false);
  const [addRail, setAddRail] = useState<AISourceRail>("api");
  const openAdd = (rail: AISourceRail) => {
    setAddRail(rail);
    setAddOpen(true);
  };
  const { allEnvironments, selectScope } = useSettingsScope();
  const { environmentId, isCloud } = useSettingsTargetMachine();
  const unoAiKey = useUnoAiKey(environmentId);
  const computerLabel =
    allEnvironments.find((entry) => entry.environmentId === environmentId)?.label ??
    "this computer";

  return (
    <SettingsPageContainer>
      <UnifiedSettingsHeader
        testId="settings-ai"
        title="AI"
        description="Sign in with your AI plans, add API keys, and set routing across bots and computers."
        actions={
          <QuietButton onClick={() => openAdd("api")} data-testid="add-ai-source-btn">
            <PlusIcon />
            Add source
          </QuietButton>
        }
      />

      <div className="-mt-2 flex flex-wrap items-center justify-between gap-2">
        <SegmentedTabs
          label="AI settings"
          tabs={AI_TABS}
          value={tab}
          onChange={setTab}
          testId="settings-ai-tabs"
        />
        <ComputerPicker
          computers={allEnvironments}
          value={environmentId}
          prefix="On"
          onChange={(machine) => selectScope({ machine })}
          testId="settings-ai-computer"
        />
      </div>

      {tab === "providers" ? (
        <>
          <AISourcesAccountsSection
            inSettings
            onAdd={openAdd}
            unoAiRow={
              unoAiKey ? (
                <Uno2Row
                  testId="ai-rail-uno-balance"
                  title="Uno AI"
                  description={`AI time, premium credit and balance on ${computerLabel}`}
                  trailing={<UnoGatewayBalance apiKey={unoAiKey} />}
                />
              ) : null
            }
          />
          <AISourcesRoutingSection inSettings />
          <AiProvidersSignInSection
            environmentId={environmentId}
            computerLabel={computerLabel}
            showBalance={false}
          />
        </>
      ) : (
        <ModelsAndSkills environmentId={environmentId} isCloud={isCloud} />
      )}

      <AddAISourceDialog open={addOpen} initialRail={addRail} onOpenChange={setAddOpen} />
    </SettingsPageContainer>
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
