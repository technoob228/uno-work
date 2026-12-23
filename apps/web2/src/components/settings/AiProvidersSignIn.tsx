/**
 * Settings → AI, the real sign-in rows (moved from SimpleSettings 10.12 so
 * Work 2.0's unified AI page and the "Add source" dialog run the very same
 * code): Claude, ChatGPT, Antigravity and Grok sign in with the person's own
 * account through `ProviderSetupPane`; OpenCode and Cursor install and take a
 * key or a terminal login; "Uno credits" switches; the Uno AI balance row.
 *
 * @module components/settings/AiProvidersSignIn
 */
import {
  defaultInstanceIdForDriver,
  type EnvironmentId,
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import { CheckCircle2Icon, ChevronRightIcon } from "lucide-react";
import { useEffect, useState } from "react";

import {
  refreshEnvironmentProviders,
  useEnvironmentSettings,
  useUpdateEnvironmentSettings,
} from "../../environments/settings/serverSettings";
import { showHarnessUpFront } from "../../secondaryHarnesses";
import { samplesOnly } from "../../uno2/sampleData";
import { unoCreditsAllowed, unoCreditsHarnessLabel } from "../chat/unoCreditsChoice.logic";
import { ProviderSetupPane } from "../chat/ProviderSetupPane";
import { resolveProviderPaneKind } from "../chat/modelPickerProviderPane";
import { useHomeModelPicker } from "../computer/home/HomeComposer";
import { OpenCodeKeyForm } from "../harness/OpenCodeKeyForm";
import { runsOnUnoAi } from "../harness/harnessSetupState";
import { useHarnessSetup } from "../harness/useHarnessSetup";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { UnoGatewayBalance } from "./SettingsPanels";
import { buildProviderInstanceUpdatePatch } from "./SettingsPanels.logic";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { subscriptionActionLabel, subscriptionRowState } from "./simpleSubscriptionRow.logic";

/**
 * The agents a person can use, as rows of Settings → AI. Claude, ChatGPT and
 * Antigravity, Gemini and Grok sign in here (their own account); OpenCode and Cursor are installed
 * here and take a key or a terminal login. Anything else is a custom harness.
 * Gemini CLI waits under "More agents" until it is signed in: for Gemini,
 * Antigravity is the one to see (secondaryHarnesses.ts, 09.12).
 */
export const AGENTS = [
  {
    driver: "claudeAgent",
    label: "Claude",
    plans: "Claude Pro or Max",
    description: "Claude Code on your Claude Pro or Max subscription",
  },
  {
    driver: "codex",
    label: "ChatGPT",
    plans: "ChatGPT Plus or Pro",
    description: "Codex on your ChatGPT Plus or Pro subscription",
  },
  {
    driver: "antigravity",
    label: "Antigravity",
    plans: "a Google account or a Gemini API key",
    description:
      "Gemini, the recommended way: Google's Antigravity agent. Uses the Antigravity already signed in on the computer, or your Google account (free tier, Google AI Pro or Ultra), or a Gemini API key",
  },
  {
    driver: "gemini",
    label: "Gemini CLI",
    plans: "a Google account or a Gemini API key",
    description:
      "Google's older open-source Gemini CLI. Only if you need it in particular: for Gemini, Antigravity above is the main choice",
  },
  {
    driver: "grok",
    label: "Grok",
    plans: "an xAI account or an xAI API key",
    description: "xAI's Grok CLI on your grok.com account or an xAI API key",
  },
  {
    driver: "opencode",
    label: "OpenCode",
    plans: null,
    description:
      "The open-source agent. On a computer signed in to Uno it runs on Uno AI as soon as it is installed; or give it your own key, or sign in to OpenCode's plan with `opencode auth login` in the Terminal.",
  },
  {
    driver: "cursor",
    label: "Cursor",
    plans: null,
    description:
      "Cursor's agent on your Cursor subscription. Turn it on, install it, then sign in with `agent login` in the Terminal.",
  },
] as const;

/** While a row waits for a sign-in, re-check the computer this often. */
const AGENTS_RECHECK_MS = 4_000;

export type AgentDriver = (typeof AGENTS)[number]["driver"];

/**
 * Each agent with its provider entry on `environmentId` and the row state the
 * Settings rows read (signed in, Uno AI, sign-in needed, install…).
 */
export function useAgentRows(environmentId: EnvironmentId | null) {
  const picker = useHomeModelPicker(environmentId);
  return AGENTS.map((agent) => {
    const entry =
      picker.instanceEntries.find(
        (candidate) => candidate.driverKind === agent.driver && candidate.isDefault,
      ) ?? picker.instanceEntries.find((candidate) => candidate.driverKind === agent.driver);
    const row = subscriptionRowState({
      kind: entry ? resolveProviderPaneKind(entry) : "blocked",
      onUnoAi: entry ? runsOnUnoAi(entry.snapshot) : false,
      accountLabel: entry?.snapshot.auth.label ?? null,
      email: entry?.snapshot.auth.email ?? null,
      authType: entry?.snapshot.auth.type ?? null,
    });
    return { agent, entry, row };
  });
}

/**
 * While a row still waits for a sign-in, ask the computer again every few
 * seconds and whenever the window comes back — not on the 5-minute schedule.
 */
export function useRecheckWhileSigningIn(
  environmentId: EnvironmentId | null,
  waitsForSignIn: boolean,
) {
  useEffect(() => {
    if (!environmentId || !waitsForSignIn) return;
    const recheck = () => {
      if (document.visibilityState !== "visible") return;
      void refreshEnvironmentProviders(environmentId).catch(() => {});
    };
    const timer = window.setInterval(recheck, AGENTS_RECHECK_MS);
    window.addEventListener("focus", recheck);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", recheck);
    };
  }, [environmentId, waitsForSignIn]);
}

