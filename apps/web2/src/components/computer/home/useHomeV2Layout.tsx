/**
 * Work 2.0 Home's customizable part from the account's `ui.home`
 * (uno2/homeBlocksSync.ts): one grid in the account's order — built-in
 * widgets, this computer's app widgets, bots' pinned docs, Home's own
 * Message and Resources blocks, and the Needs you / In progress sections
 * (14.12: blocks like the rest, so the message box can stand first) — and what
 * Customize → Add widget offers. The classic Home keeps its per-device
 * layout and never calls this.
 */
import {
  CpuIcon,
  FileTextIcon,
  ListChecksIcon,
  ListTodoIcon,
  MessageCircleQuestionIcon,
  MessageSquareIcon,
  PinIcon,
} from "lucide-react";
import { useMemo, type ReactNode } from "react";

import { BotDocKindIcon } from "../../uno2/BotDynamicBlocks";
import { HomeBotTasksWidget, HomeTasksHeaderAction } from "../../uno2/HomeBotTasksWidget";
import { HomeBotDocOpen, HomeBotDocWidget } from "../../../blocks/BotDocBlocks";
import { botDocWorkspaceBlock, useCatalogBotDocs } from "../../../blocks/catalog";
import { HomePinnedAction, HomePinnedWidget } from "../../../blocks/PinnedBlock";
import {
  HOME_PINNED_BLOCK_ID,
  homeCoreWorkspaceBlock,
  useHomeBlocks,
  type HomeCoreBlock,
  type HomeEntry,
  type HomeSection,
} from "../../../uno2/homeBlocksSync";
import {
  appIdOfBlock,
  isAppWidgetBlockId,
  isHomeFixedBlockId,
  type HomeBlockId,
  type HomeLayoutAction,
} from "./homeLayout";
import { homeBlockWidth, homeSizeForWidth, type HomeBlockWidth } from "./homeBlockSize";
import type { AddWidgetExtraRow, HomeGridAction, HomeGridSizing, WidgetMeta } from "./HomeWidgets";

type GridEntry = Extract<
  HomeEntry,
  { kind: "widget" | "bot-doc" | "pinned" | "core" | "needs-you" | "in-progress" }
>;

/**
 * The sections in the grid: bare (their own title) and gone while empty, so
 * an idle Home has no gap where they'd be; a card with × in Customize.
 */
const SECTION_META: Readonly<Record<HomeSection, WidgetMeta>> = {
  "needs-you": {
    title: "Needs you",
    description: "Questions and approvals waiting for you",
    icon: <MessageCircleQuestionIcon />,
    span: 4,
    bare: true,
    bareClassName: "empty:hidden",
  },
  "in-progress": {
    title: "In progress",
    description: "What your bots and chats are working on",
    icon: <ListChecksIcon />,
    span: 4,
    bare: true,
    // Its lists draw nothing while idle (see HomeStart's In progress).
    bareClassName:
      "hidden has-[[data-testid=home-bot-in-progress]]:flex has-[[data-testid=home-continue]]:flex",
  },
};

function isSectionEntry(
  entry: GridEntry | undefined,
): entry is Extract<GridEntry, { kind: HomeSection }> {
  return entry?.kind === "needs-you" || entry?.kind === "in-progress";
}
/** Home's own blocks as the page draws them: the message box and the computers. */
const CORE_AS_BLOCK: Readonly<Record<Exclude<HomeCoreBlock, "tasks">, HomeBlockId>> = {
  message: "composer",
  resources: "computer",
};

/** Tasks is 2.0's own: no classic widget stands behind it. A half beside Resources. */
const TASKS_META: WidgetMeta = {
  title: "Tasks",
  description: "What your bots are doing and what waits for you",
  icon: <ListTodoIcon />,
  span: 2,
};

const CORE_ADD_ROW: Readonly<
  Record<HomeCoreBlock, { readonly title: string; readonly description: string }>
> = {
  message: { title: "Message", description: "Write to your bots or start a thread" },
  resources: { title: "Resources", description: "Your computers: ready, asleep, how busy" },
  tasks: { title: "Tasks", description: TASKS_META.description },
};

