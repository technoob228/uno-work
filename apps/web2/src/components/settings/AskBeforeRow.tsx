/**
 * "Ask me first" (Settings → AI → New chats): what the person wants to confirm
 * before an agent does it, in every chat of the computers in scope. All off by
 * default (decision 22.12): agents work without a question per call, and only
 * deleting for good or a stranger's text in the chat asks on its own.
 */
import type { AskBeforeCategory } from "@t3tools/contracts";
import { ASK_BEFORE_CHOICES, ASKS_FIRST_CATEGORY_LABEL } from "@t3tools/shared/assistantPreset";
import { useState } from "react";

import { usePrimaryEnvironmentDescriptor } from "../../environments/primary";
import { useSavedEnvironmentRuntimeStore } from "../../environments/runtime";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { useSettingsTargetMachine } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

/** `category` switched on or off, in the order the switches are shown. */
export function withAskBefore(
  current: ReadonlyArray<AskBeforeCategory>,
  category: AskBeforeCategory,
  on: boolean,
): ReadonlyArray<AskBeforeCategory> {
  return ASK_BEFORE_CHOICES.filter((choice) =>
    choice === category ? on : current.includes(choice),
  );
}

export function askBeforeSummary(current: ReadonlyArray<AskBeforeCategory>): string {
  const count = ASK_BEFORE_CHOICES.filter((choice) => current.includes(choice)).length;
  return count === 0
    ? "Agents work without asking. Only deleting for good asks."
    : `Agents ask before ${count} of ${ASK_BEFORE_CHOICES.length} kinds of actions.`;
}

/** A computer that hasn't updated yet still asks on its own: no switches for it. */
function useHonoursAskBefore(): boolean {
  const { environmentId } = useSettingsTargetMachine();
  const primary = usePrimaryEnvironmentDescriptor();
  const saved = useSavedEnvironmentRuntimeStore((state) =>
    environmentId ? state.byId[environmentId]?.descriptor?.capabilities.askBefore === true : false,
  );
  return primary && primary.environmentId === environmentId
    ? primary.capabilities.askBefore === true
    : saved;
}

/** Work 2.0's AI page: the same row on its own, gone with a computer that can't do it yet. */
export function AskBeforeSection() {
  if (!useHonoursAskBefore()) return null;
  return (
    <SettingsSection title="Permissions">
      <AskBeforeRow />
    </SettingsSection>
  );
}

export function AskBeforeRow() {
  const supported = useHonoursAskBefore();
  const { askBefore } = useScopedSettings();
  const update = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["askBefore"]);
  const [open, setOpen] = useState(false);
  if (!supported) return null;
  return (
    <SettingsRow
      title="Ask me first"
      description={
        mixed
          ? "Differs across these computers. What you switch here is set on all of them."
          : askBeforeSummary(askBefore)
      }
      control={
        <Button
          size="sm"
          variant="outline"
          aria-expanded={open}
          onClick={() => setOpen((shown) => !shown)}
        >
          {open ? "Done" : "Choose"}
        </Button>
      }
    >
      {open ? (
        <ul className="pb-3">
          {ASK_BEFORE_CHOICES.map((category) => (
            <li key={category}>
              <label className="flex cursor-pointer items-center justify-between gap-4 py-2 text-sm">
                <span>{ASKS_FIRST_CATEGORY_LABEL[category]}</span>
                <Switch
                  checked={askBefore.includes(category)}
                  onCheckedChange={(on) =>
                    update({ askBefore: withAskBefore(askBefore, category, on) })
                  }
                />
              </label>
            </li>
          ))}
        </ul>
      ) : null}
    </SettingsRow>
  );
}
