/**
 * Chrome of the Quick Bar (`/summon`): the header (bot faces, board status,
 * open-full, more), the three controls (mic, sees screen, voice reply), the
 * inline "more" panel and the sign-in card.
 *
 * One layer: nothing here floats over the bar. Empty space is a window drag
 * area (`drag-region` on the card); every control is `no-drag` by the global
 * `.drag-region button` rule.
 *
 * @module components/uno2/SummonChrome
 */
import type { DesktopSummonBridge } from "@t3tools/contracts";
import {
  ArrowUpIcon,
  ArrowUpRightIcon,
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

const MAX_BOT_FACES = 8;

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
      <TooltipTrigger render={props.children} delay={400} />
      <TooltipPopup side={props.side ?? "top"} sideOffset={6}>
        <span className="flex items-center gap-2 whitespace-nowrap">
          <span>{props.label}</span>
          {props.keys ? <Kbd className="h-4 min-w-4 px-1">{props.keys}</Kbd> : null}
        </span>
      </TooltipPopup>
    </Tooltip>
  );
}

export function SummonHeader(props: {
  readonly bots: readonly BotProfile[];
  readonly botsLoading: boolean;
  readonly botsUnavailable: boolean;
  readonly activeBot: BotProfile | null;
  readonly activeBotId: string | null;
  readonly onSelectBot: (botId: string) => void;
  readonly botShortcutsMap: Readonly<Record<string, string | readonly string[]>>;
  readonly totalRunningTasks: number;
  readonly needsYouCount: number;
  readonly moreOpen: boolean;
  readonly onToggleMore: () => void;
  readonly onOpenInMain: () => void;
  readonly creatingBot?: boolean;
  readonly onCreateFirstBot?: () => void;
}) {
  const { bots, activeBot, activeBotId } = props;
  const faces = bots.slice(0, MAX_BOT_FACES);
  if (activeBot && !faces.some((bot) => bot.id === activeBot.id)) {
    faces[faces.length - 1] = activeBot;
  }

  const board = [
    props.needsYouCount > 0 ? `${props.needsYouCount} needs you` : null,
    props.totalRunningTasks > 0 ? `${props.totalRunningTasks} running` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="flex h-11 items-center gap-2 px-2.5" data-testid="summon-header">
      <div className="flex min-w-0 items-center gap-0.5" role="group" aria-label="Bots">
        {faces.length > 0 ? (
          faces.map((bot) => {
            const index = bots.indexOf(bot);
            const selected = bot.id === activeBotId;
            const customKey = firstShortcutOf(props.botShortcutsMap[bot.id]);
            const keys = customKey
              ? formatSummonShortcutLabel(customKey)
              : index >= 0 && index < 9
                ? `⌘${index + 1}`
                : undefined;
            return (
              <Hint
                key={bot.id}
                label={selected ? `Talking to ${bot.name}` : bot.name}
                keys={keys}
                side="bottom"
                disabled={selected}
              >
                <button
                  type="button"
                  aria-pressed={selected}
                  aria-label={bot.name}
                  onClick={() => props.onSelectBot(bot.id)}
                  data-testid={selected ? "summon-bot-switcher" : `summon-bot-${bot.id}`}
                  className={cn(
                    "summon-face flex h-8 min-w-8 cursor-pointer items-center gap-1.5 rounded-full p-0.5 outline-hidden transition-[background-color,opacity] focus-visible:ring-2 focus-visible:ring-ring",
                    selected ? "bg-muted pe-3" : "opacity-55 hover:bg-muted/60 hover:opacity-100",
                  )}
                >
                  <BotMonogram bot={bot} name={bot.name} size="md" />
                  {selected ? (
                    <span className="max-w-40 truncate text-[0.8125rem] font-medium text-foreground">
                      {bot.name}
                    </span>
                  ) : null}
                </button>
              </Hint>
            );
          })
        ) : !props.botsLoading && !props.botsUnavailable && props.onCreateFirstBot ? (
          <div className="flex items-center gap-2 ps-1.5" data-testid="summon-empty-bots">
            <span className="text-xs text-muted-foreground">No bots yet</span>
            <TextAction
              disabled={props.creatingBot}
              onClick={props.onCreateFirstBot}
              data-testid="summon-create-first-bot"
            >
              {props.creatingBot ? "Creating…" : "Create first bot"}
            </TextAction>
          </div>
        ) : (
          <span
            className="ps-1.5 text-xs text-muted-foreground"
            data-testid="summon-bots-unavailable"
          >
            {props.botsLoading
              ? "Loading bots…"
              : props.botsUnavailable
                ? "Bots are offline"
                : "Quick mode"}
          </span>
        )}
      </div>

      {/* Empty middle: the drag handle. */}
      <div className="min-w-4 flex-1 self-stretch" />

      {board ? (
        <span
          className="hidden shrink-0 items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex"
          data-testid="summon-board-status"
        >
          {props.needsYouCount > 0 ? (
            <span aria-hidden className="size-1.5 rounded-full bg-primary" />
          ) : null}
          {board}
        </span>
      ) : null}

      <div className="flex shrink-0 items-center">
        {activeBot ? (
          <Hint label="Open in Uno Work" keys="⌘↵" side="bottom">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={props.onOpenInMain}
              aria-label="Open in Uno Work"
              data-testid="summon-open-in-work"
              className="text-muted-foreground hover:text-foreground"
            >
              <ArrowUpRightIcon className="size-4" />
            </Button>
          </Hint>
        ) : null}
        <Hint label="More" side="bottom">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="More"
            aria-expanded={props.moreOpen}
            onClick={props.onToggleMore}
            data-testid="summon-more"
            className={cn(
              "hover:text-foreground",
              props.moreOpen ? "bg-accent text-foreground" : "text-muted-foreground",
            )}
          >
            <EllipsisIcon className="size-4" />
          </Button>
        </Hint>
      </div>
    </div>
  );
}

