/**
 * Gives the app commands their hands: routes, the panel, the bot's documents
 * and the document open on screen. Mounted once in the app shell (2.0).
 *
 * Document editing commands exist only while a document is on screen; without
 * one, "новый абзац" is not a command at all and goes to the brain as words.
 *
 * @module appCommands/AppCommandRuntime
 */
import { navPlace } from "@t3tools/shared/appCommands";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { botPanelThreadId } from "../components/uno2/useBotWorkspacePanel";
import { makeBotDocFile, useOptionalPreviewPane } from "../components/preview/PreviewPaneContext";
import {
  applyDocumentEdit,
  flushDocument,
  getLiveDocumentContent,
  useDocumentBufferStore,
} from "../documentBuffer/documentBufferStore";
import { applyDocumentOps } from "../documentBuffer/documentOps";
import {
  activeLiveDocument,
  deleteLast,
  heading,
  newParagraph,
  subscribeLiveDocuments,
  withUndo,
} from "../documentBuffer/liveDocumentEditor";
import { useBotReviewPanelStore } from "../uno2/botReviewPanelStore";
import { getSharedFluidBotsClient } from "../uno2/fluidBotsClient";
import { ownStorage } from "../uno2/ownStorage";
import type { BotDoc, BotDocSummary, BotProfile } from "../uno2/types";
import { LAST_BOT_STORAGE_KEY, uno2QueryKeys } from "../uno2/useUno2Data";
import { botIdFromPathname } from "../uno2/workHotkeys";
import {
  type AppCommandHandler,
  type AppCommandOutcome,
  registerAppCommandHandler,
  setCurrentAppCommandBot,
} from "./commandBus";
import { useDocumentDictationStore } from "./documentDictationStore";
import { CommandToastHost } from "./commandToast";
import { answerPillCommand, setGrammarContextProvider } from "./spokenPhrase";

