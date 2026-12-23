/** The chat's last messages as a stateless provider hears them: no image bytes, bounded. */
import type { ChatAttachment, ProviderContextMessage } from "@t3tools/contracts";

import { appendChatAttachmentsNote } from "../files/chatUploads.ts";

const GENERATED_IMAGE_MARKDOWN_REGEX =
  /!\[([^\]]*)]\(data:image\/[^;,\s)]+(?:;[^,)]+)*;base64,[a-z0-9+/=\r\n ]+\)/gi;
const DATA_IMAGE_URL_REGEX = /data:image\/[^;,\s)]+(?:;[^,)]+)*;base64,[a-z0-9+/=\r\n ]+/gi;
const PROVIDER_CONTEXT_TEXT_MAX_CHARS = 20_000;

function sanitizeProviderContextText(value: string): string {
  let generatedImageIndex = 0;
  const compacted = value
    .replace(GENERATED_IMAGE_MARKDOWN_REGEX, (_match, altText: string | undefined) => {
      generatedImageIndex += 1;
      const label = altText?.trim() || `Generated image ${generatedImageIndex}`;
      return `[${label} displayed in this chat; binary image data omitted]`;
    })
    .replace(DATA_IMAGE_URL_REGEX, "[inline image data omitted]");
  if (compacted.length <= PROVIDER_CONTEXT_TEXT_MAX_CHARS) {
    return compacted;
  }
  return `${compacted.slice(0, PROVIDER_CONTEXT_TEXT_MAX_CHARS)}\n[message truncated]`;
}

export function buildProviderContextMessages(input: {
  readonly messages: ReadonlyArray<{
    readonly role: "user" | "assistant" | "system";
    readonly text: string;
    readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
  }>;
  readonly currentMessageText: string;
  readonly currentAttachments: ReadonlyArray<ChatAttachment>;
  /** Where each attachment is on disk, for the model (see files/chatUploads). */
  readonly attachmentsNote?: (attachments: ReadonlyArray<ChatAttachment>) => string | null;
}): ReadonlyArray<ProviderContextMessage> {
  const withNote = (text: string, attachments: ReadonlyArray<ChatAttachment> | undefined) =>
    attachments && attachments.length > 0 && input.attachmentsNote
      ? appendChatAttachmentsNote(text, input.attachmentsNote(attachments))
      : text;
  const recent = input.messages.slice(-49);
  const messages = recent.map((message) => {
    const text = withNote(sanitizeProviderContextText(message.text), message.attachments);
    if (message.attachments && message.attachments.length > 0) {
      return {
        role: message.role,
        text,
        attachments: [...message.attachments],
      } satisfies ProviderContextMessage;
    }
    return {
      role: message.role,
      text,
    } satisfies ProviderContextMessage;
  });
  // Compared without the attachment note: it is ours, not the message's.
  const lastUserMessage = recent.toReversed().find((message) => message.role === "user");
  const lastUserText =
    lastUserMessage === undefined ? undefined : sanitizeProviderContextText(lastUserMessage.text);
  if (lastUserText?.trim() !== input.currentMessageText.trim()) {
    messages.push({
      role: "user",
      text: withNote(
        sanitizeProviderContextText(input.currentMessageText),
        input.currentAttachments,
      ),
      ...(input.currentAttachments.length > 0
        ? { attachments: [...input.currentAttachments] }
        : {}),
    });
  }
  return messages.slice(-50);
}
