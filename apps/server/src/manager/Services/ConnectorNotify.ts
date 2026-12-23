/**
 * ConnectorNotifyService - outbound channel from threads and software to the
 * chats bound to them (`POST /api/channels/notify`, the events forwarder).
 *
 * Resolution follows `manager/connectorBindings.ts#resolveNotifyChats`;
 * delivery goes through the connectors' own senders (retry + health
 * recording). Nothing here fails: an undeliverable chat is reported as
 * `delivered: false` in the result.
 */
import type {
  ChannelNotifyInput,
  ChannelNotifyResult,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import type { PersonCard } from "@t3tools/shared/personCard";
import { Context } from "effect";
import type { Effect } from "effect";

import type { ConnectorButton } from "../connectorButtons.ts";
import type { ResolvedNotifyChat } from "../connectorBindings.ts";
import type { AgentWidgetInput } from "../telegramWidgetCard.ts";
import type { ReplyLanguage } from "../connectorReplyText.ts";

/** A chat's message to the person (`messenger_send`, approval requests). */
export interface PersonMessageInput {
  /** The chat that speaks: its title heads the message, replies go back to it. */
  readonly threadId: ThreadId;
  readonly text: string;
  /** A file path as the agent gave it: checked like `send_file`. */
  readonly file?: string | null;
  readonly buttons?: ReadonlyArray<ReadonlyArray<ConnectorButton>> | null;
  readonly buttonsTtlMs?: number;
  readonly language?: ReplyLanguage;
  /**
   * What Slack and Uno's service bot get instead of `text` + buttons when
   * the buttons only work in Telegram (an Allow / Deny of a tool call).
   */
  readonly textWithoutButtons?: string;
  /** An approval request: not counted against the chat's message limit. */
  readonly approval?: boolean;
  /**
   * Only through a Telegram bot of the person's own: not Uno's shared bot,
   * Slack or Uno's service bot — the console writes there itself
   * (personAsks/). No such bot: nothing is sent.
   */
  readonly ownBotOnly?: boolean;
  /**
   * `show_card`: the card drawn natively (Telegram: a Rich Message or quiz
   * polls; telegramRichCard.ts); `text` is its plain Markdown for Slack and
   * Uno's service bot. `file` / `buttons` are ignored with a card.
   */
  readonly card?: PersonCard;
  /** The card's pictures and files as the agent gave them: checked like `file`. */
  readonly cardImages?: ReadonlyArray<string>;
  readonly cardFiles?: ReadonlyArray<string>;
  /**
   * `messenger_send` `rich`: the agent's own Telegram Rich Message (Markdown
   * or HTML); `text` goes where it is refused.
   */
  readonly rich?: { readonly markdown?: string; readonly html?: string } | null;
  /**
   * `messenger_send` `widget`: the agent's own Telegram widget (private chat
   * only); `text` is its caption's fallback and what goes where it is refused.
   */
  readonly widget?: AgentWidgetInput | null;
  /**
   * `messenger_send` `widget_update`: the new state of the last widget this
   * chat sent (Telegram only). Nothing else is sent; not rate-limited.
   */
  readonly widgetUpdate?: { readonly state: string } | null;
}

export interface PersonMessageResult {
  readonly delivered: number;
  /** Where it went: the person's Telegram / Slack, Uno's service bot, or nowhere. */
  readonly via: "telegram" | "slack" | "uno-bot" | "none";
  /** Why something was not sent (the file, the buttons, the rate limit). */
  readonly note: string | null;
  /** A card / widget in Telegram: a widget, a Rich Message, quiz polls, or the plain fallback. */
  readonly drawn?: "widget" | "rich" | "poll" | "text";
}

export interface ConnectorNotifyServiceShape {
  readonly resolveChats: (input: {
    readonly threadId: ThreadId | null;
    readonly projectId: ProjectId | null;
    readonly includeAssistantFallback: boolean;
    /**
     * Also resolve Slack chats (bound ones, and the owner's DMs in the
     * assistant fallback). Off for the events forwarder, on for `notify`.
     */
    readonly includeSlack?: boolean;
  }) => Effect.Effect<ReadonlyArray<ResolvedNotifyChat>>;
  readonly sendToChats: (
    chats: ReadonlyArray<ResolvedNotifyChat>,
    text: string,
    /** Slack: write as this assistant when several share Uno's app. */
    options?: { readonly asAssistant?: ProjectId | null },
  ) => Effect.Effect<ChannelNotifyResult>;
  /**
   * A chat writes to the person through their messenger: the chats bound to
   * it, else the person's own private chat (their bot or Uno's), else Uno's
   * service bot (text only). Never fails.
   */
  readonly sendToPerson: (input: PersonMessageInput) => Effect.Effect<PersonMessageResult>;
  /**
   * An approval was answered somewhere: its Telegram buttons go, and the
   * message gets `line` (default "Already answered").
   */
  readonly retireButtons: (
    requestId: string,
    line?: (language: ReplyLanguage) => string,
  ) => Effect.Effect<void>;
  /** The HTTP endpoint's semantics: resolve (with assistant fallback) and send. */
  readonly notify: (input: ChannelNotifyInput) => Effect.Effect<ChannelNotifyResult>;
}

export class ConnectorNotifyService extends Context.Service<
  ConnectorNotifyService,
  ConnectorNotifyServiceShape
>()("t3/manager/Services/ConnectorNotifyService") {}