/** One of the three controls: icon, visible on/off, hint with its key. */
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
        size="icon-sm"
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
            ? "bg-primary/12 text-primary hover:bg-primary/18"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        {props.children}
        {props.warn ? (
          <span
            aria-hidden
            className="absolute top-1 right-1 size-1.5 rounded-full bg-destructive ring-2 ring-popover"
          />
        ) : null}
      </Button>
    </Hint>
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
  readonly screenMissing: boolean;
  readonly screenSource: string | null;
  readonly onToggleScreen: () => void;
  readonly showVoiceControl: boolean;
  readonly voiceReplyEnabled: boolean;
  readonly onToggleVoiceReply: () => void;
}) {
  const seesLabel = props.seesScreen
    ? props.screenMissing
      ? "Sees your screen — needs permission"
      : props.screenSource
        ? `Sees your screen · ${props.screenSource}`
        : "Sees your screen"
    : "Doesn't see your screen";

  return (
    <div className="flex shrink-0 items-center gap-0.5" data-testid="summon-controls">
      {props.showScreenControl ? (
        <ControlButton
          label={seesLabel}
          keys="⌘⇧S"
          on={props.seesScreen && !props.screenMissing}
          warn={props.seesScreen && props.screenMissing}
          testId="summon-capture-screen"
          onClick={props.onToggleScreen}
        >
          {props.seesScreen ? <EyeIcon className="size-4" /> : <EyeOffIcon className="size-4" />}
        </ControlButton>
      ) : null}

      {props.showVoiceControl ? (
        <ControlButton
          label={props.voiceReplyEnabled ? "Speaks replies" : "Replies are silent"}
          keys="⌘⇧M"
          on={props.voiceReplyEnabled}
          testId="summon-voice-reply-toggle"
          onClick={props.onToggleVoiceReply}
        >
          {props.voiceReplyEnabled ? (
            <Volume2Icon className="size-4" />
          ) : (
            <VolumeXIcon className="size-4" />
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
            className="ms-0.5 rounded-full"
          >
            {props.sending ? (
              <LoaderCircleIcon className="size-4 animate-spin" />
            ) : (
              <ArrowUpIcon className="size-4" />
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
            className="ms-0.5 rounded-full"
          >
            <SquareIcon className="size-3 fill-current" />
          </Button>
        </Hint>
      ) : (
        <ControlButton
          label={props.micMissing ? "Listen — needs microphone access" : "Listen"}
          keys="hold Space"
          warn={props.micMissing}
          disabled={props.isTranscribing}
          testId="summon-mic"
          onPointerDown={props.onMicPointerDown}
          onPointerUp={props.onMicPointerUp}
        >
          {props.isTranscribing ? (
            <LoaderCircleIcon className="size-4 animate-spin" />
          ) : (
            <MicIcon className="size-4" />
          )}
        </ControlButton>
      )}
    </div>
  );
}

/** "⋯" opens this in place (it grows the bar; nothing floats). */
export function SummonMorePanel(props: {
  readonly summonBridge: DesktopSummonBridge | undefined;
  readonly hasExchange: boolean;
  readonly onNewConversation: () => void;
  readonly onClose: () => void;
}) {
  const { state: summonState, saveShortcuts } = useSummonShortcuts();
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
    <div className="flex flex-col gap-3 px-4 pt-1 pb-3.5" data-testid="summon-more-panel">
      {elevenLabsReady && props.summonBridge?.speak ? (
        <div className="flex items-center justify-between gap-3" data-testid="summon-voice-picker">
          <span className="text-xs text-muted-foreground">Voice</span>
          <div className="flex items-center gap-1">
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
                    void saveShortcuts({ ...summonState.shortcuts, ttsVoiceId: preset.id }).catch(
                      () => setPendingVoiceId(null),
                    );
                  }}
                >
                  {preset.label}
                </Button>
              );
            })}
            <TextAction
              className="ms-2"
              data-testid="summon-voice-preview"
              onClick={() => void props.summonBridge?.speak?.(VOICE_PREVIEW_SAMPLE)}
            >
              <Volume2Icon />
              Hear it
            </TextAction>
          </div>
        </div>
      ) : null}
      <div className="flex items-center justify-between gap-3">
        {props.summonBridge?.openSettings ? (
          <TextAction
            onClick={() => void props.summonBridge?.openSettings?.("keyboard")}
            data-testid="summon-open-keyboard-settings"
          >
            Keys: Settings → Keyboard
          </TextAction>
        ) : (
          <span className="text-xs text-muted-foreground">Keys: Settings → Keyboard</span>
        )}
        <div className="flex items-center gap-3">
          {props.hasExchange ? (
            <TextAction onClick={props.onNewConversation} data-testid="summon-new">
              New conversation
            </TextAction>
          ) : null}
          <TextAction onClick={props.onClose} data-testid="summon-close">
            Hide
            <Kbd className="h-4 min-w-4 px-1">Esc</Kbd>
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
    <div ref={props.containerRef} className="w-full p-3 select-none">
      <div
        className="summon-card drag-region mx-auto flex max-w-[720px] items-center justify-between gap-4 px-4 py-3"
        data-testid="summon-bar-sign-in"
      >
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">Sign in to Uno</p>
          <p className="text-xs text-muted-foreground">Then press the key again and talk.</p>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <TextAction onClick={props.onClose}>Not now</TextAction>
          <PrimaryButton type="button" disabled={props.signingIn} onClick={props.onSignIn}>
            {props.signingIn ? "Waiting…" : "Sign in"}
          </PrimaryButton>
        </div>
      </div>
    </div>
  );
}
