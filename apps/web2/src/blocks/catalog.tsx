/**
 * What each built-in sidebar block is called and does (the edit frame and the
 * block catalog), and the two other sources of blocks: apps' live widgets
 * (manifest `widget`, every connected computer) and bots' cloud docs.
 * Adapted from T55 (`demo/blocks-layout-1120`) to the account-wide workspace
 * UI (WORKSPACE_CUSTOMIZATION_SPEC.md).
 *
 * @module blocks/catalog
 */
import type { EnvironmentId, UnoMachineApp } from "@t3tools/contracts";
import { useQueries } from "@tanstack/react-query";
import {
  BotIcon,
  HouseIcon,
  InboxIcon,
  LayoutGridIcon,
  MessagesSquareIcon,
  PinIcon,
} from "lucide-react";
import { useMemo, type ReactNode } from "react";

import { MACHINE_APPS_OTHER_COMPUTERS_MS, machineAppsQueryOptions } from "../components/computer/computerQueries";
import { isBrowserOnMachine, machineAppOpenUrl } from "../components/computer/programModel";
import type { PinnableApp } from "../components/preview/previewPinTarget";
import {
  useConnectedSidebarDComputers,
  useSidebarDComputers,
} from "../components/sidebar/SidebarDComputers";
import type { BotDocSummary, WorkspaceBlock, WorkspaceBlockType } from "../uno2/types";
import { useAllBotDocs, useFluidBots } from "../uno2/useUno2Data";
import { botDocBlockId, widgetBlockId, widgetRefOf } from "../uno2/workspaceUiModel";

/** The block types Work itself draws (not an app's widget, a doc or a link). */
export type BuiltInSidebarBlockType = Extract<
  WorkspaceBlockType,
  "places" | "bots" | "needs-you" | "threads" | "apps" | "pinned"
>;

export interface BuiltInBlockInfo {
  readonly title: string;
  readonly hint: string;
  readonly icon: ReactNode;
}

export const BUILT_IN_SIDEBAR_INFO: Readonly<Record<BuiltInSidebarBlockType, BuiltInBlockInfo>> = {
  places: { title: "Places", hint: "Home, Apps and Files", icon: <HouseIcon /> },
  bots: { title: "Bots", hint: "Your cloud bots and live tasks", icon: <BotIcon /> },
  "needs-you": {
    title: "Needs you",
    hint: "Waiting questions and approvals right here",
    icon: <InboxIcon />,
  },
  threads: {
    title: "Threads",
    hint: "Direct coding sessions on your computers",
    icon: <MessagesSquareIcon />,
  },
  apps: { title: "Apps", hint: "Quick shortcuts to running apps", icon: <LayoutGridIcon /> },
  pinned: {
    title: "Pinned",
    hint: "Files, folders, sites, bot docs and apps",
    icon: <PinIcon />,
  },
};

/** In the catalog's order. */
export const BUILT_IN_SIDEBAR_TYPES: readonly BuiltInSidebarBlockType[] = [
  "places",
  "bots",
  "needs-you",
  "threads",
  "apps",
  "pinned",
];

export function isBuiltInSidebarType(type: WorkspaceBlockType): type is BuiltInSidebarBlockType {
  return (BUILT_IN_SIDEBAR_TYPES as readonly string[]).includes(type);
}

/** A built-in block as the sidebar stores it (its type is its id). */
export function builtInSidebarBlock(type: BuiltInSidebarBlockType): WorkspaceBlock {
  return { id: type, type, label: BUILT_IN_SIDEBAR_INFO[type].title };
}

// ── Apps' widgets ────────────────────────────────────────────────────────────

export interface WidgetApp {
  readonly blockId: string;
  readonly environmentId: EnvironmentId;
  readonly computer: string;
  /** The computer is an Uno cloud computer (its localhost is never this device's). */
  readonly cloud: boolean;
  readonly app: UnoMachineApp;
}

/**
 * Every app on every connected computer the workspace knows. Uses the
 * surrounding `SidebarDComputersProvider` when present and falls back to
 * `useSidebarDComputers()` so callers outside `<ThreadSidebar>` (such as
 * `Uno2SidebarRail` and Home widgets) see the same running apps and icons.
 */
