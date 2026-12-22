import { useEffect, useState } from "react";
import { useDevMode } from "../../devMode";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import type { DesktopUno2State } from "@t3tools/contracts";
import { readPrimaryEnvironmentDescriptor } from "../../environments/primary";
import { selectEnvironmentState, useStore } from "../../store";

function RestartNotice({ restart }: { restart: () => void }) {
  const count = useStore((state) => {
    const id = readPrimaryEnvironmentDescriptor()?.environmentId;
    if (!id) return 0;
    const sessions = selectEnvironmentState(state, id).threadSessionById;
    return Object.values(sessions).filter(
      (session) =>
        session &&
        (session.orchestrationStatus === "running" ||
          session.orchestrationStatus === "starting" ||
          session.activeTurnId),
    ).length;
  });
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        Restart Uno Work to apply
        {count > 0 ? (
          <p className="text-muted-foreground">
            {count === 1
              ? "1 chat is working — it goes on by itself after the restart"
              : `${count} chats are working — they go on by themselves after the restart`}
          </p>
        ) : null}
      </div>
      <Button size="xs" variant="outline" onClick={restart} data-testid="uno2-restart">
        Restart now
      </Button>
    </div>
  );
}

export function Uno2SwitchRow() {
  const devMode = useDevMode();
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge?.uno2;
  const [state, setState] = useState<DesktopUno2State | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!bridge || !devMode) return;
    let cancelled = false;
    void (async () => {
      const next = await bridge.getState();
      const visible = next.restartRequired || next.lastError || (await bridge.getEligibility());
      if (!cancelled) setState(visible ? next : null);
    })().catch(() => {
      if (!cancelled) setState(null);
    });
    return () => {
      cancelled = true;
    };
  }, [bridge, devMode]);
  if (!bridge || !devMode || !state) return null;
  const save = async (enabled: boolean) => {
    setSaving(true);
    setError(null);
    try {
      setState(await bridge.setEnabled(enabled));
    } catch {
      setError("Could not save the change. Check your access and try again.");
    } finally {
      setSaving(false);
    }
  };
  // lastError is saved from an earlier session: classic runs now and nothing is
  // failing, so it reads as history, not as an alert.
  const note = error ? (
    <p role="alert" className="text-destructive">
      {error}
    </p>
  ) : state.lastError ? (
    <p className="text-muted-foreground" data-testid="uno2-last-failure">
      {state.enabled
        ? state.lastError
        : `Turned off earlier: ${state.lastError} Turn it on to try again.`}
    </p>
  ) : null;
  return (
    <SettingsRow
      title="Uno Work 2.0"
      description="You can switch back in Settings → Advanced."
      control={
        <Switch
          checked={state.enabled}
          disabled={saving}
          onCheckedChange={(checked) => void save(checked)}
          aria-label="Uno Work 2.0"
          data-testid="uno2-switch-toggle"
        />
      }
    >
      {note || (state.restartRequired && !saving) ? (
        <div className="space-y-2 pt-2 pb-4 text-xs">
          {state.restartRequired && !saving ? (
            <RestartNotice
              restart={() =>
                void bridge.restart().catch(() => setError("Could not restart Uno Work."))
              }
            />
          ) : null}
          {note}
        </div>
      ) : null}
    </SettingsRow>
  );
}
