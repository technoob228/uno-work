import { useEffect, useState } from "react";

import { useDevMode } from "../../devMode";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";

/**
 * Hidden Uno Work 2.0 switch in Settings → Developer → Labs.
 * Rendered only inside the desktop app when Dev mode is enabled and the
 * signed-in account is allowed into 2.0 by the console (checked in the desktop
 * main process; hidden in web without the desktop bridge).
 */
export function Uno2SwitchRow() {
  const devMode = useDevMode();
  const [eligible, setEligible] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    const desktopUno2 = window.desktopBridge?.uno2;
    if (!devMode || !desktopUno2) {
      setEligible(false);
      setEnabled(false);
      return;
    }
    let cancelled = false;
    const refresh = async () => {
      try {
        const isEligible = desktopUno2.getEligibility
          ? (await desktopUno2.getEligibility()) === true
          : false;
        if (cancelled) return;
        if (!isEligible) {
          setEligible(false);
          setEnabled(false);
          return;
        }
        const currentEnabled = (await desktopUno2.getEnabled()) === true;
        if (cancelled) return;
        setEligible(true);
        setEnabled(currentEnabled);
      } catch {
        if (!cancelled) {
          setEligible(false);
          setEnabled(false);
        }
      }
    };
    void refresh();
    const unsubscribe = desktopUno2.onChanged?.((next) => {
      if (cancelled) return;
      setEnabled(next === true);
      if (!next) {
        void refresh();
      }
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [devMode]);

  if (!devMode || !eligible || !window.desktopBridge?.uno2) {
    return null;
  }

  const handleToggle = async (next: boolean) => {
    const desktopUno2 = window.desktopBridge?.uno2;
    if (switching || !desktopUno2) return;
    setSwitching(true);
    try {
      const updated = await desktopUno2.setEnabled(next);
      setEnabled(updated);
      if (updated !== next) {
        setSwitching(false);
      }
    } catch {
      setSwitching(false);
    }
  };

  return (
    <SettingsRow
      title="Uno Work 2.0"
      description="Switch this app to Uno Work 2.0. Reversible anytime from Settings → Developer."
      control={
        <Switch
          checked={enabled}
          disabled={switching}
          onCheckedChange={(checked) => void handleToggle(Boolean(checked))}
          aria-label="Uno Work 2.0"
          data-testid="uno2-switch-toggle"
        />
      }
    />
  );
}
