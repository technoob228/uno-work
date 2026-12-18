/**
 * Who can open a site, the same pill everywhere a site is listed: "Live"
 * (anyone with the link), "Password" with a lock, or "People" (only the
 * listed emails and company domains; the tooltip says who).
 */
import type { UnoWorkSite } from "@t3tools/contracts";
import { LockIcon, UsersIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { siteStatus, siteStatusTitle } from "./sitesModel";

export function SiteStatusPill({
  site,
  className,
}: {
  site: { readonly hasPassword: boolean; readonly access?: UnoWorkSite["access"] };
  className?: string;
}) {
  const status = siteStatus(site);
  return (
    <span
      data-testid="site-status"
      title={siteStatusTitle(site)}
      className={cn(
        "flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium",
        status.locked
          ? "bg-muted text-muted-foreground"
          : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
        className,
      )}
    >
      {status.label === "People" ? (
        <UsersIcon className="size-3 shrink-0" />
      ) : status.locked ? (
        <LockIcon className="size-3 shrink-0" />
      ) : null}
      {status.label}
    </span>
  );
}
