/**
 * Chrome of the Skydive-grade Quick Bar Glass Pill (`/summon`):
 * - `SummonBotPill`: ultra-compact active bot avatar on the left of the capsule
 *   with a smooth micro-badge when switching bots (`←` / `→`, `Tab`, `⌘1..9`)
 * - `SummonBoardDot`: subtle status indicator when background bot tasks are active
 * - `SummonControls`: compact Screen Eye + primary Mic/Stop/Send + More trigger
 * - `SummonMorePanel`: frosted inline drawer with full bot picker, voice reply
 *   settings, Open in Uno Work, and shortcuts
 * - `SummonSignInCard`: compact floating glass sign-in capsule
 *
 * Zero side stripes, zero hardcoded non-primary accents, zero px font sizes.
 *
 * @module components/uno2/SummonChrome
 */
import { LIVE_BRAIN_STORAGE_KEY, isSummonLiveBrainOn } from "./summonLiveBrain";
import { writePref } from "./SummonPrefs";
import type { DesktopSummonBridge } from "@t3tools/contracts";
import {
  ArrowUpIcon,
  ArrowUpRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EllipsisIcon,
  EyeIcon,
  EyeOffIcon,
  LoaderCircleIcon,
  MicIcon,
  SquareIcon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useState } from "react";

import { cn } from "~/lib/utils";
import type { BotProfile } from "../../uno2/types";
import { useSummonShortcuts } from "../../uno2/useSummonShortcuts";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  ELEVENLABS_VOICE_PRESETS,
  formatSummonShortcutLabel,
  VOICE_PREVIEW_SAMPLE,
} from "./summonBar.logic";
import { BotMonogram, PrimaryButton, TextAction } from "./uno2Layout";

/** A macOS permission the bar needs right now (shown as its own calm state). */
export interface ScreenPermissionBanner {
  readonly kind: "screen" | "microphone" | "accessibility";
  readonly message: string;
}

function firstShortcutOf(entry: string | readonly string[] | undefined): string {
  if (!entry) return "";
  if (typeof entry === "string") return entry;
  return entry[0] ?? "";
}

/** Hover hint with an optional key: `Sees your screen  ⌘⇧S`. */
function Hint(props: {
  readonly label: ReactNode;
  readonly keys?: string | undefined;
  readonly side?: "top" | "bottom";
  readonly disabled?: boolean | undefined;
  readonly children: React.ReactElement;
}) {
  if (props.disabled) return props.children;
  return (
    <Tooltip>
      <TooltipTrigger render={props.children} delay={360} />
      <TooltipPopup side={props.side ?? "bottom"} sideOffset={6}>
        <span className="flex items-center gap-2 whitespace-nowrap">
          <span>{props.label}</span>
          {props.keys ? <Kbd className="h-4 min-w-4 px-1">{props.keys}</Kbd> : null}
        </span>
      </TooltipPopup>
    </Tooltip>
  );
}

/**
 * Compact active bot capsule at the left edge of the pill.
 * Reveals the bot's name + `← N/M →` micro-cue briefly on arrow/hotkey switch
 * so switching bots feels instant without eating screen space at rest.
 */
