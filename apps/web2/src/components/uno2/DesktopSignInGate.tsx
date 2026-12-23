/**
 * Single-screen Uno sign-in gate for desktop Work 2.0 test/stage builds.
 *
 * Keeps demo data off by default: before signing in, the person sees one calm
 * screen with one standard browser sign-in button and lands directly in
 * Uno Work 2.0 right after.
 *
 * @module components/uno2/DesktopSignInGate
 */
import { useQueryClient } from "@tanstack/react-query";
import { LogInIcon } from "lucide-react";
import { useState } from "react";

import { refreshAccountQueries } from "../../account/unoAccount";
import { isElectron } from "../../env";
import { useUpdateSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { samplesOnly } from "../../uno2/sampleData";
import { PrimaryButton } from "./uno2Layout";

export const DESKTOP_ACCOUNT_STATUS_QUERY_KEY = ["account", "desktop-status"] as const;

/**
 * Desktop stage sign-in gate stays off in `?demo=1` tabs so samples never read
 * the desktop Uno account or cover themselves with a sign-in screen.
 */
export function shouldUseDesktopStageSignInGate(input: {
  readonly isElectron: boolean;
  readonly stageChannel: boolean;
  readonly hasDesktopAccount: boolean;
  readonly pathname?: string;
}): boolean {
  if (samplesOnly()) return false;
  if (!input.isElectron || !input.stageChannel || !input.hasDesktopAccount) return false;
  return input.pathname !== "/summon" && input.pathname !== "/pair";
}

export function DesktopSignInGate(props: { readonly onSignedIn?: () => void }) {
  const queryClient = useQueryClient();
  const { updateSettings } = useUpdateSettings();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSignIn = async () => {
    const bridge = window.desktopBridge?.unoAccount;
    if (!bridge || busy) return;
    setBusy(true);
    setError(null);
    try {
      const status = await bridge.signIn();
      if (status.signedIn) {
        await updateSettings({ onboardingCompleted: true, machineOnboarded: true });
        await refreshAccountQueries(queryClient, "signed-in");
        props.onSignedIn?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't finish signing in. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="flex min-h-dvh flex-col bg-background text-foreground"
      data-testid="desktop-sign-in-gate"
    >
      <div className={cn("h-12 shrink-0", isElectron && "drag-region")} />
      <main className="flex flex-1 items-center justify-center px-6 pb-16">
        <div className="flex w-full max-w-[380px] flex-col gap-5 rounded-xl border border-border bg-card p-6 text-card-foreground">
          <div className="flex flex-col gap-1.5">
            <h1 className="text-lg font-semibold tracking-[-0.01em] text-foreground">
              Sign in to Uno
            </h1>
            <p className="text-sm text-muted-foreground">
              Uno Work 2.0 with Quick Bar and voice.
            </p>
          </div>
          {error ? (
            <p className="text-xs text-muted-foreground" role="alert">
              {error}
            </p>
          ) : null}
          <PrimaryButton
            type="button"
            className="w-full justify-center"
            disabled={busy}
            data-testid="desktop-sign-in-button"
            onClick={() => void handleSignIn()}
          >
            <LogInIcon />
            {busy ? "Waiting for browser…" : "Sign in to Uno"}
          </PrimaryButton>
        </div>
      </main>
    </div>
  );
}
