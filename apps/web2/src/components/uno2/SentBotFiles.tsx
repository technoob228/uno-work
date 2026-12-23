/**
 * What went with the person's message to a bot: pictures as pictures (a click
 * shows them full size), files and chats as small chips. Never a path or a link.
 *
 * @module components/uno2/SentBotFiles
 */
import { FileTextIcon, ImageIcon, MessageSquareTextIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { drivePictureUrl, type SentBotFile } from "../../uno2/botMessageFiles";
import { localPictureUrl } from "../../uno2/localPictures";
import { BotImagePreview } from "./BotArtifactImage";
import { withContentKeys } from "./BotMessageContent";

const CHIP_ICON = { image: ImageIcon, file: FileTextIcon, chat: MessageSquareTextIcon } as const;

function FileChip(props: { readonly file: SentBotFile }) {
  const Icon = CHIP_ICON[props.file.kind];
  return (
    <span
      className="inline-flex max-w-full items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground"
      data-testid="sent-file-chip"
    >
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate">{props.file.name}</span>
    </span>
  );
}

/** Where this window can show the picture from, or null. */
export function sentPictureUrl(file: SentBotFile): string | null {
  // While it is being saved the message has only its name.
  return localPictureUrl(file.localPath ?? file.name) ?? drivePictureUrl(file.shareUrl);
}

function SentPicture(props: {
  readonly file: SentBotFile;
  readonly url: string;
  readonly small: boolean;
  readonly onOpen: () => void;
}) {
  const [broken, setBroken] = useState(false);
  if (broken) return <FileChip file={props.file} />;
  return (
    <button
      type="button"
      onClick={props.onOpen}
      aria-label={`Open image: ${props.file.name}`}
      title={props.file.name}
      data-testid="sent-picture"
      className="max-w-full cursor-zoom-in overflow-hidden rounded-xl border border-border bg-muted"
    >
      <img
        src={props.url}
        alt={props.file.name}
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
        className={cn("block max-w-full object-contain", props.small ? "max-h-16" : "max-h-56")}
      />
    </button>
  );
}

export function SentBotFiles(props: {
  readonly files: readonly SentBotFile[];
  /** The quick bar has room for a glimpse only: the answer matters more there. */
  readonly small?: boolean;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const shown = props.files.map((file) => ({
    file,
    url: file.kind === "image" ? sentPictureUrl(file) : null,
  }));
  const pictures = shown.flatMap(({ file, url }) => (url ? [{ src: url, name: file.name }] : []));
  return (
    <div className="flex flex-wrap items-start gap-1.5" data-testid="sent-files">
      {withContentKeys(shown, ({ file }) => `${file.name}|${file.localPath ?? ""}`).map(
        ({ key, item: { file, url } }) =>
          url ? (
            <SentPicture
              key={key}
              file={file}
              url={url}
              small={props.small === true}
              onOpen={() => setOpen(pictures.findIndex((picture) => picture.src === url))}
            />
          ) : (
            <FileChip key={key} file={file} />
          ),
      )}
      <BotImagePreview
        preview={open === null ? null : { images: pictures, index: open }}
        onClose={() => setOpen(null)}
      />
    </div>
  );
}
