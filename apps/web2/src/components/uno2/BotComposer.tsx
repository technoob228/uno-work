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
  ImageIcon,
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

import { type DictationDraft, resolveDictationInsert } from "../../hooks/dictationDraft";
import {
  isChatVoiceCommand,
  isSpokenStop,
  routeSpokenPhrase,
} from "../../appCommands/spokenPhrase";
import { isDictationSupported, useDictation } from "../../hooks/useDictation";
import { appendQuotesToPrompt, type ChatQuote, quoteSummary } from "../../lib/chatQuotes";
import { cn, randomUUID } from "../../lib/utils";
import { realRawMediaWriterDeps } from "../../mediaCapture/rawMediaRuntime";
import { appendVoiceRecordingsToPrompt } from "../../mediaCapture/voiceRecording";
import { VoiceRecordingChips } from "../../mediaCapture/VoiceRecordingChips";
import {
  EMPTY_VOICE_CLIPS,
  ensureVoiceRecordingRuntime,
  useVoiceRecordingStore,
} from "../../mediaCapture/voiceRecordingStore";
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
import { recordingFrameAttachments } from "../../screenRecording/frameAttachments";
import { useScreenRecordingStore } from "../../screenRecording/recordingStore";
import { rememberLocalPicture } from "../../uno2/localPictures";
import { pictureForBot } from "../../uno2/pictureForBot";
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
  readChatDrag,
  useComposerDropStore,
} from "../chat/chatDrop";
import { DictationRetryChip, showDictationError } from "../chat/DictationRetry";
import { toastManager } from "../ui/toast";
import { useComposerEyes } from "./useComposerEyes";
import { useWorkspaceEnvironmentId } from "./WorkspaceComputerControls";
import {
  appendImagesToMessage,
  isAttachableImageFile,
  MAX_IMAGE_ATTACHMENT_BYTES,
  type SavedBotImage,
  saveBotImage,
  saveRecordingFrames,
} from "./botComposerImages";

