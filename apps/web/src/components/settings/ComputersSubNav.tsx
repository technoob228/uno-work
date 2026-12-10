/**
 * Shared sub-navigation bar for the unified Computers section:
 *  - This computer     (/settings/computer)
 *  - All computers     (/settings/workspace)
 *  - Local access      (/settings/my-computer)
 *  - Cloud permissions (/settings/computer-access)
 *
 * Replaces four confusingly overlapping sidebar entries ("Computer",
 * "My computer", "My machines", "Computer access") with one clean Computers
 * destination.
 *
 * @module components/settings/ComputersSubNav
 */
import { useLocation, useNavigate } from "@tanstack/react-router";
import { LaptopIcon, LayersIcon, MonitorIcon, ShieldCheckIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { SIMPLE_SETTINGS_PATHS } from "./settingsNavGroups";

const COMPUTERS_TABS = [
  {
    label: "This computer",
    to: SIMPLE_SETTINGS_PATHS.computer,
    icon: MonitorIcon,
    testId: "computers-tab-this",
  },
  {
    label: "All computers",
    to: SIMPLE_SETTINGS_PATHS.workspace,
    icon: LayersIcon,
    testId: "computers-tab-all",
  },
  {
    label: "Local access",
    to: SIMPLE_SETTINGS_PATHS.myComputer,
    icon: LaptopIcon,
    testId: "computers-tab-local",
  },
  {
    label: "Cloud permissions",
    to: SIMPLE_SETTINGS_PATHS.computerAccess,
    icon: ShieldCheckIcon,
    testId: "computers-tab-access",
  },
] as const;

export function ComputersSubNav() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();

  return (
    <nav
      aria-label="Computers sections"
      data-testid="computers-sub-nav"
      className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border/80 bg-muted/35 p-1"
    >
      {COMPUTERS_TABS.map((tab) => {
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
