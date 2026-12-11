/**
 * Harness host vs. execution environment settings (0.0.208):
 *   - Clean opt-in toggle for existing users ("Cloud agents with local execution")
 *     while brand-new desktop users get it enabled by default during onboarding.
 *   - Explicit separation of:
 *       1. Harness host (cloud computer where AI accounts sign in once)
 *       2. Default execution environment ("Always this computer" / "Cloud" / "Choose per chat")
 *       3. Optional fallback to running harnesses locally on this computer
 *       4. Auto-offload to cloud when this computer sleeps (OFF by default)
 */
import type { DesktopConnectHelperState } from "@t3tools/contracts";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { CloudIcon, SparklesIcon } from "lucide-react";

import { lifecycleBackend } from "../../computersLifecycle/backend";
import { useComputersLifecycleDesktop } from "../../computersLifecycle/desktop";
import {
  setLifecycleDeviceOverride,
  useComputersLifecycleOn,
  useLifecycleFlagState,
} from "../../computersLifecycle/flag";
import {
  type DefaultExecutionTarget,
  lifecycle,
  useLifecycle,
} from "../../computersLifecycle/store";
import {
  useCloudHarnessHosts,
  useComputersHostId,
  useOwnComputers,
} from "../../computersLifecycle/useComputers";
import { cn } from "../../lib/utils";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Switch } from "../ui/switch";

const NOT_INSTALLED: DesktopConnectHelperState = { installed: false, computerId: null, name: null };

/** The desktop app: is this Mac one of the person's computers, and which. */
export function useThisMacHelper(): DesktopConnectHelperState {
  const desktop = useComputersLifecycleDesktop();
  return (
    useQuery({
      queryKey: ["computers", "this-mac-helper"],
      queryFn: () => lifecycleBackend.thisMacHelper(),
      enabled: desktop,
      staleTime: 30_000,
      retry: false,
    }).data ?? NOT_INSTALLED
  );
}

/** This Mac as one of the person's own computers (null: it isn't one, or not the desktop app). */
export function useThisMacComputerId(): string | null {
  const helper = useThisMacHelper();
  const { computers } = useOwnComputers();
  if (!helper.installed || helper.computerId === null) return null;
  return computers.some((one) => one.id === helper.computerId) ? helper.computerId : null;
}

/** Is "Settings → This computer" there (desktop app, lifecycle on, this Mac connected). */
export function useThisComputerSettingShown(): boolean {
  const on = useComputersLifecycleOn();
  const desktop = useComputersLifecycleDesktop();
  const thisMac = useThisMacComputerId();
  return on && desktop && thisMac !== null;
}

function Choice(props: { value: string; title: string; detail: string; on: boolean }) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors",
        props.on ? "border-primary/60 bg-primary/5" : "border-border/70 hover:bg-accent/50",
      )}
      data-testid={`lc-where-${props.value}`}
    >
      <Radio value={props.value} className="mt-0.5" />
      <span className="flex flex-col gap-0.5">
        <span className="text-sm font-medium">{props.title}</span>
        <span className="text-xs text-muted-foreground">{props.detail}</span>
      </span>
    </label>
  );
}

