/**
 * Shared sub-navigation bar for Settings → AI Providers:
 *  - Providers      (/settings/ai)            — default! Claude, ChatGPT, Antigravity, Grok, Bedrock, API keys & multi-connections
 *  - Models & Chats (/settings/ai?tab=models) — Default model, routing rules, new-chat access & prompt suggestions
 *  - Skills         (/settings/skills)        — Reusable task playbooks
 *
 * Putting Providers first ensures AI provider setup is immediately visible
 * above the fold instead of buried under model routing rules.
 *
 * @module components/settings/AiSubNav
 */
import { useLocation, useNavigate } from "@tanstack/react-router";
import { BookOpenIcon, PlugIcon, SlidersHorizontalIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { SIMPLE_SETTINGS_PATHS } from "./settingsNavGroups";

export type AiSettingsTab = "providers" | "models" | "skills";

const AI_TABS = [
  {
    id: "providers" as const,
    label: "Providers",
    icon: PlugIcon,
    testId: "ai-tab-providers",
  },
  {
    id: "models" as const,
    label: "Models & Chats",
    icon: SlidersHorizontalIcon,
    testId: "ai-tab-models",
  },
  {
    id: "skills" as const,
    label: "Skills",
    icon: BookOpenIcon,
    testId: "ai-tab-skills",
  },
] as const;

export function AiSubNav({ activeTab }: { readonly activeTab?: AiSettingsTab }) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();

  const current: AiSettingsTab =
    activeTab ?? (pathname === SIMPLE_SETTINGS_PATHS.skills ? "skills" : "providers");

  const selectTab = (tab: AiSettingsTab) => {
    if (tab === "skills") {
      void navigate({
        to: SIMPLE_SETTINGS_PATHS.skills,
        search: (previous) => {
          const { aiTab: _omit, ...rest } = previous;
          return rest;
        },
        replace: true,
      });
      return;
    }
    void navigate({
      to: SIMPLE_SETTINGS_PATHS.ai,
      search: (previous) => {
        const { aiTab: _omit, ...rest } = previous;
        return tab === "models" ? { ...rest, aiTab: "models" } : rest;
      },
      replace: true,
    });
  };

  return (
    <nav
      aria-label="AI Providers sections"
      data-testid="ai-sub-nav"
      className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border/80 bg-muted/35 p-1"
    >
      {AI_TABS.map((tab) => {
        const Icon = tab.icon;
        const active = current === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            aria-current={active ? "page" : undefined}
            data-testid={tab.testId}
            onClick={() => selectTab(tab.id)}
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
