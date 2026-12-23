import { scopedThreadKey } from "@t3tools/client-runtime";
import type {
  ApprovalRequestId,
  EnvironmentId,
  ModelSelection,
  ModelCapabilities,
  ProjectEntry,
  ProviderApprovalDecision,
  ProviderInteractionMode,
  ResolvedKeybindingsConfig,
  RuntimeMode,
  ScopedThreadRef,
  ServerProvider,
  ThreadId,
  TurnId,
} from "@t3tools/contracts";
import {
  isUnoCreditsChoiceRequiredText,
  ProviderDriverKind,
  ProviderInstanceId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  PROVIDER_SEND_TURN_MAX_VIDEO_BYTES,
  type UnoVideoJobResult,
  type VideoMimeType,
} from "@t3tools/contracts";
import { createModelSelection, normalizeModelSlug } from "@t3tools/shared/model";
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { projectSearchEntriesQueryOptions } from "~/lib/projectReactQuery";
import {
  clampCollapsedComposerCursor,
  type ComposerSubmissionIntent,
  type ComposerTrigger,
  collapseExpandedComposerCursor,
  detectComposerTrigger,
  expandCollapsedComposerCursor,
  replaceTextRange,
  resolveComposerSubmissionIntent,
} from "../../composer-logic";
import { deriveComposerSendState, readFileAsDataUrl } from "../ChatView.logic";
import { useComposerQuotes, useComposerQuotesStore } from "../../composerQuotesStore";
import { ComposerQuoteChip } from "./ComposerQuoteChips";
import { chatFileRejection, composerFileFromFile, routeComposerFiles } from "../../chatUploads";
import { formatFileSize } from "../files/fileTypes";
import { useComposerFileHandoffStore } from "../computer/composerFileHandoffStore";
import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type ComposerVideoAttachment,
  type DraftId,
  type PersistedComposerImageAttachment,
  useComposerDraftStore,
  useComposerThreadDraft,
  useEffectiveComposerModelState,
} from "../../composerDraftStore";
import {
  appendTerminalContextsToPrompt,
  type TerminalContextDraft,
  type TerminalContextSelection,
  insertInlineTerminalContextPlaceholder,
  removeInlineTerminalContextPlaceholder,
} from "../../lib/terminalContext";
import {
  shouldUseCompactComposerPrimaryActions,
  shouldUseCompactComposerFooter,
} from "../composerFooterLayout";
import {
  type ComposerCommandKey,
  type ComposerPromptEditorHandle,
  ComposerPromptEditor,
} from "../ComposerPromptEditor";
import { Kbd } from "../ui/kbd";
import { modelEffortPickerProps } from "./ModelEffort";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { isUnoPremiumModelSelected, PremiumCreditNotice } from "./PremiumCreditNotice";
import { UnoCreditsChoicePanel } from "./UnoCreditsChoicePanel";
import { unoCreditsChoiceNeeded, unoSmartTarget } from "./unoCreditsChoice.logic";
import { useEnvironmentSettings } from "~/environments/settings/serverSettings";
import { SmartPausedNotice } from "./SmartPausedNotice";
import { AssistantModelPicker } from "./AssistantEngine";
import { assistantEngineSendBlock } from "../../assistant/assistantEngine.logic";
import { useAssistantLlm } from "../../assistant/useAssistantLlm";
import { isAssistantConversation } from "@t3tools/shared/assistantChat";
import { agentMoveTarget, agentsForStartedChat } from "../ChatView.logic";
import { coerceAssistantModelSelection } from "@t3tools/shared/assistantLlm";
import { type ComposerCommandItem, ComposerCommandMenu } from "./ComposerCommandMenu";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { CompactComposerControlsMenu } from "./CompactComposerControlsMenu";
import { ComposerPrimaryActions } from "./ComposerPrimaryActions";
import { shortcutLabelForCommand } from "../../keybindings";
import { ComposerPendingApprovalPanel } from "./ComposerPendingApprovalPanel";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";
import { ComposerSecretRequestPanel } from "./ComposerSecretRequestPanel";
import { ComposerBrowserHelpPanel } from "../preview/BrowserHelpCard";
import { ComposerPanelNewsChip } from "../preview/PanelNewsChip";
import { ComposerToolApprovalPanel } from "./ComposerToolApprovalPanel";
import {
  PersonalAiPanel,
  isPersonalAiModel,
  personalAiCanSend,
  personalAiModelId,
  usePersonalAi,
} from "./PersonalAiPanel";
import { ComposerPlanFollowUpBanner } from "./ComposerPlanFollowUpBanner";
import { resolveComposerMenuActiveItemId } from "./composerMenuHighlight";
import { searchSlashCommandItems } from "./composerSlashCommandSearch";
import { getComposerProviderState } from "./composerProviderState";
import { withAppShortcutDefaults } from "../appShortcuts.logic";
import {
  acceptsChatDrop,
  chatTranscriptFile,
  type ComposerDrop,
  readChatDrag,
  useComposerDropStore,
} from "./chatDrop";
import {
  loadComposerStash,
  registerStashTarget,
  setAsideOrBringBack,
  type StashedMessage,
} from "../../composerStashStore";
import { ComposerPlanLimits, useChatPlanLimits } from "./ComposerPlanLimits";
import { ComposerStashMenu, toastSetAside } from "./ComposerStashMenu";
import { ContextWindowMeter } from "./ContextWindowMeter";
import { promptSuggestionToAccept, usePromptSuggestion } from "./usePromptSuggestion";
import { useDevMode } from "../../devMode";
import { useSettings } from "../../hooks/useSettings";
import {
  buildComposerPromptHistoryEntries,
  isCaretOnPromptEdge,
  stepComposerPromptHistory,
  type ComposerPromptHistoryPosition,
} from "./composerPromptHistory";
import { buildExpandedImagePreview, type ExpandedImagePreview } from "./ExpandedImagePreview";
import { PERMISSION_MODES, PERMISSION_MODE_ORDER, plainLabel } from "../../plainLanguage";
import { basenameOfPath } from "../../vscode-icons";
import { Explain } from "../Explain";
import {
  isPasteAsTextShortcut,
  nextPastedTextFileName,
  pastedTextDisposition,
  wouldTextPasteExceedLimit,
} from "~/lib/textPaste";
import { cn, isMacPlatform, randomUUID } from "~/lib/utils";
import { Separator } from "../ui/separator";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { toastManager } from "../ui/toast";
import {
  BotIcon,
  CircleAlertIcon,
  FileIcon,
  FileVideoIcon,
  ListTodoIcon,
  LoaderCircleIcon,
  MicIcon,
  PaperclipIcon,
  RotateCcwIcon,
  SquareIcon,
  type LucideIcon,
  LockIcon,
  LockOpenIcon,
  PenLineIcon,
  XIcon,
} from "lucide-react";
import { proposedPlanTitle } from "../../proposedPlan";
import {
  getProviderInteractionModeToggle,
  getProviderModelCapabilities,
  resolveDefaultThreadProvider,
} from "../../providerModels";
import { modelCannotRunCodingAgent } from "./modelCapabilities";
import { PanelContextChip } from "../preview/annotate/PanelContextChip";
import {
  deriveProviderInstanceEntries,
  resolveProviderDriverKindForInstanceSelection,
  sortProviderInstanceEntries,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { type AppModelOption, getAppModelOptionsForInstance } from "../../modelSelection";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import type { SessionPhase, Thread } from "../../types";
import type { PendingUserInputDraftAnswer } from "../../pendingUserInput";
import type { PendingApproval, PendingUserInput } from "../../session-logic";
import { deriveLatestContextWindowSnapshot } from "../../lib/contextWindow";
import { formatProviderSkillDisplayName } from "../../providerSkillPresentation";
import { searchProviderSkills } from "../../providerSkillSearch";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { readLocalApi } from "../../localApi";
import { isDictationSupported, useDictation } from "../../hooks/useDictation";
import { DictationRetryChip, showDictationError } from "./DictationRetry";
import {
  type DictationDraft,
  type DictationLiveAnchor,
  resolveDictationInsert,
  resolveLiveDictationRevert,
  resolveLiveDictationUpdate,
  startLiveDictation,
} from "../../hooks/dictationDraft";
import { RecordButton, screenRecordingAvailable } from "../../screenRecording/RecordButton";
import { RecordingComposerCard } from "../../screenRecording/RecordingCards";
import { prefilledInstruction } from "../../screenRecording/recordingLogic";
import { useScreenRecordingStore } from "../../screenRecording/recordingStore";
import { useTeammateOfThread } from "../assistants/useAssistantTeam";
import type { ProjectUploadFile } from "../../projectUpload";
import { holdReloadUntil, useReloadHold } from "../../reloadHold";
import { dataTransferHasFolderOrZip, readDroppedUploadFiles } from "../../projectUploadPickers";

const ANSWER_IS_THE_FILES = "See the attached files.";
const IMAGE_SIZE_LIMIT_LABEL = `${Math.round(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES / (1024 * 1024))}MB`;
const VIDEO_MIME_TYPES = ["video/mp4", "video/quicktime", "video/webm"] as const;
const VIDEO_JOB_POLL_INTERVAL_MS = 2_000;

function isSupportedVideoMimeType(mimeType: string): mimeType is VideoMimeType {
  return VIDEO_MIME_TYPES.includes(mimeType as VideoMimeType);
}

function inferVideoMimeType(file: File): VideoMimeType | null {
  if (isSupportedVideoMimeType(file.type)) {
    return file.type;
  }
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith(".mp4")) return "video/mp4";
  if (lowerName.endsWith(".mov")) return "video/quicktime";
  if (lowerName.endsWith(".webm")) return "video/webm";
  return null;
}

type ImageAttachmentSupport = "supported" | "unsupported" | "unknown";

// Claude, Codex, Gemini CLI, Grok and Antigravity always take images; their model lists simply
// carry no vision metadata, so "unknown" would nag on every screenshot.
const PROVIDERS_WITH_IMAGE_INPUT: ReadonlySet<string> = new Set([
  "claudeAgent",
  "codex",
  "gemini",
  "grok",
  "antigravity",
]);

function deriveImageAttachmentSupport(
  capabilities: ModelCapabilities | null | undefined,
  provider?: string | null,
): ImageAttachmentSupport {
  if (provider && PROVIDERS_WITH_IMAGE_INPUT.has(provider)) return "supported";
  const metadata = capabilities?.metadata;
  if (!metadata) return "unknown";
  const supports = metadata.supports;
  const supportsImages =
    supports?.attachments === true ||
    supports?.vision === true ||
    metadata.modalities?.input?.some((modality) => modality.toLowerCase() === "image") === true;
  if (supportsImages) return "supported";

  const hasKnownNegativeSupport = supports?.attachments === false || supports?.vision === false;
  const modalitiesExcludeImages =
    Array.isArray(metadata.modalities?.input) &&
    !metadata.modalities.input.some((modality) => modality.toLowerCase() === "image");
  if (hasKnownNegativeSupport || modalitiesExcludeImages) return "unsupported";
  return "unknown";
}

