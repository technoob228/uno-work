import { useEffect, useState } from "react";
import {
  isUno2BotsProbeEligible,
  UNO2_FIRST_ENABLE_QUERY_PARAM,
  UNO2_WEB_BOTS_PROBE_PATH,
} from "@t3tools/shared/uno2Eligibility";

import { accountTransport } from "../../account/unoAccount";
import { useDevMode } from "../../devMode";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";

let cachedWebBotsEligible: boolean | null = null;
let inFlightWebBotsProbe: Promise<boolean> | null = null;

async function probeWebBotsEligibility(): Promise<boolean> {
  if (accountTransport() !== "work-proxy") {
    return false;
  }
  if (cachedWebBotsEligible !== null) {
    return cachedWebBotsEligible;
  }
  if (inFlightWebBotsProbe !== null) {
    return inFlightWebBotsProbe;
  }
  const job: Promise<boolean> = (async () => {
    try {
      const response = await fetch(UNO2_WEB_BOTS_PROBE_PATH, {
        method: "GET",
        credentials: "same-origin",
        headers: { "X-Uno-Account": "1" },
      });
      const eligible = isUno2BotsProbeEligible({
        status: response.status,
        contentType: response.headers.get("content-type"),
      });
      cachedWebBotsEligible = eligible;
      return eligible;
    } catch {
      return false;
    }
  })().finally(() => {
    if (inFlightWebBotsProbe === job) {
      inFlightWebBotsProbe = null;
    }
  });
  inFlightWebBotsProbe = job;
  return job;
}

interface WebUno2Status {
  readonly enabled?: boolean;
  readonly forceEligible?: boolean;
  readonly hasClient2?: boolean;
}

async function resolveUno2SwitchState(): Promise<{ eligible: boolean; enabled: boolean }> {
  const desktopUno2 = window.desktopBridge?.uno2;
  if (desktopUno2) {
    const eligible = desktopUno2.getEligibility ? await desktopUno2.getEligibility() : false;
    if (!eligible) return { eligible: false, enabled: false };
    const enabled = await desktopUno2.getEnabled();
    return { eligible: true, enabled };
  }

  try {
    const statusResponse = await fetch("/api/uno2/status", { credentials: "same-origin" });
    if (!statusResponse.ok) return { eligible: false, enabled: false };
    const status = (await statusResponse.json()) as WebUno2Status;
    if (status.hasClient2 !== true) return { eligible: false, enabled: false };
    const eligible = status.forceEligible === true ? true : await probeWebBotsEligibility();
    return { eligible, enabled: status.enabled === true };
  } catch {
    return { eligible: false, enabled: false };
  }
}

/**
 * Hidden Uno Work 2.0 switch in Settings → Developer → Labs.
 * Rendered only when Dev mode is enabled and the signed-in account is allowed
 * into 2.0 by the console (or forced via `UNO_WORK_ALLOW_UNO2=1`).
 */
export function Uno2SwitchRow() {
  const devMode = useDevMode();
  const [eligible, setEligible] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    if (!devMode) {
      setEligible(false);
      return;
    }
    let cancelled = false;
    void resolveUno2SwitchState().then((result) => {
      if (cancelled) return;
      setEligible(result.eligible);
      setEnabled(result.enabled);
    });
    return () => {
      cancelled = true;
    };
  }, [devMode]);

  if (!devMode || !eligible) {
    return null;
  }

  const handleToggle = async (next: boolean) => {
    if (switching) return;
    setSwitching(true);
    try {
      const desktopUno2 = window.desktopBridge?.uno2;
      if (desktopUno2) {
        const updated = await desktopUno2.setEnabled(next);
        setEnabled(updated);
        return;
      }
      const response = await fetch("/api/uno2/switch", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      if (!response.ok) {
        setSwitching(false);
        return;
      }
      const data = (await response.json()) as {
        readonly enabled?: boolean;
        readonly firstEnablePending?: boolean;
      };
      setEnabled(data.enabled === true);
      const target =
        data.enabled === true && data.firstEnablePending === true
          ? `/?${UNO2_FIRST_ENABLE_QUERY_PARAM}=1`
          : "/";
      window.location.assign(target);
    } catch {
      setSwitching(false);
    }
  };

  return (
    <SettingsRow
      title="Uno Work 2.0"
      description="Switch this window to the Uno Work 2.0 interface. Reversible anytime from Settings → Developer."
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