export function useHomeV2Layout(input: {
  /** Work 2.0 on: the bot service is read (docs for Add widget). */
  readonly enabled: boolean;
  /** This device's own layout: what the account's `home-widgets` stands for. */
  readonly deviceBlocks: ReadonlyArray<HomeBlockId>;
  /** Built-in widgets that can show on this computer. */
  readonly available: ReadonlyArray<HomeBlockId>;
  /** This computer's app widgets, by manifest id. */
  readonly widgetAppIds: ReadonlySet<string>;
  readonly metaOf: (id: HomeBlockId) => WidgetMeta;
  readonly render: (id: HomeBlockId) => { body: ReactNode; action?: ReactNode };
  /** Needs you / In progress as Home draws them (null while there's nothing in it). */
  readonly renderSection: (section: HomeSection) => ReactNode;
}) {
  const { deviceBlocks, available, widgetAppIds, metaOf, render, renderSection } = input;
  const home = useHomeBlocks(deviceBlocks);
  const docs = useCatalogBotDocs({ enabled: input.enabled });

  const grid = useMemo(() => {
    const byId = new Map<string, GridEntry>();
    for (const entry of home.entries) {
      if (
        entry.kind === "bot-doc" ||
        entry.kind === "pinned" ||
        entry.kind === "core" ||
        entry.kind === "needs-you" ||
        entry.kind === "in-progress"
      ) {
        byId.set(entry.block.id, entry);
      }
      if (entry.kind !== "widget") continue;
      const shown = isAppWidgetBlockId(entry.widget)
        ? widgetAppIds.has(appIdOfBlock(entry.widget))
        : available.includes(entry.widget);
      if (shown) byId.set(entry.block.id, entry);
    }
    return byId;
  }, [home.entries, available, widgetAppIds]);

  const gridIds = useMemo(() => [...grid.keys()], [grid]);

  const gridMetaOf = (id: string): WidgetMeta => {
    const entry = grid.get(id);
    if (entry?.kind === "widget") return metaOf(entry.widget);
    if (entry?.kind === "core")
      return entry.core === "tasks"
        ? TASKS_META
        : entry.core === "resources"
          ? { ...metaOf("computer"), span: 2 }
          : metaOf(CORE_AS_BLOCK[entry.core]);
    if (isSectionEntry(entry)) return SECTION_META[entry.kind];
    if (entry?.kind === "pinned") {
      return {
        title: entry.block.label ?? "Pinned",
        description: "Files, folders, sites, bot docs and apps",
        icon: <PinIcon />,
        span: 4,
      };
    }
    return {
      title: entry?.block.label ?? "Doc",
      description: "A bot's doc",
      icon: <FileTextIcon />,
      span: entry?.block.size === "l" ? 4 : 2,
    };
  };

  const gridRender = (id: string): { body: ReactNode; action?: ReactNode } => {
    const entry = grid.get(id);
    if (!entry) return { body: null };
    if (entry.kind === "widget") return render(entry.widget);
    if (entry.kind === "core")
      return entry.core === "tasks"
        ? { body: <HomeBotTasksWidget />, action: <HomeTasksHeaderAction /> }
        : render(CORE_AS_BLOCK[entry.core]);
    if (isSectionEntry(entry)) return { body: renderSection(entry.kind) };
    if (entry.kind === "pinned")
      return { body: <HomePinnedWidget />, action: <HomePinnedAction /> };
    return {
      body: <HomeBotDocWidget block={entry.block} />,
      action: <HomeBotDocOpen block={entry.block} />,
    };
  };

  // Each block a half or the whole row, kept in the account (`size`).
  const sizing: HomeGridSizing<string> = {
    widthOf: (id): HomeBlockWidth => homeBlockWidth(grid.get(id)?.block.size, gridMetaOf(id).span),
    onResize: (id, width) => home.resize(id, homeSizeForWidth(width)),
  };

  const gridDispatch = (action: HomeGridAction<string>) => {
    if (action.type === "move") home.move(action.from, action.to);
    // Home's own blocks are hidden, not removed: removed, they'd come back on top.
    // A section is hidden in place too: Add widget brings it back where it was.
    else {
      const entry = grid.get(action.id);
      if (entry?.kind === "core") home.hide(action.id);
      else if (isSectionEntry(entry)) home.hideSection(entry.kind);
      else home.remove(action.id);
    }
  };

  // "Add widget": the widgets not on Home (by their grid id), sections hidden, docs not pinned.
  const onHome = useMemo(() => {
    const ids: HomeBlockId[] = [];
    for (const entry of home.entries) if (entry.kind === "widget") ids.push(entry.widget);
    return ids;
  }, [home.entries]);
  const dialogAvailable = useMemo(
    () => available.filter((id) => !isHomeFixedBlockId(id) && id !== "needs-you"),
    [available],
  );
  const dialogDispatch = (action: HomeLayoutAction) => {
    if (action.type === "add") home.addWidget(action.id, metaOf(action.id).title);
    else if (action.type === "reset") home.reset();
  };
  const pinnedDocs = new Set(
    home.blocks.flatMap((block) =>
      block.type === "bot-doc" && !block.hidden ? [block.id, block.doc_id ?? ""] : [],
    ),
  );
  const pinnedShown = home.entries.some((entry) => entry.kind === "pinned");
  const coreShown = new Set(
    home.entries.flatMap((entry) => (entry.kind === "core" ? [entry.core] : [])),
  );
  const extraRows: AddWidgetExtraRow[] = [
    ...(["message", "resources", "tasks"] as const)
      .filter((core) => !coreShown.has(core))
      .map((core) => ({
        key: `core-${core}`,
        icon:
          core === "message" ? (
            <MessageSquareIcon />
          ) : core === "tasks" ? (
            <ListTodoIcon />
          ) : (
            <CpuIcon />
          ),
        title: CORE_ADD_ROW[core].title,
        description: CORE_ADD_ROW[core].description,
        onAdd: () => home.add(homeCoreWorkspaceBlock(core)),
        testId: `add-home-${core}`,
      })),
    ...(pinnedShown
      ? []
      : [
          {
            key: "pinned",
            icon: <PinIcon />,
            title: "Pinned",
            description: "Files, folders, sites, bot docs and apps, one click away",
            onAdd: () => home.add({ id: HOME_PINNED_BLOCK_ID, type: "pinned", label: "Pinned" }),
            testId: "add-home-pinned",
          },
        ]),
    ...(home.needsYouShown
      ? []
      : [
          {
            key: "needs-you",
            icon: <MessageCircleQuestionIcon />,
            title: "Needs you",
            description: "Questions and approvals waiting for you",
            onAdd: () => home.showSection("needs-you"),
            testId: "add-home-needs-you",
          },
        ]),
    ...(home.inProgressShown
      ? []
      : [
          {
            key: "in-progress",
            icon: <ListChecksIcon />,
            title: "In progress",
            description: "What your bots and chats are working on",
            onAdd: () => home.showSection("in-progress"),
            testId: "add-home-in-progress",
          },
        ]),
    ...docs
      .filter((item) => !pinnedDocs.has(item.blockId) && !pinnedDocs.has(item.doc.id))
      .map((item) => ({
        key: item.blockId,
        icon: <BotDocKindIcon kind={item.doc.kind} />,
        title: item.doc.title,
        description: `${item.doc.kind === "html" ? "A live page" : "A doc"} by ${item.botName}`,
        onAdd: () => home.add({ ...botDocWorkspaceBlock(item), size: "m" }),
        testId: `add-home-doc-${item.doc.id}`,
      })),
  ];

  return {
    needsYouShown: home.needsYouShown,
    inProgressShown: home.inProgressShown,
    hideInProgress: () => home.hideSection("in-progress"),
    showInProgress: () => home.showSection("in-progress"),
    reset: home.reset,
    grid: {
      ids: gridIds,
      metaOf: gridMetaOf,
      render: gridRender,
      dispatch: gridDispatch,
      sizing,
    },
    dialog: {
      blocks: onHome,
      available: dialogAvailable,
      dispatch: dialogDispatch,
      extraRows,
    },
  };
}