function formatVideoProgressLabel(video: ComposerVideoAttachment): string {
  if (video.status === "ready") return "Ready";
  if (video.status === "failed") return video.error ?? "Failed";
  if (video.status === "cancelled") return "Cancelled";
  if (video.status === "processing") return video.stage?.replace(/_/g, " ") ?? "Processing";
  return "Uploading";
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        window.clearTimeout(timeout);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function interactionModeLabel(mode: ProviderInteractionMode): string {
  if (mode === "plan") return "Plan";
  return "Build";
}

function interactionModeTitle(mode: ProviderInteractionMode): string {
  if (mode === "plan") return "Plan mode - click to return to build mode";
  return "Build mode - click to enter plan mode";
}

function InteractionModeIcon(props: { className?: string }) {
  return <BotIcon className={props.className} />;
}

// Labels and one-line consequences come from the plain-language vocabulary so
// the composer, the compact menu and the settings pages all say the same thing.
const runtimeModeConfig: Record<
  RuntimeMode,
  { label: string; description: string; icon: LucideIcon }
> = {
  "approval-required": {
    label: PERMISSION_MODES["approval-required"].label,
    description: PERMISSION_MODES["approval-required"].consequence,
    icon: LockIcon,
  },
  "auto-accept-edits": {
    label: PERMISSION_MODES["auto-accept-edits"].label,
    description: PERMISSION_MODES["auto-accept-edits"].consequence,
    icon: PenLineIcon,
  },
  "full-access": {
    label: PERMISSION_MODES["full-access"].label,
    description: PERMISSION_MODES["full-access"].consequence,
    icon: LockOpenIcon,
  },
};

const runtimeModeOptions = PERMISSION_MODE_ORDER;

/** Header row inside the permissions dropdown: names the concept and explains it in place. */
function PermissionsPopupHeader() {
  return (
    <div className="flex items-center gap-1.5 px-2 pt-1.5 pb-1 text-muted-foreground text-xs">
      {plainLabel("permissions")}
      <Explain term="permissions" technical />
    </div>
  );
}
const COMPOSER_PATH_QUERY_DEBOUNCE_MS = 120;
const EMPTY_PROJECT_ENTRIES: ProjectEntry[] = [];
const COMPOSER_FLOATING_LAYER_SELECTOR = [
  '[data-slot="popover-popup"]',
  '[data-slot="menu-popup"]',
  '[data-slot="select-popup"]',
  '[data-slot="combobox-popup"]',
  '[data-slot="autocomplete-popup"]',
].join(",");

const extendReplacementRangeForTrailingSpace = (
  text: string,
  rangeEnd: number,
  replacement: string,
): number => {
  if (!replacement.endsWith(" ")) {
    return rangeEnd;
  }
  return text[rangeEnd] === " " ? rangeEnd + 1 : rangeEnd;
};

const syncTerminalContextsByIds = (
  contexts: ReadonlyArray<TerminalContextDraft>,
  ids: ReadonlyArray<string>,
): TerminalContextDraft[] => {
  const contextsById = new Map(contexts.map((context) => [context.id, context]));
  return ids.flatMap((id) => {
    const context = contextsById.get(id);
    return context ? [context] : [];
  });
};

const terminalContextIdListsEqual = (
  contexts: ReadonlyArray<TerminalContextDraft>,
  ids: ReadonlyArray<string>,
): boolean =>
  contexts.length === ids.length && contexts.every((context, index) => context.id === ids[index]);

function isInsideComposerFloatingLayer(element: Element): boolean {
  return element.closest(COMPOSER_FLOATING_LAYER_SELECTOR) !== null;
}

const ComposerFooterModeControls = memo(function ComposerFooterModeControls(props: {
  showInteractionModeToggle: boolean;
  interactionMode: ProviderInteractionMode;
  runtimeMode: RuntimeMode;
  hideRuntimeModeControl?: boolean;
  showPlanToggle: boolean;
  planSidebarLabel: string;
  planSidebarOpen: boolean;
  onToggleInteractionMode: () => void;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
  onTogglePlanSidebar: () => void;
}) {
  const runtimeModeOption = runtimeModeConfig[props.runtimeMode];
  const RuntimeModeIcon = runtimeModeOption.icon;

  return (
    <>
      <Separator orientation="vertical" className="mx-0.5 hidden h-4 sm:block" />

      {props.showInteractionModeToggle ? (
        <>
          <Button
            variant="ghost"
            className="shrink-0 whitespace-nowrap px-2 text-muted-foreground/70 hover:text-foreground/80 sm:px-3"
            size="sm"
            type="button"
            onClick={props.onToggleInteractionMode}
            title={
              props.interactionMode === "plan"
                ? "Plan mode — click to return to build mode"
                : "Build mode — click to enter plan mode"
            }
          >
            <InteractionModeIcon />
            <span className="sr-only sm:not-sr-only">
              {interactionModeLabel(props.interactionMode)}
            </span>
          </Button>

          <Separator orientation="vertical" className="mx-0.5 hidden h-4 sm:block" />
        </>
      ) : null}

      {props.hideRuntimeModeControl ? null : (
        <Select
          value={props.runtimeMode}
          onValueChange={(value) => props.onRuntimeModeChange(value!)}
        >
          <SelectTrigger
            variant="ghost"
            size="sm"
            className="font-medium"
            aria-label="Permissions"
            title={runtimeModeOption.description}
          >
            <RuntimeModeIcon className="size-4" />
            <SelectValue>{runtimeModeOption.label}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            <PermissionsPopupHeader />
            {runtimeModeOptions.map((mode) => {
              const option = runtimeModeConfig[mode];
              const OptionIcon = option.icon;
              return (
                <SelectItem key={mode} value={mode} className="min-w-64 py-2">
                  <div className="grid min-w-0 gap-0.5">
                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                      <OptionIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      {option.label}
                    </span>
                    <span className="text-muted-foreground text-xs leading-4">
                      {option.description}
                    </span>
                  </div>
                </SelectItem>
              );
            })}
          </SelectPopup>
        </Select>
      )}

      {props.showPlanToggle ? (
        <>
          <Separator orientation="vertical" className="mx-0.5 hidden h-4 sm:block" />
          <Button
            variant="ghost"
            className={cn(
              "shrink-0 whitespace-nowrap px-2 sm:px-3",
              props.planSidebarOpen
                ? "text-blue-400 hover:text-blue-300"
                : "text-muted-foreground/70 hover:text-foreground/80",
            )}
            size="sm"
            type="button"
            onClick={props.onTogglePlanSidebar}
            title={
              props.planSidebarOpen
                ? `Hide ${props.planSidebarLabel.toLowerCase()} tab`
                : `Show ${props.planSidebarLabel.toLowerCase()} tab`
            }
          >
            <ListTodoIcon />
            <span className="sr-only sm:not-sr-only">{props.planSidebarLabel}</span>
          </Button>
        </>
      ) : null}
    </>
  );
});

const ComposerFooterPrimaryActions = memo(function ComposerFooterPrimaryActions(props: {
  compact: boolean;
  activeContextWindow: ReturnType<typeof deriveLatestContextWindowSnapshot>;
  isPreparingWorktree: boolean;
  pendingAction: {
    questionIndex: number;
    isLastQuestion: boolean;
    canAdvance: boolean;
    isResponding: boolean;
    isComplete: boolean;
  } | null;
  isRunning: boolean;
  showPlanFollowUpPrompt: boolean;
  promptHasText: boolean;
  isSendBusy: boolean;
  isConnecting: boolean;
  isEnvironmentUnavailable: boolean;
  hasSendableContent: boolean;
  preserveComposerFocusOnPointerDown?: boolean;
  sendAndNewShortcut?: string | null;
  onPreviousPendingQuestion: () => void;
  onInterrupt: () => void;
  onImplementPlanInNewThread: () => void;
}) {
  // 29.10: the context-window meter is a developer readout (Dev mode only).
  const devMode = useDevMode();
  return (
    <>
      {devMode && props.activeContextWindow ? (
        <ContextWindowMeter usage={props.activeContextWindow} />
      ) : null}
      {props.isPreparingWorktree ? (
        <span className="text-muted-foreground/70 text-xs">
          Preparing a separate copy of the project...
        </span>
      ) : null}
      <ComposerPrimaryActions
        compact={props.compact}
        pendingAction={props.pendingAction}
        isRunning={props.isRunning}
        showPlanFollowUpPrompt={props.showPlanFollowUpPrompt}
        promptHasText={props.promptHasText}
        isSendBusy={props.isSendBusy}
        isConnecting={props.isConnecting}
        isEnvironmentUnavailable={props.isEnvironmentUnavailable}
        isPreparingWorktree={props.isPreparingWorktree}
        hasSendableContent={props.hasSendableContent}
        preserveComposerFocusOnPointerDown={props.preserveComposerFocusOnPointerDown ?? false}
        sendAndNewShortcut={props.sendAndNewShortcut ?? null}
        onPreviousPendingQuestion={props.onPreviousPendingQuestion}
        onInterrupt={props.onInterrupt}
        onImplementPlanInNewThread={props.onImplementPlanInNewThread}
      />
    </>
  );
});

// --------------------------------------------------------------------------
// Handle exposed to ChatView
// --------------------------------------------------------------------------

export interface ChatComposerHandle {
  /** The chat this box writes to (`scopedThreadKey`, or the draft's id). */
  threadKey?: () => string;
  focusAtEnd: () => void;
  focusAt: (cursor: number) => void;
  openModelPicker: () => void;
  toggleModelPicker: () => void;
  isModelPickerOpen: () => boolean;
  readSnapshot: () => {
    value: string;
    cursor: number;
    expandedCursor: number;
    terminalContextIds: string[];
  };
  /** Reset composer cursor/trigger/highlight after external prompt mutations (e.g. onSend). */
  resetCursorState: (options?: {
    cursor?: number;
    prompt?: string;
    detectTrigger?: boolean;
  }) => void;
  /** Insert a terminal context from the terminal drawer. */
  addTerminalContext: (selection: TerminalContextSelection) => void;
  /** ⌘S: set the message aside, or bring one back on an empty box. */
  setAside: () => void;
  /** Files or chats dropped anywhere on the chat. */
  acceptTransfer: (dataTransfer: DataTransfer) => void;
  /** What goes with the answer to the agent's open question. */
  getAnswerFiles: () => File[];
  clearVideoAttachments: () => void;
  setVideoAttachments: (videos: ComposerVideoAttachment[]) => void;
  /** Non-image files (staged on send); cleared/restored like videos. */
  setFileAttachments: (files: ComposerFileAttachment[]) => void;
  /**
   * The files attached in this box while it shows the new chat `draftId`
   * (none for any other chat): they move with it to another folder or
   * computer (useFolderChats).
   */
  getDraftFiles: (draftId: DraftId) => ReadonlyArray<ComposerFileAttachment>;
  /**
   * From the right panel (the browser's Comment / Debug, the launcher's app
   * ideas): attach cards and/or put words into the box, then focus it.
   */
  /** A quote from the panel's browser waits for the next message. */
  addQuote?: (quote: { text: string; comment: string; page: string | null }) => void;
  attachFromPanel?: (input: {
    files?: ComposerFileAttachment[];
    /** Pictures (a comment's element): images when the model takes them, else files. */
    images?: File[];
    text?: string;
  }) => void;
  /** Get the current prompt/effort/model state for use in send. */
  getSendContext: () => {
    prompt: string;
    images: ComposerImageAttachment[];
    videos: ComposerVideoAttachment[];
    files: ComposerFileAttachment[];
    terminalContexts: TerminalContextDraft[];
    selectedPromptEffort: string | null;
    selectedModelOptionsForDispatch: unknown;
    selectedModelSelection: ModelSelection;
    selectedProvider: ProviderDriverKind;
    selectedModel: string;
    selectedProviderModels: ReadonlyArray<ServerProvider["models"][number]>;
    /** Whether the chosen model takes pictures (a screen recording's key frames). */
    imageSupport: "supported" | "unsupported" | "unknown";
  };
}

// --------------------------------------------------------------------------
// Props
// --------------------------------------------------------------------------

export interface ChatComposerProps {
  composerDraftTarget: ScopedThreadRef | DraftId;
  environmentId: EnvironmentId;
  routeKind: "server" | "draft";
  routeThreadRef: ScopedThreadRef;
  draftId: DraftId | null;
  /**
   * A new chat only: a folder or a .zip dropped on the box comes in as a
   * folder to work in (Upload a folder…) instead of as attachments.
   */
  onDropFolder?: ((files: ReadonlyArray<ProjectUploadFile>) => void) | undefined;

  // Thread context
  activeThreadId: ThreadId | null;
  activeThreadEnvironmentId: EnvironmentId | undefined;
  activeThread: Thread | undefined;
  isServerThread: boolean;
  isLocalDraftThread: boolean;
  forceCompact?: boolean;
  /**
   * The compact composer is the bottom of the full-screen tab's chat block
   * (w0138 p3): no frame of its own, a 40px row with small chips.
   */
  inDock?: boolean;
  /** The chat in the panel doesn't answer ⌘S or the sidebar's Drafts: the main one does. */
  isEmbedded?: boolean;
  /**
   * Встроенный чат панели плагина не переключает права треда: плагинная
   * поверхность может права только сузить, но не расширить (`permissionPolicy:
   * inherit`). Селектор runtime mode в таком композере скрыт.
   */
  hideRuntimeModeControl?: boolean;

  // Session phase
  phase: SessionPhase;
  isConnecting: boolean;
  isSendBusy: boolean;
  isPreparingWorktree: boolean;
  environmentUnavailable: {
    readonly label: string;
    readonly connectionState: "connecting" | "reconnecting" | "disconnected" | "error";
  } | null;

  // Pending approvals / inputs
  activePendingApproval: PendingApproval | null;
  pendingApprovals: PendingApproval[];
  pendingUserInputs: PendingUserInput[];
  activePendingProgress: {
    questionIndex: number;
    isLastQuestion: boolean;
    canAdvance: boolean;
    customAnswer: string;
    resolvedAnswer: string | string[] | null;
    activeQuestion: { id: string; multiSelect?: boolean | undefined } | null;
  } | null;
  activePendingResolvedAnswers: Record<string, unknown> | null;
  activePendingIsResponding: boolean;
  activePendingDraftAnswers: Record<string, PendingUserInputDraftAnswer>;
  activePendingQuestionIndex: number;
  respondingRequestIds: ApprovalRequestId[];

  // Plan
  showPlanFollowUpPrompt: boolean;
  activeProposedPlan: Thread["proposedPlans"][number] | null;
  activePlan: { turnId?: TurnId } | null;
  sidebarProposedPlan: { turnId?: TurnId } | null;
  planSidebarLabel: string;
  planSidebarOpen: boolean;

  // Mode
  runtimeMode: RuntimeMode;
  interactionMode: ProviderInteractionMode;

  // Provider / model
  lockedProvider: ProviderDriverKind | null;
  /** The driver a started chat runs on now; another pick moves it there. */
  chatProvider: ProviderDriverKind | null;
  /** A stranger's text is in the chat: it stays in Ask, whoever takes over. */
  holdsOutsideText: boolean;
  providerStatuses: ServerProvider[];
  activeProjectDefaultModelSelection: ModelSelection | null | undefined;
  activeThreadModelSelection: ModelSelection | null | undefined;

  // Context window
  activeThreadActivities: Thread["activities"] | undefined;

  // Misc
  resolvedTheme: "light" | "dark";
  settings: UnifiedSettings;
  keybindings: ResolvedKeybindingsConfig;
  terminalOpen: boolean;
  gitCwd: string | null;

  // Refs the parent needs kept in sync
  promptRef: React.MutableRefObject<string>;
  composerImagesRef: React.MutableRefObject<ComposerImageAttachment[]>;
  composerVideosRef: React.MutableRefObject<ComposerVideoAttachment[]>;
  composerTerminalContextsRef: React.MutableRefObject<TerminalContextDraft[]>;

  // Scroll
  shouldAutoScrollRef: React.MutableRefObject<boolean>;
  scheduleStickToBottom: () => void;

  // Callbacks
  onSend: (e?: { preventDefault: () => void }, intent?: ComposerSubmissionIntent) => void;
  onInterrupt: () => void;
  onImplementPlanInNewThread: () => void;
  onRespondToApproval: (
    requestId: ApprovalRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<void>;
  onSelectActivePendingUserInputOption: (questionId: string, optionLabel: string) => void;
  onAdvanceActivePendingUserInput: () => void;
  /** Answers the active question at once (a typed value, Skip, a connected app). */
  onAnswerActivePendingUserInput?: (questionId: string, answer: string) => void;
  onPreviousActivePendingUserInputQuestion: () => void;
  onChangeActivePendingUserInputCustomAnswer: (
    questionId: string,
    value: string,
    nextCursor: number,
    expandedCursor: number,
    cursorAdjacentToMention: boolean,
  ) => void;

  onProviderModelSelect: (instanceId: ProviderInstanceId, model: string) => void;
  toggleInteractionMode: () => void;
  handleRuntimeModeChange: (mode: RuntimeMode) => void;
  handleInteractionModeChange: (mode: ProviderInteractionMode) => void;
  togglePlanSidebar: () => void;

  focusComposer: () => void;
  scheduleComposerFocus: () => void;
  setThreadError: (threadId: ThreadId | null, error: string | null) => void;
  onExpandImage: (preview: ExpandedImagePreview) => void;
}

// --------------------------------------------------------------------------
// Component
// --------------------------------------------------------------------------

export const ChatComposer = memo(
  forwardRef<ChatComposerHandle, ChatComposerProps>(function ChatComposer(props, ref) {
    const {
      composerDraftTarget,
      environmentId,
      routeKind,
      routeThreadRef,
      draftId,
      onDropFolder,
      activeThreadId,
      activeThreadEnvironmentId,
      activeThread,
      isServerThread: _isServerThread,
      isLocalDraftThread,
      forceCompact = false,
      inDock = false,
      isEmbedded = false,
      hideRuntimeModeControl = false,
      phase,
      isConnecting,
      isSendBusy,
      isPreparingWorktree,
      environmentUnavailable,
      activePendingApproval,
      pendingApprovals,
      pendingUserInputs,
      activePendingProgress,
      activePendingResolvedAnswers,
      activePendingIsResponding,
      activePendingDraftAnswers,
      activePendingQuestionIndex,
      respondingRequestIds,
      showPlanFollowUpPrompt,
      activeProposedPlan,
      activePlan,
      sidebarProposedPlan,
      planSidebarLabel,
      planSidebarOpen,
      runtimeMode,
      interactionMode,
      lockedProvider,
      chatProvider,
      holdsOutsideText,
      providerStatuses,
      activeProjectDefaultModelSelection,
      activeThreadModelSelection,
      activeThreadActivities,
      resolvedTheme,
      settings,
      keybindings,
      terminalOpen,
      gitCwd,
      promptRef,
      composerImagesRef,
      composerVideosRef,
      composerTerminalContextsRef,
      shouldAutoScrollRef,
      scheduleStickToBottom,
      onSend,
      onInterrupt,
      onImplementPlanInNewThread,
      onRespondToApproval,
      onSelectActivePendingUserInputOption,
      onAdvanceActivePendingUserInput,
      onAnswerActivePendingUserInput,
      onPreviousActivePendingUserInputQuestion,
      onChangeActivePendingUserInputCustomAnswer,
      onProviderModelSelect,
      toggleInteractionMode,
      handleRuntimeModeChange,
      handleInteractionModeChange,
      togglePlanSidebar,
      focusComposer,
      scheduleComposerFocus,
      setThreadError,
      onExpandImage,
    } = props;

    // ------------------------------------------------------------------
    // Store subscriptions (prompt / images / terminal contexts)
    // ------------------------------------------------------------------
    const composerDraft = useComposerThreadDraft(composerDraftTarget);
    const prompt = composerDraft.prompt;
    const composerImages = composerDraft.images;
    const [composerVideos, setComposerVideos] = useState<ComposerVideoAttachment[]>([]);
    // Non-image files: in memory only, staged on the chat's computer on send.
    const [composerFiles, setComposerFiles] = useState<ComposerFileAttachment[]>([]);
    // Files for the agent's open question; the message draft stays as it is.
    const [answerFiles, setAnswerFiles] = useState<ComposerFileAttachment[]>([]);
    useReloadHold(composerVideos.length + composerFiles.length + answerFiles.length > 0);
    const answerFilesRef = useRef(answerFiles);
    answerFilesRef.current = answerFiles;
    const composerFilesRef = useRef<ComposerFileAttachment[]>([]);
    const setComposerFilesState = useCallback(
      (
        updater: (
          files: ReadonlyArray<ComposerFileAttachment>,
        ) => ReadonlyArray<ComposerFileAttachment>,
      ) => {
        const next = [...updater(composerFilesRef.current)];
        composerFilesRef.current = next;
        setComposerFiles(next);
      },
      [],
    );
    const composerTerminalContexts = composerDraft.terminalContexts;
    const nonPersistedComposerImageIds = composerDraft.nonPersistedImageIds;

    const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
    const clearComposerDraftContent = useComposerDraftStore((store) => store.clearComposerContent);
    const addComposerDraftImage = useComposerDraftStore((store) => store.addImage);
    const addComposerDraftImages = useComposerDraftStore((store) => store.addImages);
    const removeComposerDraftImage = useComposerDraftStore((store) => store.removeImage);
    const insertComposerDraftTerminalContext = useComposerDraftStore(
      (store) => store.insertTerminalContext,
    );
    const removeComposerDraftTerminalContext = useComposerDraftStore(
      (store) => store.removeTerminalContext,
    );
    const setComposerDraftTerminalContexts = useComposerDraftStore(
      (store) => store.setTerminalContexts,
    );
    const clearComposerDraftPersistedAttachments = useComposerDraftStore(
      (store) => store.clearPersistedAttachments,
    );
    const syncComposerDraftPersistedAttachments = useComposerDraftStore(
      (store) => store.syncPersistedAttachments,
    );
    const getComposerDraft = useComposerDraftStore((store) => store.getComposerDraft);

    // ------------------------------------------------------------------
    // Model state
    // ------------------------------------------------------------------
    // Instance-aware projection of the wire provider list. One entry per
    // configured instance (default built-in + any custom `providerInstances.*`),
    // sorted default-first per driver kind for a stable picker order.
    const providerInstanceEntries = useMemo<ReadonlyArray<ProviderInstanceEntry>>(
      () => sortProviderInstanceEntries(deriveProviderInstanceEntries(providerStatuses)),
      [providerStatuses],
    );
    const selectedProviderByThreadId = composerDraft.activeProvider ?? null;
    const threadProvider =
      activeThread?.session?.providerInstanceId ??
      activeThreadModelSelection?.instanceId ??
      activeProjectDefaultModelSelection?.instanceId ??
      null;
    // The person's pick in this draft wins; otherwise the saved thread/project
    // instance is a machine default and goes through the same rules as
    // ChatView (a logged-out harness or Uno Code where Hermes can answer are
    // passed over — Hermes is the default since 0.0.94).
    const unlockedSelectedProvider = selectedProviderByThreadId
      ? (resolveProviderDriverKindForInstanceSelection(
          providerInstanceEntries,
          providerStatuses,
          selectedProviderByThreadId,
        ) ?? ProviderDriverKind.make("codex"))
      : (chatProvider ?? resolveDefaultThreadProvider(providerStatuses, threadProvider));
    const threadProviderKind = resolveProviderDriverKindForInstanceSelection(
      providerInstanceEntries,
      providerStatuses,
      threadProvider,
    );
    const explicitSelectedInstanceId =
      selectedProviderByThreadId ??
      (threadProviderKind === unlockedSelectedProvider ? threadProvider : null);
    const selectedProvider: ProviderDriverKind = lockedProvider ?? unlockedSelectedProvider;
    const lockedContinuationGroupKey = useMemo((): string | null => {
      if (!lockedProvider || !activeThread) return null;
      const lockedInstanceId =
        activeThread.session?.providerInstanceId ?? activeThreadModelSelection?.instanceId;
      if (!lockedInstanceId) return null;
      return (
        providerInstanceEntries.find((entry) => entry.instanceId === lockedInstanceId)
          ?.continuationGroupKey ?? null
      );
    }, [
      activeThread,
      activeThreadModelSelection?.instanceId,
      lockedProvider,
      providerInstanceEntries,
    ]);

    // Resolve which configured instance the composer is currently targeting.
    // Priority:
    //   1. The composer draft's `activeProvider` — the user's unsaved pick
    //      from the model picker (must win, otherwise the UI appears to
    //      ignore picker selections).
    //   2. Thread's persisted instance id (server-side saved selection).
    //   3. Project default's instance id.
    //   4. First enabled entry matching the current driver kind.
    //   5. First enabled entry overall / default instance for the kind.
    //
    const selectedInstanceId = useMemo<ProviderInstanceId>(() => {
      const candidates: Array<string | null | undefined> = [
        composerDraft.activeProvider,
        activeThread?.session?.providerInstanceId,
        activeThreadModelSelection?.instanceId,
        activeProjectDefaultModelSelection?.instanceId,
      ];
      for (const [index, candidate] of candidates.entries()) {
        if (!candidate) continue;
        const match = providerInstanceEntries.find(
          (entry) => entry.instanceId === candidate && entry.enabled,
        );
        if (match) {
          // When locked to a specific driver kind, ignore persisted instance
          // ids from a different kind or continuation group.
          if (lockedProvider && match.driverKind !== lockedProvider) continue;
          // A saved thread/project instance of another kind than the
          // resolved provider is a machine default that was passed over
          // (a logged-out harness, or Uno Code now that Hermes is the
          // default): only the person's own pick (the draft) may differ.
          if (index > 0 && !lockedProvider && match.driverKind !== selectedProvider) continue;
          if (
            lockedContinuationGroupKey &&
            match.continuationGroupKey !== lockedContinuationGroupKey
          ) {
            continue;
          }
          return match.instanceId;
        }
      }
      if (explicitSelectedInstanceId) {
        return ProviderInstanceId.make(explicitSelectedInstanceId);
      }
      const byKind = providerInstanceEntries.find(
        (entry) =>
          entry.enabled &&
          entry.driverKind === selectedProvider &&
          (!lockedContinuationGroupKey ||
            entry.continuationGroupKey === lockedContinuationGroupKey),
      );
      if (byKind) return byKind.instanceId;
      const anyEnabled = providerInstanceEntries.find((entry) => entry.enabled);
      return (
        anyEnabled?.instanceId ??
        providerInstanceEntries[0]?.instanceId ??
        activeThreadModelSelection?.instanceId ??
        activeProjectDefaultModelSelection?.instanceId ??
        ProviderInstanceId.make("codex")
      );
    }, [
      activeProjectDefaultModelSelection?.instanceId,
      activeThread?.session?.providerInstanceId,
      activeThreadModelSelection?.instanceId,
      composerDraft.activeProvider,
      explicitSelectedInstanceId,
      lockedContinuationGroupKey,
      lockedProvider,
      providerInstanceEntries,
      selectedProvider,
    ]);

    // A started chat can move to another agent: who is on offer, and whether
    // the pick moves it (ChatView.logic). An assistant's chat stays locked.
    const chatInstanceId =
      chatProvider === null || lockedProvider !== null
        ? null
        : (activeThread?.session?.providerInstanceId ?? activeThreadModelSelection?.instanceId);
    const pickerInstanceEntries = useMemo(
      () =>
        agentsForStartedChat({
          entries: providerInstanceEntries,
          chatInstanceId,
          keepsAsk: runtimeMode === "approval-required" || holdsOutsideText,
        }),
      [chatInstanceId, holdsOutsideText, providerInstanceEntries, runtimeMode],
    );
    const agentMove = useMemo(
      () =>
        agentMoveTarget({
          entries: providerInstanceEntries,
          chatInstanceId,
          selectedInstanceId,
        }),
      [chatInstanceId, providerInstanceEntries, selectedInstanceId],
    );
    const chatAgent = chatInstanceId
      ? (providerInstanceEntries.find((entry) => entry.instanceId === chatInstanceId) ?? null)
      : null;
    const pickerNote = chatAgent
      ? "Another agent continues this chat with its recent history."
      : null;

    const { modelOptions: composerModelOptions, selectedModel } = useEffectiveComposerModelState({
      threadRef: composerDraftTarget,
      providers: providerStatuses,
      selectedProvider,
      selectedInstanceId,
      threadModelSelection: activeThreadModelSelection,
      projectModelSelection: activeProjectDefaultModelSelection,
      settings,
    });

    // Resolve the active instance's snapshot by `instanceId` so a custom
    // instance gets its own slash commands, skills, and model list — not
    // the first snapshot for the same driver kind.
    const selectedProviderEntry = useMemo(
      () => providerInstanceEntries.find((entry) => entry.instanceId === selectedInstanceId),
      [providerInstanceEntries, selectedInstanceId],
    );
    const selectedProviderStatus = useMemo(
      () => selectedProviderEntry?.snapshot ?? null,
      [selectedProviderEntry],
    );
    const selectedProviderModels = useMemo<ReadonlyArray<ServerProvider["models"][number]>>(
      () => selectedProviderEntry?.models ?? [],
      [selectedProviderEntry],
    );
    const chatPlanLimits = useChatPlanLimits({
      environmentId,
      driver: selectedProvider,
      instanceId: selectedInstanceId,
      model: selectedModel,
    });

    const composerProviderState = useMemo(
      () =>
        getComposerProviderState({
          provider: selectedProvider,
          model: selectedModel,
          models: selectedProviderModels,
          prompt,
          modelOptions: composerModelOptions?.[selectedProvider],
        }),
      [composerModelOptions, prompt, selectedModel, selectedProvider, selectedProviderModels],
    );

    const selectedPromptEffort = composerProviderState.promptEffort;
    const selectedModelOptionsForDispatch = composerProviderState.modelOptionsForDispatch;
    const selectedModelCapabilities = useMemo(
      () => getProviderModelCapabilities(selectedProviderModels, selectedModel, selectedProvider),
      [selectedModel, selectedProvider, selectedProviderModels],
    );
    const hasKnownUnsupportedCodingTools =
      selectedProvider === "uno" && modelCannotRunCodingAgent(selectedModelCapabilities);
    // Premium model picked: say so when its answers come from Smart (credit used up).
    const unoPremiumSelected = isUnoPremiumModelSelected({
      driverKind: selectedProvider,
      slug: selectedModel,
      capabilities: selectedModelCapabilities,
    });
    // Personal AI: модель на личном GPU. Пока не поднята — сообщение ждёт в
    // поле ввода и уходит само, когда модель готова.
    const personalAiId =
      selectedProvider === "uno" && isPersonalAiModel(selectedModelCapabilities)
        ? personalAiModelId(normalizeModelSlug(selectedModel, selectedProvider) ?? selectedModel)
        : null;
    const personalAi = usePersonalAi(personalAiId);
    const personalAiModel = personalAi.model;
    const startPersonalAi = personalAi.start;
    const personalAiBlocksSend = personalAiId !== null && !personalAiCanSend(personalAi.model);
    // Claude Code with no sign-in of its own would run on Uno credits: ask
    // first ("Sign in / Use Uno credits"), send nothing until the person
    // picks. A message sent meanwhile waits here and goes out by itself.
    const environmentServerSettings = useEnvironmentSettings(environmentId);
    const unoCreditsChoice = unoCreditsChoiceNeeded({
      provider: selectedProviderStatus,
      settings: environmentServerSettings,
      lastError: activeThread?.error ?? activeThread?.session?.lastError ?? null,
    });
    const smartTarget = useMemo(
      () =>
        lockedProvider === null || lockedProvider === "uno"
          ? unoSmartTarget(providerStatuses)
          : null,
      [lockedProvider, providerStatuses],
    );
    // The instance the waiting message is for (Smart, when switched from the choice).
    const [unoCreditsQueuedFor, setUnoCreditsQueuedFor] = useState<string | null>(null);
    const [personalAiQueued, setPersonalAiQueued] = useState(false);
    useEffect(() => {
      setPersonalAiQueued(false);
    }, [personalAiId]);
    const imageAttachmentSupport = useMemo(
      () => deriveImageAttachmentSupport(selectedModelCapabilities, selectedProvider),
      [selectedModelCapabilities, selectedProvider],
    );
    const hasKnownUnsupportedImageAttachments =
      imageAttachmentSupport === "unsupported" && composerImages.length > 0;
    const hasUnknownImageAttachmentSupport =
      imageAttachmentSupport === "unknown" && composerImages.length > 0;
    const imageAttachmentTooltip =
      imageAttachmentSupport === "unsupported"
        ? "Attach files or video. Pictures are saved to Uploads; this model can't see them."
        : imageAttachmentSupport === "unknown"
          ? "Attach files. Image support is unknown for this model."
          : "Attach files, images or video";
    // Plan mode is legacy (Settings → Legacy, upstream 48aa875c0e): off, no
    // Build/Plan switch, no /plan or /default, no Shift+Tab — and ChatView
    // forces the effective mode to "default", so nobody is stuck in plan.
    const planModeUiEnabled = useSettings((settings) => settings.planModeEnabled);
    const composerProviderControls = useMemo(
      () => ({
        showInteractionModeToggle:
          planModeUiEnabled && getProviderInteractionModeToggle(providerStatuses, selectedProvider),
      }),
      [planModeUiEnabled, providerStatuses, selectedProvider],
    );
    // The Uno chat always runs on Hermes (0.0.84): its engine picker writes
    // the chat's own selection on the daemon; turns carry exactly that.
    // Every conversation with Uno (0.0.85), not only the main one.
    const isAssistantChat = activeThread ? isAssistantConversation(activeThread) : false;
    // Variant D: a persona's channel says its own name, not Uno's.
    const persona = useTeammateOfThread(environmentId, activeThread?.id ?? "");
    const goalAvailable = !isAssistantChat && !holdsOutsideText;
    const assistantLlm = useAssistantLlm(isAssistantChat ? environmentId : null);
    const assistantEngine = isAssistantChat && assistantLlm.supported;
    const assistantSendBlock = assistantEngine
      ? assistantEngineSendBlock(assistantLlm.status)
      : null;
    const assistantThreadModelSelection = activeThread?.modelSelection;
    const selectedModelSelection = useMemo<ModelSelection>(
      () =>
        assistantEngine
          ? coerceAssistantModelSelection(assistantThreadModelSelection)
          : createModelSelection(
              selectedInstanceId,
              selectedModel,
              selectedModelOptionsForDispatch,
            ),
      [
        assistantEngine,
        assistantThreadModelSelection,
        selectedInstanceId,
        selectedModel,
        selectedModelOptionsForDispatch,
      ],
    );
    const selectedModelForPicker = selectedModel;
    // Instance-keyed option list so the picker can show each configured
    // instance (built-in + custom) as a first-class sidebar entry. The
    // options are server-reported models plus that exact instance's
    // configured custom models; selected slugs are not injected into lists.
    const modelOptionsByInstance = useMemo<
      ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>
    >(() => {
      const out = new Map<ProviderInstanceId, ReadonlyArray<AppModelOption>>();
      for (const entry of providerInstanceEntries) {
        out.set(entry.instanceId, getAppModelOptionsForInstance(settings, entry));
      }
      return out;
    }, [providerInstanceEntries, settings]);
    const selectedModelForPickerWithCustomFallback = useMemo(() => {
      const currentOptions = modelOptionsByInstance.get(selectedInstanceId) ?? [];
      return currentOptions.some((option) => option.slug === selectedModelForPicker)
        ? selectedModelForPicker
        : (normalizeModelSlug(selectedModelForPicker, selectedProvider) ?? selectedModelForPicker);
    }, [modelOptionsByInstance, selectedInstanceId, selectedModelForPicker, selectedProvider]);

    // ------------------------------------------------------------------
    // Context window
    // ------------------------------------------------------------------
    const activeContextWindow = useMemo(
      () => deriveLatestContextWindowSnapshot(activeThreadActivities ?? []),
      [activeThreadActivities],
    );

    // ------------------------------------------------------------------
    // Composer-local state
    // ------------------------------------------------------------------
    const [composerCursor, setComposerCursor] = useState(() =>
      collapseExpandedComposerCursor(prompt, prompt.length),
    );
    const [composerTrigger, setComposerTrigger] = useState<ComposerTrigger | null>(() =>
      detectComposerTrigger(prompt, prompt.length),
    );
    const [composerHighlightedItemId, setComposerHighlightedItemId] = useState<string | null>(null);
    const [composerHighlightedSearchKey, setComposerHighlightedSearchKey] = useState<string | null>(
      null,
    );
    const [isDragOverComposer, setIsDragOverComposer] = useState(false);
    const [isComposerFooterCompact, setIsComposerFooterCompact] = useState(false);
    const [isComposerPrimaryActionsCompact, setIsComposerPrimaryActionsCompact] = useState(false);
    const [isComposerModelPickerOpen, setIsComposerModelPickerOpen] = useState(false);
    const [isComposerFocused, setIsComposerFocused] = useState(false);
    const isMobileViewport = useMediaQuery("max-sm");
    const isComposerCollapsedMobile = (isMobileViewport || forceCompact) && !isComposerFocused;

    // ------------------------------------------------------------------
    // Refs
    // ------------------------------------------------------------------
    const composerEditorRef = useRef<ComposerPromptEditorHandle>(null);
    // The one-line box of the full-screen tab's chat block (`inDock`): there is
    // no rich editor then, so "focus the composer" lands here.
    const dockPromptInputRef = useRef<HTMLInputElement | null>(null);
    const composerFormRef = useRef<HTMLFormElement>(null);
    const composerSurfaceRef = useRef<HTMLDivElement>(null);
    const imageAttachmentInputRef = useRef<HTMLInputElement>(null);
    const composerFormHeightRef = useRef(0);
    const composerSelectLockRef = useRef(false);
    const composerMenuOpenRef = useRef(false);
    const composerMenuItemsRef = useRef<ComposerCommandItem[]>([]);
    const activeComposerMenuItemRef = useRef<ComposerCommandItem | null>(null);
    const composerBlurFrameRef = useRef<number | null>(null);
    const mobileComposerExpandFrameRef = useRef<number | null>(null);
    const mobileComposerExpandReleaseFrameRef = useRef<number | null>(null);
    const mobileComposerExpandInFlightRef = useRef(false);
    const [isPlanLimitsOpen, setIsPlanLimitsOpen] = useState(false);
    const [isStashMenuOpen, setIsStashMenuOpen] = useState(false);
    // A computer on an older Work doesn't list the composer's newer shortcuts.
    const shortcutBindings = useMemo(() => withAppShortcutDefaults(keybindings), [keybindings]);
    const dragDepthRef = useRef(0);
    const pasteAsTextUntilRef = useRef(0);
    const videoAbortControllersRef = useRef<Map<string, AbortController>>(new Map());

    // ------------------------------------------------------------------
    // Derived: composer send state
    // ------------------------------------------------------------------
    const composerQuotes = useComposerQuotes(activeThreadId);
    const activeThreadIdRef = useRef(activeThreadId);
    activeThreadIdRef.current = activeThreadId;
    const composerSendState = useMemo(
      () =>
        deriveComposerSendState({
          prompt,
          imageCount:
            composerImages.length +
            composerVideos.length +
            composerFiles.length +
            composerQuotes.length,
          terminalContexts: composerTerminalContexts,
        }),
      [
        composerFiles.length,
        composerImages.length,
        composerQuotes.length,
        composerTerminalContexts,
        composerVideos.length,
        prompt,
      ],
    );

    // ------------------------------------------------------------------
    // Derived: composer trigger / menu
    // ------------------------------------------------------------------
    const composerTriggerKind = composerTrigger?.kind ?? null;
    const pathTriggerQuery = composerTrigger?.kind === "path" ? composerTrigger.query : "";
    const isPathTrigger = composerTriggerKind === "path";
    const [debouncedPathQuery, composerPathQueryDebouncer] = useDebouncedValue(
      pathTriggerQuery,
      { wait: COMPOSER_PATH_QUERY_DEBOUNCE_MS },
      (debouncerState) => ({ isPending: debouncerState.isPending }),
    );
    const effectivePathQuery = pathTriggerQuery.length > 0 ? debouncedPathQuery : "";
    const workspaceEntriesQuery = useQuery(
      projectSearchEntriesQueryOptions({
        environmentId,
        cwd: gitCwd,
        query: effectivePathQuery,
        enabled: isPathTrigger,
        limit: 80,
      }),
    );
    const workspaceEntries = workspaceEntriesQuery.data?.entries ?? EMPTY_PROJECT_ENTRIES;

    const composerMenuItems = useMemo<ComposerCommandItem[]>(() => {
      if (!composerTrigger) return [];
      if (composerTrigger.kind === "path") {
        return workspaceEntries.map((entry) => ({
          id: `path:${entry.kind}:${entry.path}`,
          type: "path",
          path: entry.path,
          pathKind: entry.kind,
          label: basenameOfPath(entry.path),
          description: entry.parentPath ?? "",
        }));
      }
      if (composerTrigger.kind === "slash-command") {
        const builtInSlashCommandItems = [
          {
            id: "slash:model",
            type: "slash-command",
            command: "model",
            label: "/model",
            description: "Switch the model for this chat",
          },
          ...(goalAvailable
            ? ([
                {
                  id: "slash:goal",
                  type: "slash-command",
                  command: "goal",
                  label: "/goal",
                  description: "Keep working until a goal is met",
                },
              ] as const)
            : []),
          ...(chatPlanLimits.account !== null || chatPlanLimits.harness !== null
            ? ([
                {
                  id: "slash:limits",
                  type: "slash-command",
                  command: "limits",
                  label: "/limits",
                  description: "See how much of your AI plan is left",
                },
              ] as const)
            : []),
          ...(planModeUiEnabled
            ? ([
                {
                  id: "slash:plan",
                  type: "slash-command",
                  command: "plan",
                  label: "/plan",
                  description: "Switch this chat into plan mode",
                },
                {
                  id: "slash:default",
                  type: "slash-command",
                  command: "default",
                  label: "/default",
                  description: "Switch this chat back to normal build mode",
                },
              ] as const)
            : []),
        ] satisfies ReadonlyArray<Extract<ComposerCommandItem, { type: "slash-command" }>>;
        const providerSlashCommandItems = (selectedProviderStatus?.slashCommands ?? [])
          // `/goal` is ours on every agent.
          .filter((command) => command.name !== "goal")
          .map((command) => ({
            id: `provider-slash-command:${selectedProvider}:${command.name}`,
            type: "provider-slash-command" as const,
            provider: selectedProvider,
            command,
            label: `/${command.name}`,
            description: command.description ?? command.input?.hint ?? "Run agent command",
          }));
        const query = composerTrigger.query.trim().toLowerCase();
        const slashCommandItems = [...builtInSlashCommandItems, ...providerSlashCommandItems];
        if (!query) {
          return slashCommandItems;
        }
        return searchSlashCommandItems(slashCommandItems, query);
      }
      if (composerTrigger.kind === "skill") {
        return searchProviderSkills(
          selectedProviderStatus?.skills ?? [],
          composerTrigger.query,
        ).map((skill) => ({
          id: `skill:${selectedProvider}:${skill.name}`,
          type: "skill" as const,
          provider: selectedProvider,
          skill,
          label: formatProviderSkillDisplayName(skill),
          description:
            skill.shortDescription ??
            skill.description ??
            (skill.scope ? `${skill.scope} skill` : "Run agent skill"),
        }));
      }
      return [];
    }, [
      composerTrigger,
      planModeUiEnabled,
      goalAvailable,
      chatPlanLimits.account,
      chatPlanLimits.harness,
      selectedProvider,
      selectedProviderStatus,
      workspaceEntries,
    ]);

    const composerMenuOpen = Boolean(composerTrigger);
    const composerMenuSearchKey = composerTrigger
      ? `${composerTrigger.kind}:${composerTrigger.query.trim().toLowerCase()}`
      : null;
    const activeComposerMenuItem = useMemo(() => {
      const activeItemId = resolveComposerMenuActiveItemId({
        items: composerMenuItems,
        highlightedItemId: composerHighlightedItemId,
        currentSearchKey: composerMenuSearchKey,
        highlightedSearchKey: composerHighlightedSearchKey,
      });
      return composerMenuItems.find((item) => item.id === activeItemId) ?? null;
    }, [
      composerHighlightedItemId,
      composerHighlightedSearchKey,
      composerMenuItems,
      composerMenuSearchKey,
    ]);

    composerMenuOpenRef.current = composerMenuOpen;
    composerMenuItemsRef.current = composerMenuItems;
    activeComposerMenuItemRef.current = activeComposerMenuItem;

    const nonPersistedComposerImageIdSet = useMemo(
      () => new Set(nonPersistedComposerImageIds),
      [nonPersistedComposerImageIds],
    );

    const isComposerApprovalState = activePendingApproval !== null;
    // The approval itself is asked in the feed, on a phone too. Only the
    // preview's focus mode hides the feed: there the composer has to ask.
    const approvalInComposer = isComposerApprovalState && forceCompact && isComposerCollapsedMobile;
    const activePendingUserInput = pendingUserInputs[0] ?? null;
    const hasComposerHeader =
      approvalInComposer ||
      pendingUserInputs.length > 0 ||
      (showPlanFollowUpPrompt && activeProposedPlan !== null);
    const showCollapsedMobilePromptRow =
      isComposerCollapsedMobile && !approvalInComposer && pendingUserInputs.length === 0;

    const composerFooterHasWideActions = showPlanFollowUpPrompt || activePendingProgress !== null;
    const showPlanSidebarToggle = Boolean(activePlan || sidebarProposedPlan || planSidebarOpen);
    const composerFooterActionLayoutKey = useMemo(() => {
      if (activePendingProgress) {
        return `pending:${activePendingProgress.questionIndex}:${activePendingProgress.isLastQuestion}:${activePendingIsResponding}`;
      }
      if (phase === "running") {
        return "running";
      }
      if (showPlanFollowUpPrompt) {
        return prompt.trim().length > 0 ? "plan:refine" : "plan:implement";
      }
      return `idle:${composerSendState.hasSendableContent}:${isSendBusy}:${isConnecting}:${isPreparingWorktree}`;
    }, [
      activePendingIsResponding,
      activePendingProgress,
      composerSendState.hasSendableContent,
      isConnecting,
      isPreparingWorktree,
      isSendBusy,
      phase,
      prompt,
      showPlanFollowUpPrompt,
    ]);

    const isComposerMenuLoading =
      composerTriggerKind === "path" &&
      ((pathTriggerQuery.length > 0 && composerPathQueryDebouncer.state.isPending) ||
        workspaceEntriesQuery.isLoading ||
        workspaceEntriesQuery.isFetching);
    const composerMenuEmptyState = useMemo(() => {
      if (composerTriggerKind === "skill") {
        return "No skills found. Try / to browse agent commands.";
      }
      if (composerTriggerKind === "path") return "No matching files or folders.";
      // /limits reads a Claude or Codex plan: Uno AI's own limit lives in Settings.
      return composerTrigger?.query.trim().toLowerCase() === "limits"
        ? "With Uno AI, your AI time is in Settings → Account."
        : "No matching command.";
    }, [composerTrigger?.query, composerTriggerKind]);

    // ------------------------------------------------------------------
    // Provider traits UI
    // ------------------------------------------------------------------
    const setPromptFromTraits = useCallback(
      (nextPrompt: string) => {
        if (nextPrompt === promptRef.current) {
          scheduleComposerFocus();
          return;
        }
        promptRef.current = nextPrompt;
        setComposerDraftPrompt(composerDraftTarget, nextPrompt);
        const nextCursor = collapseExpandedComposerCursor(nextPrompt, nextPrompt.length);
        setComposerCursor(nextCursor);
        setComposerTrigger(detectComposerTrigger(nextPrompt, nextPrompt.length));
        scheduleComposerFocus();
      },
      [composerDraftTarget, promptRef, scheduleComposerFocus, setComposerDraftPrompt],
    );

    // The Uno chat has no harness traits (effort, context size…) to pick: its
    // engine picker is the whole choice.
    const modelEffort = modelEffortPickerProps(
      assistantEngine || !(routeKind === "server" || (routeKind === "draft" && draftId))
        ? null
        : {
            provider: selectedProvider,
            ...(routeKind === "server" ? { threadRef: routeThreadRef } : {}),
            ...(routeKind === "draft" && draftId ? { draftId } : {}),
            model: selectedModel,
            models: selectedProviderModels,
            modelOptions: composerModelOptions?.[selectedProvider],
            prompt,
            onPromptChange: setPromptFromTraits,
          },
    );
    const pendingPrimaryAction = useMemo(
      () =>
        activePendingProgress
          ? {
              questionIndex: activePendingProgress.questionIndex,
              isLastQuestion: activePendingProgress.isLastQuestion,
              canAdvance: activePendingProgress.canAdvance,
              isResponding: activePendingIsResponding,
              isComplete: Boolean(activePendingResolvedAnswers),
            }
          : null,
      [activePendingIsResponding, activePendingProgress, activePendingResolvedAnswers],
    );
    const collapsedComposerPrimaryActionDisabled =
      phase === "running" ||
      isSendBusy ||
      isConnecting ||
      hasKnownUnsupportedCodingTools ||
      hasKnownUnsupportedImageAttachments ||
      !composerSendState.hasSendableContent;
    const collapsedComposerPrimaryActionLabel = "Send message";
    const showMobilePendingAnswerActions =
      isMobileViewport && !isComposerCollapsedMobile && pendingPrimaryAction !== null;

    // ------------------------------------------------------------------
    // Prompt helpers
    // ------------------------------------------------------------------
    const setPrompt = useCallback(
      (nextPrompt: string) => {
        setComposerDraftPrompt(composerDraftTarget, nextPrompt);
      },
      [composerDraftTarget, setComposerDraftPrompt],
    );

    const addComposerImage = useCallback(
      (image: ComposerImageAttachment) => {
        addComposerDraftImage(composerDraftTarget, image);
      },
      [composerDraftTarget, addComposerDraftImage],
    );

    const addComposerImagesToDraft = useCallback(
      (images: ComposerImageAttachment[]) => {
        addComposerDraftImages(composerDraftTarget, images);
      },
      [composerDraftTarget, addComposerDraftImages],
    );

    const removeComposerImageFromDraft = useCallback(
      (imageId: string) => {
        removeComposerDraftImage(composerDraftTarget, imageId);
      },
      [composerDraftTarget, removeComposerDraftImage],
    );

    const removeComposerTerminalContextFromDraft = useCallback(
      (contextId: string) => {
        const contextIndex = composerTerminalContexts.findIndex(
          (context) => context.id === contextId,
        );
        if (contextIndex < 0) return;
        const removal = removeInlineTerminalContextPlaceholder(promptRef.current, contextIndex);
        promptRef.current = removal.prompt;
        setPrompt(removal.prompt);
        removeComposerDraftTerminalContext(composerDraftTarget, contextId);
        const nextCursor = collapseExpandedComposerCursor(removal.prompt, removal.cursor);
        setComposerCursor(nextCursor);
        setComposerTrigger(detectComposerTrigger(removal.prompt, removal.cursor));
      },
      [
        composerDraftTarget,
        composerTerminalContexts,
        promptRef,
        removeComposerDraftTerminalContext,
        setPrompt,
      ],
    );

    // ------------------------------------------------------------------
    // Sync refs back to parent
    // ------------------------------------------------------------------
    // Only when the clamp moves the cursor: an unconditional setState here runs
    // on every keystroke, and while the composer already has an update pending
    // React can't skip it, so every keystroke commit left another render
    // pending. A fast enough stream of prompt changes (fast typing, dictation)
    // then hit React's nested-update limit — error #185 "Maximum update depth".
    const composerCursorRef = useRef(composerCursor);
    composerCursorRef.current = composerCursor;
    useEffect(() => {
      promptRef.current = prompt;
      const clamped = clampCollapsedComposerCursor(prompt, composerCursorRef.current);
      if (clamped !== composerCursorRef.current) setComposerCursor(clamped);
    }, [prompt, promptRef]);

    useEffect(() => {
      composerImagesRef.current = composerImages;
    }, [composerImages, composerImagesRef]);

    useEffect(() => {
      composerVideosRef.current = composerVideos;
    }, [composerVideos, composerVideosRef]);

    useEffect(() => {
      composerTerminalContextsRef.current = composerTerminalContexts;
    }, [composerTerminalContexts, composerTerminalContextsRef]);

    const cleanupComposerVideos = useCallback(() => {
      for (const controller of videoAbortControllersRef.current.values()) {
        controller.abort();
      }
      videoAbortControllersRef.current.clear();
      for (const video of composerVideosRef.current) {
        URL.revokeObjectURL(video.previewUrl);
      }
      composerVideosRef.current = [];
    }, [composerVideosRef]);

    // ------------------------------------------------------------------
    // Composer menu highlight sync
    // ------------------------------------------------------------------
    useEffect(() => {
      if (!composerMenuOpen) {
        setComposerHighlightedItemId(null);
        setComposerHighlightedSearchKey(null);
        return;
      }
      const nextActiveItemId = resolveComposerMenuActiveItemId({
        items: composerMenuItems,
        highlightedItemId: composerHighlightedItemId,
        currentSearchKey: composerMenuSearchKey,
        highlightedSearchKey: composerHighlightedSearchKey,
      });
      setComposerHighlightedItemId((existing) =>
        existing === nextActiveItemId ? existing : nextActiveItemId,
      );
      setComposerHighlightedSearchKey((existing) =>
        existing === composerMenuSearchKey ? existing : composerMenuSearchKey,
      );
    }, [
      composerHighlightedItemId,
      composerHighlightedSearchKey,
      composerMenuItems,
      composerMenuOpen,
      composerMenuSearchKey,
    ]);

    const lastSyncedPendingInputRef = useRef<{
      requestId: string | null;
      questionId: string | null;
    } | null>(null);

    useEffect(() => {
      const nextCustomAnswer = activePendingProgress?.customAnswer;
      if (typeof nextCustomAnswer !== "string") {
        lastSyncedPendingInputRef.current = null;
        return;
      }

      const nextRequestId = activePendingUserInput?.requestId ?? null;
      const nextQuestionId = activePendingProgress?.activeQuestion?.id ?? null;
      const questionChanged =
        lastSyncedPendingInputRef.current?.requestId !== nextRequestId ||
        lastSyncedPendingInputRef.current?.questionId !== nextQuestionId;
      const textChangedExternally = promptRef.current !== nextCustomAnswer;

      lastSyncedPendingInputRef.current = {
        requestId: nextRequestId,
        questionId: nextQuestionId,
      };

      if (!questionChanged && !textChangedExternally) {
        return;
      }

      promptRef.current = nextCustomAnswer;
      const nextCursor = collapseExpandedComposerCursor(nextCustomAnswer, nextCustomAnswer.length);
      setComposerCursor(nextCursor);
      setComposerTrigger(
        detectComposerTrigger(
          nextCustomAnswer,
          expandCollapsedComposerCursor(nextCustomAnswer, nextCursor),
        ),
      );
      setComposerHighlightedItemId(null);
    }, [
      activePendingProgress?.customAnswer,
      activePendingProgress?.activeQuestion?.id,
      activePendingUserInput?.requestId,
      promptRef,
    ]);

    // ------------------------------------------------------------------
    // Reset compositor state on thread/draft change
    // ------------------------------------------------------------------
    useEffect(() => {
      setComposerHighlightedItemId(null);
      setComposerCursor(
        collapseExpandedComposerCursor(promptRef.current, promptRef.current.length),
      );
      setComposerTrigger(detectComposerTrigger(promptRef.current, promptRef.current.length));
      dragDepthRef.current = 0;
      setIsDragOverComposer(false);
      cleanupComposerVideos();
      setComposerVideos([]);
      setComposerFilesState(() => []);
      setAnswerFiles([]);
    }, [draftId, activeThreadId, cleanupComposerVideos, promptRef, setComposerFilesState]);

    // An answered question takes its files with it.
    const openQuestionRequestId = pendingUserInputs[0]?.requestId ?? null;
    useEffect(() => {
      setAnswerFiles([]);
    }, [openQuestionRequestId]);

    // Files attached on Home's composer for this new chat (after the reset
    // above, before ChatView's pending send).
    const handedOffFileCount = useComposerFileHandoffStore((store) =>
      draftId ? (store.pending[draftId]?.length ?? 0) : 0,
    );
    useEffect(() => {
      if (!draftId || handedOffFileCount === 0) return;
      const handed = useComposerFileHandoffStore.getState().take(draftId);
      if (handed.length > 0) setComposerFilesState((current) => [...current, ...handed]);
    }, [draftId, handedOffFileCount, setComposerFilesState]);

    // ⌘⇧V keeps a big paste as text. Browsers deliver the keydown before the paste.
    useEffect(() => {
      const onKeyDown = (event: KeyboardEvent) => {
        if (
          event.target instanceof Node &&
          composerFormRef.current?.contains(event.target) &&
          isPasteAsTextShortcut(event, isMacPlatform(navigator.platform))
        ) {
          pasteAsTextUntilRef.current = Date.now() + 1_000;
        }
      };
      window.addEventListener("keydown", onKeyDown, true);
      return () => window.removeEventListener("keydown", onKeyDown, true);
    }, []);

    // ------------------------------------------------------------------
    // Footer compact layout observation
    // ------------------------------------------------------------------
    useLayoutEffect(() => {
      const composerForm = composerFormRef.current;
      if (!composerForm) return;
      const measureComposerFormWidth = () => composerForm.clientWidth;
      const measureFooterCompactness = () => {
        const composerFormWidth = measureComposerFormWidth();
        const footerCompact = shouldUseCompactComposerFooter(composerFormWidth, {
          hasWideActions: composerFooterHasWideActions,
        });
        const primaryActionsCompact =
          footerCompact &&
          shouldUseCompactComposerPrimaryActions(composerFormWidth, {
            hasWideActions: composerFooterHasWideActions,
          });
        return {
          primaryActionsCompact,
          footerCompact,
        };
      };

      composerFormHeightRef.current = composerForm.getBoundingClientRect().height;
      const initialCompactness = measureFooterCompactness();
      setIsComposerPrimaryActionsCompact(initialCompactness.primaryActionsCompact);
      setIsComposerFooterCompact(initialCompactness.footerCompact);
      if (typeof ResizeObserver === "undefined") return;

      const observer = new ResizeObserver((entries) => {
        const [entry] = entries;
        if (!entry) return;
        const nextCompactness = measureFooterCompactness();
        setIsComposerPrimaryActionsCompact((previous) =>
          previous === nextCompactness.primaryActionsCompact
            ? previous
            : nextCompactness.primaryActionsCompact,
        );
        setIsComposerFooterCompact((previous) =>
          previous === nextCompactness.footerCompact ? previous : nextCompactness.footerCompact,
        );
        const nextHeight = entry.contentRect.height;
        const previousHeight = composerFormHeightRef.current;
        composerFormHeightRef.current = nextHeight;
        if (previousHeight > 0 && Math.abs(nextHeight - previousHeight) < 0.5) return;
        if (!shouldAutoScrollRef.current) return;
        scheduleStickToBottom();
      });

      observer.observe(composerForm);
      return () => {
        observer.disconnect();
      };
    }, [
      activeThreadId,
      composerFooterActionLayoutKey,
      composerFooterHasWideActions,
      scheduleStickToBottom,
      shouldAutoScrollRef,
    ]);

    // ------------------------------------------------------------------
    // Image persist effect
    // ------------------------------------------------------------------
    useEffect(() => {
      let cancelled = false;
      void (async () => {
        if (composerImages.length === 0) {
          clearComposerDraftPersistedAttachments(composerDraftTarget);
          return;
        }
        const getPersistedAttachmentsForThread = () =>
          getComposerDraft(composerDraftTarget)?.persistedAttachments ?? [];
        try {
          const currentPersistedAttachments = getPersistedAttachmentsForThread();
          const existingPersistedById = new Map(
            currentPersistedAttachments.map((attachment) => [attachment.id, attachment]),
          );
          const stagedAttachmentById = new Map<string, PersistedComposerImageAttachment>();
          await Promise.all(
            composerImages.map(async (image) => {
              try {
                const dataUrl = await readFileAsDataUrl(image.file);
                stagedAttachmentById.set(image.id, {
                  id: image.id,
                  name: image.name,
                  mimeType: image.mimeType,
                  sizeBytes: image.sizeBytes,
                  dataUrl,
                });
              } catch {
                const existingPersisted = existingPersistedById.get(image.id);
                if (existingPersisted) {
                  stagedAttachmentById.set(image.id, existingPersisted);
                }
              }
            }),
          );
          const serialized = Array.from(stagedAttachmentById.values());
          if (cancelled) return;
          syncComposerDraftPersistedAttachments(composerDraftTarget, serialized);
        } catch {
          const currentImageIds = new Set(composerImages.map((image) => image.id));
          const fallbackPersistedAttachments = getPersistedAttachmentsForThread();
          const fallbackPersistedIds = fallbackPersistedAttachments
            .map((attachment) => attachment.id)
            .filter((id) => currentImageIds.has(id));
          const fallbackPersistedIdSet = new Set(fallbackPersistedIds);
          const fallbackAttachments = fallbackPersistedAttachments.filter((attachment) =>
            fallbackPersistedIdSet.has(attachment.id),
          );
          if (cancelled) return;
          syncComposerDraftPersistedAttachments(composerDraftTarget, fallbackAttachments);
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [
      composerDraftTarget,
      clearComposerDraftPersistedAttachments,
      composerImages,
      getComposerDraft,
      syncComposerDraftPersistedAttachments,
    ]);

    // ------------------------------------------------------------------
    // Callbacks: prompt change
    // ------------------------------------------------------------------
    // ↑ / ↓ recall of sent messages (upstream fd773172e7). Entries are built
    // on the keypress, not per render: the chat changes on every streamed delta.
    const promptHistoryPositionRef = useRef<ComposerPromptHistoryPosition | null>(null);
    const promptHistoryMessagesRef = useRef(activeThread?.messages);
    promptHistoryMessagesRef.current = activeThread?.messages;
    // A recall from chat A is never active in chat B.
    const promptHistoryTargetKey =
      typeof composerDraftTarget === "string"
        ? composerDraftTarget
        : `${composerDraftTarget.environmentId}:${composerDraftTarget.threadId}`;
    useEffect(() => {
      promptHistoryPositionRef.current = null;
    }, [promptHistoryTargetKey]);
    const navigatePromptHistory = (
      direction: "backward" | "forward",
      event: KeyboardEvent,
    ): boolean => {
      if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || event.isComposing) {
        return false;
      }
      if (isComposerApprovalState || pendingUserInputs.length > 0) return false;
      // Something attached: recalling old text into it is never what ↑ meant.
      if (
        composerImagesRef.current.length > 0 ||
        composerVideosRef.current.length > 0 ||
        composerFilesRef.current.length > 0
      ) {
        return false;
      }
      const current = promptRef.current;
      if (promptHistoryPositionRef.current === null && current.length > 0) return false;
      const cursor = expandCollapsedComposerCursor(current, composerCursorRef.current);
      if (!isCaretOnPromptEdge(current, cursor, direction === "backward" ? "start" : "end")) {
        return false;
      }
      const step = stepComposerPromptHistory({
        direction,
        entries: buildComposerPromptHistoryEntries(promptHistoryMessagesRef.current ?? []),
        position: promptHistoryPositionRef.current,
        currentPrompt: current,
      });
      if (!step) return false;
      promptHistoryPositionRef.current = step.position;
      promptRef.current = step.prompt;
      setComposerDraftPrompt(composerDraftTarget, step.prompt);
      setComposerCursor(collapseExpandedComposerCursor(step.prompt, step.prompt.length));
      setComposerTrigger(null);
      setComposerHighlightedItemId(null);
      return true;
    };

    const onPromptChange = useCallback(
      (
        nextPrompt: string,
        nextCursor: number,
        expandedCursor: number,
        cursorAdjacentToMention: boolean,
        terminalContextIds: string[],
      ) => {
        if (activePendingProgress?.activeQuestion && pendingUserInputs.length > 0) {
          setComposerCursor(nextCursor);
          setComposerTrigger(
            cursorAdjacentToMention ? null : detectComposerTrigger(nextPrompt, expandedCursor),
          );
          onChangeActivePendingUserInputCustomAnswer(
            activePendingProgress.activeQuestion.id,
            nextPrompt,
            nextCursor,
            expandedCursor,
            cursorAdjacentToMention,
          );
          return;
        }
        promptRef.current = nextPrompt;
        setPrompt(nextPrompt);
        // Any edit ends ↑ browsing (fd773172e7).
        if (promptHistoryPositionRef.current?.recalled !== nextPrompt) {
          promptHistoryPositionRef.current = null;
        }
        if (!terminalContextIdListsEqual(composerTerminalContexts, terminalContextIds)) {
          setComposerDraftTerminalContexts(
            composerDraftTarget,
            syncTerminalContextsByIds(composerTerminalContexts, terminalContextIds),
          );
        }
        setComposerCursor(nextCursor);
        setComposerTrigger(
          cursorAdjacentToMention ? null : detectComposerTrigger(nextPrompt, expandedCursor),
        );
      },
      [
        activePendingProgress?.activeQuestion,
        pendingUserInputs.length,
        onChangeActivePendingUserInputCustomAnswer,
        promptRef,
        setPrompt,
        composerDraftTarget,
        composerTerminalContexts,
        setComposerDraftTerminalContexts,
      ],
    );

    // ------------------------------------------------------------------
    // Callbacks: prompt replacement / menu
    // ------------------------------------------------------------------
    const applyPromptReplacement = useCallback(
      (
        rangeStart: number,
        rangeEnd: number,
        replacement: string,
        options?: { expectedText?: string; focusEditorAfterReplace?: boolean },
      ): boolean => {
        const currentText = promptRef.current;
        const safeStart = Math.max(0, Math.min(currentText.length, rangeStart));
        const safeEnd = Math.max(safeStart, Math.min(currentText.length, rangeEnd));
        if (
          options?.expectedText !== undefined &&
          currentText.slice(safeStart, safeEnd) !== options.expectedText
        ) {
          return false;
        }
        const next = replaceTextRange(promptRef.current, rangeStart, rangeEnd, replacement);
        const nextCursor = collapseExpandedComposerCursor(next.text, next.cursor);
        const nextExpandedCursor = expandCollapsedComposerCursor(next.text, nextCursor);
        promptRef.current = next.text;
        const activePendingQuestion = activePendingProgress?.activeQuestion;
        if (activePendingQuestion && activePendingUserInput) {
          onChangeActivePendingUserInputCustomAnswer(
            activePendingQuestion.id,
            next.text,
            nextCursor,
            nextExpandedCursor,
            false,
          );
        } else {
          setPrompt(next.text);
        }
        setComposerCursor(nextCursor);
        setComposerTrigger(detectComposerTrigger(next.text, nextExpandedCursor));
        if (options?.focusEditorAfterReplace !== false) {
          window.requestAnimationFrame(() => {
            composerEditorRef.current?.focusAt(nextCursor);
          });
        }
        return true;
      },
      [
        activePendingProgress?.activeQuestion,
        activePendingUserInput,
        onChangeActivePendingUserInputCustomAnswer,
        promptRef,
        setPrompt,
      ],
    );

    const readComposerSnapshot = useCallback((): {
      value: string;
      cursor: number;
      expandedCursor: number;
      terminalContextIds: string[];
    } => {
      const editorSnapshot = composerEditorRef.current?.readSnapshot();
      if (editorSnapshot) {
        return editorSnapshot;
      }
      return {
        value: promptRef.current,
        cursor: composerCursor,
        expandedCursor: expandCollapsedComposerCursor(promptRef.current, composerCursor),
        terminalContextIds: composerTerminalContexts.map((context) => context.id),
      };
    }, [composerCursor, composerTerminalContexts, promptRef]);

    // Whose box the words are for: a late transcript never lands in another chat.
    const dictationOwner =
      typeof composerDraftTarget === "string"
        ? composerDraftTarget
        : `${composerDraftTarget.environmentId}:${composerDraftTarget.threadId}`;
    const dictationLiveAnchorRef = useRef<DictationLiveAnchor | null>(null);
    // `promptRef` is what the box was last told to show; the editor catches up a
    // render later. Live words come faster than that, and reading the editor made
    // each new version of the phrase land next to the old one (21.12).
    const captureDictationDraft = useCallback((): DictationDraft => {
      const snapshot = readComposerSnapshot();
      const text = promptRef.current;
      return {
        owner: dictationOwner,
        text,
        cursor: snapshot.value === text ? snapshot.expandedCursor : text.length,
      };
    }, [dictationOwner, promptRef, readComposerSnapshot]);
    const handleDictationLiveStart = useCallback((captured: DictationDraft | null) => {
      dictationLiveAnchorRef.current = startLiveDictation(captured);
    }, []);
    const handleDictationLiveUpdate = useCallback(
      (liveText: string) => {
        const update = resolveLiveDictationUpdate(
          dictationLiveAnchorRef.current,
          captureDictationDraft(),
          liveText,
        );
        if (update.kind === "replace") {
          // Focusing makes the editor report its text back, and mid-phrase that
          // text can still be the previous version. The final insert focuses.
          const applied = applyPromptReplacement(update.start, update.end, update.insertion, {
            focusEditorAfterReplace: false,
          });
          if (applied) dictationLiveAnchorRef.current = update.nextAnchor;
        }
      },
      [applyPromptReplacement, captureDictationDraft],
    );
    const handleDictationLiveCancel = useCallback(() => {
      const revert = resolveLiveDictationRevert(
        dictationLiveAnchorRef.current,
        captureDictationDraft(),
      );
      dictationLiveAnchorRef.current = null;
      if (revert.kind === "revert") {
        applyPromptReplacement(revert.start, revert.end, "");
      }
    }, [applyPromptReplacement, captureDictationDraft]);
    const insertDictationTranscript = useCallback(
      (text: string, captured: DictationDraft | null) => {
        const anchor = dictationLiveAnchorRef.current;
        dictationLiveAnchorRef.current = null;
        const current = captureDictationDraft();
        if (anchor) {
          const update = resolveLiveDictationUpdate(anchor, current, text);
          if (update.kind === "replace") {
            applyPromptReplacement(update.start, update.end, update.insertion);
            return;
          }
          if (update.kind === "noop") {
            scheduleComposerFocus();
            return;
          }
        }
        const result = resolveDictationInsert(captured, current, text);
        if (result.kind === "insert") {
          applyPromptReplacement(result.at, result.at, result.insertion);
        } else if (result.kind === "elsewhere") {
          toastManager.add({
            type: "warning",
            title: "Your words weren't added — the chat changed while they were transcribed.",
            description: text,
          });
        }
      },
      [applyPromptReplacement, captureDictationDraft, scheduleComposerFocus],
    );

    const dictationSupported = isDictationSupported();
    const dictation = useDictation({
      onTranscript: insertDictationTranscript,
      captureDraft: captureDictationDraft,
      onLiveStart: handleDictationLiveStart,
      onLiveUpdate: handleDictationLiveUpdate,
      onLiveCancel: handleDictationLiveCancel,
      onError: showDictationError,
    });
    const dictationRetryChip =
      dictationSupported && dictation.canRetry && dictation.state === "idle" ? (
        <DictationRetryChip onRetry={dictation.retry} onDiscard={dictation.discardRetry} />
      ) : null;
    const toggleDictation = useCallback(() => {
      if (dictation.state === "recording") {
        dictation.stop();
      } else if (dictation.state === "idle") {
        void dictation.start();
      }
    }, [dictation]);
    const dictationTooltip =
      dictation.state === "recording"
        ? "Stop dictation (Esc to cancel)"
        : dictation.state === "transcribing"
          ? "Finishing…"
          : "Dictate";

    const { state: dictationState, cancel: cancelDictation } = dictation;
    useEffect(() => {
      if (dictationState !== "recording") return;
      const handler = (event: globalThis.KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        cancelDictation();
      };
      window.addEventListener("keydown", handler, true);
      return () => window.removeEventListener("keydown", handler, true);
    }, [cancelDictation, dictationState]);

    // Loom Work: a screen recording for this chat (recordingStore.ts). When the
    // agent has watched it, the person's words go into an empty box once.
    const recordingSupported = screenRecordingAvailable();
    const composerRecording = useScreenRecordingStore((state) =>
      activeThreadId ? (state.items[activeThreadId] ?? null) : null,
    );
    const markRecordingPrefilled = useScreenRecordingStore((state) => state.markPrefilled);
    useEffect(() => {
      if (!composerRecording || composerRecording.prefilled) return;
      if (composerRecording.watch.status !== "done" && composerRecording.watch.status !== "skipped")
        return;
      markRecordingPrefilled(composerRecording.threadKey);
      if (promptRef.current.trim().length === 0) {
        setPromptFromTraits(prefilledInstruction(composerRecording.watch.speech));
      }
    }, [composerRecording, markRecordingPrefilled, promptRef, setPromptFromTraits]);

    const resolveActiveComposerTrigger = useCallback((): {
      snapshot: { value: string; cursor: number; expandedCursor: number };
      trigger: ComposerTrigger | null;
    } => {
      const snapshot = readComposerSnapshot();
      return {
        snapshot,
        trigger: detectComposerTrigger(snapshot.value, snapshot.expandedCursor),
      };
    }, [readComposerSnapshot]);

    const onSelectComposerItem = useCallback(
      (item: ComposerCommandItem) => {
        if (composerSelectLockRef.current) return;
        composerSelectLockRef.current = true;
        window.requestAnimationFrame(() => {
          composerSelectLockRef.current = false;
        });
        const { snapshot, trigger } = resolveActiveComposerTrigger();
        if (!trigger) return;
        if (item.type === "path") {
          const replacement = `@${item.path} `;
          const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
            snapshot.value,
            trigger.rangeEnd,
            replacement,
          );
          const applied = applyPromptReplacement(
            trigger.rangeStart,
            replacementRangeEnd,
            replacement,
            { expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd) },
          );
          if (applied) {
            setComposerHighlightedItemId(null);
          }
          return;
        }
        if (item.type === "slash-command") {
          if (item.command === "model") {
            const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
              expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
              focusEditorAfterReplace: false,
            });
            if (applied) {
              setComposerHighlightedItemId(null);
              setIsComposerModelPickerOpen(true);
            }
            return;
          }
          if (item.command === "goal") {
            const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "/goal ", {
              expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
            });
            if (applied) setComposerHighlightedItemId(null);
            return;
          }
          if (item.command === "limits") {
            const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
              expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
              focusEditorAfterReplace: false,
            });
            if (applied) {
              setComposerHighlightedItemId(null);
              setIsPlanLimitsOpen(true);
            }
            return;
          }
          void handleInteractionModeChange(item.command === "plan" ? "plan" : "default");
          const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
            expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
          });
          if (applied) {
            setComposerHighlightedItemId(null);
          }
          return;
        }
        if (item.type === "provider-slash-command") {
          const replacement = `/${item.command.name} `;
          const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
            snapshot.value,
            trigger.rangeEnd,
            replacement,
          );
          const applied = applyPromptReplacement(
            trigger.rangeStart,
            replacementRangeEnd,
            replacement,
            { expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd) },
          );
          if (applied) {
            setComposerHighlightedItemId(null);
          }
          return;
        }
        if (item.type === "skill") {
          const replacement = `$${item.skill.name} `;
          const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
            snapshot.value,
            trigger.rangeEnd,
            replacement,
          );
          const applied = applyPromptReplacement(
            trigger.rangeStart,
            replacementRangeEnd,
            replacement,
            { expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd) },
          );
          if (applied) {
            setComposerHighlightedItemId(null);
          }
          return;
        }
      },
      [applyPromptReplacement, handleInteractionModeChange, resolveActiveComposerTrigger],
    );

    const onComposerMenuItemHighlighted = useCallback(
      (itemId: string | null) => {
        setComposerHighlightedItemId(itemId);
        setComposerHighlightedSearchKey(composerMenuSearchKey);
      },
      [composerMenuSearchKey],
    );

    const nudgeComposerMenuHighlight = useCallback(
      (key: "ArrowDown" | "ArrowUp") => {
        if (composerMenuItems.length === 0) return;
        const highlightedIndex = composerMenuItems.findIndex(
          (item) => item.id === composerHighlightedItemId,
        );
        const normalizedIndex =
          highlightedIndex >= 0 ? highlightedIndex : key === "ArrowDown" ? -1 : 0;
        const offset = key === "ArrowDown" ? 1 : -1;
        const nextIndex =
          (normalizedIndex + offset + composerMenuItems.length) % composerMenuItems.length;
        const nextItem = composerMenuItems[nextIndex];
        setComposerHighlightedItemId(nextItem?.id ?? null);
      },
      [composerHighlightedItemId, composerMenuItems],
    );

    const blurMobileComposerAfterSend = useCallback(() => {
      if (!isMobileViewport) return;
      if (composerBlurFrameRef.current !== null) {
        window.cancelAnimationFrame(composerBlurFrameRef.current);
        composerBlurFrameRef.current = null;
      }
      const activeElement = document.activeElement;
      if (activeElement instanceof HTMLElement) {
        activeElement.blur();
      }
      setIsComposerFocused(false);
    }, [isMobileViewport]);

    const shouldBlurMobileComposerOnSubmit = useCallback(() => {
      if (!isMobileViewport) return false;
      if (isSendBusy || isConnecting || phase === "running") return false;
      if (activePendingProgress) {
        return activePendingProgress.isLastQuestion && Boolean(activePendingResolvedAnswers);
      }
      return showPlanFollowUpPrompt || composerSendState.hasSendableContent;
    }, [
      activePendingProgress,
      activePendingResolvedAnswers,
      composerSendState.hasSendableContent,
      isConnecting,
      isMobileViewport,
      isSendBusy,
      phase,
      showPlanFollowUpPrompt,
    ]);

    const submitComposer = useCallback(
      (event?: { preventDefault: () => void }, intent?: ComposerSubmissionIntent) => {
        if (hasKnownUnsupportedCodingTools) {
          event?.preventDefault();
          toastManager.add({
            type: "error",
            title: "Selected model cannot use coding tools.",
            description:
              "Switch to a tool-capable text model before sending Build or Plan requests.",
          });
          return;
        }
        if (hasKnownUnsupportedImageAttachments) {
          event?.preventDefault();
          toastManager.add({
            type: "error",
            title: "Selected model cannot read attached images.",
            description: "Switch to a model with Images/Vision support or remove the images.",
          });
          return;
        }
        if (assistantSendBlock !== null) {
          event?.preventDefault();
          toastManager.add({ type: "info", title: assistantSendBlock });
          return;
        }
        if (unoCreditsChoice) {
          event?.preventDefault();
          setUnoCreditsQueuedFor(selectedInstanceId);
          return;
        }
        if (personalAiBlocksSend) {
          event?.preventDefault();
          setPersonalAiQueued(true);
          const state = personalAiModel?.state;
          if (state === "off" || state === "failed") {
            void startPersonalAi();
          }
          return;
        }
        onSend(event, intent);
        if (shouldBlurMobileComposerOnSubmit()) {
          blurMobileComposerAfterSend();
        }
      },
      [
        assistantSendBlock,
        blurMobileComposerAfterSend,
        hasKnownUnsupportedCodingTools,
        hasKnownUnsupportedImageAttachments,
        onSend,
        personalAiBlocksSend,
        personalAiModel,
        selectedInstanceId,
        startPersonalAi,
        shouldBlurMobileComposerOnSubmit,
        unoCreditsChoice,
      ],
    );
    // The choice is made (Uno credits allowed, signed in, or switched to
    // Smart from it): the waiting message goes. Another pick in the model
    // picker drops the wait — the person is doing something else.
    useEffect(() => {
      if (unoCreditsQueuedFor === null) return;
      if (selectedInstanceId !== unoCreditsQueuedFor) {
        setUnoCreditsQueuedFor(null);
        return;
      }
      if (unoCreditsChoice) return;
      setUnoCreditsQueuedFor(null);
      onSend();
    }, [onSend, selectedInstanceId, unoCreditsChoice, unoCreditsQueuedFor]);
    const switchToSmartFromChoice = useMemo(() => {
      if (!smartTarget) return null;
      return () => {
        setUnoCreditsQueuedFor((queued) => (queued === null ? null : smartTarget.instanceId));
        onProviderModelSelect(smartTarget.instanceId, smartTarget.model);
      };
    }, [onProviderModelSelect, smartTarget]);
    // Модель поднялась — отправляем то, что ждало в поле ввода.
    useEffect(() => {
      if (!personalAiQueued || personalAiId === null) return;
      if (personalAiModel === null || !personalAiCanSend(personalAiModel)) return;
      setPersonalAiQueued(false);
      onSend();
    }, [onSend, personalAiId, personalAiModel, personalAiQueued]);
    const expandMobileComposer = useCallback(() => {
      if (composerBlurFrameRef.current !== null) {
        window.cancelAnimationFrame(composerBlurFrameRef.current);
        composerBlurFrameRef.current = null;
      }
      if (mobileComposerExpandFrameRef.current !== null) {
        window.cancelAnimationFrame(mobileComposerExpandFrameRef.current);
      }
      if (mobileComposerExpandReleaseFrameRef.current !== null) {
        window.cancelAnimationFrame(mobileComposerExpandReleaseFrameRef.current);
      }
      mobileComposerExpandInFlightRef.current = true;
      setIsComposerFocused(true);
      mobileComposerExpandFrameRef.current = window.requestAnimationFrame(() => {
        mobileComposerExpandFrameRef.current = null;
        composerEditorRef.current?.focusAtEnd();
        mobileComposerExpandReleaseFrameRef.current = window.requestAnimationFrame(() => {
          mobileComposerExpandReleaseFrameRef.current = null;
          mobileComposerExpandInFlightRef.current = false;
        });
      });
    }, []);

    // ------------------------------------------------------------------
    // Callbacks: command key
    // ------------------------------------------------------------------
    const { suggestion: promptSuggestion, dismiss: dismissPromptSuggestion } = usePromptSuggestion(
      activeThreadEnvironmentId ?? environmentId,
      activeThread,
    );
    const offeredPromptSuggestion =
      !isComposerApprovalState &&
      !activePendingProgress &&
      !(showPlanFollowUpPrompt && activeProposedPlan) &&
      !environmentUnavailable &&
      !isLocalDraftThread &&
      phase !== "running" &&
      phase !== "disconnected"
        ? promptSuggestion
        : null;

    const onComposerCommandKey = (key: ComposerCommandKey, event: KeyboardEvent) => {
      if (key === "Tab" && event.shiftKey) {
        if (!planModeUiEnabled) return false;
        toggleInteractionMode();
        return true;
      }
      const { trigger } = resolveActiveComposerTrigger();
      const menuIsActive = composerMenuOpenRef.current || trigger !== null;
      if (key === "Escape") {
        if (event.isComposing || event.keyCode === 229) return false;
        if (!menuIsActive && offeredPromptSuggestion !== null && promptRef.current.length === 0) {
          dismissPromptSuggestion();
          return true;
        }
        return false;
      }
      if (menuIsActive) {
        const currentItems = composerMenuItemsRef.current;
        const selectedItem = activeComposerMenuItemRef.current ?? currentItems[0];
        if (key === "ArrowDown" && currentItems.length > 0) {
          nudgeComposerMenuHighlight("ArrowDown");
          return true;
        }
        if (key === "ArrowUp" && currentItems.length > 0) {
          nudgeComposerMenuHighlight("ArrowUp");
          return true;
        }
        if ((key === "Enter" || key === "Tab") && selectedItem) {
          onSelectComposerItem(selectedItem);
          return true;
        }
      }
      const acceptedSuggestion = promptSuggestionToAccept(
        offeredPromptSuggestion,
        promptRef.current,
      );
      if (
        (key === "Tab" || key === "ArrowRight") &&
        acceptedSuggestion !== null &&
        !menuIsActive &&
        !event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.isComposing &&
        event.keyCode !== 229
      ) {
        return applyPromptReplacement(0, 0, acceptedSuggestion);
      }
      if (key === "ArrowRight") {
        return false;
      }
      if (key === "ArrowUp" || key === "ArrowDown") {
        return navigatePromptHistory(key === "ArrowUp" ? "backward" : "forward", event);
      }
      if (key === "Enter" && !event.shiftKey) {
        submitComposer(
          undefined,
          resolveComposerSubmissionIntent({
            event,
            keybindings: shortcutBindings,
            isDraftThread: isLocalDraftThread,
          }),
        );
        return true;
      }
      return false;
    };

    const setComposerVideosState = useCallback(
      (
        updater: (
          videos: ReadonlyArray<ComposerVideoAttachment>,
        ) => ReadonlyArray<ComposerVideoAttachment>,
      ) => {
        setComposerVideos((current) => {
          const next = [...updater(current)];
          composerVideosRef.current = next;
          return next;
        });
      },
      [composerVideosRef],
    );

    const patchComposerVideo = useCallback(
      (videoId: string, patch: Partial<ComposerVideoAttachment>) => {
        setComposerVideosState((videos) =>
          videos.map((video) => (video.id === videoId ? { ...video, ...patch } : video)),
        );
      },
      [setComposerVideosState],
    );

    const processComposerVideo = useCallback(
      async (video: ComposerVideoAttachment, controller: AbortController) => {
        const api = readLocalApi();
        if (!api) {
          throw new Error("Local backend API is unavailable.");
        }

        const upload = await api.server.createUnoVideoUpload({
          fileName: video.name,
          mimeType: video.mimeType,
          sizeBytes: video.sizeBytes,
          ...(activeThreadId ? { threadHint: activeThreadId } : {}),
        });
        patchComposerVideo(video.id, {
          uploadId: upload.uploadId,
          status: "uploading",
          progress: 5,
        });

        const uploadParts = upload.parts.toSorted(
          (left, right) => left.partNumber - right.partNumber,
        );
        const completedParts: Array<{
          partNumber: (typeof upload.parts)[number]["partNumber"];
          etag: string;
        }> = [];
        for (let index = 0; index < uploadParts.length; index += 1) {
          const part = uploadParts[index];
          if (!part) continue;
          const start =
            uploadParts.length === 1 ? 0 : Math.max(0, (part.partNumber - 1) * upload.maxPartBytes);
          const end =
            uploadParts.length === 1
              ? video.file.size
              : Math.min(video.file.size, start + upload.maxPartBytes);
          const body = video.file.slice(start, end, video.mimeType);
          const response = await fetch(part.uploadUrl, {
            method: "PUT",
            body,
            headers: { "Content-Type": video.mimeType },
            signal: controller.signal,
          });
          if (!response.ok) {
            throw new Error(`Video upload failed with HTTP ${response.status}.`);
          }
          const etag = response.headers.get("ETag")?.replace(/^"|"$/g, "").trim();
          if (!etag) {
            throw new Error("Video upload response did not include an ETag.");
          }
          completedParts.push({ partNumber: part.partNumber, etag });
          patchComposerVideo(video.id, {
            progress: Math.min(50, Math.round(((index + 1) / uploadParts.length) * 50)),
          });
        }

        const completed = await api.server.completeUnoVideoUpload({
          uploadId: upload.uploadId,
          parts: completedParts,
        });
        patchComposerVideo(video.id, {
          videoId: completed.videoId,
          sourceArtifactId: completed.sourceArtifactId,
          status: "processing",
          stage: "queued",
          progress: 55,
        });

        const job = await api.server.createUnoVideoJob({
          videoId: completed.videoId,
          purpose: "llm_context",
          profile: "ui_review",
          quality: "high",
        });
        patchComposerVideo(video.id, {
          jobId: job.jobId,
          jobStatus: job.status,
          status: "processing",
          stage: "queued",
          progress: 58,
        });

        let latestJob: UnoVideoJobResult | null = null;
        while (!controller.signal.aborted) {
          latestJob = await api.server.getUnoVideoJob({ jobId: job.jobId });
          const jobPercent =
            latestJob.progress > 1 ? latestJob.progress : Math.round(latestJob.progress * 100);
          patchComposerVideo(video.id, {
            jobStatus: latestJob.status,
            stage: latestJob.stage,
            progress: Math.min(98, 55 + Math.round(Math.max(0, Math.min(100, jobPercent)) * 0.43)),
            ...(latestJob.digestId ? { digestId: latestJob.digestId } : {}),
          });

          if (latestJob.status === "complete") {
            if (!latestJob.digestId) {
              throw new Error("Video processing completed without a digest id.");
            }
            const digest = await api.server.getUnoVideoDigest({ digestId: latestJob.digestId });
            patchComposerVideo(video.id, {
              status: "ready",
              progress: 100,
              stage: "complete",
              digestId: latestJob.digestId,
              digest,
              error: undefined,
            });
            return;
          }

          if (latestJob.status === "failed") {
            throw new Error(latestJob.error ?? "Video processing failed.");
          }
          if (latestJob.status === "cancelled") {
            patchComposerVideo(video.id, {
              status: "cancelled",
              stage: "cancelled",
              jobStatus: "cancelled",
              error: "Video processing was cancelled.",
            });
            return;
          }

          await delay(VIDEO_JOB_POLL_INTERVAL_MS, controller.signal);
        }
      },
      [activeThreadId, patchComposerVideo],
    );

    const startComposerVideoProcessing = useCallback(
      (video: ComposerVideoAttachment) => {
        const controller = new AbortController();
        videoAbortControllersRef.current.set(video.id, controller);
        void processComposerVideo(video, controller)
          .catch((error: unknown) => {
            if (isAbortError(error)) {
              patchComposerVideo(video.id, {
                status: "cancelled",
                stage: "cancelled",
                error: "Video processing was cancelled.",
              });
              return;
            }
            const message = error instanceof Error ? error.message : "Video processing failed.";
            patchComposerVideo(video.id, {
              status: "failed",
              error: message,
            });
            toastManager.add({
              type: "error",
              title: "Video processing failed.",
              description: message,
            });
          })
          .finally(() => {
            videoAbortControllersRef.current.delete(video.id);
          });
      },
      [patchComposerVideo, processComposerVideo],
    );

    // ------------------------------------------------------------------
    // Callbacks: images
    // ------------------------------------------------------------------
    const addComposerImages = (files: File[]) => {
      if (!activeThreadId || files.length === 0) return;
      if (imageAttachmentSupport === "unsupported") {
        toastManager.add({
          type: "error",
          title: "Selected model does not support image input.",
          description: "Switch to a model with Images/Vision support or attach video instead.",
        });
        return;
      }
      if (imageAttachmentSupport === "unknown") {
        toastManager.add({
          type: "warning",
          title: "Image support is unknown for this model.",
          description: "The image will be sent, but the agent may ignore it.",
        });
      }
      if (pendingUserInputs.length > 0) {
        toastManager.add({
          type: "error",
          title: "Attach images after answering plan questions.",
        });
        return;
      }
      const nextImages: ComposerImageAttachment[] = [];
      let nextImageCount =
        composerImagesRef.current.length +
        composerVideosRef.current.length +
        composerFilesRef.current.length;
      let error: string | null = null;
      for (const file of files) {
        if (!file.type.startsWith("image/")) {
          error = `Unsupported file type for '${file.name}'. Please attach image files only.`;
          continue;
        }
        if (file.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
          error = `'${file.name}' exceeds the ${IMAGE_SIZE_LIMIT_LABEL} attachment limit.`;
          continue;
        }
        if (nextImageCount >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
          error = `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files per message.`;
          break;
        }
        const previewUrl = URL.createObjectURL(file);
        nextImages.push({
          type: "image",
          id: randomUUID(),
          name: file.name || "image",
          mimeType: file.type,
          sizeBytes: file.size,
          previewUrl,
          file,
        });
        nextImageCount += 1;
      }
      if (nextImages.length === 1 && nextImages[0]) {
        addComposerImage(nextImages[0]);
      } else if (nextImages.length > 1) {
        addComposerImagesToDraft(nextImages);
      }
      setThreadError(activeThreadId, error);
    };

    // The panel's handle (attachFromPanel) is made once per deps: it reads these fresh.
    const addComposerImagesRef = useRef(addComposerImages);
    addComposerImagesRef.current = addComposerImages;
    const panelImageSupportRef = useRef(imageAttachmentSupport);
    panelImageSupportRef.current = imageAttachmentSupport;

    const removeComposerImage = (imageId: string) => {
      removeComposerImageFromDraft(imageId);
    };

    const addComposerVideos = (files: File[]) => {
      if (!activeThreadId || files.length === 0) return;
      if (pendingUserInputs.length > 0) {
        toastManager.add({
          type: "error",
          title: "Attach videos after answering plan questions.",
        });
        return;
      }

      const nextVideos: ComposerVideoAttachment[] = [];
      let nextAttachmentCount =
        composerImagesRef.current.length +
        composerVideosRef.current.length +
        composerFilesRef.current.length;
      let error: string | null = null;
      for (const file of files) {
        const mimeType = inferVideoMimeType(file);
        if (!mimeType) {
          error = `Unsupported file type for '${file.name}'. Attach MP4, MOV, or WebM video.`;
          continue;
        }
        if (nextAttachmentCount >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
          error = `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files per message.`;
          break;
        }
        const previewUrl = URL.createObjectURL(file);
        const video: ComposerVideoAttachment = {
          type: "video",
          id: randomUUID(),
          name: file.name || "video",
          mimeType,
          sizeBytes: file.size,
          previewUrl,
          file,
          status: "uploading",
          progress: 0,
        };
        nextVideos.push(video);
        nextAttachmentCount += 1;
      }

      if (nextVideos.length > 0) {
        setComposerVideosState((videos) => [...videos, ...nextVideos]);
        for (const video of nextVideos) {
          startComposerVideoProcessing(video);
        }
      }
      setThreadError(activeThreadId, error);
    };

    const removeComposerVideo = (videoId: string) => {
      const current = composerVideosRef.current.find((video) => video.id === videoId);
      videoAbortControllersRef.current.get(videoId)?.abort();
      videoAbortControllersRef.current.delete(videoId);
      if (current?.jobId) {
        const api = readLocalApi();
        void api?.server.cancelUnoVideoJob({ jobId: current.jobId }).catch(() => undefined);
      }
      if (current?.previewUrl) {
        URL.revokeObjectURL(current.previewUrl);
      }
      setComposerVideosState((videos) => videos.filter((video) => video.id !== videoId));
    };

    const retryComposerVideo = (videoId: string) => {
      const current = composerVideosRef.current.find((video) => video.id === videoId);
      if (!current) return;
      videoAbortControllersRef.current.get(videoId)?.abort();
      videoAbortControllersRef.current.delete(videoId);
      const retryVideo: ComposerVideoAttachment = {
        type: "video",
        id: current.id,
        name: current.name,
        mimeType: current.mimeType,
        sizeBytes: current.sizeBytes,
        previewUrl: current.previewUrl,
        file: current.file,
        status: "uploading",
        progress: 0,
      };
      setComposerVideosState((videos) =>
        videos.map((video) => (video.id === videoId ? retryVideo : video)),
      );
      startComposerVideoProcessing(retryVideo);
    };

    // Files in the answer to the agent's question: saved on the computer when
    // the answer goes, the agent gets the paths. A file can be the whole
    // answer: the box then says so, and the person can change the words.
    const addAnswerFiles = (files: File[]) => {
      const next: ComposerFileAttachment[] = [];
      for (const file of files) {
        const rejection = chatFileRejection(file);
        if (rejection) {
          toastManager.add({ type: "error", title: rejection });
          continue;
        }
        next.push(composerFileFromFile(file));
      }
      if (next.length === 0) return;
      setAnswerFiles((current) =>
        [...current, ...next].slice(0, PROVIDER_SEND_TURN_MAX_ATTACHMENTS),
      );
      const question = activePendingProgress?.activeQuestion;
      if (question && !activePendingProgress?.resolvedAnswer) {
        const text = ANSWER_IS_THE_FILES;
        onChangeActivePendingUserInputCustomAnswer(
          question.id,
          text,
          text.length,
          text.length,
          false,
        );
      }
    };

    // Any other file (pdf, docx, xlsx, zip…): kept here and staged on the
    // chat's computer when the message goes; it lands in ~/Uploads/YYYY-MM.
    const addComposerPlainFiles = (files: File[]) => {
      if (!activeThreadId || files.length === 0) return;
      if (pendingUserInputs.length > 0) {
        addAnswerFiles(files);
        return;
      }
      const nextFiles: ComposerFileAttachment[] = [];
      let nextAttachmentCount =
        composerImagesRef.current.length +
        composerVideosRef.current.length +
        composerFilesRef.current.length;
      let error: string | null = null;
      for (const file of files) {
        const rejection = chatFileRejection(file);
        if (rejection) {
          error = rejection;
          continue;
        }
        if (nextAttachmentCount >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
          error = `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files per message.`;
          break;
        }
        nextFiles.push(composerFileFromFile(file));
        nextAttachmentCount += 1;
      }
      if (nextFiles.length > 0) {
        setComposerFilesState((current) => [...current, ...nextFiles]);
      }
      setThreadError(activeThreadId, error);
    };

    const addComposerPlainFilesRef = useRef(addComposerPlainFiles);
    addComposerPlainFilesRef.current = addComposerPlainFiles;

    const removeComposerFile = (fileId: string) => {
      setComposerFilesState((current) => current.filter((file) => file.id !== fileId));
    };

    const addComposerFiles = (files: File[]) => {
      if (files.length === 0) return;
      if (pendingUserInputs.length > 0) {
        addAnswerFiles(files);
        return;
      }
      const routed = routeComposerFiles(files, {
        // Bigger than the video service takes: it still comes, as a plain file.
        isVideo: (file) =>
          inferVideoMimeType(file) !== null && file.size <= PROVIDER_SEND_TURN_MAX_VIDEO_BYTES,
        imagesSupported: imageAttachmentSupport !== "unsupported",
        inlineImages: {
          count: composerImagesRef.current.length,
          bytes: composerImagesRef.current.reduce((sum, image) => sum + image.sizeBytes, 0),
        },
      });
      if (routed.images.length > 0) {
        addComposerImages(routed.images);
      }
      if (routed.videos.length > 0) {
        addComposerVideos(routed.videos);
      }
      if (routed.files.length > 0) {
        addComposerPlainFiles(routed.files);
      }
    };

    // ------------------------------------------------------------------
    // Callbacks: paste / drag
    // ------------------------------------------------------------------
    const onComposerPaste = (event: React.ClipboardEvent<HTMLElement>) => {
      const files = Array.from(event.clipboardData.files);
      if (files.length === 0) return;
      event.preventDefault();
      addComposerFiles(files);
    };

    // Capture: Lexical reads the paste on the editor's own element, before
    // React's bubbling `onPaste` sees it.
    const onComposerPasteCapture = (event: React.ClipboardEvent<HTMLElement>) => {
      if (event.clipboardData.files.length > 0) return;
      const keepAsText = Date.now() <= pasteAsTextUntilRef.current;
      pasteAsTextUntilRef.current = 0;
      const text = event.clipboardData.getData("text/plain");
      const snapshot = composerEditorRef.current?.readSnapshot();
      const disposition = pastedTextDisposition({
        text,
        canAttach: pendingUserInputs.length === 0 && !isComposerApprovalState,
        bypassAutoAttachment: keepAsText,
        wouldExceedInputLimit: wouldTextPasteExceedLimit({
          valueLength: snapshot?.value.length ?? promptRef.current.length,
          selection: {
            start: snapshot?.expandedCursor ?? promptRef.current.length,
            end: snapshot?.expandedCursor ?? promptRef.current.length,
          },
          textLength: text.length,
          maxLength: PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
        }),
      });
      if (disposition !== "attachment") return;
      event.preventDefault();
      event.stopPropagation();
      addComposerPlainFiles([
        new File(
          [text],
          nextPastedTextFileName(composerFilesRef.current.map((file) => file.name)),
          { type: "text/plain" },
        ),
      ]);
    };

    const onComposerDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
      if (!acceptsChatDrop(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      setIsDragOverComposer(true);
    };

    const onComposerDragOver = (event: React.DragEvent<HTMLDivElement>) => {
      if (!acceptsChatDrop(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setIsDragOverComposer(true);
    };

    const onComposerDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
      if (!acceptsChatDrop(event.dataTransfer)) return;
      event.preventDefault();
      const nextTarget = event.relatedTarget;
      if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setIsDragOverComposer(false);
      }
    };

    // ⌘S: what's typed goes aside and the box is free; on an empty box it
    // comes back here, whichever chat this is.
    const restoreStashedEntry = (entry: StashedMessage) => {
      const current = promptRef.current.trim();
      if (entry.text) {
        setPromptFromTraits(
          current ? `${promptRef.current.trimEnd()}\n\n${entry.text}` : entry.text,
        );
      }
      if (entry.files.length > 0) addComposerFiles([...entry.files]);
      if (entry.quotes.length > 0 && activeThreadId) {
        useComposerQuotesStore.getState().restore(activeThreadId, entry.quotes);
      }
      window.requestAnimationFrame(() => composerEditorRef.current?.focusAtEnd());
    };

    const setComposerAside = () => {
      if (!activeThreadId || pendingUserInputs.length > 0 || isComposerApprovalState) return;
      const text = appendTerminalContextsToPrompt(
        promptRef.current,
        composerTerminalContextsRef.current,
      );
      const quotes = useComposerQuotesStore.getState().items[activeThreadId] ?? [];
      const result = setAsideOrBringBack({
        text,
        files: [
          ...composerImagesRef.current.map((image) => image.file),
          ...composerFilesRef.current.map((attachment) => attachment.file),
        ],
        quotes,
      });
      if (result.kind === "back") restoreStashedEntry(result.entry);
      if (result.kind === "pick") setIsStashMenuOpen(true);
      if (result.kind !== "aside") return;
      useComposerQuotesStore.getState().take(activeThreadId);
      promptRef.current = "";
      clearComposerDraftContent(composerDraftTarget);
      setComposerFilesState(() => []);
      setComposerCursor(0);
      setComposerTrigger(null);
      toastSetAside(result.entry, {
        leftBehind:
          composerVideosRef.current.length > 0 ||
          useScreenRecordingStore.getState().items[activeThreadId] !== undefined
            ? "Videos and recordings stay in this chat."
            : null,
        onRestore: (entry) => restoreStashedEntryRef.current(entry),
      });
    };

    const restoreStashedEntryRef = useRef(restoreStashedEntry);
    restoreStashedEntryRef.current = restoreStashedEntry;
    const setComposerAsideRef = useRef(setComposerAside);
    setComposerAsideRef.current = setComposerAside;
    useEffect(() => {
      loadComposerStash();
      if (isEmbedded) return;
      return registerStashTarget((entry) => restoreStashedEntryRef.current(entry));
    }, [isEmbedded]);

    /** Another chat's transcript goes along as a file the agent opens when it needs it. */
    const attachChats = async (chats: ReadonlyArray<ScopedThreadRef>) => {
      const others = chats.filter(
        (chat) => chat.environmentId !== environmentId || chat.threadId !== activeThreadId,
      );
      for (const chat of others) {
        try {
          addComposerPlainFilesRef.current([await holdReloadUntil(chatTranscriptFile(chat))]);
        } catch (error) {
          toastManager.add({
            type: "error",
            title: "Couldn't read that chat",
            description: error instanceof Error ? error.message : undefined,
          });
        }
      }
    };

    const acceptDrop = (drop: ComposerDrop) => {
      if (drop.files.length > 0) addComposerFiles([...drop.files]);
      if (drop.chats.length > 0) void attachChats(drop.chats);
    };

    const acceptTransfer = (dataTransfer: DataTransfer) => {
      const chats = readChatDrag(dataTransfer);
      if (chats.length > 0) {
        void attachChats(chats);
      } else if (
        onDropFolder &&
        pendingUserInputs.length === 0 &&
        dataTransferHasFolderOrZip(dataTransfer)
      ) {
        // Read now: the dropped items are gone once this handler returns.
        void readDroppedUploadFiles(dataTransfer).then((dropped) => {
          if (dropped.length > 0) onDropFolder(dropped);
        });
        return;
      } else {
        addComposerFiles(Array.from(dataTransfer.files));
      }
      focusComposer();
    };

    const onComposerDrop = (event: React.DragEvent<HTMLDivElement>) => {
      if (!acceptsChatDrop(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current = 0;
      setIsDragOverComposer(false);
      acceptTransfer(event.dataTransfer);
    };

    // Stable handle and store effects read these fresh.
    const acceptTransferRef = useRef(acceptTransfer);
    acceptTransferRef.current = acceptTransfer;
    const acceptDropRef = useRef(acceptDrop);
    acceptDropRef.current = acceptDrop;

    // What was dropped on this chat in the sidebar waits here until it opens.
    const composerDropKey =
      typeof composerDraftTarget === "string"
        ? composerDraftTarget
        : scopedThreadKey(composerDraftTarget);
    const hasOfferedDrop = useComposerDropStore(
      (store) => store.pending[composerDropKey] !== undefined,
    );
    useEffect(() => {
      if (!hasOfferedDrop) return;
      const drop = useComposerDropStore.getState().take(composerDropKey);
      if (drop) acceptDropRef.current(drop);
    }, [composerDropKey, hasOfferedDrop]);
    const onImageAttachmentInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = "";
      addComposerFiles(files);
      focusComposer();
    };
    const handleInterruptPrimaryAction = useCallback(() => {
      void onInterrupt();
    }, [onInterrupt]);
    const handleImplementPlanInNewThreadPrimaryAction = useCallback(() => {
      void onImplementPlanInNewThread();
    }, [onImplementPlanInNewThread]);
    const scheduleComposerCollapseCheck = useCallback(() => {
      if (!isMobileViewport) {
        return;
      }
      if (mobileComposerExpandInFlightRef.current) {
        return;
      }
      if (composerBlurFrameRef.current !== null) {
        window.cancelAnimationFrame(composerBlurFrameRef.current);
      }
      composerBlurFrameRef.current = window.requestAnimationFrame(() => {
        composerBlurFrameRef.current = null;
        if (mobileComposerExpandInFlightRef.current) {
          return;
        }
        const composerSurface = composerSurfaceRef.current;
        const activeElement = document.activeElement;
        if (activeElement instanceof Element && isInsideComposerFloatingLayer(activeElement)) {
          return;
        }
        if (
          composerSurface &&
          activeElement instanceof Node &&
          composerSurface.contains(activeElement)
        ) {
          return;
        }
        setIsComposerFocused(false);
      });
    }, [isMobileViewport]);

    useEffect(() => {
      return () => {
        cleanupComposerVideos();
        if (composerBlurFrameRef.current !== null) {
          window.cancelAnimationFrame(composerBlurFrameRef.current);
        }
        if (mobileComposerExpandFrameRef.current !== null) {
          window.cancelAnimationFrame(mobileComposerExpandFrameRef.current);
        }
        if (mobileComposerExpandReleaseFrameRef.current !== null) {
          window.cancelAnimationFrame(mobileComposerExpandReleaseFrameRef.current);
        }
      };
    }, [cleanupComposerVideos]);

    // ------------------------------------------------------------------
    // Imperative handle
    // ------------------------------------------------------------------
    useImperativeHandle(
      ref,
      () => ({
        threadKey: () => composerDropKey,
        focusAtEnd: () => {
          if (composerEditorRef.current) {
            composerEditorRef.current.focusAtEnd();
            return;
          }
          const dockInput = dockPromptInputRef.current;
          if (dockInput) {
            dockInput.focus();
            dockInput.setSelectionRange(dockInput.value.length, dockInput.value.length);
          }
        },
        focusAt: (cursor: number) => {
          composerEditorRef.current?.focusAt(cursor);
        },
        openModelPicker: () => {
          setIsComposerModelPickerOpen(true);
        },
        toggleModelPicker: () => {
          setIsComposerModelPickerOpen((open) => !open);
        },
        isModelPickerOpen: () => isComposerModelPickerOpen,
        readSnapshot: () => {
          return readComposerSnapshot();
        },
        resetCursorState: (options?: {
          cursor?: number;
          prompt?: string;
          detectTrigger?: boolean;
        }) => {
          const promptForState = options?.prompt ?? promptRef.current;
          const cursor = clampCollapsedComposerCursor(promptForState, options?.cursor ?? 0);
          setComposerHighlightedItemId(null);
          setComposerCursor(cursor);
          setComposerTrigger(
            options?.detectTrigger
              ? detectComposerTrigger(
                  promptForState,
                  expandCollapsedComposerCursor(promptForState, cursor),
                )
              : null,
          );
        },
        addTerminalContext: (selection: TerminalContextSelection) => {
          if (!activeThread) return;
          const snapshot = composerEditorRef.current?.readSnapshot() ?? {
            value: promptRef.current,
            cursor: composerCursor,
            expandedCursor: expandCollapsedComposerCursor(promptRef.current, composerCursor),
            terminalContextIds: composerTerminalContexts.map((context) => context.id),
          };
          const insertion = insertInlineTerminalContextPlaceholder(
            snapshot.value,
            snapshot.expandedCursor,
          );
          const nextCollapsedCursor = collapseExpandedComposerCursor(
            insertion.prompt,
            insertion.cursor,
          );
          const inserted = insertComposerDraftTerminalContext(
            composerDraftTarget,
            insertion.prompt,
            {
              id: randomUUID(),
              threadId: activeThread.id,
              createdAt: new Date().toISOString(),
              ...selection,
            },
            insertion.contextIndex,
          );
          if (!inserted) return;
          promptRef.current = insertion.prompt;
          setComposerCursor(nextCollapsedCursor);
          setComposerTrigger(detectComposerTrigger(insertion.prompt, insertion.cursor));
          window.requestAnimationFrame(() => {
            composerEditorRef.current?.focusAt(nextCollapsedCursor);
          });
        },
        clearVideoAttachments: () => {
          cleanupComposerVideos();
          setComposerVideosState(() => []);
        },
        setVideoAttachments: (videos: ComposerVideoAttachment[]) => {
          setComposerVideosState(() => videos);
        },
        setFileAttachments: (files: ComposerFileAttachment[]) => {
          setComposerFilesState(() => files);
        },
        getDraftFiles: (forDraftId) => (forDraftId === draftId ? composerFilesRef.current : []),
        acceptTransfer: (dataTransfer) => acceptTransferRef.current(dataTransfer),
        setAside: () => setComposerAsideRef.current(),
        getAnswerFiles: () => answerFilesRef.current.map((attachment) => attachment.file),
        addQuote: (quote) => {
          if (activeThreadIdRef.current) {
            useComposerQuotesStore.getState().add(activeThreadIdRef.current, quote);
          }
        },
        attachFromPanel: ({ files, images, text }) => {
          if (files && files.length > 0) {
            setComposerFilesState((current) => [...current, ...files]);
          }
          if (images && images.length > 0) {
            if (panelImageSupportRef.current === "supported") {
              addComposerImagesRef.current(images);
            } else {
              // A model without pictures (or not known): the agent opens them as files.
              setComposerFilesState((current) => [
                ...current,
                ...images.map(
                  (image): ComposerFileAttachment => ({
                    type: "file",
                    id: `panel-${randomUUID()}`,
                    name: image.name,
                    mimeType: image.type || "image/png",
                    sizeBytes: image.size,
                    file: image,
                  }),
                ),
              ]);
            }
          }
          if (text) {
            const current = promptRef.current.trim();
            setPromptFromTraits(current ? `${promptRef.current.trimEnd()}\n\n${text}` : text);
          } else {
            composerEditorRef.current?.focusAtEnd();
          }
        },
        getSendContext: () => ({
          prompt: promptRef.current,
          images: composerImagesRef.current,
          videos: composerVideosRef.current,
          files: composerFilesRef.current,
          terminalContexts: composerTerminalContextsRef.current,
          selectedPromptEffort,
          selectedModelOptionsForDispatch,
          selectedModelSelection,
          selectedProvider,
          selectedModel,
          selectedProviderModels,
          imageSupport: imageAttachmentSupport,
        }),
      }),
      [
        activeThread,
        composerDraftTarget,
        composerDropKey,
        composerCursor,
        draftId,
        composerTerminalContexts,
        insertComposerDraftTerminalContext,
        promptRef,
        composerImagesRef,
        composerVideosRef,
        composerTerminalContextsRef,
        cleanupComposerVideos,
        isComposerModelPickerOpen,
        readComposerSnapshot,
        selectedModel,
        selectedModelOptionsForDispatch,
        selectedModelSelection,
        selectedPromptEffort,
        selectedProvider,
        selectedProviderModels,
        imageAttachmentSupport,
        setComposerFilesState,
        setComposerVideosState,
        setPromptFromTraits,
      ],
    );

    // Render
    // ------------------------------------------------------------------
    const showFocusPreviewCompactComposer =
      forceCompact && !isComposerApprovalState && pendingUserInputs.length === 0;

    if (showFocusPreviewCompactComposer) {
      const runtimeModeOption = runtimeModeConfig[runtimeMode];
      const RuntimeModeIcon = runtimeModeOption.icon;
      const focusPromptInput = (
        <input
          ref={inDock ? dockPromptInputRef : undefined}
          type="text"
          value={prompt}
          className={cn(
            "min-w-0 flex-1 bg-transparent px-1 outline-none",
            inDock ? "text-[13px]" : "text-sm",
            prompt.trim() ? "text-foreground" : "text-muted-foreground/45",
          )}
          onChange={(event) => {
            const nextPrompt = event.currentTarget.value;
            onPromptChange(nextPrompt, nextPrompt.length, nextPrompt.length, false, []);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && offeredPromptSuggestion !== null && prompt.length === 0) {
              event.preventDefault();
              dismissPromptSuggestion();
              return;
            }
            const accepted = promptSuggestionToAccept(offeredPromptSuggestion, prompt);
            if (
              (event.key === "Tab" || event.key === "ArrowRight") &&
              accepted !== null &&
              !event.shiftKey &&
              !event.altKey &&
              !event.metaKey &&
              !event.ctrlKey
            ) {
              event.preventDefault();
              onPromptChange(accepted, accepted.length, accepted.length, false, []);
              return;
            }
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submitComposer();
            }
          }}
          placeholder={
            offeredPromptSuggestion ??
            (inDock ? "Ask anything…" : "Ask anything, attach files, @tag files/folders, or use /")
          }
          aria-label="Message"
          disabled={isConnecting || environmentUnavailable !== null}
        />
      );

      return (
        <form
          ref={composerFormRef}
          onSubmit={submitComposer}
          className="mx-auto w-full min-w-0 max-w-[76rem]"
          data-chat-composer-form="true"
          data-chat-composer-focus-strip="true"
        >
          <div
            className={cn(
              "flex min-w-0 items-center",
              inDock
                ? "h-9 gap-0.5 px-1.5"
                : "h-[52px] gap-2 rounded-full border border-border/70 bg-card/92 px-3 shadow-2xl shadow-black/12 backdrop-blur-xl",
            )}
          >
            <input
              ref={imageAttachmentInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={onImageAttachmentInputChange}
            />
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label="Attach files"
                    onClick={() => imageAttachmentInputRef.current?.click()}
                    className={cn(
                      "inline-flex shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground",
                      inDock ? "size-7" : "size-9",
                    )}
                  >
                    <PaperclipIcon className={inDock ? "size-3.5" : "size-4"} />
                  </button>
                }
              />
              <TooltipPopup side="top">{imageAttachmentTooltip}</TooltipPopup>
            </Tooltip>

            {dictationSupported ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={dictationTooltip}
                      disabled={dictation.state === "transcribing"}
                      onClick={toggleDictation}
                      className={cn(
                        "inline-flex shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground",
                        inDock ? "size-7" : "size-9",
                        dictation.state === "recording" &&
                          "animate-pulse text-red-500 hover:text-red-500",
                      )}
                    >
                      {dictation.state === "transcribing" ? (
                        <LoaderCircleIcon className="size-4 animate-spin" />
                      ) : dictation.state === "recording" ? (
                        <SquareIcon className="size-4 fill-current" />
                      ) : (
                        <MicIcon className="size-4" />
                      )}
                    </button>
                  }
                />
                <TooltipPopup side="top">{dictationTooltip}</TooltipPopup>
              </Tooltip>
            ) : null}
            {dictationRetryChip}

            {recordingSupported ? (
              <RecordButton
                threadKey={activeThreadId}
                environmentId={environmentId}
                compact={inDock}
              />
            ) : null}

            {inDock ? null : focusPromptInput}

            <div className="hidden min-w-0 shrink-0 items-center gap-1 md:flex">
              {assistantEngine ? (
                <AssistantModelPicker
                  environmentId={environmentId}
                  compact
                  settingsLink
                  testId="uno-engine-composer"
                />
              ) : (
                <ProviderModelPicker
                  compact
                  activeInstanceId={selectedInstanceId}
                  {...modelEffort}
                  model={selectedModelForPickerWithCustomFallback}
                  lockedProvider={lockedProvider}
                  lockedContinuationGroupKey={lockedContinuationGroupKey}
                  note={pickerNote}
                  instanceEntries={pickerInstanceEntries}
                  environmentId={environmentId}
                  keybindings={keybindings}
                  modelOptionsByInstance={modelOptionsByInstance}
                  terminalOpen={terminalOpen}
                  open={isComposerModelPickerOpen}
                  {...(composerProviderState.modelPickerIconClassName
                    ? {
                        activeProviderIconClassName: composerProviderState.modelPickerIconClassName,
                      }
                    : {})}
                  onOpenChange={setIsComposerModelPickerOpen}
                  onInstanceModelChange={onProviderModelSelect}
                />
              )}

              {composerProviderControls.showInteractionModeToggle ? (
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  onClick={toggleInteractionMode}
                  className={cn(
                    "shrink-0 rounded-full text-muted-foreground hover:text-foreground",
                    inDock ? "h-7 px-2 text-xs" : "h-9 px-3",
                  )}
                  title={interactionModeTitle(interactionMode)}
                >
                  <InteractionModeIcon className="size-4" />
                  {interactionModeLabel(interactionMode)}
                </Button>
              ) : null}

              <Select
                value={runtimeMode}
                onValueChange={(value) => handleRuntimeModeChange(value!)}
              >
                <SelectTrigger
                  variant="ghost"
                  size="sm"
                  className={cn(
                    "shrink-0 rounded-full text-muted-foreground hover:text-foreground",
                    inDock ? "h-7 px-2 text-xs" : "h-9 px-3",
                  )}
                  aria-label="Permissions"
                  title={runtimeModeOption.description}
                >
                  <RuntimeModeIcon className={inDock ? "size-3.5" : "size-4"} />
                  <SelectValue>{runtimeModeOption.label}</SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  <PermissionsPopupHeader />
                  {runtimeModeOptions.map((mode) => {
                    const option = runtimeModeConfig[mode];
                    const OptionIcon = option.icon;
                    return (
                      <SelectItem key={mode} value={mode} className="min-w-64 py-2">
                        <div className="grid min-w-0 gap-0.5">
                          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                            <OptionIcon className="size-3.5 shrink-0 text-muted-foreground" />
                            {option.label}
                          </span>
                          <span className="text-muted-foreground text-xs leading-4">
                            {option.description}
                          </span>
                        </div>
                      </SelectItem>
                    );
                  })}
                </SelectPopup>
              </Select>
            </div>

            <div className="flex shrink-0 items-center md:hidden">
              <CompactComposerControlsMenu
                activePlan={showPlanSidebarToggle}
                interactionMode={interactionMode}
                planSidebarLabel={planSidebarLabel}
                planSidebarOpen={planSidebarOpen}
                runtimeMode={runtimeMode}
                hideRuntimeModeControl={hideRuntimeModeControl}
                showInteractionModeToggle={composerProviderControls.showInteractionModeToggle}
                onToggleInteractionMode={toggleInteractionMode}
                onInteractionModeChange={handleInteractionModeChange}
                onTogglePlanSidebar={togglePlanSidebar}
                onRuntimeModeChange={handleRuntimeModeChange}
              />
            </div>

            {/* In the dock the chips sit right after the mic, the text takes the rest. */}
            {inDock ? focusPromptInput : null}

            <button
              type="button"
              className={cn(
                "inline-flex shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm disabled:cursor-not-allowed disabled:opacity-35",
                inDock ? "ml-1 size-7" : "size-10",
              )}
              disabled={collapsedComposerPrimaryActionDisabled}
              aria-label={collapsedComposerPrimaryActionLabel}
              onPointerDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.stopPropagation();
                submitComposer();
              }}
            >
              <svg
                width={inDock ? 14 : 17}
                height={inDock ? 14 : 17}
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M8 3L8 13M8 3L4 7M8 3L12 7"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </div>
        </form>
      );
    }

    return (
      <form
        ref={composerFormRef}
        onSubmit={submitComposer}
        className="mx-auto w-full min-w-0 max-w-208"
        data-chat-composer-form="true"
      >
        {/* Outside the surface: a tap there expands the phone composer and
            would shift the chip from under the finger. */}
        <ComposerPanelNewsChip />
        {agentMove && chatAgent ? (
          <div
            className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 px-2 pb-1.5 text-center text-xs text-muted-foreground"
            role="status"
            data-testid="composer-agent-move"
          >
            <span>
              Your next message moves this chat to {agentMove.displayName}, with its recent history.
              {holdsOutsideText && runtimeMode !== "approval-required"
                ? " It goes back to Ask."
                : ""}
            </span>
            <Button
              size="xs"
              variant="ghost"
              data-testid="composer-agent-keep"
              onClick={() => {
                const model =
                  activeThreadModelSelection?.instanceId === chatAgent.instanceId
                    ? activeThreadModelSelection.model
                    : chatAgent.models[0]?.slug;
                if (model) onProviderModelSelect(chatAgent.instanceId, model);
              }}
            >
              Keep {chatAgent.displayName}
            </Button>
          </div>
        ) : null}
        <div
          className={cn(
            "group rounded-[22px] p-px transition-colors duration-200",
            composerProviderState.composerFrameClassName,
          )}
          onDragEnter={onComposerDragEnter}
          onDragOver={onComposerDragOver}
          onDragLeave={onComposerDragLeave}
          onDrop={onComposerDrop}
          onPasteCapture={onComposerPasteCapture}
        >
          <div
            ref={composerSurfaceRef}
            data-chat-composer-mobile-collapsed={isComposerCollapsedMobile ? "true" : "false"}
            className={cn(
              "rounded-[20px] border bg-card shadow-[0_4px_16px_-8px_rgb(0_0_0/0.12)] transition-colors duration-200 has-focus-visible:border-ring/45",
              isDragOverComposer ? "border-primary/70 bg-accent/30" : "border-border",
              environmentUnavailable ? "opacity-75" : null,
              personalAiBlocksSend ? "bg-muted/30" : null,
              composerProviderState.composerSurfaceClassName,
            )}
            onFocusCapture={(event) => {
              const activeElement = event.target;
              if (
                isComposerCollapsedMobile &&
                activeElement instanceof HTMLElement &&
                activeElement.closest('[data-chat-composer-collapsed-controls="true"]')
              ) {
                return;
              }
              if (composerBlurFrameRef.current !== null) {
                window.cancelAnimationFrame(composerBlurFrameRef.current);
                composerBlurFrameRef.current = null;
              }
              setIsComposerFocused(true);
            }}
            onBlurCapture={() => {
              scheduleComposerCollapseCheck();
            }}
          >
            <ComposerSecretRequestPanel
              threadId={activeThread?.id}
              agentWorking={phase === "running"}
            />
            <ComposerBrowserHelpPanel environmentId={environmentId} threadId={activeThread?.id} />
            <ComposerToolApprovalPanel threadId={activeThread?.id} />
            {unoCreditsChoice && selectedProviderStatus ? (
              <UnoCreditsChoicePanel
                environmentId={environmentId}
                provider={selectedProviderStatus}
                queued={unoCreditsQueuedFor !== null}
                onSwitchToSmart={switchToSmartFromChoice}
                onAllowed={() => {
                  if (activeThread && isUnoCreditsChoiceRequiredText(activeThread.error)) {
                    setThreadError(activeThread.id, null);
                  }
                }}
              />
            ) : null}
            <PremiumCreditNotice
              environmentId={environmentId}
              premiumSelected={unoPremiumSelected}
            />
            <SmartPausedNotice
              environmentId={environmentId}
              unoSelected={
                (selectedProvider === "uno" || selectedProvider === "hermes") &&
                personalAiId === null
              }
            />
            {personalAiId !== null ? (
              <PersonalAiPanel
                handle={personalAi}
                queued={personalAiQueued}
                onCancelQueued={() => setPersonalAiQueued(false)}
              />
            ) : null}
            {/* An approval is asked on its own row in the feed (TimelinePendingApprovalRow);
                the composer stays a composer — what's typed now waits its turn. */}
            {!isComposerCollapsedMobile &&
              (activePendingApproval ? null : pendingUserInputs.length > 0 ? (
                <div className="rounded-t-[19px] border-b border-border/65 bg-muted/20">
                  <ComposerPendingUserInputPanel
                    pendingUserInputs={pendingUserInputs}
                    respondingRequestIds={respondingRequestIds}
                    answers={activePendingDraftAnswers}
                    questionIndex={activePendingQuestionIndex}
                    onToggleOption={onSelectActivePendingUserInputOption}
                    onAdvance={onAdvanceActivePendingUserInput}
                    onAnswer={onAnswerActivePendingUserInput}
                  />
                </div>
              ) : showPlanFollowUpPrompt && activeProposedPlan ? (
                <div className="rounded-t-[19px] border-b border-border/65 bg-muted/20">
                  <ComposerPlanFollowUpBanner
                    key={activeProposedPlan.id}
                    planTitle={proposedPlanTitle(activeProposedPlan.planMarkdown) ?? null}
                  />
                </div>
              ) : null)}

            {approvalInComposer && activePendingApproval ? (
              <div
                className="rounded-t-[19px] border-b border-border/65 bg-muted/20"
                data-chat-composer-collapsed-controls="true"
              >
                <ComposerPendingApprovalPanel
                  approval={activePendingApproval}
                  pendingCount={pendingApprovals.length}
                />
                <div className="flex flex-wrap items-center justify-end gap-2 px-3 pb-3 sm:px-4">
                  <ComposerPendingApprovalActions
                    requestId={activePendingApproval.requestId}
                    isResponding={respondingRequestIds.includes(activePendingApproval.requestId)}
                    onRespondToApproval={onRespondToApproval}
                  />
                </div>
              </div>
            ) : isComposerCollapsedMobile && pendingUserInputs.length > 0 ? (
              <div
                className="rounded-t-[19px] border-b border-border/65 bg-muted/20"
                data-chat-composer-collapsed-controls="true"
              >
                <ComposerPendingUserInputPanel
                  pendingUserInputs={pendingUserInputs}
                  respondingRequestIds={respondingRequestIds}
                  answers={activePendingDraftAnswers}
                  questionIndex={activePendingQuestionIndex}
                  onToggleOption={onSelectActivePendingUserInputOption}
                  onAdvance={onAdvanceActivePendingUserInput}
                  onAnswer={onAnswerActivePendingUserInput}
                />
                <div className="px-3 pb-3 sm:px-4">
                  <div
                    data-chat-composer-mobile-pending-compact="true"
                    className={cn(
                      "flex min-w-0 items-center gap-2 rounded-lg border border-border/55 bg-background/55 p-1.5 pl-3 transition-colors hover:bg-background/80",
                      !activePendingProgress?.activeQuestion?.multiSelect && "p-0",
                    )}
                  >
                    <button
                      type="button"
                      className={cn(
                        "min-w-0 flex-1 truncate bg-transparent py-1.5 text-left text-sm",
                        activePendingProgress?.customAnswer
                          ? "text-foreground"
                          : "text-muted-foreground/60",
                        !activePendingProgress?.activeQuestion?.multiSelect && "px-3 py-2",
                      )}
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={expandMobileComposer}
                      aria-label="Write custom answer"
                    >
                      {activePendingProgress?.customAnswer || "Write custom answer"}
                    </button>
                    {activePendingProgress?.activeQuestion?.multiSelect ? (
                      <ComposerPrimaryActions
                        compact
                        pendingAction={pendingPrimaryAction}
                        isRunning={false}
                        showPlanFollowUpPrompt={false}
                        promptHasText={false}
                        isSendBusy={isSendBusy}
                        isConnecting={isConnecting}
                        isEnvironmentUnavailable={environmentUnavailable !== null}
                        isPreparingWorktree={false}
                        hasSendableContent={false}
                        preserveComposerFocusOnPointerDown
                        onPreviousPendingQuestion={onPreviousActivePendingUserInputQuestion}
                        onInterrupt={handleInterruptPrimaryAction}
                        onImplementPlanInNewThread={handleImplementPlanInNewThreadPrimaryAction}
                      />
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}

            {showCollapsedMobilePromptRow ? (
              <div className="flex items-center justify-between gap-2 px-3 py-2">
                <button
                  type="button"
                  className={cn(
                    "min-w-0 flex-1 truncate bg-transparent p-0 text-left text-[14px] focus:outline-none",
                    (activePendingProgress ? activePendingProgress.customAnswer : prompt.trim())
                      ? "text-foreground"
                      : "text-muted-foreground/35",
                  )}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={expandMobileComposer}
                  aria-label="Expand composer"
                >
                  {activePendingProgress
                    ? activePendingProgress.customAnswer ||
                      "Type your own answer, or leave this blank to use the selected option"
                    : prompt.trim() || "Ask anything..."}
                </button>
                <button
                  type="button"
                  className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/90 text-primary-foreground disabled:opacity-30"
                  disabled={collapsedComposerPrimaryActionDisabled}
                  aria-label={collapsedComposerPrimaryActionLabel}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.stopPropagation();
                    submitComposer();
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M8 3L8 13M8 3L4 7M8 3L12 7"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              </div>
            ) : null}

            <div
              className={cn(
                "relative px-3 pb-2 sm:px-4",
                hasComposerHeader ? "pt-2.5 sm:pt-3" : "pt-3.5 sm:pt-4",
                isComposerCollapsedMobile && "hidden",
              )}
            >
              {composerMenuOpen && !isComposerApprovalState && (
                <div className="absolute inset-x-0 bottom-full z-20 mb-2 px-1">
                  <ComposerCommandMenu
                    items={composerMenuItems}
                    resolvedTheme={resolvedTheme}
                    isLoading={isComposerMenuLoading}
                    triggerKind={composerTriggerKind}
                    groupSlashCommandSections={
                      composerTrigger?.kind === "slash-command" &&
                      composerTrigger.query.trim().length === 0
                    }
                    emptyStateText={composerMenuEmptyState}
                    activeItemId={activeComposerMenuItem?.id ?? null}
                    onHighlightedItemChange={onComposerMenuItemHighlighted}
                    onSelect={onSelectComposerItem}
                  />
                </div>
              )}

              {!isComposerCollapsedMobile &&
              !isComposerApprovalState &&
              pendingUserInputs.length === 0 &&
              (hasKnownUnsupportedImageAttachments || hasUnknownImageAttachmentSupport) ? (
                <div
                  className={cn(
                    "mb-3 rounded-md border px-3 py-2 text-xs leading-snug",
                    hasKnownUnsupportedImageAttachments
                      ? "border-destructive/40 bg-destructive/10 text-destructive"
                      : "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-200",
                  )}
                >
                  {hasKnownUnsupportedImageAttachments
                    ? "Selected model cannot read attached images. Choose an Images/Vision model or remove the images before sending."
                    : "Image support for this model is unknown. The image will be sent, but the agent may ignore it."}
                </div>
              ) : null}

              {!isComposerCollapsedMobile && !isComposerApprovalState && composerRecording ? (
                <div className="mb-3">
                  <RecordingComposerCard item={composerRecording} />
                </div>
              ) : null}

              {!isComposerCollapsedMobile &&
              pendingUserInputs.length > 0 &&
              answerFiles.length > 0 ? (
                <div className="mb-3 flex flex-wrap gap-2" data-testid="composer-answer-files">
                  {answerFiles.map((file) => (
                    <div
                      key={file.id}
                      className="relative flex h-12 w-44 min-w-0 items-center gap-2 rounded-lg border border-border/80 bg-background py-1.5 pr-7 pl-2.5"
                      title={`${file.name} — saved to Uploads when you answer`}
                    >
                      <FileIcon className="size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium text-foreground/80">
                          {file.name}
                        </div>
                        <div className="truncate text-[10px] text-muted-foreground">
                          {formatFileSize(file.sizeBytes)}
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        className="absolute right-1 top-1 bg-background/80 hover:bg-background/90"
                        onClick={() =>
                          setAnswerFiles((current) =>
                            current.filter((entry) => entry.id !== file.id),
                          )
                        }
                        aria-label={`Remove ${file.name}`}
                      >
                        <XIcon />
                      </Button>
                    </div>
                  ))}
                </div>
              ) : null}
              {!isComposerCollapsedMobile &&
                !isComposerApprovalState &&
                pendingUserInputs.length === 0 &&
                (composerImages.length > 0 ||
                  composerQuotes.length > 0 ||
                  composerVideos.length > 0 ||
                  composerFiles.length > 0) && (
                  <div className="mb-3 flex flex-wrap gap-2">
                    {composerImages.map((image) => (
                      <div
                        key={image.id}
                        className="relative h-16 w-16 overflow-hidden rounded-lg border border-border/80 bg-background"
                      >
                        {image.previewUrl ? (
                          <button
                            type="button"
                            className="h-full w-full cursor-zoom-in"
                            aria-label={`Preview ${image.name}`}
                            onClick={() => {
                              const preview = buildExpandedImagePreview(composerImages, image.id);
                              if (!preview) return;
                              onExpandImage(preview);
                            }}
                          >
                            <img
                              src={image.previewUrl}
                              alt={image.name}
                              className="h-full w-full object-cover"
                            />
                          </button>
                        ) : (
                          <div className="flex h-full w-full items-center justify-center px-1 text-center text-[10px] text-muted-foreground/70">
                            {image.name}
                          </div>
                        )}
                        {nonPersistedComposerImageIdSet.has(image.id) && (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <span
                                  role="img"
                                  aria-label="Draft attachment may not persist"
                                  className="absolute left-1 top-1 inline-flex items-center justify-center rounded bg-background/85 p-0.5 text-amber-600"
                                >
                                  <CircleAlertIcon className="size-3" />
                                </span>
                              }
                            />
                            <TooltipPopup
                              side="top"
                              className="max-w-64 whitespace-normal leading-tight"
                            >
                              Draft attachment could not be saved locally and may be lost on
                              navigation.
                            </TooltipPopup>
                          </Tooltip>
                        )}
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          className="absolute right-1 top-1 bg-background/80 hover:bg-background/90"
                          onClick={() => removeComposerImage(image.id)}
                          aria-label={`Remove ${image.name}`}
                        >
                          <XIcon />
                        </Button>
                      </div>
                    ))}
                    {composerVideos.map((video) => (
                      <div
                        key={video.id}
                        className="relative h-20 w-32 overflow-hidden rounded-lg border border-border/80 bg-background"
                      >
                        <video
                          src={video.previewUrl}
                          muted
                          playsInline
                          className="h-full w-full object-cover"
                        />
                        <div className="absolute inset-x-0 bottom-0 bg-background/90 px-1.5 py-1">
                          <div className="flex min-w-0 items-center gap-1.5">
                            {video.status === "uploading" || video.status === "processing" ? (
                              <LoaderCircleIcon className="size-3 shrink-0 animate-spin text-muted-foreground" />
                            ) : (
                              <FileVideoIcon className="size-3 shrink-0 text-muted-foreground" />
                            )}
                            <span className="min-w-0 flex-1 truncate text-[10px] text-foreground/80">
                              {formatVideoProgressLabel(video)}
                            </span>
                          </div>
                          <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
                            <div
                              className={cn(
                                "h-full rounded-full transition-[width]",
                                video.status === "failed" || video.status === "cancelled"
                                  ? "bg-destructive"
                                  : "bg-primary",
                              )}
                              style={{ width: `${Math.max(4, Math.min(100, video.progress))}%` }}
                            />
                          </div>
                        </div>
                        {video.status === "failed" || video.status === "cancelled" ? (
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className="absolute left-1 top-1 bg-background/80 hover:bg-background/90"
                            onClick={() => retryComposerVideo(video.id)}
                            aria-label={`Retry ${video.name}`}
                          >
                            <RotateCcwIcon />
                          </Button>
                        ) : null}
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          className="absolute right-1 top-1 bg-background/80 hover:bg-background/90"
                          onClick={() => removeComposerVideo(video.id)}
                          aria-label={`Remove ${video.name}`}
                        >
                          <XIcon />
                        </Button>
                      </div>
                    ))}
                    {activeThreadId
                      ? composerQuotes.map((quote) => (
                          <ComposerQuoteChip
                            key={quote.id}
                            threadKey={activeThreadId}
                            quote={quote}
                          />
                        ))
                      : null}
                    {composerFiles.map((file) =>
                      file.panelContext ? (
                        <PanelContextChip
                          key={file.id}
                          card={file.panelContext}
                          onRemove={() => removeComposerFile(file.id)}
                        />
                      ) : (
                        <div
                          key={file.id}
                          className="relative flex h-16 w-44 min-w-0 items-center gap-2 rounded-lg border border-border/80 bg-background py-2 pr-7 pl-2.5"
                          title={`${file.name} — saved to Uploads when you send`}
                          data-testid="composer-file-attachment"
                        >
                          <FileIcon className="size-4 shrink-0 text-muted-foreground" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-medium text-foreground/80">
                              {file.name}
                            </div>
                            <div className="truncate text-[10px] text-muted-foreground">
                              {formatFileSize(file.sizeBytes)}
                            </div>
                          </div>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className="absolute right-1 top-1 bg-background/80 hover:bg-background/90"
                            onClick={() => removeComposerFile(file.id)}
                            aria-label={`Remove ${file.name}`}
                          >
                            <XIcon />
                          </Button>
                        </div>
                      ),
                    )}
                  </div>
                )}

              <div className="relative">
                <ComposerPromptEditor
                  ref={composerEditorRef}
                  value={
                    isComposerApprovalState
                      ? ""
                      : activePendingProgress
                        ? activePendingProgress.customAnswer
                        : prompt
                  }
                  cursor={composerCursor}
                  terminalContexts={
                    !isComposerApprovalState && pendingUserInputs.length === 0
                      ? composerTerminalContexts
                      : []
                  }
                  skills={selectedProviderStatus?.skills ?? []}
                  {...(showMobilePendingAnswerActions ? { className: "max-sm:pb-11" } : {})}
                  onRemoveTerminalContext={removeComposerTerminalContextFromDraft}
                  onChange={onPromptChange}
                  onCommandKeyDown={onComposerCommandKey}
                  onPaste={onComposerPaste}
                  placeholder={
                    isComposerApprovalState
                      ? "Allow or deny the step above, or type what to do next"
                      : activePendingProgress
                        ? "Type your own answer, or leave this blank to use the selected option"
                        : showPlanFollowUpPrompt && activeProposedPlan
                          ? "Add feedback to refine the plan, or leave this blank to implement it"
                          : environmentUnavailable
                            ? `${environmentUnavailable.label} is ${
                                environmentUnavailable.connectionState === "connecting"
                                  ? "connecting"
                                  : environmentUnavailable.connectionState === "reconnecting"
                                    ? "reconnecting"
                                    : "disconnected"
                              }`
                            : offeredPromptSuggestion !== null
                              ? offeredPromptSuggestion
                              : persona
                                ? `Message ${persona.profile.name}…`
                                : isAssistantChat
                                  ? "Ask Uno anything — it can start chats for you…"
                                  : isLocalDraftThread
                                    ? // A new chat: no "follow-up" yet (the centred draft screen).
                                      "Describe the task, or attach files"
                                    : phase === "disconnected"
                                      ? "Ask for follow-up changes or attach files"
                                      : "Ask anything, attach files, @tag files/folders, or use / to show available commands"
                  }
                  placeholderSuffix={
                    offeredPromptSuggestion !== null ? (
                      // The placeholder ignores pointer events so clicks reach the editor; only this hint opts back in.
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-label="Use suggested prompt"
                        className="pointer-events-auto relative ms-2 inline-flex cursor-pointer rounded align-[1px] pointer-coarse:after:absolute pointer-coarse:after:left-1/2 pointer-coarse:after:top-1/2 pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2 [&:hover_kbd]:text-foreground"
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => {
                          const accepted = promptSuggestionToAccept(
                            offeredPromptSuggestion,
                            promptRef.current,
                          );
                          if (accepted !== null) applyPromptReplacement(0, 0, accepted);
                        }}
                      >
                        <span className="pointer-coarse:hidden">
                          <Kbd dir="ltr" variant="outline">
                            ⇥ Tab
                          </Kbd>
                        </span>
                        <span
                          aria-hidden="true"
                          className="hidden h-5 items-center rounded border border-foreground/15 bg-background/80 px-1.5 font-sans text-[11px] font-medium text-muted-foreground pointer-coarse:inline-flex"
                        >
                          Use
                        </span>
                      </button>
                    ) : undefined
                  }
                  disabled={
                    isConnecting ||
                    isComposerApprovalState ||
                    (environmentUnavailable !== null && activePendingProgress === null)
                  }
                />
                {showMobilePendingAnswerActions ? (
                  <div
                    data-chat-composer-mobile-pending-actions="true"
                    className="absolute bottom-0 right-0 flex justify-end"
                  >
                    <ComposerPrimaryActions
                      compact
                      pendingAction={pendingPrimaryAction}
                      isRunning={false}
                      showPlanFollowUpPrompt={false}
                      promptHasText={false}
                      isSendBusy={isSendBusy}
                      isConnecting={isConnecting}
                      isEnvironmentUnavailable={environmentUnavailable !== null}
                      isPreparingWorktree={false}
                      hasSendableContent={false}
                      preserveComposerFocusOnPointerDown
                      onPreviousPendingQuestion={onPreviousActivePendingUserInputQuestion}
                      onInterrupt={handleInterruptPrimaryAction}
                      onImplementPlanInNewThread={handleImplementPlanInNewThreadPrimaryAction}
                    />
                  </div>
                ) : null}
              </div>
            </div>

            {/* Bottom toolbar */}
            {isComposerCollapsedMobile ? null : (
              <div
                data-chat-composer-footer="true"
                data-chat-composer-footer-compact={isComposerFooterCompact ? "true" : "false"}
                className={cn(
                  "flex min-w-0 flex-nowrap items-center justify-between gap-2 overflow-visible px-2.5 pb-2.5 sm:px-3 sm:pb-3",
                  isComposerFooterCompact ? "gap-1.5" : "gap-2 sm:gap-0",
                  showMobilePendingAnswerActions && "hidden sm:flex",
                )}
              >
                <div className="-m-1 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  <input
                    ref={imageAttachmentInputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={onImageAttachmentInputChange}
                  />
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <span className="inline-flex shrink-0">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            type="button"
                            aria-label="Attach files"
                            className="text-muted-foreground/70 hover:text-foreground/80"
                            onClick={() => imageAttachmentInputRef.current?.click()}
                          >
                            <PaperclipIcon />
                          </Button>
                        </span>
                      }
                    />
                    <TooltipPopup side="top">{imageAttachmentTooltip}</TooltipPopup>
                  </Tooltip>
                  {dictationSupported ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span className="inline-flex shrink-0">
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              type="button"
                              aria-label={dictationTooltip}
                              disabled={dictation.state === "transcribing"}
                              className={cn(
                                "text-muted-foreground/70 hover:text-foreground/80",
                                dictation.state === "recording" &&
                                  "animate-pulse text-red-500 hover:text-red-500",
                              )}
                              onClick={toggleDictation}
                            >
                              {dictation.state === "transcribing" ? (
                                <LoaderCircleIcon className="animate-spin" />
                              ) : dictation.state === "recording" ? (
                                <SquareIcon className="fill-current" />
                              ) : (
                                <MicIcon />
                              )}
                            </Button>
                          </span>
                        }
                      />
                      <TooltipPopup side="top">{dictationTooltip}</TooltipPopup>
                    </Tooltip>
                  ) : null}
                  {dictationRetryChip}
                  {recordingSupported ? (
                    <RecordButton threadKey={activeThreadId} environmentId={environmentId} />
                  ) : null}
                  {assistantEngine ? (
                    <AssistantModelPicker
                      environmentId={environmentId}
                      compact={isComposerFooterCompact}
                      settingsLink
                      testId="uno-engine-composer"
                    />
                  ) : (
                    <ProviderModelPicker
                      compact={isComposerFooterCompact}
                      activeInstanceId={selectedInstanceId}
                      {...modelEffort}
                      model={selectedModelForPickerWithCustomFallback}
                      lockedProvider={lockedProvider}
                      lockedContinuationGroupKey={lockedContinuationGroupKey}
                      note={pickerNote}
                      instanceEntries={pickerInstanceEntries}
                      environmentId={environmentId}
                      keybindings={keybindings}
                      modelOptionsByInstance={modelOptionsByInstance}
                      terminalOpen={terminalOpen}
                      open={isComposerModelPickerOpen}
                      {...(composerProviderState.modelPickerIconClassName
                        ? {
                            activeProviderIconClassName:
                              composerProviderState.modelPickerIconClassName,
                          }
                        : {})}
                      onOpenChange={(open) => {
                        setIsComposerModelPickerOpen(open);
                      }}
                      onInstanceModelChange={onProviderModelSelect}
                    />
                  )}

                  {isComposerFooterCompact ? (
                    <CompactComposerControlsMenu
                      activePlan={showPlanSidebarToggle}
                      interactionMode={interactionMode}
                      planSidebarLabel={planSidebarLabel}
                      planSidebarOpen={planSidebarOpen}
                      runtimeMode={runtimeMode}
                      hideRuntimeModeControl={hideRuntimeModeControl}
                      showInteractionModeToggle={composerProviderControls.showInteractionModeToggle}
                      onToggleInteractionMode={toggleInteractionMode}
                      onInteractionModeChange={handleInteractionModeChange}
                      onTogglePlanSidebar={togglePlanSidebar}
                      onRuntimeModeChange={handleRuntimeModeChange}
                    />
                  ) : (
                    <>
                      <ComposerFooterModeControls
                        showInteractionModeToggle={
                          composerProviderControls.showInteractionModeToggle
                        }
                        interactionMode={interactionMode}
                        runtimeMode={runtimeMode}
                        hideRuntimeModeControl={hideRuntimeModeControl}
                        showPlanToggle={showPlanSidebarToggle}
                        planSidebarLabel={planSidebarLabel}
                        planSidebarOpen={planSidebarOpen}
                        onToggleInteractionMode={toggleInteractionMode}
                        onRuntimeModeChange={handleRuntimeModeChange}
                        onTogglePlanSidebar={togglePlanSidebar}
                      />
                    </>
                  )}
                </div>

                {/* Right side: send / stop button */}
                <div
                  data-chat-composer-actions="right"
                  data-chat-composer-primary-actions-compact={
                    isComposerPrimaryActionsCompact ? "true" : "false"
                  }
                  className="flex shrink-0 flex-nowrap items-center justify-end gap-2"
                >
                  <ComposerStashMenu
                    open={isStashMenuOpen}
                    onOpenChange={setIsStashMenuOpen}
                    onRestore={restoreStashedEntry}
                  />
                  <ComposerPlanLimits
                    limits={chatPlanLimits}
                    compact={isComposerPrimaryActionsCompact}
                    open={isPlanLimitsOpen}
                    onOpenChange={setIsPlanLimitsOpen}
                  />
                  <ComposerFooterPrimaryActions
                    compact={isComposerPrimaryActionsCompact}
                    activeContextWindow={activeContextWindow}
                    pendingAction={pendingPrimaryAction}
                    isRunning={phase === "running"}
                    showPlanFollowUpPrompt={
                      pendingUserInputs.length === 0 && showPlanFollowUpPrompt
                    }
                    promptHasText={prompt.trim().length > 0}
                    isSendBusy={isSendBusy}
                    isConnecting={isConnecting}
                    isEnvironmentUnavailable={environmentUnavailable !== null}
                    isPreparingWorktree={isPreparingWorktree}
                    hasSendableContent={
                      composerSendState.hasSendableContent && !hasKnownUnsupportedImageAttachments
                    }
                    preserveComposerFocusOnPointerDown={isMobileViewport}
                    sendAndNewShortcut={shortcutLabelForCommand(
                      shortcutBindings,
                      isLocalDraftThread ? "composer.sendBackground" : "composer.sendAndNewThread",
                      { context: { composerFocus: true, draftThreadRoute: isLocalDraftThread } },
                    )}
                    onPreviousPendingQuestion={onPreviousActivePendingUserInputQuestion}
                    onInterrupt={handleInterruptPrimaryAction}
                    onImplementPlanInNewThread={handleImplementPlanInNewThreadPrimaryAction}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </form>
    );
  }),
);
