/**
 * "Agents' access to your Uno account" for one computer: what the agents on it
 * may do in the account (off / read / manage). It used to live only on the
 * machine's General page, reachable with Dev mode — while chats ask people to
 * set it to Manage. Now Settings → Computers → This computer shows it too;
 * both read and write the same `uno.agentAccess` of that computer.
 */
import {
  type EnvironmentId,
  clampUnoAgentAccessLevel,
  type UnoAgentAccessLevel,
} from "@t3tools/contracts";

import {
  useEnvironmentSettings,
  useUpdateEnvironmentSettings,
} from "../../environments/settings/serverSettings";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";

const LEVELS: ReadonlyArray<{ value: UnoAgentAccessLevel; label: string }> = [
  { value: "off", label: "Off" },
  { value: "read", label: "Read only" },
  { value: "manage", label: "Manage" },
];

export function UnoAgentAccessRow({
  environmentId,
  computerLabel,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly computerLabel: string;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const { updateSettings } = useUpdateEnvironmentSettings(environmentId);
  // On the person's own computer the app puts an AI-only key here after sign-in
  // (`unollm_`): it opens no account. A cloud computer has its own token too.
  const apiKey = settings?.uno?.apiKey ?? "";
  const hasKey =
    apiKey.length > 0 && (!apiKey.startsWith("unollm_") || settings?.uno?.boxId != null);
  const level = clampUnoAgentAccessLevel(settings?.uno?.agentAccess ?? "read");
  return (
    <SettingsRow
      title="Agents' access to your Uno account"
      description={
        hasKey
          ? `What agents on ${computerLabel} may do in your account. Read only: list your computers and secrets. Manage: also make changes. They get their own limited token, never your account key; paying stays with you.`
          : `${computerLabel} isn't signed in to your Uno account, so its agents can't use it.`
      }
      control={
        !hasKey ? null : (
          <Select
            value={level}
            disabled={!settings || !hasKey}
            onValueChange={(value) => {
              if (value !== "off" && value !== "read" && value !== "manage") return;
              void updateSettings({ uno: { agentAccess: value } }).catch((error: unknown) =>
                toastManager.add({
                  type: "error",
                  title: "Couldn't save agents' access",
                  description: error instanceof Error ? error.message : String(error),
                }),
              );
            }}
          >
            <SelectTrigger
              className="w-full sm:w-36"
              aria-label="Agents' access to your Uno account"
              data-testid="settings-agent-access"
            >
              <SelectValue>{LEVELS.find((entry) => entry.value === level)?.label}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {LEVELS.map((entry) => (
                <SelectItem hideIndicator key={entry.value} value={entry.value}>
                  {entry.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )
      }
    />
  );
}
