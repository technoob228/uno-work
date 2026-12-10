/**
 * Shared sub-navigation bar for Settings → Browser:
 *  - Browser      (/settings/app/browser) — Profile, automation level, migration
 *  - Saved logins (/settings/vault)       — Encrypted website passwords for autofill
 *
 * @module components/settings/BrowserSubNav
 */
import { useLocation, useNavigate } from "@tanstack/react-router";
import { GlobeIcon, KeyRoundIcon } from "lucide-react";

import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { cn } from "../../lib/utils";
import { SIMPLE_SETTINGS_PATHS } from "./settingsNavGroups";

export function BrowserSubNav() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();
  const browserEnabled = useFeatureFlag("browserCompanion");
  const vaultEnabled = useFeatureFlag("vault");

  if (!browserEnabled || !vaultEnabled) return null;

  const tabs = [
    {
      label: "Browser",
      to: SIMPLE_SETTINGS_PATHS.browser,
      icon: GlobeIcon,
      testId: "browser-tab-settings",
    },
    {
      label: "Saved logins",
      to: SIMPLE_SETTINGS_PATHS.vault,
      icon: KeyRoundIcon,
      testId: "browser-tab-logins",
    },
  ] as const;

  return (
    <nav
      aria-label="Browser sections"
      data-testid="browser-sub-nav"
      className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border/80 bg-muted/35 p-1"
    >
      {tabs.map((tab) => {
        const Icon = tab.icon;
        const active = pathname === tab.to;
        return (
          <button
            key={tab.to}
            type="button"
            aria-current={active ? "page" : undefined}
            data-testid={tab.testId}
            onClick={() =>
              void navigate({ to: tab.to, search: (previous) => previous, replace: true })
            }
            className={cn(
              "inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors",
              active
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-3.5 shrink-0" />
            <span>{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