function lastBotId(): string | null {
  try {
    return ownStorage()?.getItem(LAST_BOT_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

function quoted(text: string): string {
  const short = text.length > 48 ? `${text.slice(0, 47)}…` : text;
  return `“${short}”`;
}

const NO_DOCUMENT: AppCommandOutcome = { ok: false, reason: "Open a document first" };

/** The document editing commands, live only while a document is on screen. */
function registerDocumentCommands(): () => void {
  const editing: Array<[Parameters<typeof registerAppCommandHandler>[0], AppCommandHandler]> = [
    [
      "doc.new_paragraph",
      () => {
        const doc = activeLiveDocument();
        if (!doc) return NO_DOCUMENT;
        return { ok: true, summary: "new paragraph", ...withUndo(doc, () => newParagraph(doc)) };
      },
    ],
    [
      "doc.heading",
      (args) => {
        const doc = activeLiveDocument();
        if (!doc) return NO_DOCUMENT;
        const text = String(args["text"] ?? "").trim();
        if (!text) return { ok: false, reason: "No heading text" };
        const level = typeof args["level"] === "number" ? args["level"] : 2;
        return {
          ok: true,
          summary: `heading → ${quoted(text)}`,
          ...withUndo(doc, () => heading(doc, text, level)),
        };
      },
    ],
    [
      "doc.delete_last",
      (args) => {
        const doc = activeLiveDocument();
        if (!doc) return NO_DOCUMENT;
        const unit =
          args["unit"] === "word" || args["unit"] === "paragraph" ? args["unit"] : "sentence";
        let deleted = false;
        const pair = withUndo(doc, () => {
          deleted = deleteLast(doc, unit);
        });
        if (!deleted) return { ok: false, reason: `No ${unit} to delete` };
        return { ok: true, summary: `deleted the last ${unit}`, ...pair };
      },
    ],
    [
      "doc.mark_version",
      async () => {
        const doc = activeLiveDocument();
        if (!doc?.docId) return NO_DOCUMENT;
        const saved = await flushDocument(doc.docId, { reason: "voice-save" });
        if (!saved) {
          const entry = useDocumentBufferStore.getState().entries[doc.docId];
          return { ok: false, reason: entry?.errorMessage ?? "Couldn't save" };
        }
        return { ok: true, summary: `saved ${quoted(doc.title.replace(/^Contents of /, ""))}` };
      },
    ],
    [
      "doc.dictate",
      (args) => {
        const on = args["on"] !== false;
        if (on && !activeLiveDocument()) return NO_DOCUMENT;
        useDocumentDictationStore.getState().setWanted(on);
        return { ok: true, summary: on ? "dictation on" : "dictation off" };
      },
    ],
    ["doc.insert", (args) => blockOps(args, "insert_after")],
    ["doc.replace_block", (args) => blockOps(args, "replace")],
  ];
  const unregister = editing.map(([id, handler]) => registerAppCommandHandler(id, handler));
  return () => {
    for (const stop of unregister) stop();
  };
}

function blockOps(
  args: Readonly<Record<string, unknown>>,
  op: "insert_after" | "replace",
): AppCommandOutcome {
  const doc = activeLiveDocument();
  if (!doc?.docId) return NO_DOCUMENT;
  const markdown = String(args["content"] ?? "");
  const block = Number(op === "insert_after" ? (args["after_block"] ?? -1) : args["block"]);
  if (!Number.isFinite(block)) return { ok: false, reason: "No block number" };
  const baseRevision =
    typeof args["base_revision"] === "number" ? (args["base_revision"] as number) : null;
  const before = getLiveDocumentContent(doc.docId);
  const result = applyDocumentOps(doc.docId, [{ op, block, markdown }], { baseRevision });
  if (!result.ok) return { ok: false, reason: result.message };
  const docId = doc.docId;
  return {
    ok: true,
    summary: op === "replace" ? `replaced block ${block}` : `inserted after block ${block}`,
    ...(before !== null
      ? {
          // One operation: the whole text before it is the way back.
          undo: () => {
            applyDocumentEdit(docId, before);
          },
        }
      : {}),
  };
}

export function AppCommandRuntime() {
  const router = useRouter();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const queryClient = useQueryClient();
  const pane = useOptionalPreviewPane();
  const paneRef = useRef(pane);
  paneRef.current = pane;
  const pathRef = useRef(pathname);
  pathRef.current = pathname;

  const routeBot = botIdFromPathname(pathname);
  const currentBot = routeBot ?? lastBotId();
  const botRef = useRef(currentBot);
  botRef.current = currentBot;
  useEffect(() => setCurrentAppCommandBot(currentBot), [currentBot]);

  // The Quick Bar heard an exact command: this window runs it (places, panel, the open document).
  useEffect(() => window.desktopBridge?.summon?.onAppCommand?.(answerPillCommand), []);

  // Names the grammar may hear: the person's bots and the current bot's documents.
  useEffect(() => {
    setGrammarContextProvider(() => {
      const bots = queryClient.getQueryData<readonly BotProfile[]>(uno2QueryKeys.bots) ?? [];
      const botId = botRef.current;
      const docs = botId
        ? (queryClient.getQueryData<readonly BotDocSummary[]>(uno2QueryKeys.botDocs(botId)) ?? [])
        : [];
      return {
        botNames: bots.map((bot) => ({ id: bot.id, name: bot.name })),
        recentDocs: docs.map((doc) => ({ id: doc.id, title: doc.title })),
      };
    });
  }, [queryClient]);

  // Routes, the panel, the bot's documents.
  useEffect(() => {
    const go = (path: string) => {
      void router.navigate({ to: path as "/" });
    };
    const back = (path: string) => () => go(path);
    const botTarget = (botId: string) => ({
      projectKey: botPanelThreadId(botId),
      threadId: botPanelThreadId(botId),
    });

    const openBotDoc = (doc: BotDoc) => {
      const current = paneRef.current;
      if (!current) return false;
      current.openFileForTarget(botTarget(doc.bot_id), "chat", makeBotDocFile(doc), "person");
      return true;
    };

    const ensureBotView = (botId: string) => {
      if (botIdFromPathname(pathRef.current) !== botId) go(`/bots/${encodeURIComponent(botId)}`);
    };

    const unregister = [
      registerAppCommandHandler("nav.open", (args) => {
        const place = navPlace(String(args["place"] ?? ""));
        if (!place) return { ok: false, reason: "Unknown place" };
        const from = pathRef.current;
        if (place.id === "board") {
          const botId = botRef.current;
          if (botId) ensureBotView(botId);
          else go("/bots");
          useBotReviewPanelStore.getState().openReview({ openedPane: !paneRef.current?.open });
          return {
            ok: true,
            summary: "board",
            undo: () => {
              useBotReviewPanelStore.getState().closeReview();
              if (pathRef.current !== from) go(from);
            },
          };
        }
        go(place.path);
        return { ok: true, summary: place.title, undo: back(from) };
      }),
      registerAppCommandHandler("nav.bot", (args) => {
        const botId = String(args["bot"] ?? "");
        if (!botId) return { ok: false, reason: "Which bot?" };
        const from = pathRef.current;
        const bots = queryClient.getQueryData<readonly BotProfile[]>(uno2QueryKeys.bots) ?? [];
        const name = bots.find((bot) => bot.id === botId)?.name ?? "bot";
        go(`/bots/${encodeURIComponent(botId)}`);
        return { ok: true, summary: name, undo: back(from) };
      }),
      registerAppCommandHandler("panel.close", () => {
        const current = paneRef.current;
        if (!current) return { ok: false, reason: "No panel here" };
        if (!current.open) return { ok: true, summary: "panel closed" };
        current.setOpen(false);
        return {
          ok: true,
          summary: "panel closed",
          undo: () => paneRef.current?.setOpen(true),
          redo: () => paneRef.current?.setOpen(false),
        };
      }),
      registerAppCommandHandler("panel.open", (args) => {
        const current = paneRef.current;
        if (!current) return { ok: false, reason: "No panel here" };
        const object = typeof args["object"] === "string" ? args["object"].trim() : "";
        const wasOpen = current.open;
        if (/^https?:\/\//.test(object)) {
          const botId = botRef.current;
          if (botId) current.openUrlForTarget(botTarget(botId), "chat", object, "person");
          else current.openUrl(object);
        } else {
          current.setOpen(true);
        }
        return {
          ok: true,
          summary: object ? `opened ${quoted(object)}` : "panel open",
          undo: () => paneRef.current?.setOpen(wasOpen),
        };
      }),
      registerAppCommandHandler("browser.open", (args) => {
        const current = paneRef.current;
        const url = String(args["url"] ?? "");
        if (!current || !/^https?:\/\//.test(url)) return { ok: false, reason: "No address" };
        const wasOpen = current.open;
        const botId = botRef.current;
        if (botId) current.openUrlForTarget(botTarget(botId), "chat", url, "person");
        else current.openUrl(url);
        let host = url;
        try {
          host = new URL(url).hostname;
        } catch {
          // keep the address
        }
        return {
          ok: true,
          summary: `opened ${host}`,
          undo: () => paneRef.current?.setOpen(wasOpen),
        };
      }),
      registerAppCommandHandler("doc.new", async (args, context) => {
        // The bot the person is talking to (the quick bar's), else the open one, else the first.
        const botId =
          context.botId ??
          botRef.current ??
          queryClient.getQueryData<readonly BotProfile[]>(uno2QueryKeys.bots)?.[0]?.id ??
          null;
        if (!botId) return { ok: false, reason: "No bot to keep the document" };
        const title = String(args["title"] ?? "").trim() || "Untitled";
        ensureBotView(botId);
        const doc = await getSharedFluidBotsClient().createDoc(botId, {
          title: `${title}.md`,
          kind: "markdown",
          content: `# ${title}\n\n`,
          updated_by: "user",
        });
        queryClient.setQueryData(uno2QueryKeys.botDoc(botId, doc.id), doc);
        void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botDocs(botId) });
        if (!openBotDoc(doc)) return { ok: false, reason: "No panel here" };
        return {
          ok: true,
          summary: `new document ${quoted(title)}`,
          brainPanel: {
            source: "bot_doc",
            doc_id: doc.id,
            title: doc.title,
            kind: "markdown",
            content_excerpt: doc.content,
          },
        };
      }),
      registerAppCommandHandler("doc.open", async (args) => {
        const botId = botRef.current;
        const docId = String(args["doc"] ?? "");
        if (!botId || !docId) return { ok: false, reason: "Which document?" };
        ensureBotView(botId);
        const doc = await queryClient.fetchQuery({
          queryKey: uno2QueryKeys.botDoc(botId, docId),
          queryFn: () => getSharedFluidBotsClient().getDoc(botId, docId),
          staleTime: 10_000,
        });
        if (!openBotDoc(doc)) return { ok: false, reason: "No panel here" };
        return { ok: true, summary: `opened ${quoted(doc.title.replace(/\.md$/i, ""))}` };
      }),
    ];
    return () => {
      for (const stop of unregister) stop();
    };
  }, [queryClient, router]);

  // Editing commands follow the document on screen.
  const hasLiveDocument = useSyncExternalStore(
    subscribeLiveDocuments,
    () => activeLiveDocument() !== null,
    () => false,
  );
  useEffect(() => (hasLiveDocument ? registerDocumentCommands() : undefined), [hasLiveDocument]);

  // "Done: … · Undo" at the top centre, clear of the document panel.
  return <CommandToastHost />;
}
