/**
 * "Add your computer" with one command (`addComputer.logic.ts`): the system
 * switch, the command with Copy and the one line of where it is. The setup's
 * step 2 shows the panel in a row; the Computers page, Computers settings and
 * the older setup show it in `AddComputerDialog`. Both are live through
 * `useAddComputer`: a real pairing code, never a command that can't work.
 *
 * @module components/localComputer/AddComputerPanel
 */
import { CheckIcon, Loader2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import { useAddComputer } from "../../localComputer/useAddComputer";
import { CopyButton } from "../computer/computerUi";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { PrimaryButton, QuietButton, TextAction } from "../uno2/uno2Layout";
import { SegmentedTabs } from "../uno2/unifiedSettingsLayout";
import { type AddComputerState, addComputerStatusLine } from "./addComputer.logic";
import { LOCAL_OS, LOCAL_OS_ORDER, type LocalOs } from "./connectComputer.logic";

/** What the panel shows (the setup's row passes it as props; screenshots mock it). */
export interface AddComputerView {
  readonly open: boolean;
  readonly state: AddComputerState;
  readonly os: LocalOs;
  /** A phone or tablet: the command runs on another computer. */
  readonly phone: boolean;
  readonly onOs: (os: LocalOs) => void;
  readonly onHide: () => void;
}

export const ADD_COMPUTER_LEAD =
  "Your Mac, Windows or Linux computer. Bots use its files and apps while it’s on.";

const OS_TABS = LOCAL_OS_ORDER.map((id) => ({ id, label: LOCAL_OS[id].label }));

function busy(state: AddComputerState): boolean {
  if (state.kind === "preparing" || state.kind === "not-ready") return true;
  return state.kind === "command" && state.wait !== "again";
}

export function AddComputerPanel(props: {
  readonly add: Pick<AddComputerView, "state" | "os" | "phone" | "onOs">;
}) {
  const { add } = props;
  const [howTo, setHowTo] = useState(false);
  const terminal = LOCAL_OS[add.os].terminal;
  const line = addComputerStatusLine(add.state);
  return (
    <div className="flex flex-col gap-2.5" data-testid="add-computer-panel">
      {add.state.kind === "unavailable" ? null : (
        <SegmentedTabs
          tabs={OS_TABS}
          value={add.os}
          onChange={(os) => {
            setHowTo(false);
            add.onOs(os);
          }}
          label="Your system"
          testId="add-computer-os"
        />
      )}
      {add.state.kind === "command" ? (
        <>
          <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>Paste into {terminal}:</span>
            <TextAction
              aria-expanded={howTo}
              onClick={() => setHowTo((open) => !open)}
              data-testid="add-computer-howto"
            >
              How to open {terminal}
            </TextAction>
          </div>
          {howTo ? (
            <div
              className="flex flex-col gap-1 rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
              data-testid="add-computer-howto-text"
            >
              {LOCAL_OS[add.os].howTo.map((text) => (
                <p key={text}>{text}</p>
              ))}
            </div>
          ) : null}
          <div
            className="flex items-center gap-2 rounded-xl border border-border bg-muted/40 py-1.5 pr-1.5 pl-3"
            data-testid="add-computer-command"
          >
            <code className="min-w-0 flex-1 truncate font-mono text-xs" title={add.state.command}>
              {add.state.command}
            </code>
            <CopyButton value={add.state.command} label="command" />
          </div>
        </>
      ) : null}
      {add.phone && add.state.kind !== "unavailable" ? (
        <p className="text-xs text-muted-foreground" data-testid="add-computer-phone-note">
          Run it on the computer you want to add, not on this phone.
        </p>
      ) : null}
      {line !== null ? (
        <p
          className="flex items-center gap-2 text-xs text-muted-foreground"
          aria-live="polite"
          data-testid={`add-computer-status-${add.state.kind}`}
        >
          {busy(add.state) ? <Loader2Icon className="size-3.5 shrink-0 animate-spin" /> : null}
          {line}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The same, in a window: the Computers page, Computers settings and the older
 * setup. Each opening asks for a fresh code; the window turns into "connected"
 * by itself.
 */
export function AddComputerDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const add = useAddComputer({ onScreen: props.open, openByDefault: false });
  const { openRow, hide } = add;
  useEffect(() => {
    if (props.open) openRow();
    else hide();
  }, [hide, openRow, props.open]);
  const connected = add.state.kind === "connected";
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-md" data-testid="add-computer-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {connected ? <CheckIcon className="size-4 text-success" /> : null}
            {connected
              ? `${add.connectedName ?? "Your computer"} is connected`
              : "Add your computer"}
          </DialogTitle>
          <DialogDescription>
            {connected ? "Bots can use it while it’s on." : ADD_COMPUTER_LEAD}
          </DialogDescription>
        </DialogHeader>
        {connected ? null : (
          <DialogPanel>
            <AddComputerPanel
              add={{ state: add.state, os: add.os, phone: add.phone, onOs: add.setOs }}
            />
          </DialogPanel>
        )}
        <DialogFooter>
          {connected ? (
            <PrimaryButton
              onClick={() => props.onOpenChange(false)}
              data-testid="add-computer-done"
            >
              Done
            </PrimaryButton>
          ) : (
            <QuietButton onClick={() => props.onOpenChange(false)} data-testid="add-computer-close">
              Close
            </QuietButton>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
