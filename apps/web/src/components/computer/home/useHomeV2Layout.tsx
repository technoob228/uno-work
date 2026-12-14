/**
 * Work 2.0 Home's customizable part from the account's `ui.home`
 * (uno2/homeBlocksSync.ts): which sections show, the widget grid (built-in
 * widgets, this computer's app widgets, bots' pinned docs) and what
 * Customize → Add widget offers. The classic Home keeps its per-device
 * layout and never calls this.
 */
import { FileTextIcon, ListChecksIcon, MessageCircleQuestionIcon, PinIcon } from "lucide-react";
import { useMemo, type ReactNode } from "react";

import { BotDocKindIcon } from "../../uno2/BotDynamicBlocks";
import { HomeBotDocOpen, HomeBotDocWidget } from "../../../blocks/BotDocBlocks";
import { botDocWorkspaceBlock, useCatalogBotDocs } from "../../../blocks/catalog";
import { HomePinnedAction, HomePinnedWidget } from "../../../blocks/PinnedBlock";
import { HOME_PINNED_BLOCK_ID, useHomeBlocks, type HomeEntry } from "../../../uno2/homeBlocksSync";
import {
  appIdOfBlock,
  isAppWidgetBlockId,
  isHomeFixedBlockId,
  type HomeBlockId,
  type HomeLayoutAction,
} from "./homeLayout";
import type { AddWidgetExtraRow, HomeGridAction, WidgetMeta } from "./HomeWidgets";

type GridEntry = Extract<HomeEntry, { kind: "widget" | "bot-doc" | "pinned" }>;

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
}) {
  const { deviceBlocks, available, widgetAppIds, metaOf, render } = input;
  const home = useHomeBlocks(deviceBlocks);
  const docs = useCatalogBotDocs({ enabled: input.enabled });

  const grid = useMemo(() => {
    const byId = new Map<string, GridEntry>();
    for (const entry of home.entries) {
      if (entry.kind === "bot-doc" || entry.kind === "pinned") byId.set(entry.block.id, entry);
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
    if (entry.kind === "pinned")
      return { body: <HomePinnedWidget />, action: <HomePinnedAction /> };
    return {
      body: <HomeBotDocWidget block={entry.block} />,
      action: <HomeBotDocOpen block={entry.block} />,
    };
  };

  const gridDispatch = (action: HomeGridAction<string>) => {
    if (action.type === "move") home.move(action.from, action.to);
    else home.remove(action.id);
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
  const extraRows: AddWidgetExtraRow[] = [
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
    grid: { ids: gridIds, metaOf: gridMetaOf, render: gridRender, dispatch: gridDispatch },
    dialog: {
      blocks: onHome,
      available: dialogAvailable,
      dispatch: dialogDispatch,
      extraRows,
    },
  };
}
