import { SkillsPanel } from "../setup/steps/SkillsStep";
import { SettingsPageContainer } from "./settingsLayout";

/** `embedded`: inside another Settings page (Work 2.0 AI → Models & skills), no own container. */
export function SkillsSettings({ embedded = false }: { readonly embedded?: boolean } = {}) {
  const body = (
    <>
      <div className="flex flex-col gap-1 px-1" data-testid="settings-skills">
        {embedded ? (
          <h2 className="text-sm font-semibold">Skills</h2>
        ) : (
          <h1 className="text-lg font-semibold">Skills</h1>
        )}
        <p className="text-sm text-muted-foreground">
          A skill is a short playbook for one kind of task. Add it once, and your AI uses it when it
          fits. Changes apply to new chats.
        </p>
      </div>
      <div>
        <SkillsPanel />
      </div>
    </>
  );
  if (embedded) return <section className="flex flex-col gap-3">{body}</section>;
  return <SettingsPageContainer>{body}</SettingsPageContainer>;
}