/** A picture on its way to the computer; the message waits for it on Send. */
interface ComposerImage {
  readonly kind?: "chat" | "file";
  readonly id: string;
  readonly name: string;
  readonly saved: Promise<SavedBotImage | null>;
}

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
  const [attachments, setAttachments] = useState<readonly ComposerAttachment[]>([]);
  const [images, setImages] = useState<readonly ComposerImage[]>([]);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [dictationSupported, setDictationSupported] = useState(false);
  const [recordingSupported, setRecordingSupported] = useState(false);
  const workspaceEnvId = useWorkspaceEnvironmentId();
  const effectiveEnvId = props.environmentId ?? workspaceEnvId ?? null;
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

  const dictation = useDictation({
    captureDraft: captureDictationDraft,
    onRecordedClip: (clip) => {
      ensureVoiceRecordingRuntime();
      void useVoiceRecordingStore.getState().recordClip({
        threadKey: recordingKey,
        environmentId: effectiveEnvId,
        projectCwd: props.projectCwd ?? null,
        clip,
      });
    },
    onTranscript: (words, captured) => {
      // "Стоп." stops what the bot is doing; with nothing running it is a reply to the bot.
      if (isSpokenStop(words) && onVoiceStopRef.current?.() === true) {
        takeHotkeyAutoSendRef.current();
        return;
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
        takeHotkeyAutoSendRef.current();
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
    ) =>
      appendVoiceRecordingsToPrompt(
        appendRecordingToPrompt(
          appendQuotesToPrompt(appendImagesToMessage(text, savedImages), quotes),
          takenRecording?.forAgent ?? null,
        ),
        savedVoice,
      );
    // What the recording showed goes as pictures: its text alone isn't the screen.
    const frames =
      takenRecording && effectiveEnvId ? recordingFrameAttachments(takenRecording.item) : [];
    // Clips still being written wait under a key of their own, out of the box.
    const voiceStore = useVoiceRecordingStore.getState();
    const voiceKey = voiceClips.length > 0 ? `sending:${randomUUID()}` : null;
    if (voiceKey) voiceStore.moveTo(recordingKey, voiceKey);
    const voice: { taken: ReturnType<typeof voiceStore.take> | null } = { taken: null };

    const prepare = async (): Promise<string | null> => {
      if (voiceKey) {
        await voiceStore.waitForLocalSaves(voiceKey);
        voice.taken = voiceStore.take(voiceKey);
      }
      const savedImages = (await Promise.all(sentImages.map((image) => image.saved))).filter(
        (image): image is SavedBotImage => image !== null,
      );
      if (frames.length > 0 && effectiveEnvId) {
        savedImages.push(
          ...(await saveRecordingFrames(realRawMediaWriterDeps(effectiveEnvId), {
            frames,
            projectCwd: props.projectCwd ?? null,
          })),
        );
      }
      // Only pictures, and none could be saved (each said so in a toast): nothing to send.
      const ready = compose(savedImages, voice.taken?.forAgent ?? []).trim() || null;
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
              voiceClips: voiceClips.length,
            }),
            typed: words,
            text: queue.add(prepare),
            ...(seen ? { seen } : {}),
          }
        : compose([], []);
    boxTakenRef.current = true;
    setAttachments([]);
    setImages([]);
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

  // Pictures, and files that can't go inline, are saved on the chat's computer
  // right away (Send waits for it): a bot message is text, so it carries where they are.
  const startImageSave = (file: File, kind?: "file"): ComposerImage | null => {
    if (file.size > MAX_IMAGE_ATTACHMENT_BYTES) {
      toastManager.add({ type: "error", title: `${file.name} is larger than 50 MB` });
      return null;
    }
    if (!effectiveEnvId) {
      toastManager.add({
        type: "error",
        title: `Couldn't attach ${file.name || "the picture"}`,
        description: "Connect a computer first: the file is saved there for the bot.",
      });
      return null;
    }
    const deps = realRawMediaWriterDeps(effectiveEnvId);
    if (!kind) rememberLocalPicture(file.name || "image", file);
    const saved = (async () =>
      saveBotImage(deps, {
        file: kind ? file : await pictureForBot(file),
        projectCwd: props.projectCwd ?? null,
        ...(kind ? { kind } : {}),
      }))().catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: `Couldn't attach ${file.name || "the picture"}`,
        description: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    return {
      ...(kind ? { kind } : {}),
      id: `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2, 8)}`,
      name: file.name || "image",
      saved,
    };
  };

  const attachFiles = async (files: readonly File[]) => {
    if (files.length === 0) return;
    const accepted: ComposerAttachment[] = [];
    const pictures: ComposerImage[] = [];
    for (const file of files) {
      if (isAttachableImageFile(file)) {
        const picture = startImageSave(file);
        if (picture) pictures.push(picture);
        continue;
      }
      // A PDF, a spreadsheet, an archive or a long text: the bot opens it from the computer.
      if (!isAttachableTextFile(file) || file.size > MAX_ATTACHMENT_BYTES) {
        const saved = startImageSave(file, "file");
        if (saved) pictures.push(saved);
        continue;
      }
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
          description: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (pictures.length > 0) setImages((prev) => [...prev, ...pictures]);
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
    const environmentId = effectiveEnvId;
    await Promise.all(
      chats.map(async (chat) => {
        try {
          const file = await chatTranscriptFile(chat);
          const saved = saveBotImage(realRawMediaWriterDeps(environmentId), {
            file,
            projectCwd: props.projectCwd ?? null,
            kind: "chat",
          }).catch((error: unknown) => {
            toastManager.add({
              type: "error",
              title: `Couldn't attach ${file.name}`,
              description: error instanceof Error ? error.message : String(error),
            });
            return null;
          });
          const id = `chat-${chat.environmentId}-${chat.threadId}`;
          setImages((prev) => [
            ...prev.filter((item) => item.id !== id),
            { kind: "chat", id, name: file.name, saved },
          ]);
        } catch (error) {
          toastManager.add({
            type: "error",
            title: "Couldn't read that chat",
            description: error instanceof Error ? error.message : String(error),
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
    const files = Array.from(event.dataTransfer?.files ?? []);
    const chats = event.dataTransfer ? readChatDrag(event.dataTransfer) : [];
    if (files.length === 0 && chats.length === 0) return;
    event.preventDefault();
    acceptDropRef.current({ files, chats });
  };

  // Anywhere in the chat window, as in the old chat: a screenshot dropped on
  // the empty conversation (not exactly on this box) still lands here. A drop
  // something else took (the box itself, a panel) stays its own.
  const acceptDrop = (drop: ComposerDrop) => {
    if (drop.files.length > 0) void attachFiles(drop.files);
    if (drop.chats.length > 0) void attachChats(drop.chats);
  };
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
      const files = Array.from(event.dataTransfer.files);
      const chats = readChatDrag(event.dataTransfer);
      if (files.length === 0 && chats.length === 0) return;
      event.preventDefault();
      acceptDropRef.current({ files, chats });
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
        <div className="flex flex-wrap gap-1.5 px-3 pt-3" data-testid="bot-composer-attachments">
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
          {images.map((image) => (
            <span
              key={image.id}
              data-testid="bot-composer-image"
              className="inline-flex h-7 max-w-64 items-center gap-1.5 rounded-lg border border-border bg-background ps-2 pe-1 text-xs text-foreground"
            >
              {image.kind ? (
                <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate">{image.name}</span>
              <button
                type="button"
                aria-label={`Remove ${image.name}`}
                onClick={() => setImages((prev) => prev.filter((item) => item.id !== image.id))}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <XIcon className="size-3" />
              </button>
            </span>
          ))}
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
        {dictationSupported && dictation.canRetry && dictation.state === "idle" ? (
          <DictationRetryChip onRetry={dictation.retry} onDiscard={dictation.discardRetry} />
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