/** The Uno AI key set on a computer, or "" without one. */
export function useUnoAiKey(environmentId: EnvironmentId | null): string {
  return useEnvironmentSettings(environmentId)?.uno?.apiKey ?? "";
}

/** Uno AI: AI time this month, premium credit and the balance (only with a Uno key). */
export function UnoAiBalanceSection(props: { readonly environmentId: EnvironmentId | null }) {
  const apiKey = useUnoAiKey(props.environmentId);
  if (!apiKey || samplesOnly()) return null;
  return (
    <SettingsSection title="AI">
      <SettingsRow
        title="Uno AI"
        description="AI time this month, premium credit and your balance."
        control={<UnoGatewayBalance apiKey={apiKey} />}
      />
    </SettingsSection>
  );
}

/**
 * Turn an agent on for a computer (Cursor ships switched off; an agent can be
 * off on a computer): the row, and the Connect dialog, offer "Turn on". `ready`
 * is false until the computer's settings are known.
 */
export function useTurnOnAgent(environmentId: EnvironmentId | null) {
  const serverSettings = useEnvironmentSettings(environmentId);
  const { updateSettings: updateEnvironmentSettings } = useUpdateEnvironmentSettings(environmentId);
  const [turningOn, setTurningOn] = useState<string | null>(null);
  const turnOn = async (driverName: string) => {
    if (!environmentId || !serverSettings) return;
    const driver = ProviderDriverKind.make(driverName);
    const instanceId = defaultInstanceIdForDriver(driver);
    const legacy = (serverSettings.providers as Record<string, { readonly enabled: boolean }>)[
      driverName
    ];
    const existing: ProviderInstanceConfig = serverSettings.providerInstances?.[instanceId] ?? {
      driver,
      enabled: legacy?.enabled ?? false,
      config: legacy,
    };
    setTurningOn(driverName);
    try {
      await updateEnvironmentSettings(
        buildProviderInstanceUpdatePatch({
          settings: serverSettings,
          instanceId,
          instance: { ...existing, enabled: true },
          driver,
          isDefault: true,
        }),
      );
      await refreshEnvironmentProviders(environmentId, instanceId);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't turn the agent on",
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setTurningOn(null);
    }
  };
  return { turnOn, turningOn, ready: environmentId !== null && serverSettings !== null };
}

