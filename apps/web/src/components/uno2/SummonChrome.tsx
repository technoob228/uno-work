/**
 * Top bar, bot picker strip, attached screen preview, and permissions banners
 * for Uno Work's Quick Bar (`/summon`).
 *
 * @module components/uno2/SummonChrome
 */
import type {
  DesktopFrontmostAppInfo,
  DesktopSummonBridge,
  DesktopSummonCaptureMode,
  DesktopSummonCaptureResult,
} from "@t3tools/contracts";
import {
  ChevronDownIcon,
  CloudIcon,
  ExternalLinkIcon,
  EyeIcon,
  LoaderCircleIcon,
  MousePointerClickIcon,
  Settings2Icon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
} from "lucide-react";

import { useState } from "react";

import type { BotProfile } from "../../uno2/types";
import { useSummonShortcuts } from "../../uno2/useSummonShortcuts";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import {
  ELEVENLABS_VOICE_PRESETS,
  formatSummonShortcutLabel,
  VOICE_PREVIEW_SAMPLE,
} from "./summonBar.logic";
import { BotMonogram, QuietButton } from "./uno2Layout";

export type ScreenCaptureSuccess = Extract<DesktopSummonCaptureResult, { ok: true }>;

export interface ScreenPermissionBanner {
  readonly kind: "screen" | "microphone" | "accessibility";
  readonly message: string;
}

function firstShortcutOf(entry: string | readonly string[] | undefined): string {
  if (!entry) return "";
  if (typeof entry === "string") return entry;
  return entry[0] ?? "";
}

