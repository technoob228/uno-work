import { AlertTriangle, CloudIcon, Loader2, SparklesIcon } from "lucide-react";
import { useCallback, useState } from "react";

import { ProviderDriverKind } from "@t3tools/contracts";

import { lifecycle } from "~/computersLifecycle/store";
import { useServerProviders } from "~/rpc/serverState";
import { useDesktopUnoCodeInstallState } from "~/lib/desktopUnoCodeReactQuery";
import { plainExplanation } from "../../../plainLanguage";
import { Explain } from "../../Explain";
import { Button } from "../../ui/button";
import { toastManager } from "../../ui/toast";
import { HarnessSetupList } from "../../harness/HarnessSetupList";
import { HARNESS_INSTALL_LINKS, openInstallDocs } from "../harnessInstallLinks";
import { StepEyebrow, StepLead, StepTitle } from "./stepShared";

const UNO_DRIVER = ProviderDriverKind.make("uno");

export function HarnessesStep() {
  const providers = useServerProviders();
  const unoCodeQuery = useDesktopUnoCodeInstallState();
  const unoStatus = unoCodeQuery.data?.status ?? "idle";
  const unoFailed = unoCodeQuery.data?.status === "failed" ? unoCodeQuery.data : null;
  const unoError = unoFailed?.error ?? null;
  const unoWillRetry = unoFailed?.willRetry ?? false;
  const [isRetryingUno, setIsRetryingUno] = useState(false);

  const handleRetryUno = useCallback(() => {
    const bridge = window.desktopBridge;
    if (!bridge || typeof bridge.retryUnoCodeInstall !== "function") return;
    setIsRetryingUno(true);
    void bridge
      .retryUnoCodeInstall()
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: "Could not start install",
          description: error instanceof Error ? error.message : "Install request failed.",
        });
      })
      .finally(() => {
        setIsRetryingUno(false);
      });
  }, []);

  return (
    <div>
      <StepEyebrow>Bring your AI</StepEyebrow>
      <StepTitle>
        <span className="inline-flex items-center gap-3">
          Pick your agents
          <Explain term="agent" technical className="size-6 [&_svg]:size-5" />
        </span>
      </StepTitle>
      <StepLead>
        An agent is {plainExplanation("agent").replace(/\.$/u, "").toLowerCase()} — Claude, Codex,
        Uno and others. Uno Work finds the ones already installed and signed in on this computer.
        Anything missing you can install right here, no terminal, and sign in with your own account
        or an API key.
      </StepLead>

      <div className="mt-5 max-w-2xl rounded-xl border border-primary/30 bg-primary/5 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary">
              <CloudIcon className="size-4" />
            </span>
            <div>
              <div className="text-sm font-semibold">
                Easiest setup: sign in once in your Uno cloud
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                No local agent installs or VPN/proxy setup needed — your Gemini, Claude, Codex or
                Uno AI accounts stay in the cloud while every command runs locally on this computer.
              </p>
            </div>
          </div>
          <Button
            size="sm"
            onClick={lifecycle.openOneClickSetup}
            data-testid="onboarding-one-click-cloud-setup"
          >
            <SparklesIcon className="size-3.5" />
            1-click setup
          </Button>
        </div>
      </div>

      <div className="mt-5 max-w-2xl">
        <HarnessSetupList
          providers={providers}
          renderRowExtra={(driver) => {
            // Uno Code is bundled: the desktop shell installs it, so the row
            // offers a retry rather than the generic Install button.
            if (driver === UNO_DRIVER) {
              if (unoStatus === "installing") {
                return (
                  <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                    <Loader2 className="size-3 animate-spin" />
                    Installing Uno Code…
                  </span>
                );
              }
              if (unoStatus === "failed") {
                return (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={isRetryingUno}
                    className="border-amber-500/50 text-amber-700 dark:text-amber-300"
                    onClick={handleRetryUno}
                  >
                    <AlertTriangle className="mr-1 size-3" />
                    Retry
                  </Button>
                );
              }
              return null;
            }

            const url = HARNESS_INSTALL_LINKS[driver];
            if (!url) return null;
            return (
              <button
                type="button"
                onClick={() => openInstallDocs(url)}
                className="text-[11px] text-muted-foreground underline-offset-2 hover:underline"
              >
                Docs
              </button>
            );
          }}
        />
      </div>

      {unoError ? (
        <p className="mt-3 max-w-2xl text-xs text-amber-700 dark:text-amber-300">
          Uno Code didn’t install: {unoError}{" "}
          {unoWillRetry
            ? "Retrying automatically — you can keep going."
            : "You can continue onboarding — set it up later in Settings."}
        </p>
      ) : null}
      <p className="mt-4 text-xs text-muted-foreground">
        Switch between agents any time from the model picker in a chat — no lock-in.
      </p>
    </div>
  );
}
