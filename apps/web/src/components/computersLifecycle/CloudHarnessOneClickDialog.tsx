/**
 * One-click setup for the transitional hybrid architecture (0.0.208):
 *   - Harness host lives in the person's Uno cloud computer (sign in to
 *     Gemini / Antigravity / Claude / Codex / Uno AI once — no local network
 *     hassle, no local agent installs).
 *   - Execution environment defaults to THIS computer via `uno-connect`
 *     (`workspace_*` MCP tools), so all commands and files run locally.
 */
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2Icon, CloudIcon, LaptopIcon, Loader2Icon, SparklesIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { lifecycleBackend } from "../../computersLifecycle/backend";
import { useComputersLifecycleDesktop } from "../../computersLifecycle/desktop";
import { setLifecycleDeviceOverride } from "../../computersLifecycle/flag";
import { lifecycle, useLifecycle } from "../../computersLifecycle/store";
import {
  errorText,
  useCloudHarnessHosts,
  useComputersHostId,
  useOwnComputers,
  useSetComputerPurpose,
} from "../../computersLifecycle/useComputers";
import { useEnvironmentProviders } from "../../environments/settings/serverSettings";
import { useRefreshMyComputers } from "../../localComputer/useMyComputers";
import { cn } from "../../lib/utils";
import { HarnessSetupList } from "../harness/HarnessSetupList";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { useThisMacComputerId, useThisMacHelper } from "./WhereAgentsRun";

function StepCard(props: {
  readonly stepNumber: number;
  readonly title: string;
  readonly description: string;
  readonly done: boolean;
  readonly icon: React.ReactNode;
  readonly children?: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-3 rounded-xl border p-3.5 transition-colors",
        props.done ? "border-emerald-500/35 bg-emerald-500/5" : "border-border/80 bg-card",
      )}
    >
      <div className="flex items-start gap-3">
        <span
          className={cn(
            "grid size-8 shrink-0 place-items-center rounded-lg",
            props.done
              ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
              : "bg-muted text-muted-foreground",
          )}
        >
          {props.done ? <CheckCircle2Icon className="size-4" /> : props.icon}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              Step {props.stepNumber}
            </span>
            <span className="text-sm font-medium">{props.title}</span>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">{props.description}</p>
        </div>
      </div>
      {props.children ? <div className="pl-11">{props.children}</div> : null}
    </div>
  );
}

