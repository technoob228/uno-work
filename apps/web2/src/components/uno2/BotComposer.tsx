/**
 * The bot composer: an auto-growing textarea (Enter sends, Shift+Enter adds a
 * line, ↑/↓ recalls prompt history) with a quiet footer — attach a text file
 * (click, paste, or drag-and-drop), voice dictation with failed-clip retry,
 * and Send (with spinner while in flight while still allowing follow-up sends
 * for Single-Flight 202 queuing).
 *
 * While a doc, file or page is open in the right panel, one quiet line says
 * the bot sees it ("Working on: …", × detaches).
 *
 * @module components/uno2/BotComposer
 */
import {
  ArrowUpIcon,
  FileTextIcon,
  LoaderCircleIcon,
  MicIcon,
  PanelRightIcon,
  PaperclipIcon,
  QuoteIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import {
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { EnvironmentId } from "@t3tools/contracts";

import { type DictationDraft, resolveDictationInsert } from "../../hooks/dictationDraft";
import {
  isChatVoiceCommand,
  isSpokenStop,
  routeSpokenPhrase,
} from "../../appCommands/spokenPhrase";
import { isDictationSupported } from "../../hooks/useDictation";
import { useLiveDictationDraft } from "../../hooks/useLiveDictationDraft";
import { appendQuotesToPrompt, type ChatQuote, quoteSummary } from "../../lib/chatQuotes";
import { cn, randomUUID } from "../../lib/utils";
import { realRawMediaWriterDeps } from "../../mediaCapture/rawMediaRuntime";
import { appendVoiceRecordingsToPrompt } from "../../mediaCapture/voiceRecording";
import { VoiceRecordingChips } from "../../mediaCapture/VoiceRecordingChips";
import { EMPTY_VOICE_CLIPS, useVoiceRecordingStore } from "../../mediaCapture/voiceRecordingStore";
import { saveVoiceMessage, voiceMessageClips } from "../../mediaCapture/heldVoice";
import { useComposerDictation } from "../../mediaCapture/useComposerDictation";
import { holdReloadUntil } from "../../reloadHold";
import { botErrorText } from "../../uno2/botErrorText";
import {
  createSendQueue,
  type OutgoingBotMessage,
  previewWithFiles,
} from "../../uno2/outgoingBotMessage";
import {
  homeRecordingPrefill,
  homeSendCheck,
  recordingGoesNow,
} from "../../screenRecording/homeRecording";
import { useRecordingBox } from "../../screenRecording/RecordingAutoSend";
import { RecordButton, screenRecordingAvailable } from "../../screenRecording/RecordButton";
import { RecordingComposerCard } from "../../screenRecording/RecordingCards";
import { appendRecordingToPrompt } from "../../screenRecording/recordingLogic";
import { recordingFrameAttachments, withFramesSent } from "../../screenRecording/frameAttachments";
import { useScreenRecordingStore } from "../../screenRecording/recordingStore";
import type { BotProfile } from "../../uno2/types";
import { useWorkHotkeyDictation } from "../../uno2/useWorkHotkeyDictation";
import {
  buildComposerPromptHistoryEntries,
  type ComposerPromptHistoryMessage,
  type ComposerPromptHistoryPosition,
  isCaretOnPromptEdge,
  stepComposerPromptHistory,
} from "../chat/composerPromptHistory";
import {
  acceptsChatDrop,
  botComposerDropKey,
  chatTranscriptFile,
  type ComposerDrop,
  readComposerDrop,
  useComposerDropStore,
} from "../chat/chatDrop";
import { filesForChat } from "../files2/moveByDrag";
import { showDictationError } from "../chat/DictationRetry";
import { toastManager } from "../ui/toast";
import { useComposerEyes } from "./useComposerEyes";
import { useWorkspaceEnvironmentId } from "./WorkspaceComputerControls";
import { BotAttachmentChips } from "./BotAttachmentChips";
import {
  appendImagesToMessage,
  isAttachableImageFile,
  type SavedBotImage,
  saveRecordingFrames,
} from "./botComposerImages";
import { useBoxFiles } from "./botBoxFiles";
import { savedAttachments, useBotAttachments } from "./useBotAttachments";

export interface ComposerAttachment {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly content: string;
}

export const MAX_ATTACHMENT_BYTES = 200_000;

const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "markdown",
  "json",
  "yaml",
  "yml",
  "toml",
  "csv",
  "tsv",
  "log",
  "xml",
  "html",
  "css",
  "scss",
  "js",
  "jsx",
  "ts",
  "tsx",
  "mjs",
  "cjs",
  "py",
  "go",
  "rs",
  "rb",
  "java",
  "kt",
  "swift",
  "c",
  "h",
  "cpp",
  "hpp",
  "sh",
  "bash",
  "zsh",
  "fish",
  "sql",
  "ini",
  "conf",
  "cfg",
  "env",
  "svelte",
  "vue",
  "graphql",
  "proto",
  "tf",
  "hcl",
  "nix",
  "lua",
  "zig",
]);