export function SummonTopChrome(props: {
  readonly bots: readonly BotProfile[];
  readonly botsLoading: boolean;
  readonly botsUnavailable?: boolean;
  readonly localBotsMode?: boolean;
  readonly activeBot: BotProfile | null;
  readonly activeBotId: string | null;
  readonly pickerOpen: boolean;
  readonly onTogglePicker: () => void;
  readonly onSelectBot: (botId: string) => void;
  readonly botShortcutsMap: Readonly<Record<string, string | readonly string[]>>;
  readonly isListening: boolean;
  readonly isTranscribing: boolean;
  readonly readingScreen: boolean;
  readonly runningAction: boolean;
  readonly capturedScreen: ScreenCaptureSuccess | null;
  readonly capturingScreen: boolean;
  readonly onCaptureScreen: (mode: DesktopSummonCaptureMode) => void;
  readonly onDetachScreen: () => void;
  readonly totalRunningTasks: number;
  readonly needsYouCount: number;
  readonly frontmostApp: DesktopFrontmostAppInfo | null;
  readonly summonBridge: DesktopSummonBridge | undefined;
  readonly voiceReplyEnabled: boolean;
  readonly onToggleVoiceReply: () => void;
  readonly hasExchange: boolean;
  readonly onResetSession: () => void;
  readonly onOpenInMain: () => void;
  readonly onClose: () => void;
  readonly permissionBanner: ScreenPermissionBanner | null;
  readonly onDismissPermissionBanner: () => void;
  readonly permSetupDismissed: boolean;
  readonly onDismissPermSetup: () => void;
  readonly missingSetupPermissions: ReadonlyArray<{
    readonly kind: "microphone" | "screen" | "accessibility";
    readonly label: string;
  }>;
}) {
  const {
    bots,
    botsLoading,
    botsUnavailable = false,
    localBotsMode = false,
    activeBot,
    activeBotId,
    pickerOpen,
    onTogglePicker,
    onSelectBot,
    botShortcutsMap,
    isListening,
    isTranscribing,
    readingScreen,
    runningAction,
    capturedScreen,
    capturingScreen,
    onCaptureScreen,
    onDetachScreen,
    totalRunningTasks,
    needsYouCount,
    frontmostApp,
    summonBridge,
    voiceReplyEnabled,
    onToggleVoiceReply,
    hasExchange,
    onResetSession,
    onOpenInMain,
    onClose,
    permissionBanner,
    onDismissPermissionBanner,
    permSetupDismissed,
    onDismissPermSetup,
    missingSetupPermissions,
  } = props;

  const [voicePickerOpen, setVoicePickerOpen] = useState(false);
  const { state: summonState, saving: savingVoice, saveShortcuts } = useSummonShortcuts();
  const activeVoiceId =
    summonState?.shortcuts.ttsVoiceId ??
    summonState?.ttsStatus?.voiceId ??
    ELEVENLABS_VOICE_PRESETS[0].id;
  const activeVoicePreset =
    ELEVENLABS_VOICE_PRESETS.find((preset) => preset.id === activeVoiceId) ??
    ELEVENLABS_VOICE_PRESETS[0];
  const elevenLabsReady = Boolean(summonState?.ttsStatus?.elevenLabsConfigured);

  const handleSelectVoice = (voiceId: string) => {
    if (!summonState?.shortcuts) return;
    void saveShortcuts({
      ...summonState.shortcuts,
      ttsVoiceId: voiceId,
    });
  };

  return (
    <>
      {/* Top strip: bot selector + live indicators + Open in Uno Work */}
      <div className="drag-region flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <div className="no-drag flex min-w-0 items-center gap-2">
          {activeBot ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={onTogglePicker}
              data-testid="summon-bot-switcher"
              className="gap-1.5 px-1.5 font-medium"
            >
              <BotMonogram bot={activeBot} name={activeBot.name} size="sm" />
              <span className="max-w-36 truncate text-[0.8125rem]">{activeBot.name}</span>
              {bots.length > 1 ? (
                <ChevronDownIcon className="size-3.5 text-muted-foreground" />
              ) : null}
            </Button>
          ) : botsUnavailable ? (
            <span
              className="px-1.5 text-xs text-muted-foreground"
              data-testid="summon-bots-unavailable"
            >
              Боты сейчас недоступны
            </span>
          ) : (
            <span className="px-1.5 text-xs text-muted-foreground">
              {botsLoading ? "Loading bots…" : "Quick mode"}
            </span>
          )}

          {localBotsMode ? (
            <span
              className="inline-flex items-center rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-300"
              data-testid="summon-local-bots-badge"
            >
              Локальные боты
            </span>
          ) : null}

          {isListening ? (
            <span
              className="inline-flex items-center gap-1.5 rounded-full bg-destructive/12 px-2 py-0.5 text-xs font-medium text-destructive"
              role="status"
              data-testid="summon-listening-badge"
            >
              <span className="size-1.5 rounded-full bg-destructive animate-pulse" />
              Listening
            </span>
          ) : isTranscribing ? (
            <span
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
              role="status"
            >
              <LoaderCircleIcon className="size-3 animate-spin" />
              Transcribing…
            </span>
          ) : readingScreen ? (
            <span
              className="inline-flex items-center gap-1.5 rounded-full bg-primary/12 px-2 py-0.5 text-xs font-medium text-primary"
              role="status"
              data-testid="summon-reading-screen-badge"
            >
              <EyeIcon className="size-3" />
              Reading screen…
            </span>
          ) : runningAction ? (
            <span
              className="inline-flex items-center gap-1.5 rounded-full bg-primary/12 px-2 py-0.5 text-xs font-medium text-primary"
              role="status"
              data-testid="summon-acting-badge"
            >
              <MousePointerClickIcon className="size-3 animate-pulse" />
              Acting… Esc to stop
            </span>
          ) : capturedScreen ? (
            <span
              className="inline-flex items-center gap-1.5 rounded-full bg-primary/12 px-2 py-0.5 text-xs font-medium text-primary"
              data-testid="summon-screen-badge"
            >
              <EyeIcon className="size-3" />
              Seeing {capturedScreen.mode === "window" ? "window" : "screen"}
            </span>
          ) : totalRunningTasks > 0 || needsYouCount > 0 ? (
            <span
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
              data-testid="summon-board-status"
            >
              {needsYouCount > 0 ? (
                <span aria-hidden className="size-1.5 rounded-full bg-primary" />
              ) : (
                <CloudIcon className="size-3" />
              )}
              {[
                totalRunningTasks > 0 ? `Running ${totalRunningTasks}` : null,
                needsYouCount > 0 ? `Needs you ${needsYouCount}` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          ) : frontmostApp?.appName ? (
            <span
              className="max-w-44 truncate text-xs text-muted-foreground"
              data-testid="summon-frontmost-app"
            >
              Over {frontmostApp.appName}
            </span>
          ) : null}
        </div>

        <div className="no-drag flex shrink-0 items-center gap-1">
          {summonBridge?.speak ? (
            <div className="flex items-center gap-0.5">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-pressed={voiceReplyEnabled}
                aria-label={voiceReplyEnabled ? "Mute spoken replies" : "Speak replies aloud"}
                title={voiceReplyEnabled ? "Voice reply on (click to mute)" : "Speak replies aloud"}
                data-testid="summon-voice-reply-toggle"
                onClick={onToggleVoiceReply}
                className={voiceReplyEnabled ? "text-primary" : "text-muted-foreground"}
              >
                {voiceReplyEnabled ? (
                  <Volume2Icon className="size-3.5" />
                ) : (
                  <VolumeXIcon className="size-3.5" />
                )}
              </Button>
              {elevenLabsReady ? (
                <Button
                  type="button"
                  variant={voicePickerOpen ? "secondary" : "ghost"}
                  size="xs"
                  aria-expanded={voicePickerOpen}
                  title="Choose voice"
                  data-testid="summon-voice-picker-toggle"
                  onClick={() => setVoicePickerOpen((open) => !open)}
                  className="gap-0.5 px-1.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  <span>{activeVoicePreset.label}</span>
                  <ChevronDownIcon className="size-3" />
                </Button>
              ) : null}
            </div>
          ) : null}
          {hasExchange ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={onResetSession}
              className="text-muted-foreground"
            >
              New
            </Button>
          ) : null}
          {activeBot ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={onOpenInMain}
              title="Open full conversation in Uno Work (⌘↵)"
              data-testid="summon-open-in-work"
              className="gap-1 text-muted-foreground hover:text-foreground"
            >
              <ExternalLinkIcon className="size-3" />
              <span>Open in Uno Work</span>
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            aria-label="Hide Quick Bar"
            title="Close (Esc)"
            data-testid="summon-close"
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      </div>

      {/* Inline voice picker strip */}
      {voicePickerOpen && elevenLabsReady ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/35 px-3 py-1.5"
          data-testid="summon-voice-picker"
        >
          <div className="flex flex-wrap items-center gap-1">
            <span className="pr-1 text-xs text-muted-foreground">Voice:</span>
            {ELEVENLABS_VOICE_PRESETS.map((preset) => {
              const selected = preset.id === activeVoiceId;
              return (
                <Button
                  key={preset.id}
                  type="button"
                  variant={selected ? "secondary" : "ghost"}
                  size="xs"
                  disabled={savingVoice}
                  title={preset.note}
                  data-testid={`summon-voice-option-${preset.label.toLowerCase()}`}
                  onClick={() => handleSelectVoice(preset.id)}
                >
                  {preset.label}
                </Button>
              );
            })}
          </div>
          <QuietButton
            type="button"
            data-testid="summon-voice-preview"
            onClick={() => void summonBridge?.speak?.(VOICE_PREVIEW_SAMPLE)}
          >
            <Volume2Icon className="size-3" />
            Preview
          </QuietButton>
        </div>
      ) : null}

      {/* Inline bot picker strip */}
      {pickerOpen && bots.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-1.5 border-b border-border/60 bg-muted/35 px-3 py-2"
          data-testid="summon-bot-picker"
        >
          {bots.map((bot, index) => {
            const selected = bot.id === activeBotId;
            const customKey = firstShortcutOf(botShortcutsMap[bot.id]);
            const shortcutHint = customKey
              ? formatSummonShortcutLabel(customKey)
              : index < 9
                ? `⌘${index + 1}`
                : "";
            return (
              <Button
                key={bot.id}
                type="button"
                variant={selected ? "secondary" : "ghost"}
                size="xs"
                onClick={() => onSelectBot(bot.id)}
                className="gap-1.5"
              >
                <BotMonogram bot={bot} name={bot.name} size="sm" />
                <span>{bot.name}</span>
                {shortcutHint ? <Kbd>{shortcutHint}</Kbd> : null}
              </Button>
            );
          })}
        </div>
      ) : null}

      {/* Attached screen preview strip */}
      {capturedScreen ? (
        <div
          className="flex items-center gap-2.5 border-b border-border/60 bg-muted/30 px-3.5 py-2"
          data-testid="summon-screen-preview"
        >
          <img
            src={`data:${capturedScreen.mimeType};base64,${capturedScreen.imageBase64}`}
            alt={capturedScreen.sourceTitle}
            className="h-9 w-14 shrink-0 rounded-md border border-border object-cover"
          />
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-medium text-foreground">
              {capturedScreen.sourceTitle}
            </div>
            <div className="text-xs text-muted-foreground">
              {capturedScreen.mode === "window" ? "Active window" : "Whole screen"} · attached to
              next message
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <QuietButton
              type="button"
              disabled={capturingScreen}
              onClick={() =>
                onCaptureScreen(capturedScreen.mode === "window" ? "screen" : "window")
              }
            >
              {capturedScreen.mode === "window" ? "Whole screen" : "Active window"}
            </QuietButton>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Detach screen capture"
              onClick={onDetachScreen}
            >
              <XIcon className="size-3.5" />
            </Button>
          </div>
        </div>
      ) : null}

      {/* First-use non-blocking permissions setup strip for screen & desktop actions */}
      {!permissionBanner &&
      !permSetupDismissed &&
      !hasExchange &&
      missingSetupPermissions.length > 0 ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/35 px-3.5 py-2 text-xs"
          data-testid="summon-permissions-setup"
        >
          <span className="text-muted-foreground">
            {missingSetupPermissions.length === 1
              ? "Enable 1 permission for full desktop mode:"
              : `Enable ${missingSetupPermissions.length} permissions for screen & Mac actions:`}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {missingSetupPermissions.map((perm) => (
              <QuietButton
                key={perm.kind}
                type="button"
                data-testid={`summon-setup-perm-${perm.kind}`}
                onClick={() => void summonBridge?.openPermissionSettings(perm.kind)}
              >
                <Settings2Icon className="size-3" />
                {perm.label}
              </QuietButton>
            ))}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Hide permissions setup"
              onClick={onDismissPermSetup}
            >
              <XIcon className="size-3" />
            </Button>
          </div>
        </div>
      ) : null}

      {/* macOS permission guidance banner (shown once on demand, never spams) */}
      {permissionBanner ? (
        <div
          className="flex items-center justify-between gap-3 border-b border-border/60 bg-muted/40 px-3.5 py-2 text-xs"
          role="alert"
          data-testid="summon-permission-banner"
        >
          <span className="min-w-0 text-foreground">{permissionBanner.message}</span>
          <div className="flex shrink-0 items-center gap-1.5">
            <QuietButton
              type="button"
              onClick={() => void summonBridge?.openPermissionSettings(permissionBanner.kind)}
            >
              <Settings2Icon className="size-3" />
              Open Settings
            </QuietButton>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Dismiss permission message"
              onClick={onDismissPermissionBanner}
            >
              <XIcon className="size-3" />
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}
