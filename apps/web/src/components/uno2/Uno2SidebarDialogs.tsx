/**
 * Dialogs mounted once alongside Uno2SidebarNav so the sidebar's `+` menu can
 * open New bot from any route (Import is gone from 2.0, Misha 15.12).
 *
 * @module components/uno2/Uno2SidebarDialogs
 */
import { CreateBotDialog } from "./BotDialogs";

export function BotDialogsHost(props: {
  readonly createBotOpen: boolean;
  readonly onCreateBotOpenChange: (open: boolean) => void;
  readonly onBotOpened: (botId: string) => void;
}) {
  return (
    <CreateBotDialog
      open={props.createBotOpen}
      onOpenChange={props.onCreateBotOpenChange}
      onCreated={props.onBotOpened}
    />
  );
}