const TEXT_FILENAMES = new Set([
  "dockerfile",
  "makefile",
  "gnumakefile",
  "readme",
  "license",
  "licence",
  "procfile",
  "gemfile",
  "rakefile",
  "vagrantfile",
  "jenkinsfile",
  "brewfile",
  "justfile",
  "caddyfile",
  ".env",
  ".gitignore",
  ".gitattributes",
  ".dockerignore",
  ".editorconfig",
  ".npmrc",
  ".prettierrc",
  ".eslintrc",
  ".bashrc",
  ".zshrc",
  ".profile",
]);

const TEXT_MIME_TYPES = new Set([
  "application/json",
  "application/xml",
  "application/javascript",
  "application/typescript",
  "application/x-yaml",
  "application/yaml",
  "application/toml",
  "application/sql",
  "application/x-sh",
]);

/** Text, code and Markdown files only — never binaries (even extensionless ones named `ts` or `go`). */
export function isAttachableTextFile(file: {
  readonly name: string;
  readonly type: string;
}): boolean {
  const mime = file.type.toLowerCase().split(";")[0]?.trim() ?? "";
  if (mime.startsWith("text/") || TEXT_MIME_TYPES.has(mime)) return true;

  const base = (file.name.split(/[\\/]/).at(-1) ?? "").trim().toLowerCase();
  if (!base) return false;
  if (TEXT_FILENAMES.has(base) || base.startsWith(".env.")) return true;

  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return false;
  const ext = base.slice(dot + 1);
  return TEXT_EXTENSIONS.has(ext);
}

/** The message as sent: the text, then each file as a fenced block under its name. */
export function composeMessageWithAttachments(
  text: string,
  attachments: readonly ComposerAttachment[],
): string {
  const blocks = attachments.map((file) => {
    const dot = file.name.lastIndexOf(".");
    const lang = dot > 0 && dot < file.name.length - 1 ? file.name.slice(dot + 1) : "";
    const fence = file.content.includes("```") ? "~~~" : "```";
    return `**${file.name}**\n${fence}${lang}\n${file.content.replace(/\n+$/, "")}\n${fence}`;
  });
  return [text.trim(), ...blocks].filter(Boolean).join("\n\n");
}

/** A few first messages that fit this bot, shown only in an empty conversation. */
export function starterPromptsFor(
  bot: Pick<BotProfile, "name" | "projects" | "id">,
): readonly string[] {
  const project = bot.projects.find((slug) => slug !== "*");
  const prompts = [
    "What's on your plate right now?",
    project ? `Summarize what changed in ${project} this week` : "Summarize what you did today",
    "Remember that I prefer short answers",
  ];
  if (bot.id === "uno") prompts[0] = "Remind me tomorrow at 10:00 to check the digest";
  return prompts;
}

function formatSize(bytes: number): string {
  return bytes < 1_024 ? `${bytes} B` : `${Math.round(bytes / 1_024)} KB`;
}

/** What the composer says the bot sees on the right; × sends without it. */
export interface ComposerActivePanel {
  readonly title: string;
  readonly kind?: string;
  readonly onDetach: () => void;
}

function ActivePanelStrip(props: { readonly panel: ComposerActivePanel }) {
  return (
    <div
      className="flex h-8 items-center gap-1.5 px-3.5 pt-2 text-xs"
      data-testid="bot-panel-context"
    >
      <PanelRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="shrink-0 text-muted-foreground">Working on:</span>
      <span className="min-w-0 truncate font-medium text-foreground">{props.panel.title}</span>
      <button
        type="button"
        onClick={props.panel.onDetach}
        aria-label="Detach panel context"
        title="Send without it"
        data-testid="bot-panel-context-detach"
        className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <XIcon className="size-3" />
      </button>
    </div>
  );
}