export function useConnectedMachineApps(): ReadonlyArray<WidgetApp> {
  const providedComputers = useConnectedSidebarDComputers();
  const discoveredComputers = useSidebarDComputers();
  const computers = providedComputers.length > 0 ? providedComputers : discoveredComputers;
  const connected = useMemo(
    () => computers.filter((computer) => computer.environmentId !== null),
    [computers],
  );
  return useQueries({
    queries: connected.map((computer) =>
      machineAppsQueryOptions(computer.environmentId as EnvironmentId, true, MACHINE_APPS_OTHER_COMPUTERS_MS),
    ),
    combine: (results) => {
      const out: WidgetApp[] = [];
      results.forEach((result, index) => {
        const computer = connected[index];
        if (!computer?.environmentId) return;
        for (const app of result.data?.apps ?? []) {
          out.push({
            blockId: widgetBlockId(computer.environmentId, app.id),
            environmentId: computer.environmentId as EnvironmentId,
            computer: computer.label,
            cloud: computer.cloud === true,
            app,
          });
        }
      });
      return out;
    },
  });
}

/** The address an app opens at here (a cloud computer's localhost is never this device's). */
export function liveAppUrl(item: WidgetApp): string | null {
  const onMachine =
    typeof window !== "undefined" && isBrowserOnMachine(window.location.hostname) && !item.cloud;
  return machineAppOpenUrl(item.app, onMachine);
}

/** Connected apps as the panel's Pin button matches a tab's address against them. */
export function usePinnableApps(): ReadonlyArray<PinnableApp> {
  const apps = useConnectedMachineApps();
  return useMemo(
    () =>
      apps.map((item) => ({
        appId: item.app.id,
        environmentId: item.environmentId,
        url: liveAppUrl(item),
      })),
    [apps],
  );
}

/** Every app with a widget (manifest `widget`) on every connected computer. */
export function useWidgetApps(): ReadonlyArray<WidgetApp> {
  const apps = useConnectedMachineApps();
  return useMemo(() => apps.filter((item) => Boolean(item.app.widget)), [apps]);
}

/** The app a `widget` block shows (its `env_id` + `app_id`, or its id), when its computer is here. */
export function widgetAppOf(
  apps: ReadonlyArray<WidgetApp>,
  block: WorkspaceBlock,
): WidgetApp | null {
  const ref = widgetRefOf(block);
  if (!ref) return null;
  return apps.find((item) => item.environmentId === ref.envId && item.app.id === ref.appId) ?? null;
}

/** A widget block for the sidebar: small apps start at S, the rest at M. */
export function widgetWorkspaceBlock(item: WidgetApp): WorkspaceBlock {
  return {
    id: item.blockId,
    type: "widget",
    label: item.app.widget?.title ?? item.app.name,
    env_id: item.environmentId,
    app_id: item.app.id,
    size: item.app.widget?.size === "small" ? "s" : "m",
  };
}

// ── Bots' docs ───────────────────────────────────────────────────────────────

export interface CatalogBotDoc {
  readonly botId: string;
  readonly botName: string;
  readonly doc: BotDocSummary;
  readonly blockId: string;
}

/** Every bot's docs in one list, newest first: what can be pinned to the sidebar or Home. */
export function useCatalogBotDocs(
  options: { readonly enabled?: boolean } = {},
): ReadonlyArray<CatalogBotDoc> {
  const { bots } = useFluidBots({ enabled: options.enabled ?? true });
  const docsQuery = useAllBotDocs(bots);
  return useMemo(() => {
    const out: CatalogBotDoc[] = [];
    for (const group of docsQuery.data ?? []) {
      for (const doc of group.docs) {
        out.push({
          botId: group.bot.id,
          botName: group.bot.name,
          doc,
          blockId: botDocBlockId(group.bot.id, doc.id),
        });
      }
    }
    return out.toSorted(
      (a, b) =>
        (Date.parse(b.doc.updated_at) || 0) - (Date.parse(a.doc.updated_at) || 0) ||
        a.doc.title.localeCompare(b.doc.title),
    );
  }, [docsQuery.data]);
}

/** A pinned doc: a live page (HTML) starts at M, other docs as a one-line shortcut. */
export function botDocWorkspaceBlock(item: CatalogBotDoc): WorkspaceBlock {
  return {
    id: item.blockId,
    type: "bot-doc",
    label: item.doc.title,
    bot_id: item.botId,
    doc_id: item.doc.id,
    size: item.doc.kind === "html" ? "m" : "s",
  };
}