export function CloudHarnessOneClickDialog() {
  const open = useLifecycle((state) => state.oneClickSetupOpen);
  const desktop = useComputersLifecycleDesktop();
  const hostId = useComputersHostId();
  const cloudHosts = useCloudHarnessHosts();
  const { computers: own } = useOwnComputers();
  const helper = useThisMacHelper();
  const thisMacId = useThisMacComputerId();
  const setPurpose = useSetComputerPurpose();
  const refreshMyComputers = useRefreshMyComputers();
  const queryClient = useQueryClient();
  const cloudProviders = useEnvironmentProviders(hostId);

  const [connectingLocal, setConnectingLocal] = useState(false);

  const activeCloudHost = useMemo(
    () => cloudHosts.find((row) => row.environmentId === hostId) ?? null,
    [cloudHosts, hostId],
  );
  const thisMac = useMemo(
    () => (thisMacId ? (own.find((entry) => entry.id === thisMacId) ?? null) : null),
    [own, thisMacId],
  );
  const localReady = thisMac !== null && thisMac.purpose === "full";
  const hasReadyCloudProvider = useMemo(
    () => cloudProviders.some((provider) => provider.status === "ready"),
    [cloudProviders],
  );

  const connectThisComputerInOneClick = async () => {
    if (hostId === null) {
      lifecycle.openCloud();
      return;
    }
    setConnectingLocal(true);
    try {
      setLifecycleDeviceOverride(true);
      let computerId = thisMacId;
      if (computerId === null) {
        if (!lifecycleBackend.canInstallHere()) {
          lifecycle.closeOneClickSetup();
          lifecycle.openOwn();
          return;
        }
        computerId = await lifecycleBackend.installHere(hostId);
        await Promise.all([
          refreshMyComputers(),
          queryClient.invalidateQueries({ queryKey: ["computers", "this-mac-helper"] }),
        ]);
      }
      await setPurpose(computerId, "full");
      lifecycle.setWhereAgentsRun("cloud");
      lifecycle.setDefaultExecutionTarget("local");
      lifecycle.setThisMacPrompt("done");
      toastManager.add({
        type: "success",
        title: "This computer is ready for local execution",
        description: "Agents stay in your cloud; commands and files run locally here.",
      });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: errorText(cause, "Couldn't connect this computer. Try again."),
      });
    } finally {
      setConnectingLocal(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) lifecycle.closeOneClickSetup();
      }}
    >
      <DialogPopup className="max-w-xl" data-testid="lc-one-click-setup">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg">
            <SparklesIcon className="size-4 text-primary" />
            Cloud AI, local execution — 1-click setup
          </DialogTitle>
          <DialogDescription>
            Sign in to Gemini, Claude, Codex or Uno AI once in your cloud — no local agent installs
            or network setup. All commands and files still run locally on this computer by default.
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="flex max-h-[68vh] flex-col gap-3 overflow-y-auto">
          <StepCard
            stepNumber={1}
            title={activeCloudHost ? `Cloud host: ${activeCloudHost.label}` : "Add a cloud host"}
            description={
              activeCloudHost
                ? "Your AI accounts live here, with reliable network access and automatic sync."
                : "Create or connect an Uno cloud computer to hold your AI sign-ins."
            }
            done={activeCloudHost !== null}
            icon={<CloudIcon className="size-4" />}
          >
            <div className="flex flex-wrap items-center gap-2">
              {cloudHosts.length > 1 ? (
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
              <Button
                size="xs"
                variant={activeCloudHost ? "ghost" : "default"}
                onClick={() => {
                  lifecycle.closeOneClickSetup();
                  lifecycle.openCloud();
                }}
              >
                {activeCloudHost ? "Add another cloud host" : "Add cloud computer"}
              </Button>
            </div>
          </StepCard>

          <StepCard
            stepNumber={2}
            title={
              localReady
                ? `${thisMac?.name ?? helper.name ?? "This computer"} executes commands locally`
                : "Connect this computer (1 click)"
            }
            description={
              localReady
                ? "Default execution environment is set to this computer. Switch to cloud anytime."
                : desktop
                  ? "Installs the lightweight Uno Connect helper without a terminal and sets local execution as default."
                  : "Link your laptop or desktop so cloud agents run commands on your files."
            }
            done={localReady}
            icon={<LaptopIcon className="size-4" />}
          >
            {!localReady ? (
              <Button
                size="sm"
                disabled={connectingLocal || activeCloudHost === null}
                onClick={() => void connectThisComputerInOneClick()}
                data-testid="lc-one-click-connect-local"
              >
                {connectingLocal ? <Loader2Icon className="size-3.5 animate-spin" /> : null}
                {connectingLocal
                  ? "Setting up this computer…"
                  : thisMacId !== null
                    ? "Enable local execution by default"
                    : "Connect this computer in 1 click"}
              </Button>
            ) : null}
          </StepCard>

          <StepCard
            stepNumber={3}
            title={
              hasReadyCloudProvider
                ? "AI account connected in the cloud"
                : "Sign in to your AI account once"
            }
            description={
              activeCloudHost
                ? `Sign in directly on ${activeCloudHost.label} — works for Antigravity (Gemini), Claude Code, Codex, OpenCode and Uno AI.`
                : "Finish Step 1 first to sign in to your AI accounts in the cloud."
            }
            done={hasReadyCloudProvider}
            icon={<SparklesIcon className="size-4" />}
          >
            {hostId !== null ? (
              <div className="mt-1">
                <HarnessSetupList providers={cloudProviders} environmentId={hostId} />
              </div>
            ) : null}
          </StepCard>
        </DialogPanel>

        <DialogFooter variant="bare">
          <Button
            variant="ghost"
            onClick={lifecycle.closeOneClickSetup}
            data-testid="lc-one-click-later"
          >
            Close
          </Button>
          <Button
            onClick={() => {
              setLifecycleDeviceOverride(true);
              lifecycle.setWhereAgentsRun("cloud");
              lifecycle.setDefaultExecutionTarget("local");
              lifecycle.closeOneClickSetup();
            }}
            data-testid="lc-one-click-done"
          >
            {localReady && hasReadyCloudProvider ? "Start working" : "Save defaults"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
