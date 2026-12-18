/**
 * The person's sites on Uno Hosting, read by the computer's daemon
 * (`uno.sites.list`). One query for every place that lists them (Apps & sites,
 * the right panel's launcher), so they share the cache.
 */
import type { EnvironmentId, UnoWorkSite, UnoWorkSites } from "@t3tools/contracts";
import { useQuery } from "@tanstack/react-query";

import { accountRequest, accountTransport } from "../../account/unoAccount";
import { ensureEnvironmentApi } from "../../environmentApi";

const REPORT_SLUG_RE = /^r-[a-z0-9]{10}$/i;

function parseAccountWorkSites(raw: unknown): UnoWorkSites {
  const rec =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const deploys = Array.isArray(rec["deploys"]) ? rec["deploys"] : [];
  const numOrNull = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
  const strOrNull = (value: unknown): string | null =>
    typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

  const sites: UnoWorkSite[] = [];
  for (const item of deploys) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const site = item as Record<string, unknown>;
    const slug = strOrNull(site["slug"]);
    if (!slug || REPORT_SLUG_RE.test(slug)) continue;
    const customDomain = strOrNull(site["custom_domain"]);
    const rawUrl = strOrNull(site["url"]);
    sites.push({
      slug,
      url: customDomain ? `https://${customDomain}/` : (rawUrl ?? `https://${slug}.uno4.me/`),
      customDomain,
      hasPassword: site["has_password"] === true,
      sizeBytes: numOrNull(site["size_bytes"]),
      updatedAt: strOrNull(site["updated_at"]) ?? strOrNull(site["created_at"]),
    });
  }
  return {
    availability: "ok",
    sites,
    storageUsedBytes: numOrNull(rec["storage_used_bytes"]),
    storageLimitBytes: numOrNull(rec["storage_limit_bytes"]),
    message: null,
  };
}

export function useWorkSites(environmentId: EnvironmentId | null) {
  return useQuery({
    queryKey: ["uno-sites", environmentId] as const,
    queryFn: async (): Promise<UnoWorkSites> => {
      const daemonResult = environmentId
        ? await ensureEnvironmentApi(environmentId)
            .unoComputer.workSites()
            .catch(() => null)
        : null;
      if (daemonResult && daemonResult.availability === "ok") {
        return daemonResult;
      }
      if (accountTransport() !== "none") {
        try {
          return parseAccountWorkSites(await accountRequest("GET", "/api/v1/work/sites"));
        } catch {
          // Fall back to daemon's own explanation when account call fails.
        }
      }
      if (daemonResult) return daemonResult;
      return {
        availability: "unavailable",
        sites: [],
        storageUsedBytes: null,
        storageLimitBytes: null,
        message: "Uno didn't answer. Try again in a moment.",
      };
    },
    enabled: environmentId !== null || accountTransport() !== "none",
    refetchInterval: 60_000,
  });
}
