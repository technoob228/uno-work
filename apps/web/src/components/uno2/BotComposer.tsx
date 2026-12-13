/**
 * The bot composer: an auto-growing textarea (Enter sends, Shift+Enter adds a
 * line) with a quiet footer — project scope, attach a text file, Send.
 * Attached files show as removable chips above the text and travel with the
 * message as fenced blocks. While a doc, file or page is open in the right
 * panel, one quiet line says the bot sees it ("Working on: …", × detaches). Also the starter prompts shown only while a
 * conversation is empty.
 *
 * @module components/uno2/BotComposer
 */
import {
  ArrowUpIcon,
  ChevronDownIcon,
  FileTextIcon,
  FolderIcon,
  PanelRightIcon,
  PaperclipIcon,
  XIcon,
} from "lucide-react";
import {
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { BotProfile } from "../../uno2/types";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";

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
  "sh",
  "zsh",
  "sql",
  "ini",
  "conf",
  "svelte",
  "vue",
]);

/** Text, code and Markdown files only — never binaries. */
export function isAttachableTextFile(file: {
  readonly name: string;
  readonly type: string;
}): boolean {
  if (file.type.startsWith("text/")) return true;
  if (file.type === "application/json" || file.type === "application/xml") return true;
  const ext = file.name.toLowerCase().split(".").slice(1).join(".");
  const last = file.name.toLowerCase().split(".").at(-1) ?? "";
  return TEXT_EXTENSIONS.has(ext) || TEXT_EXTENSIONS.has(last);
}

/** The message as sent: the text, then each file as a fenced block under its name. */
export function composeMessageWithAttachments(
  text: string,
  attachments: readonly ComposerAttachment[],
): string {
  const blocks = attachments.map((file) => {
    const lang = file.name.split(".").at(-1) ?? "";
    const fence = file.content.includes("```") ? "~~~" : "```";
    return `**${file.name}**\n${fence}${lang}\n${file.content.replace(/\n+$/, "")}\n${fence}`;
  });
  return [text.trim(), ...blocks].filter(Boolean).join("\n\n");
}

/** A few first messages that fit this bot, shown only in an empty conversation. */
export function starterPromptsFor(
  bot: Pick<BotProfile, "name" | "projects" | "id">,
): readonly string[] {
  const project = bot.projects[0];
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
        className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
      >
        <XIcon className="size-3" />
      </button>
    </div>
  );
}

function ProjectScopeMenu(props: {
  readonly projects: readonly string[];
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <Menu>
      <MenuTrigger
        data-testid="bot-project-picker"
        className="inline-flex h-7 max-w-56 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground data-[popup-open]:bg-muted/60"
      >
        <FolderIcon className="size-3.5 shrink-0" />
        <span className="truncate">{props.value || "All projects"}</span>
        <ChevronDownIcon className="size-3 shrink-0 opacity-60" />
      </MenuTrigger>
      <MenuPopup align="start" side="top" className="min-w-48">
        <MenuRadioGroup value={props.value} onValueChange={(value) => props.onChange(value)}>
          <MenuRadioItem value="">All projects</MenuRadioItem>
          {props.projects.map((slug) => (
            <MenuRadioItem key={slug} value={slug}>
              {slug}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

export function BotComposer(props: {
  readonly botName: string;
  readonly projects: readonly string[];
  readonly draft: string;
  readonly onDraftChange: (draft: string) => void;
  readonly busy: boolean;
  readonly onSend: (text: string, projectHint: string) => Promise<boolean>;
  /** First in the footer: Home's "who gets this" pill. */
  readonly toolbarStart?: ReactNode;
  readonly placeholder?: string;
  /** Focus the box when it appears (Home's composer). */
  readonly autoFocus?: boolean;
  /** The doc / file / page open in the right panel that goes with the message. */
  readonly activePanel?: ComposerActivePanel | null;
}) {
  const [projectHint, setProjectHint] = useState("");
  const [attachments, setAttachments] = useState<readonly ComposerAttachment[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Grow with the text up to ~10 lines, then scroll.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [props.draft]);

  const { autoFocus } = props;
  useEffect(() => {
    if (autoFocus) textareaRef.current?.focus();
  }, [autoFocus]);

  const canSend = !props.busy && (props.draft.trim().length > 0 || attachments.length > 0);

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSend) return;
    const text = composeMessageWithAttachments(props.draft, attachments);
    const sent = await props.onSend(text, projectHint);
    if (sent) setAttachments([]);
  };

  const attach = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = "";
    const accepted: ComposerAttachment[] = [];
    for (const file of files) {
      if (!isAttachableTextFile(file)) {
        toastManager.add({ type: "error", title: `${file.name} isn't a text file` });
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        toastManager.add({ type: "error", title: `${file.name} is larger than 200 KB` });
        continue;
      }
      accepted.push({
        id: `${file.name}-${file.size}-${file.lastModified}`,
        name: file.name,
        size: file.size,
        content: await file.text(),
      });
    }
    if (accepted.length > 0) {
      setAttachments((prev) => [
        ...prev.filter((item) => !accepted.some((next) => next.id === item.id)),
        ...accepted,
      ]);
    }
    textareaRef.current?.focus();
  };

  return (
    <form
      onSubmit={(event) => void send(event)}
      className="rounded-2xl border border-border bg-card shadow-xs transition-colors focus-within:border-foreground/20"
      data-testid="bot-composer"
    >
      {props.activePanel ? <ActivePanelStrip panel={props.activePanel} /> : null}
      {attachments.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 px-3 pt-3" data-testid="bot-composer-attachments">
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
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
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
        onChange={(event) => props.onDraftChange(event.target.value)}
        placeholder={props.placeholder ?? `Message ${props.botName}`}
        rows={1}
        aria-label={`Message ${props.botName}`}
        data-testid="bot-message-input"
        className="block max-h-60 w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[15px] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/70"
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void send();
          }
        }}
      />
      <div className="flex items-center gap-1 px-2.5 pb-2.5">
        {props.toolbarStart}
        {props.projects.length > 0 ? (
          <ProjectScopeMenu
            projects={props.projects}
            value={projectHint}
            onChange={setProjectHint}
          />
        ) : null}
        <button
          type="button"
          aria-label="Attach a text file"
          onClick={() => fileInputRef.current?.click()}
          data-testid="bot-attach-file"
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
        >
          <PaperclipIcon className="size-3.5" />
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          accept="text/*,.md,.json,.yaml,.yml,.toml,.csv,.log,.ts,.tsx,.js,.jsx,.py,.go,.rs,.sh,.sql"
          onChange={(event) => void attach(event)}
        />
        <button
          type="submit"
          aria-label="Send"
          disabled={!canSend}
          data-testid="bot-message-send"
          className="ms-auto grid size-8 shrink-0 cursor-pointer place-items-center rounded-full bg-foreground text-background transition-colors hover:bg-foreground/90 disabled:cursor-default disabled:bg-foreground/15 disabled:text-background"
        >
          <ArrowUpIcon className="size-4" />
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
      <p className="text-[15px] text-muted-foreground">
        Write to {props.bot.name} — no threads to pick, just talk.
      </p>
      <div className="flex w-full max-w-[440px] flex-col divide-y divide-border overflow-hidden rounded-xl border border-border bg-card text-left">
        {starterPromptsFor(props.bot).map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => props.onPick(prompt)}
            className="cursor-pointer px-4 py-2.5 text-[13.5px] text-foreground/85 transition-colors hover:bg-muted/40 hover:text-foreground"
          >
            {prompt}
          </button>
        ))}
      </div>
    </div>
  );
}