export function SummonBotPill(props: {
  readonly bots: readonly BotProfile[];
  readonly botsLoading: boolean;
  readonly botsUnavailable: boolean;
  readonly activeBot: BotProfile | null;
  readonly activeBotId: string | null;
  readonly showSwitchCue: boolean;
  readonly moreOpen: boolean;
  readonly onToggleMore: () => void;
  readonly onCycleBot: (delta: -1 | 1) => void;
  readonly creatingBot?: boolean;
  /** The person's computers are still being read: the new bot's list isn't on screen yet. */
  readonly checkingComputers?: boolean;
  readonly onCreateFirstBot?: () => void;
}) {
  const { activeBot, bots, showSwitchCue } = props;
  const activeIndex = activeBot ? bots.findIndex((b) => b.id === activeBot.id) : -1;
  const canSwitch = bots.length > 1;

  if (!activeBot) {
    if (!props.botsLoading && !props.botsUnavailable && props.onCreateFirstBot) {
      return (
        <div className="flex shrink-0 items-center ps-1.5" data-testid="summon-empty-bots">
          <TextAction
            disabled={props.creatingBot || props.checkingComputers}
            onClick={props.onCreateFirstBot}
            data-testid="summon-create-first-bot"
          >
            {props.creatingBot ? "Creating…" : "+ Bot"}
          </TextAction>
        </div>
      );
    }
    return (
      <span
        className="shrink-0 ps-2 text-2xs text-muted-foreground"
        data-testid="summon-bots-unavailable"
      >
        {props.botsLoading ? "…" : props.botsUnavailable ? "Offline" : "Quick"}
      </span>
    );
  }

  return (
    <div className="flex shrink-0 items-center gap-0.5" data-testid="summon-header">
      <Hint
        label={canSwitch ? `${activeBot.name} · switch bots` : activeBot.name}
        keys={canSwitch ? "← →" : undefined}
        side="bottom"
      >
        <button
          type="button"
          aria-pressed={props.moreOpen}
          aria-label={`Active bot: ${activeBot.name}`}
          onClick={props.onToggleMore}
          data-testid="summon-bot-switcher"
          className={cn(
            "summon-face group/bot flex h-8 cursor-pointer items-center gap-1.5 rounded-full p-0.5 outline-hidden transition-all focus-visible:ring-2 focus-visible:ring-ring",
            showSwitchCue || props.moreOpen ? "bg-muted/90 pe-2.5" : "hover:bg-muted/70 hover:pe-2",
          )}
        >
          <BotMonogram bot={activeBot} name={activeBot.name} size="md" />
          <span
            className={cn(
              "max-w-24 truncate text-xs font-medium text-foreground transition-all",
              showSwitchCue || props.moreOpen
                ? "inline-block opacity-100"
                : "hidden group-hover/bot:inline-block",
            )}
            data-testid="summon-active-bot-name"
          >
            {activeBot.name}
          </span>
          {showSwitchCue && canSwitch && activeIndex >= 0 ? (
            <span
              className="inline-flex items-center gap-0.5 text-3xs tabular-nums text-muted-foreground"
              data-testid="summon-bot-switch-cue"
            >
              <ChevronLeftIcon className="size-2.5" />
              {activeIndex + 1}/{bots.length}
              <ChevronRightIcon className="size-2.5" />
            </span>
          ) : null}
        </button>
      </Hint>
    </div>
  );
}

/** Tiny glowing dot + count when bots have background tasks running or waiting for user. */
export function SummonBoardDot(props: {
  readonly totalRunningTasks: number;
  readonly needsYouCount: number;
  readonly onOpenInMain: () => void;
}) {
  const total = props.needsYouCount + props.totalRunningTasks;
  if (total <= 0) return null;
  const label = [
    props.needsYouCount > 0 ? `${props.needsYouCount} needs you` : null,
    props.totalRunningTasks > 0 ? `${props.totalRunningTasks} running` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Hint label={label} keys="⌘↵" side="bottom">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={props.onOpenInMain}
        aria-label={label}
        data-testid="summon-board-status"
        className="h-6 gap-1 rounded-full px-1.5 text-2xs tabular-nums text-muted-foreground hover:text-foreground"
      >
        <span
          aria-hidden
          className={cn(
            "size-1.5 rounded-full bg-primary",
            props.totalRunningTasks > 0 && "animate-pulse",
          )}
        />
        <span>{total}</span>
      </Button>
    </Hint>
  );
}

