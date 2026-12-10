/**
 * Dialogs mounted once alongside Uno2SidebarNav so the sidebar's `+` menu can
 * open New bot and Import existing assistant from any route.
 *
 * @module components/uno2/Uno2SidebarDialogs
 */
import { CreateBotDialog, ImportHermesDialog } from "./BotDialogs";

export function BotDialogsHost(props: {
  readonly createBotOpen: boolean;
  readonly onCreateBotOpenChange: (open: boolean) => void;
  readonly importHermesOpen: boolean;
  readonly onImportHermesOpenChange: (open: boolean) => void;
  readonly onBotOpened: (botId: string) => void;
}) {
  return (
    <>
      <CreateBotDialog
        open={props.createBotOpen}
        onOpenChange={props.onCreateBotOpenChange}
        onCreated={props.onBotOpened}
      />
      <ImportHermesDialog
        open={props.importHermesOpen}
        onOpenChange={props.onImportHermesOpenChange}
        onImported={props.onBotOpened}
      />
    </>
  );
}
