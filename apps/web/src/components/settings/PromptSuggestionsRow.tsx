import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

function PromptSuggestionsScopedRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      title="Suggest next prompt"
      description="Show a predicted next message in the empty input after Claude or Codex replies. Press Tab to insert. Uses one extra request per turn."
      control={
        <Switch
          checked={settings.promptSuggestionsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ promptSuggestionsEnabled: Boolean(checked) })
          }
          aria-label="Suggest next prompt"
        />
      }
    />
  );
}

/**
 * Server-scoped "Suggest next prompt" toggle. Safely hides if rendered outside
 * `SettingsScopeProvider` (for example, in isolated component tests).
 */
export function PromptSuggestionsRow() {
  const scope = useOptionalSettingsScope();
  if (scope === null) return null;
  return <PromptSuggestionsScopedRow />;
}