/** The agent rows: sign in / out, install, turn on, Uno credits switches. */
export function AiAgentsSection({
  environmentId,
  computerLabel,
  nameComputer = false,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly computerLabel: string;
  /** Work 2.0: say the computer's name, never "this computer". */
  readonly nameComputer?: boolean;
}) {
  const setup = useHarnessSetup(environmentId);
  const [open, setOpen] = useState<string | null>(null);
  const [showMoreAgents, setShowMoreAgents] = useState(false);
  const [signingOut, setSigningOut] = useState<string | null>(null);
  const [signOutError, setSignOutError] = useState<{
    readonly driver: string;
    readonly message: string;
  } | null>(null);
  const serverSettings = useEnvironmentSettings(environmentId);
  const { updateSettings: updateEnvironmentSettings } = useUpdateEnvironmentSettings(environmentId);
  const { turnOn, turningOn } = useTurnOnAgent(environmentId);
  // Work 2.0 names the computer; v1 keeps "this computer".
  const here = nameComputer ? computerLabel : "the computer";

  const agents = useAgentRows(environmentId);

  const moreAgents = agents.filter(
    ({ agent, row }) =>
      !showHarnessUpFront({ driver: agent.driver, inUse: row.state === "connected" }),
  );
  const shownAgents = agents.filter(
    (item) => showMoreAgents || open === item.agent.driver || !moreAgents.includes(item),
  );

  // Signed in from a terminal, or the sign-in page was closed: the computer
  // knows first, so a row waiting for a sign-in re-checks it.
  const waitsForSignIn = agents.some(({ row }) => row.paneKind === "signin");
  useRecheckWhileSigningIn(environmentId, waitsForSignIn);

  return (
    <SettingsSection title="Agents">
      {shownAgents.map(({ agent, entry, row }) => {
        // Claude, ChatGPT, Antigravity, Gemini and Grok sign in (and out) with the person's own account here.
        const authDriver =
          agent.driver === "claudeAgent" ||
          agent.driver === "codex" ||
          agent.driver === "antigravity" ||
          agent.driver === "gemini" ||
          agent.driver === "grok"
            ? agent.driver
            : null;
        const ownAccount = authDriver !== null;
        const action =
          row.paneKind === "signin" && !ownAccount
            ? "Connect"
            : subscriptionActionLabel(row, agent);
        const busy = signingOut === agent.driver;
        const description =
          signOutError?.driver === agent.driver
            ? `Sign out didn't finish: ${signOutError.message}`
            : row.state === "unoAi"
              ? unoCreditsAllowed(serverSettings, agent.driver)
                ? `Runs on your Uno credits (premium credit, then balance). Have ${agent.plans ?? "your own plan"}? Sign in to use it instead.`
                : `Not signed in. Have ${agent.plans ?? "your own plan"}? Sign in to use it. Chats ask before using your Uno credits.`
              : row.state === "connected"
                ? row.signOutWhere !== undefined
                  ? `Signed in through ${row.signOutWhere} on ${computerLabel}. Pick it in any chat; to sign out, sign out in ${row.signOutWhere}.`
                  : ownAccount
                    ? `Signed in${row.detail ? ` · ${row.detail}` : ""}. Pick it in any chat, or as the Default model above.`
                    : agent.driver === "opencode"
                      ? agent.description
                      : `Ready${row.detail ? ` · ${row.detail}` : ""}. Pick it in any chat, or as the Default model above.`
                : agent.description;
        const switchedOff = row.state === "none" && (!entry || !entry.enabled);
        const ownKey = agent.driver === "opencode" && row.state === "connected";
        const signOut = async () => {
          if (!authDriver) return;
          const confirmed = window.confirm(
            `Sign out of ${agent.label} on ${here}? You can sign in again any time.`,
          );
          if (!confirmed) return;
          setSigningOut(agent.driver);
          setSignOutError(null);
          const result = await setup.signOut(authDriver);
          setSigningOut(null);
          // Any word from the computer is shown, also after a partial sign-out
          // (an API key removed, the app's own sign-in still there).
          const problem =
            result.error?.trim() || (result.signedOut ? null : "the computer did not answer.");
          if (problem) {
            setSignOutError({ driver: agent.driver, message: problem });
            toastManager.add({
              type: result.signedOut ? "warning" : "error",
              title: result.signedOut
                ? `${agent.label} is still signed in`
                : `Couldn't sign out of ${agent.label}`,
              description: problem,
            });
          }
        };
        return (
          <SettingsRow
            key={agent.driver}
            title={agent.label}
            description={nameComputer ? description.replaceAll("the computer", here) : description}
            control={
              row.state === "connected" ? (
                <span className="inline-flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success">
                    <CheckCircle2Icon className="size-3.5" />
                    {ownAccount ? "Connected" : "Ready"}
                  </span>
                  {ownKey ? (
                    <Button
                      size="xs"
                      variant="outline"
                      data-testid="agent-key-opencode"
                      onClick={() => setOpen(open === agent.driver ? null : agent.driver)}
                    >
                      {open === agent.driver ? "Close" : "Use my own key"}
                    </Button>
                  ) : null}
                  {row.canSignOut && ownAccount ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void signOut()}
                      data-testid={`subscription-sign-out-${agent.driver}`}
                    >
                      {busy ? "Signing out…" : "Sign out"}
                    </Button>
                  ) : null}
                </span>
              ) : action ? (
                <Button
                  size="xs"
                  variant="outline"
                  data-testid={`agent-setup-${agent.driver}`}
                  onClick={() => setOpen(open === agent.driver ? null : agent.driver)}
                >
                  {open === agent.driver ? "Close" : action}
                </Button>
              ) : switchedOff ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={turningOn === agent.driver || !serverSettings}
                  data-testid={`agent-turn-on-${agent.driver}`}
                  onClick={() => void turnOn(agent.driver)}
                >
                  {turningOn === agent.driver ? "Turning on…" : "Turn on"}
                </Button>
              ) : (
                <span className="text-xs text-muted-foreground">Not on {here}</span>
              )
            }
          >
            {open === agent.driver && ownKey ? (
              <div className="mt-3 flex flex-col gap-2">
                <OpenCodeKeyForm className="mt-0" onSaved={() => setOpen(null)} />
                <p className="text-2xs leading-relaxed text-muted-foreground">
                  An Anthropic, OpenRouter or OpenAI key works here. For OpenCode's own plan or any
                  other provider, run <code className="font-mono">opencode auth login</code> in the
                  Terminal — this page picks it up.
                </p>
              </div>
            ) : open === agent.driver && entry && row.paneKind ? (
              <div className="-mx-4 mt-3 border-t border-border/60 sm:-mx-5">
                <ProviderSetupPane
                  entry={entry}
                  kind={row.paneKind}
                  setup={setup}
                  environmentId={environmentId}
                />
              </div>
            ) : null}
          </SettingsRow>
        );
      })}
      {moreAgents.length > 0 ? (
        <div className="px-4 py-2 sm:px-5">
          <button
            type="button"
            className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
            aria-expanded={showMoreAgents}
            data-testid="agents-more-toggle"
            onClick={() => setShowMoreAgents((shown) => !shown)}
          >
            <ChevronRightIcon
              className={`size-3.5 transition-transform ${showMoreAgents ? "rotate-90" : ""}`}
            />
            {showMoreAgents
              ? "Fewer agents"
              : `More agents: ${moreAgents.map(({ agent }) => agent.label).join(", ")}`}
          </button>
        </div>
      ) : null}
      {agents.map(({ agent, row }) => {
        // Claude Code without a sign-in: may chats run it on Uno credits
        // without asking? Set from the chat's "Use Uno credits"; off = ask.
        const harness = unoCreditsHarnessLabel(agent.driver);
        const allowed = unoCreditsAllowed(serverSettings, agent.driver);
        if (harness === null || (row.state !== "unoAi" && !allowed)) return null;
        return (
          <SettingsRow
            key={`uno-credits-${agent.driver}`}
            title={`${harness} on Uno credits`}
            description={
              allowed
                ? `When ${harness} isn't signed in on ${here}, chats run it on your Uno credits: premium credit first, then your balance.`
                : `Off: chats ask before running ${harness} on your Uno credits.`
            }
            control={
              <Switch
                checked={allowed}
                disabled={!serverSettings}
                onCheckedChange={(checked) =>
                  void updateEnvironmentSettings({
                    harnessUnoCredits: { [agent.driver]: checked },
                  }).catch((error: unknown) =>
                    toastManager.add({
                      type: "error",
                      title: "Couldn't save",
                      description: error instanceof Error ? error.message : String(error),
                    }),
                  )
                }
                aria-label={`Run ${harness} on Uno credits without asking`}
                data-testid={`uno-credits-switch-${agent.driver}`}
              />
            }
          />
        );
      })}
    </SettingsSection>
  );
}

/**
 * Work 2.0 Settings → AI, below the rails and routing: the Uno AI balance and
 * every agent's real sign-in, for one computer.
 */
export function AiProvidersSignInSection(props: {
  readonly environmentId: EnvironmentId | null;
  readonly computerLabel: string;
  /** Off where the page already shows the Uno AI balance (the API rail). */
  readonly showBalance?: boolean;
}) {
  return (
    <>
      {props.showBalance === false ? null : (
        <UnoAiBalanceSection environmentId={props.environmentId} />
      )}
      <AiAgentsSection
        environmentId={props.environmentId}
        computerLabel={props.computerLabel}
        nameComputer
      />
    </>
  );
}