/** One compact icon control inside the glass pill. */
function ControlButton(props: {
  readonly label: string;
  readonly keys?: string | undefined;
  readonly on?: boolean;
  readonly warn?: boolean;
  readonly disabled?: boolean;
  readonly testId: string;
  readonly onClick?: () => void;
  readonly onPointerDown?: () => void;
  readonly onPointerUp?: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Hint label={props.label} keys={props.keys}>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={props.label}
        aria-pressed={props.on}
        disabled={props.disabled}
        onClick={props.onClick}
        onPointerDown={props.onPointerDown}
        onPointerUp={props.onPointerUp}
        data-testid={props.testId}
        className={cn(
          "relative rounded-full",
          props.on
            ? "bg-primary/14 text-primary hover:bg-primary/20"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        {props.children}
        {props.warn ? (
          <span
            aria-hidden
            className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-destructive ring-2 ring-popover"
          />
        ) : null}
      </Button>
    </Hint>
  );
}

/** What the camera sees, while it is on: small, so the bar stays a bar. */
export function SummonCamera(props: {
  readonly stream: MediaStream;
  readonly videoRef: RefObject<HTMLVideoElement | null>;
}) {
  const { stream, videoRef } = props;
  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream;
  }, [stream, videoRef]);
  return (
    <video
      ref={videoRef}
      autoPlay
      muted
      playsInline
      aria-label="Your camera"
      data-testid="summon-camera"
      className="size-9 shrink-0 -scale-x-100 rounded-full bg-muted object-cover"
    />
  );
}

export function SummonControls(props: {
  readonly dictationSupported: boolean;
  readonly isListening: boolean;
  readonly isTranscribing: boolean;
  readonly hasDraft: boolean;
  readonly canSend: boolean;
  readonly sending: boolean;
  readonly micMissing: boolean;
  readonly onMicPointerDown: () => void;
  readonly onMicPointerUp: () => void;
  readonly showScreenControl: boolean;
  readonly seesScreen: boolean;
  readonly cameraOn: boolean;
  readonly screenKey: string | undefined;
  readonly listenKey: string | undefined;
  readonly screenMissing: boolean;
  readonly screenSource: string | null;
  readonly onToggleScreen: () => void;
  readonly moreOpen: boolean;
  readonly onToggleMore: () => void;
}) {
  const seesLabel = props.seesScreen
    ? props.screenMissing
      ? "Screen view — needs permission"
      : [
          props.cameraOn ? "Sees your screen and camera" : "Sees your screen",
          props.screenSource,
        ]
          .filter(Boolean)
          .join(" · ")
    : "Show my screen and camera";

  return (
    <div className="flex shrink-0 items-center gap-0.5" data-testid="summon-controls">
      {props.showScreenControl ? (
        <ControlButton
          label={seesLabel}
          keys={props.screenKey ? formatSummonShortcutLabel(props.screenKey) : "⌘⇧S"}
          on={props.seesScreen && !props.screenMissing}
          warn={props.seesScreen && props.screenMissing}
          testId="summon-capture-screen"
          onClick={props.onToggleScreen}
        >
          {props.seesScreen ? (
            <EyeIcon className="size-3.5" />
          ) : (
            <EyeOffIcon className="size-3.5" />
          )}
        </ControlButton>
      ) : null}

      {props.hasDraft || !props.dictationSupported ? (
        <Hint label="Send" keys="↵">
          <Button
            type="submit"
            size="icon-sm"
            disabled={!props.canSend}
            aria-label="Send"
            data-testid="summon-send"
            className="size-7 rounded-full"
          >
            {props.sending ? (
              <LoaderCircleIcon className="size-3.5 animate-spin" />
            ) : (
              <ArrowUpIcon className="size-3.5" />
            )}
          </Button>
        </Hint>
      ) : props.isListening ? (
        <Hint label="Stop and send" keys="↵">
          <Button
            type="button"
            size="icon-sm"
            aria-label="Stop and send"
            onPointerDown={props.onMicPointerDown}
            data-testid="summon-mic"
            className="size-7 rounded-full"
          >
            <SquareIcon className="size-2.5 fill-current" />
          </Button>
        </Hint>
      ) : (
        <ControlButton
          label={props.micMissing ? "Listen — needs microphone access" : "Listen"}
          keys={props.listenKey ? formatSummonShortcutLabel(props.listenKey) : undefined}
          warn={props.micMissing}
          disabled={props.isTranscribing}
          testId="summon-mic"
          onPointerDown={props.onMicPointerDown}
          onPointerUp={props.onMicPointerUp}
        >
          {props.isTranscribing ? (
            <LoaderCircleIcon className="size-3.5 animate-spin" />
          ) : (
            <MicIcon className="size-3.5" />
          )}
        </ControlButton>
      )}

      <Hint label="More & bots" side="bottom">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="More"
          aria-expanded={props.moreOpen}
          onClick={props.onToggleMore}
          data-testid="summon-more"
          className={cn(
            "rounded-full hover:text-foreground",
            props.moreOpen ? "bg-accent text-foreground" : "text-muted-foreground",
          )}
        >
          <EllipsisIcon className="size-3.5" />
        </Button>
      </Hint>
    </div>
  );
}

