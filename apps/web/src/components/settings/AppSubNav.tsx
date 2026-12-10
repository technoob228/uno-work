/**
 * Shared sub-navigation bar for Settings → App:
 *  - Appearance (/settings/app/general) — Theme, sidebar, notifications, updates, About
 *  - Keyboard   (/settings/keyboard)    — Keyboard shortcuts
 *
 * @module components/settings/AppSubNav
 */
import { useLocation, useNavigate } from "@tanstack/react-router";
import { KeyboardIcon, Settings2Icon } from "lucide-react";

import { cn } from "../../lib/utils";
import { SIMPLE_SETTINGS_PATHS } from "./settingsNavGroups";

const APP_TABS = [
  {
    label: "Appearance",
    to: SIMPLE_SETTINGS_PATHS.appGeneral,
    icon: Settings2Icon,
    testId: "app-tab-appearance",
  },
  {
    label: "Keyboard",
    to: SIMPLE_SETTINGS_PATHS.keyboard,
    icon: KeyboardIcon,
    testId: "app-tab-keyboard",
  },
] as const;

export function AppSubNav() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();

  return (
    <nav
      aria-label="App sections"
      data-testid="app-sub-nav"
      className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border/80 bg-muted/35 p-1"
    >
      {APP_TABS.map((tab) => {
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
