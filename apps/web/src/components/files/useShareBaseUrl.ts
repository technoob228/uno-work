/**
 * Where share links live: the computer's own public address
 * (`https://<computer>.app.uno4.dev`), which reaches this daemon without a
 * login and wakes a sleeping computer. A laptop running Uno Work has no public
 * address, so its links only work where that laptop is reachable — the share
 * dialog says so instead of handing out a link that won't open.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQuery } from "@tanstack/react-query";

import { isPrimaryEnvironmentId } from "../../environments/http/target";
import { getEnvironmentHttpBaseUrl } from "../../environments/runtime/catalog";
import { isWorkProxyHost } from "../../hooks/useDirectMachineAddress";
import { computerStateQueryOptions } from "../computer/computerQueries";

export interface ShareBase {
  /** Origin to put in front of `/s/<token>`, or null while unknown. */
  readonly origin: string | null;
  /** True for the computer's public address; false for a local/LAN one. */
  readonly isPublic: boolean;
  /** Do its links open from the internet; null while that isn't known. */
  readonly reachable: boolean | null;
}

function originOf(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value.includes("://") ? value : `https://${value}`).origin;
  } catch {
    return null;
  }
}

export function useShareBaseUrl(environmentId: EnvironmentId | null): ShareBase {
  const { data: computer, isSuccess } = useQuery(computerStateQueryOptions(environmentId, null));
  const address = computer?.own ? originOf(computer.box?.address) : null;
  const at = (origin: string | null, isPublic: boolean): ShareBase => ({
    origin,
    isPublic,
    reachable: isPublic ? true : origin !== null && isSuccess ? false : null,
  });
  if (address) return at(address, true);
  if (environmentId === null) return at(null, false);
  if (isPrimaryEnvironmentId(environmentId) && typeof window !== "undefined") {
    const origin = window.location.origin;
    // Behind the app.uno4.work proxy the page origin needs a console login.
    if (isWorkProxyHost(origin)) return at(null, false);
    return at(origin, origin.startsWith("https://") && origin.includes(".app.uno4.dev"));
  }
  const saved = originOf(getEnvironmentHttpBaseUrl(environmentId));
  return at(saved, saved?.includes(".app.uno4.dev") ?? false);
}

export function shareUrl(base: ShareBase, urlPath: string): string | null {
  return base.origin ? `${base.origin}${urlPath}` : null;
}