/** "⋯" or clicking the bot avatar opens this compact frosted drawer in place. */
export function SummonMorePanel(props: {
  readonly bots: readonly BotProfile[];
  readonly activeBotId: string | null;
  readonly botShortcutsMap: Readonly<Record<string, string | readonly string[]>>;
  readonly onSelectBot: (botId: string) => void;
  readonly summonBridge: DesktopSummonBridge | undefined;
  readonly showVoiceControl: boolean;
  readonly voiceReplyEnabled: boolean;
  readonly onToggleVoiceReply: () => void;
  readonly onOpenInMain: () => void;
  readonly hasExchange: boolean;
  readonly onNewConversation: () => void;
  readonly onClose: () => void;
}) {
  const { state: summonState, saveShortcuts } = useSummonShortcuts();
  const [liveVoice, setLiveVoice] = useState(() => isSummonLiveBrainOn());
  const [pendingVoiceId, setPendingVoiceId] = useState<string | null>(null);
  const elevenLabsReady = Boolean(summonState?.ttsStatus?.elevenLabsConfigured);
  const savedVoiceId =
    summonState?.shortcuts.ttsVoiceId ??
    summonState?.ttsStatus?.voiceId ??
    ELEVENLABS_VOICE_PRESETS[0].id;
  const activeVoiceId = pendingVoiceId ?? savedVoiceId;

  useEffect(() => {
    if (pendingVoiceId !== null && savedVoiceId === pendingVoiceId) {
      setPendingVoiceId(null);
    }
  }, [pendingVoiceId, savedVoiceId]);

  return (
    <div className="flex flex-col gap-2.5 px-3.5 pt-2 pb-3" data-testid="summon-more-panel">
      {props.bots.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-2xs text-muted-foreground">
            <span>Bots</span>
            <span>← → to switch</span>
          </div>
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Bots">
            {props.bots.map((bot, index) => {
              const selected = bot.id === props.activeBotId;
              const customKey = firstShortcutOf(props.botShortcutsMap[bot.id]);
              const keyLabel = customKey
                ? formatSummonShortcutLabel(customKey)
                : index < 9
                  ? `⌘${index + 1}`
                  : "";
              return (
                <button
                  key={bot.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => props.onSelectBot(bot.id)}
                  data-testid={`summon-bot-${bot.id}`}
                  className={cn(
                    "flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-1.5 pe-2.5 text-xs transition-colors outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "bg-primary/14 font-medium text-foreground"
                      : "bg-muted/55 text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  <BotMonogram bot={bot} name={bot.name} size="sm" />
                  <span className="max-w-24 truncate">{bot.name}</span>
                  {keyLabel ? (
                    <span className="text-3xs text-muted-foreground/80">{keyLabel}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="flex flex-col items-start gap-1">
        <Button
          type="button"
          size="xs"
          variant={liveVoice ? "secondary" : "ghost"}
          aria-pressed={liveVoice}
          onClick={() => {
            writePref(LIVE_BRAIN_STORAGE_KEY, !liveVoice);
            setLiveVoice(isSummonLiveBrainOn());
          }}
        >
          {liveVoice ? "Live voice · On" : "Live voice · Off"}
        </Button>
        <span className="text-2xs text-muted-foreground">
          Experimental · Sonnet via Uno AI. Uses credits. Can act in Work and use shared screen
          context.
        </span>
      </div>
      {props.showVoiceControl ? (
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            variant={props.voiceReplyEnabled ? "secondary" : "ghost"}
            size="xs"
            aria-pressed={props.voiceReplyEnabled}
            onClick={props.onToggleVoiceReply}
            data-testid="summon-voice-reply-toggle"
            className="gap-1.5"
          >
            {props.voiceReplyEnabled ? (
              <Volume2Icon className="size-3.5 text-primary" />
            ) : (
              <VolumeXIcon className="size-3.5 text-muted-foreground" />
            )}
            <span>{props.voiceReplyEnabled ? "Voice replies on" : "Voice replies off"}</span>
          </Button>
          {elevenLabsReady && props.summonBridge?.speak ? (
            <div className="flex items-center gap-0.5" data-testid="summon-voice-picker">
              {ELEVENLABS_VOICE_PRESETS.map((preset) => {
                const selected = preset.id === activeVoiceId;
                return (
                  <Button
                    key={preset.id}
                    type="button"
                    variant={selected ? "secondary" : "ghost"}
                    size="xs"
                    aria-pressed={selected}
                    title={preset.note}
                    data-testid={`summon-voice-option-${preset.label.toLowerCase()}`}
                    onClick={() => {
                      if (!summonState?.shortcuts) return;
                      setPendingVoiceId(preset.id);
                      void saveShortcuts({ ttsVoiceId: preset.id }).catch(() =>
                        setPendingVoiceId(null),
                      );
                    }}
                  >
                    {preset.label}
                  </Button>
                );
              })}
              <TextAction
                className="ms-1"
                data-testid="summon-voice-preview"
                onClick={() => void props.summonBridge?.speak?.(VOICE_PREVIEW_SAMPLE)}
              >
                Test
              </TextAction>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-2 pt-0.5">
        <div className="flex items-center gap-2.5">
          {props.activeBotId ? (
            <TextAction onClick={props.onOpenInMain} data-testid="summon-open-in-work">
              <ArrowUpRightIcon className="size-3.5" />
              Open in Uno Work
            </TextAction>
          ) : null}
          {props.summonBridge?.openSettings ? (
            <TextAction
              onClick={() => void props.summonBridge?.openSettings?.("keyboard")}
              data-testid="summon-open-keyboard-settings"
            >
              Shortcuts
            </TextAction>
          ) : null}
        </div>
        <div className="flex items-center gap-2.5">
          {props.hasExchange ? (
            <TextAction onClick={props.onNewConversation} data-testid="summon-new">
              Clear
            </TextAction>
          ) : null}
          <TextAction onClick={props.onClose} data-testid="summon-close">
            Hide <Kbd className="h-4 min-w-4 px-1">Esc</Kbd>
          </TextAction>
        </div>
      </div>
    </div>
  );
}

export function SummonSignInCard(props: {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly signingIn: boolean;
  readonly onSignIn: () => void;
  readonly onClose: () => void;
}) {
  return (
    <div ref={props.containerRef} className="w-full p-2 select-none">
      <div
        className="summon-card drag-region mx-auto flex max-w-[440px] items-center justify-between gap-3 px-3.5 py-2.5"
        data-testid="summon-bar-sign-in"
      >
        <div className="min-w-0">
          <p className="text-xs font-medium text-foreground">Sign in to Uno</p>
          <p className="text-2xs text-muted-foreground">Press your key again to talk.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <TextAction onClick={props.onClose}>Later</TextAction>
          <PrimaryButton
            type="button"
            className="h-7 px-3 text-xs"
            disabled={props.signingIn}
            onClick={props.onSignIn}
          >
            {props.signingIn ? "Waiting…" : "Sign in"}
          </PrimaryButton>
        </div>
      </div>
    </div>
  );
}
