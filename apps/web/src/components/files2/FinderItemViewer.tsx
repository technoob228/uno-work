/**
 * Files 2.0 — an item that is not a file on a computer, open on the right:
 * an Uno Drive file or a bot's doc, with its preview and the one way to open
 * it for real.
 *
 * @module components/files2/FinderItemViewer
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { DownloadIcon, FolderOpenIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { BotDocSummary, BotProfile } from "../../uno2/types";
import { Button } from "../ui/button";
import { ItemPreview } from "./FinderPreview";
import type { FinderItem } from "./useFinderData";

export function FinderItemViewer(props: {
  readonly item: FinderItem;
  readonly hand: EnvironmentId | null;
  readonly driveBucket: number | null;
  readonly details: ReactNode;
  readonly actions: ReactNode;
  readonly onOpenDriveFile: (key: string) => void;
  readonly onOpenInBot: (bot: BotProfile, doc: BotDocSummary) => void;
  readonly onClose: () => void;
}) {
  const { item } = props;
  const target = item.target;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
        <div className="min-w-0 flex-1 truncate text-sm font-medium">{item.name}</div>
        <div className="flex shrink-0 items-center gap-1.5">
          {target.type === "drive" ? (
            <Button size="sm" variant="outline" onClick={() => props.onOpenDriveFile(target.key)}>
              <DownloadIcon />
              Open
            </Button>
          ) : target.type === "doc" ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => props.onOpenInBot(target.bot, target.doc)}
            >
              <FolderOpenIcon />
              Open in bot
            </Button>
          ) : null}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Close"
            title="Close (Esc)"
            onClick={props.onClose}
          >
            <XIcon />
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ItemPreview
          key={item.id}
          item={item}
          hand={props.hand}
          driveBucket={props.driveBucket}
          details={props.details}
          actions={props.actions}
          large
        />
      </div>
    </div>
  );
}