export function WhereAgentsRunSection() {
  const navigate = useNavigate();
  const flagState = useLifecycleFlagState();
  const desktop = useComputersLifecycleDesktop();
  const hostId = useComputersHostId();
  const cloudHosts = useCloudHarnessHosts();
  const thisMacId = useThisMacComputerId();
  const where = useLifecycle((state) => state.whereAgentsRun);
  const defaultExecutionTarget = useLifecycle((state) => state.defaultExecutionTarget);
  const autoOffloadToCloud = useLifecycle((state) => state.autoOffloadToCloud);

  const activeHost = cloudHosts.find((row) => row.environmentId === hostId) ?? null;

  return (
    <SettingsSection title="Agents & execution environment">
      <SettingsRow
        title="Cloud harness with local execution"
        description="Sign in to Gemini, Claude, Codex or Uno AI once in your cloud while running commands and file edits locally on this computer."
      >
        <div className="flex items-center gap-2">
          {flagState.enabled ? (
            <Button
              size="xs"
              variant="outline"
              onClick={lifecycle.openOneClickSetup}
              data-testid="lc-open-one-click-setup"
            >
              <SparklesIcon className="size-3.5" />
              1-click setup
            </Button>
          ) : null}
          <Switch
            checked={flagState.enabled}
            onCheckedChange={(checked) => setLifecycleDeviceOverride(checked)}
            aria-label="Enable cloud harness with local execution"
            data-testid="lc-feature-toggle"
          />
        </div>
      </SettingsRow>

      {flagState.enabled ? (
        <div className="flex flex-col gap-5 px-4 py-4 sm:px-5" data-testid="lc-where-agents-run">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-medium">Harness host (AI accounts)</div>
                <div className="text-xs text-muted-foreground">
                  Where your AI sign-ins live — no need to install agents or configure proxies on
                  this computer.
                </div>
              </div>
              <div className="flex items-center gap-2">
                {activeHost ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => void navigate({ to: "/settings/ai" })}
                  >
                    Authorize AI on {activeHost.label}
                  </Button>
                ) : (
                  <Button size="xs" onClick={lifecycle.openCloud}>
                    <CloudIcon className="size-3.5" />
                    Add cloud computer
                  </Button>
                )}
              </div>
            </div>
            {cloudHosts.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {cloudHosts.map((box) => {
                  const selected = box.environmentId === hostId;
                  return (
                    <Button
                      key={box.environmentId ?? box.label}
                      size="xs"
                      variant={selected ? "default" : "outline"}
                      onClick={() => {
                        if (box.environmentId) {
                          lifecycle.setPreferredHarnessHostId(box.environmentId);
                        }
                      }}
                    >
                      {box.label}
                    </Button>
                  );
                })}
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-2">
            <div className="text-sm font-medium">Default execution environment</div>
            <RadioGroup
              value={where === "here" ? "here" : defaultExecutionTarget}
              onValueChange={(value) => {
                if (value === "here") {
                  lifecycle.setWhereAgentsRun("here");
                  return;
                }
                lifecycle.setWhereAgentsRun("cloud");
                lifecycle.setDefaultExecutionTarget(
                  value === "cloud" || value === "ask"
                    ? (value as DefaultExecutionTarget)
                    : "local",
                );
              }}
              className="gap-2"
            >
              <Choice
                value="local"
                title="Always this computer (recommended)"
                detail={
                  thisMacId
                    ? "Agents sign in once in your cloud; every command and file edit runs locally on this computer."
                    : "Agents sign in once in your cloud; connect this computer in 1 click to execute commands locally."
                }
                on={where === "cloud" && defaultExecutionTarget === "local"}
              />
              <Choice
                value="cloud"
                title="Cloud computer"
                detail="Run both agents and commands inside your Uno cloud computer."
                on={where === "cloud" && defaultExecutionTarget === "cloud"}
              />
              <Choice
                value="ask"
                title="Choose per chat"
                detail="Pick this computer or a cloud computer whenever you start a new chat."
                on={where === "cloud" && defaultExecutionTarget === "ask"}
              />
              {desktop ? (
                <Choice
                  value="here"
                  title="Run harnesses locally on this computer"
                  detail="Offline fallback: agents and AI sign-ins run directly on this machine."
                  on={where === "here"}
                />
              ) : null}
            </RadioGroup>
          </div>

          <div className="flex items-start justify-between gap-4 rounded-xl border border-border/70 p-3">
            <div className="flex flex-col gap-0.5">
              <div className="text-sm font-medium">Auto-offload chats to the cloud on sleep</div>
              <div className="text-xs text-muted-foreground">
                Off by default. When turned on, closing this computer automatically hands active
                local chats over to your cloud computer so work continues uninterrupted.
              </div>
            </div>
            <Switch
              checked={autoOffloadToCloud}
              onCheckedChange={lifecycle.setAutoOffloadToCloud}
              aria-label="Auto-offload chats to the cloud on sleep"
              data-testid="lc-auto-offload-toggle"
            />
          </div>
        </div>
      ) : null}
    </SettingsSection>
  );
}
