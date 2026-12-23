/** One column of the Columns view: its folder's listing, reported up for the keys. */
import { FinderColumn, type ItemHandlers } from "./FinderBrowsers";
import type { ResizeCssVarTarget } from "./FinderChrome";
import type { FolderRef } from "./finderModel";
import { useFolderListing, type FinderItem } from "./useFinderData";

export function FinderColumnSlot(props: {
  readonly folder: FolderRef;
  readonly listingInput: Parameters<typeof useFolderListing>[1];
  readonly picked: string | null;
  readonly focused: boolean;
  readonly width: number;
  readonly onWidth: (next: number) => void;
  readonly onResetWidth: () => void;
  readonly resizeCssVar: ResizeCssVarTarget;
  readonly handlers: ItemHandlers;
  readonly onItems: (items: ReadonlyArray<FinderItem>) => void;
  readonly empty: string;
  readonly testId: string;
}) {
  const listing = useFolderListing(props.folder, props.listingInput);
  const { onItems } = props;
  return (
    <FinderColumn
      listing={listing}
      picked={props.picked}
      focused={props.focused}
      width={props.width}
      onWidth={props.onWidth}
      onResetWidth={props.onResetWidth}
      resizeCssVar={props.resizeCssVar}
      handlers={props.handlers}
      onLayout={(layout) => {
        const byId = new Map(listing.items.map((item) => [item.id, item]));
        onItems(layout.ids.flatMap((id) => byId.get(id) ?? []));
      }}
      empty={props.empty}
      testId={props.testId}
    />
  );
}
