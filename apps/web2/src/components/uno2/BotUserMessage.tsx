/**
 * The person's own line in a bot's chat: text, quotes, files, recordings — and,
 * when it didn't go out, "Not sent" with Send again.
 *
 * @module components/uno2/BotUserMessage
 */
import { ChevronDownIcon, ChevronUpIcon, FileTextIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { extractQuotes, quotesAsText } from "../../lib/chatQuotes";
import { cn } from "../../lib/utils";
import { extractVoiceRecordingBlocks } from "../../mediaCapture/voiceRecording";
import { VoiceRecordingMessagePills } from "../../mediaCapture/VoiceRecordingChips";
import { RecordingMessageCard } from "../../screenRecording/RecordingCards";
import { parseKeyFrameName } from "../../screenRecording/agentView";
import { extractRecordingBlock } from "../../screenRecording/recordingLogic";
import { localRecordingUrl } from "../../screenRecording/recordingStore";
import { extractSentFiles, textWithFileNames } from "../../uno2/botMessageFiles";
import { type ParsedUserAttachment, parseUserMessageAttachments } from "../../uno2/botStreamState";
import type { BotMessage } from "../../uno2/types";
import { SentQuotes } from "../chat/ComposerQuoteChips";
import { MessageCopyButton } from "../chat/MessageCopyButton";
import { withContentKeys } from "./BotMessageContent";
import { PersonalText } from "./PersonalText";
import { SentBotFiles, sentPictureUrl } from "./SentBotFiles";
import { TextAction } from "./uno2Layout";

export function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatBytes(bytes: number): string {
  return bytes < 1_024 ? `${bytes} B` : `${Math.round(bytes / 1_024)} KB`;
}

function UserAttachmentChip(props: { readonly file: ParsedUserAttachment }) {
  const [open, setOpen] = useState(false);
  const { file } = props;
  return (
    <div
      className="overflow-hidden rounded-lg border border-border bg-background text-left"
      data-testid="bot-user-attachment-chip"
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-muted"
      >
        <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-medium">{file.name}</span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {formatBytes(file.bytes)}
        </span>
        {open ? (
          <ChevronUpIcon className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        )}
      </button>
      {open ? (
        <pre className="max-h-64 overflow-auto border-t border-border bg-muted px-3 py-2 font-mono text-[0.71875rem] leading-relaxed text-foreground">
          <code>{file.content}</code>
        </pre>
      ) : null}
    </div>
  );
}

export interface UnsentActions {
  /** A reload cut the wait: it may have arrived, so there is nothing to press yet. */
  readonly onItsWay?: boolean | undefined;
  readonly reason?: string | undefined;
  /** It waits for the connection and goes out by itself. */
  readonly retrying: boolean;
  readonly onSendAgain: () => void;
  readonly onDiscard: () => void;
}

export function UserMessageBubble(props: {
  readonly message: BotMessage;
  readonly notSent?: UnsentActions | undefined;
}) {
  const { message } = props;
  const said = message.private?.text;
  const recordingPart = useMemo(() => extractRecordingBlock(message.text), [message.text]);
  const voicePart = useMemo(
    () => extractVoiceRecordingBlocks(recordingPart.text),
    [recordingPart.text],
  );
  const { text: withoutQuotes, quotes } = useMemo(
    () => extractQuotes(said ?? voicePart.text),
    [said, voicePart.text],
  );
  const sent = useMemo(() => extractSentFiles(withoutQuotes), [withoutQuotes]);
  const parsed = useMemo(() => parseUserMessageAttachments(sent.text), [sent.text]);
  // A recording's key frames belong to its card, not to a row of pictures.
  const { frames, files } = useMemo(() => {
    const isFrame = (name: string) =>
      recordingPart.recording !== null && parseKeyFrameName(name) !== null;
    return {
      frames: sent.files
        .filter((file) => isFrame(file.name))
        .map((file) => ({
          id: file.localPath ?? file.name,
          name: file.name,
          previewUrl: sentPictureUrl(file),
        })),
      files: sent.files.filter((file) => !isFrame(file.name)),
    };
  }, [recordingPart.recording, sent.files]);
  const keyedAttachments = useMemo(
    () => withContentKeys(parsed.attachments, (file) => `${file.name}|${file.bytes}|${file.lines}`),
    [parsed.attachments],
  );
  const copyText = useMemo(() => {
    const words = said !== undefined ? withoutQuotes : textWithFileNames(sent.text, files);
    return quotes.length > 0 ? quotesAsText(words, quotes) : words;
  }, [files, quotes, said, sent.text, withoutQuotes]);
  const time = formatTime(message.created_at);

  return (
    <div className="group flex flex-col items-end" data-testid={`user-message-${message.id}`} data-message-id={message.id}>
      <div className="max-w-[82%] rounded-2xl border border-border/60 bg-secondary px-4 py-2.5 text-[0.9375rem] leading-relaxed text-foreground [overflow-wrap:anywhere]">
        {quotes.length > 0 ? <SentQuotes quotes={quotes} /> : null}
        {recordingPart.recording ? (
          <RecordingMessageCard
            recording={recordingPart.recording}
            localUrl={localRecordingUrl(recordingPart.recording.name)}
            frames={frames}
          />
        ) : null}
        {voicePart.recordings.length > 0 ? (
          <VoiceRecordingMessagePills recordings={voicePart.recordings} />
        ) : null}
        {said === undefined && files.length > 0 ? (
          <div className={cn(parsed.text && "mb-2")}>
            <SentBotFiles files={files} />
          </div>
        ) : null}
        {said !== undefined ? (
          <div data-thread-find-text>
            <PersonalText text={withoutQuotes} className="text-[0.9375rem] leading-relaxed" />
          </div>
        ) : parsed.text ? (
          <div className="whitespace-pre-wrap" data-thread-find-text>
            {parsed.text}
          </div>
        ) : null}
        {said === undefined && keyedAttachments.length > 0 ? (
          <div className={cn("flex flex-col gap-1.5", parsed.text && "mt-2.5")}>
            {keyedAttachments.map(({ key, item: file }) => (
              <UserAttachmentChip key={key} file={file} />
            ))}
          </div>
        ) : null}
      </div>
      {props.notSent?.onItsWay ? (
        <div className="mt-1 text-xs text-muted-foreground" role="status" data-testid="on-its-way">
          Sending…
        </div>
      ) : props.notSent ? (
        <div className="mt-1 flex items-center gap-2.5 text-xs" role="alert" data-testid="not-sent">
          {props.notSent.retrying ? (
            <span className="shrink-0 text-muted-foreground">Not sent yet, trying again</span>
          ) : (
            <span className="shrink-0 text-destructive">Not sent</span>
          )}
          {props.notSent.reason ? (
            <span className="min-w-0 max-w-80 truncate text-muted-foreground" title={props.notSent.reason}>
              {props.notSent.reason}
            </span>
          ) : null}
          <TextAction onClick={props.notSent.onSendAgain} data-testid="send-again">
            {props.notSent.retrying ? "Send now" : "Send again"}
          </TextAction>
          <TextAction onClick={props.notSent.onDiscard} data-testid="discard-unsent">
            Remove
          </TextAction>
        </div>
      ) : null}
      <div className="mt-1 flex items-center gap-1.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
        {time ? <span className="text-xs text-muted-foreground">{time}</span> : null}
        <MessageCopyButton text={copyText} size="icon-xs" variant="ghost" />
      </div>
    </div>
  );
}