export function BotComposer(props: {
  readonly botId?: string | undefined;
  readonly botName: string;
  readonly environmentId?: string | null | undefined;
  /** Active project cwd on the environment, if known (raw media lands in `<cwd>/.uno/media/`). */
  readonly projectCwd?: string | null | undefined;
  readonly draft: string;
  readonly onDraftChange: (draft: string) => void;
  readonly busy: boolean;
  readonly onSend: (message: OutgoingBotMessage) => Promise<boolean>;
  /** "Стоп" said into this chat: stop the bot's running work; false when nothing ran. */
  readonly onVoiceStop?: (() => boolean) | undefined;
  /** First in the footer: optional extra control. */
  readonly toolbarStart?: ReactNode;
  readonly placeholder?: string;
  /** Focus the box when it appears or switches bots. */
  readonly autoFocus?: boolean;
  /** Increment to imperatively focus the textarea (e.g. picking a starter or quote). */
  readonly focusNonce?: number;
  /** The doc / file / page open in the right panel that goes with the message. */
  readonly activePanel?: ComposerActivePanel | null;
  /** Recent conversation messages for ↑ / ↓ prompt history recall. */
  readonly promptHistoryMessages?: readonly ComposerPromptHistoryMessage[];
  /** Quoted reply passages waiting to travel with the next message. */
  readonly quotes?: readonly ChatQuote[];
  readonly onRemoveQuote?: ((id: string) => void) | undefined;
  /** When embedded inside `FullscreenChatDock`, omit the outer card border/radius. */
  readonly docked?: boolean;
  /** The bot's own chat: takes what was dropped on the bot's row in the sidebar. */
  readonly takesSidebarDrops?: boolean;
}) {
  // A bot's chat keeps its files while another one is open; Home is one box for any bot.
  const boxKey = props.takesSidebarDrops && props.botId ? `bot:${props.botId}` : "home";
  const [attachments, setAttachments] = useBoxFiles("texts", boxKey);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [dictationSupported, setDictationSupported] = useState(false);
  const [recordingSupported, setRecordingSupported] = useState(false);
  const workspaceEnvId = useWorkspaceEnvironmentId();
  const effectiveEnvId = (props.environmentId as EnvironmentId | null) ?? workspaceEnvId ?? null;
  // Pictures, and files that can't go inline: a bot message is text, so it
  // carries where on the computer they are.
  const {
    items: images,
    setItems: setImages,
    add: addSavedFiles,
    addChat,
    remove: removeImage,
  } = useBotAttachments({
    box: boxKey,
    environmentId: effectiveEnvId,
    projectCwd: props.projectCwd ?? null,
  });
  const recordingKey = props.botId ? `bot:${props.botId}` : "home:bot";
  const recording = useScreenRecordingStore((state) => state.items[recordingKey] ?? null);
  const voiceClips = useVoiceRecordingStore(
    (state) => state.items[recordingKey] ?? EMPTY_VOICE_CLIPS,
  );
  const markRecordingPrefilled = useScreenRecordingStore((state) => state.markPrefilled);
  const keepRecordingForPerson = useScreenRecordingStore((state) => state.keepForPerson);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const draftRef = useRef(props.draft);
  draftRef.current = props.draft;
  const onDraftChangeRef = useRef(props.onDraftChange);
  onDraftChangeRef.current = props.onDraftChange;
  const historyPosRef = useRef<ComposerPromptHistoryPosition | null>(null);

  const historyEntries = useMemo(
    () => buildComposerPromptHistoryEntries(props.promptHistoryMessages ?? []),
    [props.promptHistoryMessages],
  );

  useEffect(() => {
    setDictationSupported(isDictationSupported());
    setRecordingSupported(screenRecordingAvailable());
  }, []);

  const syncTextareaHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, []);

  // Grow with the text up to ~10 lines, then scroll.
  useLayoutEffect(() => {
    syncTextareaHeight();
  }, [props.draft, syncTextareaHeight]);

  // Recalculate height whenever width changes (e.g. right panel opens or resizes).
  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => syncTextareaHeight());
    observer.observe(el);
    return () => observer.disconnect();
  }, [syncTextareaHeight]);

  const { autoFocus, focusNonce } = props;
  useEffect(() => {
    if (autoFocus) textareaRef.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    if (focusNonce !== undefined && focusNonce > 0) {
      textareaRef.current?.focus();
    }
  }, [focusNonce]);

  const dictationOwner = props.botId ?? props.botName;
  const captureDictationDraft = useCallback((): DictationDraft => {
    const text = draftRef.current;
    return {
      owner: dictationOwner,
      text,
      cursor: textareaRef.current?.selectionStart ?? text.length,
    };
  }, [dictationOwner]);

  // A bot hotkey pressed inside Work: "send" means the next transcript goes out by itself.
  const takeHotkeyAutoSendRef = useRef<() => boolean>(() => false);
  const onVoiceStopRef = useRef(props.onVoiceStop);
  onVoiceStopRef.current = props.onVoiceStop;
  const hotkeyAutoSendAtRef = useRef<number | null>(null);
  const dropEyesRef = useRef<() => void>(() => undefined);

  // The words show in the box while the person speaks, as in a direct chat.
  const liveWords = useLiveDictationDraft({
    capture: captureDictationDraft,
    write: (text, caret) => {
      historyPosRef.current = null;
      draftRef.current = text;
      onDraftChangeRef.current(text);
      requestAnimationFrame(() => {
        const box = textareaRef.current;
        if (box && document.activeElement === box) box.setSelectionRange(caret, caret);
      });
    },
  });

  const voiceTarget = {
    threadKey: recordingKey,
    environmentId: effectiveEnvId,
    projectCwd: props.projectCwd ?? null,
  };
  const dictation = useComposerDictation({
    box: recordingKey,
    text: props.draft,
    saveTo: voiceTarget,
    captureDraft: captureDictationDraft,
    onLiveStart: liveWords.start,
    onLiveUpdate: liveWords.show,
    onLiveCancel: liveWords.drop,
    onTranscript: (words, captured) => {
      // "Стоп." stops what the bot is doing; with nothing running it is a reply to the bot.
      if (isSpokenStop(words) && onVoiceStopRef.current?.() === true) {
        liveWords.drop();
        takeHotkeyAutoSendRef.current();
        return false;
      }
      // "Сделай документ про…", "открой документ…", "закрой панель": done now, not typed.
      // Everything else («Файлы.», «Отмени.», «Сохрани.») is said to the bot.
      if (
        routeSpokenPhrase(words, {
          source: "voice",
          botId: props.botId ?? null,
          phraseAt: performance.now(),
          allow: isChatVoiceCommand,
        })
      ) {
        liveWords.drop();
        takeHotkeyAutoSendRef.current();
        return false;
      }
      if (liveWords.settle(words)) {
        // The box may already hold these very words: nothing changes for the effect below to see.
        if (takeHotkeyAutoSendRef.current()) requestAnimationFrame(() => void sendRef.current());
        textareaRef.current?.focus();
        return;
      }
      const result = resolveDictationInsert(captured, captureDictationDraft(), words);
      if (result.kind !== "insert") return;
      const current = draftRef.current;
      const next = current.slice(0, result.at) + result.insertion + current.slice(result.at);
      historyPosRef.current = null;
      if (takeHotkeyAutoSendRef.current()) hotkeyAutoSendAtRef.current = Date.now();
      onDraftChangeRef.current(next);
      const caret = result.at + result.insertion.length;
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(caret, caret);
      });
    },
    onError: (message, retry) => {
      dropEyesRef.current();
      showDictationError(message, retry);
    },
  });
  const eyes = useComposerEyes({ listening: dictation.state === "recording" });
  dropEyesRef.current = eyes.drop;

  const cancelDictationRef = useRef(dictation.cancel);
  cancelDictationRef.current = dictation.cancel;
  useEffect(() => () => cancelDictationRef.current(), []);

  const hotkeyDictation = useWorkHotkeyDictation({
    botId: props.botId,
    dictationState: dictation.state,
    startDictation: dictation.start,
    stopDictation: dictation.stop,
    cancelDictation: () => {
      eyes.drop();
      dictation.cancel();
    },
    focusComposer: () => textareaRef.current?.focus(),
    onEyes: eyes.onSignal,
  });
  takeHotkeyAutoSendRef.current = hotkeyDictation.takeAutoSend;

  const dictationLabel =
    dictation.state === "recording"
      ? "Stop and transcribe"
      : dictation.state === "transcribing"
        ? "Transcribing…"
        : "Dictate";

  const quotes = props.quotes ?? [];
  const hasContent =
    props.draft.trim().length > 0 ||
    attachments.length > 0 ||
    images.length > 0 ||
    quotes.length > 0 ||
    voiceClips.length > 0 ||
    voiceMessageClips(props.draft, dictation.held) > 0 ||
    recording !== null;
  // Never block Enter / follow-up sends while a previous turn is in flight: the
  // backend queues concurrent sends via Single-Flight 202.
  const canSend = hasContent;

  // Everything the message needs is taken out of the box before the first wait:
  // a second Enter finds an empty box, so one press is one message.
  const sendQueueRef = useRef(createSendQueue());
  // …even one that lands before the emptied box is drawn.
  const boxTakenRef = useRef(false);
  useLayoutEffect(() => {
    boxTakenRef.current = false;
  });
  const send = async (event?: FormEvent, words: string = props.draft) => {
    event?.preventDefault();
    if (!canSend || boxTakenRef.current) return;
    if (recording) {
      const check = homeSendCheck({
        text: words,
        attachments: attachments.length + images.length + quotes.length + voiceClips.length,
        recording,
      });
      if (check.kind === "blocked") {
        toastManager.add({ type: "info", title: check.message });
        return;
      }
    }
    historyPosRef.current = null;
    const sentImages = images;
    const sentAttachments = attachments;
    const text = composeMessageWithAttachments(words, attachments);
    const takenRecording = recording ? useScreenRecordingStore.getState().take(recordingKey) : null;
    const compose = (
      savedImages: readonly SavedBotImage[],
      savedVoice: Parameters<typeof appendVoiceRecordingsToPrompt>[1],
      forAgent = takenRecording?.forAgent ?? null,
    ) =>
      appendVoiceRecordingsToPrompt(
        appendRecordingToPrompt(
          appendQuotesToPrompt(appendImagesToMessage(text, savedImages), quotes),
          forAgent,
        ),
        savedVoice,
      );
    // What the recording showed goes as pictures: its text alone isn't the screen.
    const frames =
      takenRecording && effectiveEnvId ? recordingFrameAttachments(takenRecording.item) : [];
    saveVoiceMessage(recordingKey, words, voiceTarget);
    // Clips still being written wait under a key of their own, out of the box.
    const voiceStore = useVoiceRecordingStore.getState();
    const sentClips = voiceStore.items[recordingKey]?.length ?? 0;
    const voiceKey = sentClips > 0 ? `sending:${randomUUID()}` : null;
    if (voiceKey) voiceStore.moveTo(recordingKey, voiceKey);
    const voice: { taken: ReturnType<typeof voiceStore.take> | null } = { taken: null };

    const prepare = async (): Promise<string | null> => {
      if (voiceKey) {
        await voiceStore.waitForLocalSaves(voiceKey);
        voice.taken = voiceStore.take(voiceKey);
      }
      const savedImages = [...(await savedAttachments(sentImages))];
      if (frames.length > 0 && effectiveEnvId) {
        savedImages.push(
          ...(await saveRecordingFrames(realRawMediaWriterDeps(effectiveEnvId), {
            frames,
            projectCwd: props.projectCwd ?? null,
          })),
        );
      }
      // Only pictures, and none could be saved (each said so in a toast): nothing to send.
      const ready =
        compose(
          savedImages,
          voice.taken?.forAgent ?? [],
          takenRecording ? withFramesSent(takenRecording.forAgent, savedImages) : null,
        ).trim() || null;
      if (ready === null && voice.taken && voice.taken.items.length > 0) {
        // A clip alone that couldn't be saved goes back to the box of the bot's chat.
        voiceStore.restore(recordingKey, voice.taken.items);
        voice.taken = null;
        toastManager.add({
          type: "error",
          title: "Voice message not sent",
          description: "It couldn't be saved. Connect a computer and send it again.",
        });
      }
      return ready;
    };
    const queue = sendQueueRef.current;
    const seen = eyes.take(words);
    const message: OutgoingBotMessage =
      voiceKey || seen || sentImages.length > 0 || frames.length > 0 || queue.waiting
        ? {
            preview: previewWithFiles(compose([], []), {
              saving: sentImages,
              voiceClips: sentClips,
            }),
            typed: words,
            text: queue.add(prepare),
            ...(seen ? { seen } : {}),
          }
        : compose([], []);
    boxTakenRef.current = true;
    setAttachments([]);
    setImages([]);
    // Out of the box, and its pictures are still being saved: only then is it written down whole.
    if (typeof message !== "string") void holdReloadUntil(message.text);
    const sent = await props.onSend(message);
    if (!sent) {
      setAttachments((prev) => (prev.length === 0 ? sentAttachments : prev));
      setImages((prev) => (prev.length === 0 ? sentImages : prev));
      if (takenRecording) useScreenRecordingStore.getState().restore(takenRecording.item);
      if (voice.taken) voiceStore.restore(recordingKey, voice.taken.items);
    }
  };

  // The hotkey "send": the dictated words just landed in the draft — send them.
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    const at = hotkeyAutoSendAtRef.current;
    if (at === null) return;
    hotkeyAutoSendAtRef.current = null;
    if (Date.now() - at < 2_000) void sendRef.current();
  }, [props.draft]);

  // The recording is watched: "With the agent" sends it, otherwise its words go into the box.
  useRecordingBox(recordingKey);
  const otherContent = attachments.length + images.length + quotes.length + voiceClips.length;
  useEffect(() => {
    if (!recording) return;
    const next = recordingGoesNow(recording, { text: draftRef.current, attachments: otherContent });
    if (next.kind === "wait") return;
    if (next.kind === "send") {
      void sendRef.current(undefined, next.text);
      return;
    }
    if (next.kind === "stay") keepRecordingForPerson(recording.threadKey);
    const prefill = homeRecordingPrefill(recording, draftRef.current);
    if (!prefill.mark) return;
    markRecordingPrefilled(recording.threadKey);
    if (prefill.text !== null) onDraftChangeRef.current(prefill.text);
  }, [recording, otherContent, markRecordingPrefilled, keepRecordingForPerson]);

  const attachFiles = async (files: readonly File[]) => {
    if (files.length === 0) return;
    const accepted: ComposerAttachment[] = [];
    // A picture, a PDF, a spreadsheet, an archive or a long text: the bot opens it from the computer.
    const inline = (file: File) =>
      !isAttachableImageFile(file) &&
      isAttachableTextFile(file) &&
      file.size <= MAX_ATTACHMENT_BYTES;
    addSavedFiles(files.filter((file) => !inline(file)));
    for (const file of files.filter(inline)) {
      try {
        const content = await file.text();
        accepted.push({
          id: `${file.name}-${file.size}-${file.lastModified}`,
          name: file.name,
          size: file.size,
          content,
        });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: `Couldn't read ${file.name}`,
          description: botErrorText(error),
        });
      }
    }
    if (accepted.length > 0) {
      setAttachments((prev) => [
        ...prev.filter((item) => !accepted.some((next) => next.id === item.id)),
        ...accepted,
      ]);
    }
    textareaRef.current?.focus();
  };

  // Another chat dropped here: its transcript is saved on the computer and the
  // message says where, so a long chat costs nothing until the bot opens it.
  const attachChats = async (chats: ComposerDrop["chats"]) => {
    if (chats.length === 0) return;
    if (!effectiveEnvId) {
      toastManager.add({
        type: "error",
        title: "Couldn't attach the chat",
        description: "Connect a computer first: the chat is saved there for the bot.",
      });
      return;
    }
    await Promise.all(
      chats.map(async (chat) => {
        try {
          addChat(`chat-${chat.environmentId}-${chat.threadId}`, await chatTranscriptFile(chat));
        } catch (error) {
          toastManager.add({
            type: "error",
            title: "Couldn't read that chat",
            description: botErrorText(error),
          });
        }
      }),
    );
    textareaRef.current?.focus();
  };

  const onFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = "";
    void attachFiles(files);
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    void attachFiles(files);
  };

  const onDragOver = (event: DragEvent<HTMLFormElement>) => {
    if (!event.dataTransfer?.types || !acceptsChatDrop(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!draggingFiles) setDraggingFiles(true);
  };

  const onDrop = (event: DragEvent<HTMLFormElement>) => {
    setDraggingFiles(false);
    const drop = event.dataTransfer ? readComposerDrop(event.dataTransfer) : null;
    if (!drop) return;
    event.preventDefault();
    acceptDropRef.current(drop);
  };

  // Anywhere in the chat window, as in the old chat: a screenshot dropped on
  // the empty conversation (not exactly on this box) still lands here. A drop
  // something else took (the box itself, a panel) stays its own.
  const acceptDrop = (drop: ComposerDrop) => {
    if (drop.files.length > 0) void attachFiles(drop.files);
    if (drop.chats.length > 0) void attachChats(drop.chats);
    if (drop.computerFiles) {
      void holdReloadUntil(filesForChat(drop.computerFiles)).then((files) =>
        attachFilesRef.current(files),
      );
    }
  };
  const attachFilesRef = useRef(attachFiles);
  attachFilesRef.current = attachFiles;
  const acceptDropRef = useRef(acceptDrop);
  acceptDropRef.current = acceptDrop;
  useEffect(() => {
    const carries = (event: globalThis.DragEvent) =>
      event.dataTransfer !== null && acceptsChatDrop(event.dataTransfer);
    const onWindowDragOver = (event: globalThis.DragEvent) => {
      if (!carries(event) || event.defaultPrevented) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      setDraggingFiles(true);
    };
    // The box lights up for the whole window, and goes out when the drag leaves it or ends.
    const onWindowDragLeave = (event: globalThis.DragEvent) => {
      if (event.relatedTarget === null) setDraggingFiles(false);
    };
    const onAnyDrop = () => setDraggingFiles(false);
    const onWindowDrop = (event: globalThis.DragEvent) => {
      if (!carries(event) || event.defaultPrevented || !event.dataTransfer) return;
      const drop = readComposerDrop(event.dataTransfer);
      if (!drop) return;
      event.preventDefault();
      acceptDropRef.current(drop);
    };
    window.addEventListener("dragover", onWindowDragOver);
    window.addEventListener("drop", onWindowDrop);
    window.addEventListener("dragleave", onWindowDragLeave);
    window.addEventListener("drop", onAnyDrop, true);
    return () => {
      window.removeEventListener("dragover", onWindowDragOver);
      window.removeEventListener("drop", onWindowDrop);
      window.removeEventListener("dragleave", onWindowDragLeave);
      window.removeEventListener("drop", onAnyDrop, true);
    };
  }, []);

  const dropKey = props.takesSidebarDrops && props.botId ? botComposerDropKey(props.botId) : null;
  const hasOfferedDrop = useComposerDropStore((state) =>
    dropKey !== null ? state.pending[dropKey] !== undefined : false,
  );
  useEffect(() => {
    if (!hasOfferedDrop || dropKey === null) return;
    const drop = useComposerDropStore.getState().take(dropKey);
    if (drop) acceptDropRef.current(drop);
  }, [dropKey, hasOfferedDrop]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
      return;
    }
    if (
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      historyEntries.length > 0
    ) {
      const el = event.currentTarget;
      if (el.selectionStart !== el.selectionEnd) return;
      const edge = event.key === "ArrowUp" ? "start" : "end";
      if (!isCaretOnPromptEdge(props.draft, el.selectionStart, edge)) return;
      const step = stepComposerPromptHistory({
        direction: event.key === "ArrowUp" ? "backward" : "forward",
        entries: historyEntries,
        position: historyPosRef.current,
        currentPrompt: props.draft,
      });
      if (!step) return;
      event.preventDefault();
      historyPosRef.current = step.position;
      props.onDraftChange(step.prompt);
      const nextCaret = step.prompt.length;
      requestAnimationFrame(() => {
        textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
      });
    }
  };

  return (
    <form
      onSubmit={(event) => void send(event)}
      onDragOver={onDragOver}
      onDrop={onDrop}
      className={cn(
        props.docked
          ? "bg-transparent"
          : "rounded-2xl border border-border bg-card shadow-xs transition-colors focus-within:border-primary/40",
        draggingFiles && "border-primary/60 bg-primary/5",
      )}
      data-testid="bot-composer"
    >
      {props.activePanel ? <ActivePanelStrip panel={props.activePanel} /> : null}
      {eyes.strip}
      {recording ? (
        <div className="px-3 pt-3">
          <RecordingComposerCard item={recording} />
        </div>
      ) : null}
      {quotes.length > 0 ||
      attachments.length > 0 ||
      images.length > 0 ||
      voiceClips.length > 0 ? (
        <div
          className="flex flex-wrap items-end gap-1.5 px-3 pt-3"
          data-testid="bot-composer-attachments"
        >
          <VoiceRecordingChips threadKey={recordingKey} clips={voiceClips} />
          {quotes.map((quote) => (
            <span
              key={quote.id}
              data-testid="bot-composer-quote"
              className="inline-flex h-7 max-w-72 items-center gap-1.5 rounded-lg border border-border bg-background ps-2 pe-1 text-xs text-foreground"
            >
              <QuoteIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{quoteSummary(quote)}</span>
              {props.onRemoveQuote ? (
                <button
                  type="button"
                  aria-label="Remove quote"
                  onClick={() => props.onRemoveQuote?.(quote.id)}
                  className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <XIcon className="size-3" />
                </button>
              ) : null}
            </span>
          ))}
          <BotAttachmentChips items={images} onRemove={removeImage} />
          {attachments.map((file) => (
            <span
              key={file.id}
              className="inline-flex h-7 max-w-64 items-center gap-1.5 rounded-lg border border-border bg-background ps-2 pe-1 text-xs text-foreground"
            >
              <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{file.name}</span>
              <span className="shrink-0 text-muted-foreground">{formatSize(file.size)}</span>
              <button
                type="button"
                aria-label={`Remove ${file.name}`}
                onClick={() => setAttachments((prev) => prev.filter((item) => item.id !== file.id))}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <XIcon className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <textarea
        ref={textareaRef}
        value={props.draft}
        onChange={(event) => {
          historyPosRef.current = null;
          props.onDraftChange(event.target.value);
        }}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        placeholder={props.placeholder ?? `Message ${props.botName}`}
        rows={1}
        aria-label={`Message ${props.botName}`}
        data-testid="bot-message-input"
        className="block max-h-60 w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[15px] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/70"
      />
      <div className="flex items-center gap-1 px-2.5 pb-2.5">
        {props.toolbarStart}
        <button
          type="button"
          aria-label="Attach a file or picture"
          title="Attach a text file or picture (or drop / paste)"
          onClick={() => fileInputRef.current?.click()}
          data-testid="bot-attach-file"
          className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground"
        >
          <PaperclipIcon className="size-4" />
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={onFileInputChange}
        />
        {dictationSupported ? (
          <button
            type="button"
            onClick={() => {
              if (dictation.state === "recording") dictation.stop();
              else if (dictation.state === "idle") void dictation.start();
            }}
            disabled={dictation.state === "transcribing"}
            aria-label={dictationLabel}
            title={dictationLabel}
            data-testid="bot-dictate"
            className={cn(
              "inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground disabled:cursor-default disabled:opacity-60",
              dictation.state === "recording" &&
                "animate-pulse text-destructive hover:text-destructive",
            )}
          >
            {dictation.state === "transcribing" ? (
              <LoaderCircleIcon className="size-4 animate-spin" />
            ) : dictation.state === "recording" ? (
              <SquareIcon className="size-3.5 fill-current" />
            ) : (
              <MicIcon className="size-4" />
            )}
          </button>
        ) : null}
        {recordingSupported ? (
          <RecordButton
            threadKey={recordingKey}
            environmentId={effectiveEnvId}
            projectCwd={props.projectCwd ?? null}
            compact
            disabled={!effectiveEnvId}
          />
        ) : null}
        {dictation.voiceControls()}
        <button
          type="submit"
          aria-label={props.busy && !canSend ? "Sending" : "Send"}
          disabled={!canSend}
          data-testid="bot-message-send"
          className="ms-auto grid size-8 shrink-0 cursor-pointer place-items-center rounded-full bg-primary text-primary-foreground shadow-xs transition-colors hover:bg-primary/90 disabled:cursor-default disabled:bg-muted disabled:text-muted-foreground"
        >
          {props.busy && !canSend ? (
            <LoaderCircleIcon className="size-4 animate-spin" data-testid="bot-send-spinner" />
          ) : (
            <ArrowUpIcon className="size-4" />
          )}
        </button>
      </div>
    </form>
  );
}

export function StarterPrompts(props: {
  readonly bot: Pick<BotProfile, "name" | "projects" | "id">;
  readonly onPick: (prompt: string) => void;
}) {
  return (
    <div
      className="flex flex-col items-center gap-5 pt-[16vh] text-center"
      data-testid="bot-starters"
    >
      <p className="text-[15px] text-muted-foreground">Ask {props.bot.name} anything</p>
      <div className="flex w-full max-w-[440px] flex-col divide-y divide-border overflow-hidden rounded-xl border border-border bg-card text-left">
        {starterPromptsFor(props.bot).map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => props.onPick(prompt)}
            className="cursor-pointer px-4 py-2.5 text-[13.5px] text-foreground/85 transition-colors hover:bg-muted hover:text-foreground"
          >
            {prompt}
          </button>
        ))}
      </div>
    </div>
  );
}
