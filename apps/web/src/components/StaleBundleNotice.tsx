/**
 * "A new version of Uno Work is ready · Reload" on every screen, not only in
 * a chat: the computer in use runs another Uno Work than this page
 * (staleBundle.ts decides when and what a reload does).
 */
import { RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { usePrimaryEnvironmentDescriptor } from "../environments/primary";
import {
  useSavedEnvironmentRegistryStore,
  useSavedEnvironmentRuntimeStore,
} from "../environments/runtime";
import { useFeatureFlag } from "../hooks/useFeatureFlags";
import { useServerConfig } from "../rpc/serverState";
import {
  currentStaleBundlePage,
  dismissStaleBundleNotice,
  isStaleBundleNoticeDismissed,
  resolveStaleBundleNotice,
  STALE_BUNDLE_COPY as COPY,
} from "../staleBundle";
import { useStore } from "../store";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "./ui/alert";
import { Button } from "./ui/button";

export function StaleBundleNotice() {
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  const primary = usePrimaryEnvironmentDescriptor();
  const primaryConfig = useServerConfig();
  const activeEnvironmentId = useStore((state) => state.activeEnvironmentId);
  const environmentId = activeEnvironmentId ?? primary?.environmentId ?? null;
  const record = useSavedEnvironmentRegistryStore((state) =>
    environmentId ? state.byId[environmentId] : undefined,
  );
  const runtime = useSavedEnvironmentRuntimeStore((state) =>
    environmentId ? state.byId[environmentId] : undefined,
  );
  const [laterKey, setLaterKey] = useState<string | null>(null);

  if (!environmentId) return null;
  const isPrimary = primary?.environmentId === environmentId;
  const handProtocol = isPrimary
    ? (primaryConfig?.environment.handProtocol ?? primary?.handProtocol ?? null)
    : (runtime?.serverConfig?.environment.handProtocol ??
      runtime?.descriptor?.handProtocol ??
      null);
  const notice = resolveStaleBundleNotice(currentStaleBundlePage({ cloudBotMode: unoWorkV2 }), {
    environmentId,
    isPrimary,
    unoBoxId: isPrimary
      ? (primary?.unoBoxId ?? null)
      : (record?.unoBoxId ?? runtime?.descriptor?.unoBoxId ?? null),
    // The primary's live config follows a self-update (the descriptor is
    // read once at load); others report through their runtime state.
    serverVersion: isPrimary
      ? (primaryConfig?.environment.serverVersion ?? primary?.serverVersion ?? null)
      : (runtime?.serverConfig?.environment.serverVersion ??
        runtime?.descriptor?.serverVersion ??
        null),
    handProtocol,
  });
  if (!notice || laterKey === notice.key || isStaleBundleNoticeDismissed(notice.key)) return null;

  const label = runtime?.descriptor?.label ?? record?.label ?? primary?.label ?? "This computer";
  const reload = () => {
    if (notice.reload.kind === "open") window.location.assign(notice.reload.url);
    else window.location.reload();
  };
  const later = () => {
    dismissStaleBundleNotice(notice.key);
    setLaterKey(notice.key);
  };

  const title =
    notice.kind === "protocol_incompatible"
      ? COPY.protocolIncompatibleTitle(label, notice.handProtocol ?? "unknown")
      : notice.kind === "newer"
        ? COPY.newerTitle
        : COPY.olderTitle(label, notice.serverVersion);
  const description =
    notice.kind === "protocol_incompatible"
      ? (notice.protocolWarning ?? COPY.protocolIncompatibleBody)
      : notice.kind === "newer"
        ? COPY.newerBody(notice.serverVersion)
        : COPY.olderBody;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-50 flex justify-center px-3">
      <Alert
        variant={notice.kind === "protocol_incompatible" ? "warning" : "info"}
        className="pointer-events-auto w-full max-w-md bg-popover shadow-lg"
        data-testid="stale-bundle-notice"
        role="status"
      >
        <RefreshCwIcon />
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>{description}</AlertDescription>
        <AlertAction>
          <Button size="xs" variant="ghost" onClick={later}>
            {COPY.later}
          </Button>
          <Button size="xs" onClick={reload}>
            {COPY.reload}
          </Button>
        </AlertAction>
      </Alert>
    </div>
  );
}
