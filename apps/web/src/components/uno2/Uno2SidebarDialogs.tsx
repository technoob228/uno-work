/**
 * Small dialog bundle mounted once alongside Uno2SidebarNav so the sidebar can
 * launch Create Bot, Import from Hermes, and 1-command Connect Computer from
 * any route.
 *
 * @module components/uno2/Uno2SidebarDialogs
 */
import { CreateBotDialog, ImportHermesDialog } from "./BotDialogs";
import { ConnectComputerDialog } from "./ConnectComputerDialog";

export function BotDialogsHost(props: {
  readonly createBotOpen: boolean;
  readonly onCreateBotOpenChange: (open: boolean) => void;
  readonly importHermesOpen: boolean;
  readonly onImportHermesOpenChange: (open: boolean) => void;
  readonly connectComputerOpen: boolean;
  readonly onConnectComputerOpenChange: (open: boolean) => void;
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
      <ConnectComputerDialog
        open={props.connectComputerOpen}
        onOpenChange={props.onConnectComputerOpenChange}
      />
    </>
  );
}
