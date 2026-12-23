/**
 * Step 2 · Computers ("where your bots work"). The account's computers with
 * their resources, this Mac authorized in one click in the desktop app, the
 * person's own Mac, Windows or Linux computer added with one command (open by
 * itself in the browser), temporary cloud computers always on (no question,
 * just the free hours left), and custom SSH servers folded away under
 * Advanced.
 *
 * @module components/onboarding/canon/CanonComputersStep
 */
import {
  CloudIcon,
  LaptopIcon,
  Loader2Icon,
  PlusIcon,
  ServerIcon,
  TimerIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../../lib/utils";
import {
  type CanonComputeHours,
  type CanonComputerRow,
  computeHoursLine,
} from "../../../uno2/onboarding/canon/canonFlow";
import {
  ADD_COMPUTER_LEAD,
  AddComputerPanel,
  type AddComputerView,
} from "../../localComputer/AddComputerPanel";
import {
  PrimaryButton,
  StatusDot,
  TextAction,
  Uno2IconTile,
  Uno2Row,
} from "../../uno2/uno2Layout";
import { ReadyMark } from "./CanonAiStep";
import { CanonList, CanonScreen, CanonTitle } from "./CanonShell";

export type ThisMacOffer = "hidden" | "ask" | "authorizing";

function AddComputerRow(props: { readonly add: AddComputerView; readonly another: boolean }) {
  return (
    <Uno2Row
      testId="canon-add-computer-row"
      leading={
        <Uno2IconTile>
          <PlusIcon />
        </Uno2IconTile>
      }
      title={props.another ? "Add another computer" : "Add your computer"}
      description={ADD_COMPUTER_LEAD}
      trailing={
        <TextAction onClick={props.add.onHide} data-testid="canon-add-computer-hide">
          Hide
        </TextAction>
      }
    >
      <div className="mt-3 sm:pl-12.5">
        <AddComputerPanel add={props.add} />
      </div>
    </Uno2Row>
  );
}

function stateLabel(row: CanonComputerRow): string {
  if (row.state === "online") return "Online";
  if (row.state === "asleep") return "Asleep · wakes on demand";
  return "Offline";
}

export function CanonComputersStep(props: {
  readonly computers: readonly CanonComputerRow[];
  readonly thisMac: ThisMacOffer;
  readonly hours: CanonComputeHours | null;
  readonly onAuthorizeThisMac: () => void;
  readonly addComputer: AddComputerView;
  /** Opens the "Add your computer" row. */
  readonly onAddComputer: () => void;
  /** Collapsed custom SSH servers (a live component in the app, a stub on screenshots). */
  readonly advanced: ReactNode;
}) {
  const adding = props.addComputer.open;
  const another = props.thisMac !== "hidden" || props.computers.some((row) => row.kind === "mac");
  return (
    <CanonScreen testId="canon-step-computers">
      <CanonTitle
        title="Where your bots work."
        lead="They pick the right computer for each task and work there in the background."
      />

      <CanonList testId="canon-computers">
        {props.thisMac !== "hidden" ? (
          <Uno2Row
            testId="canon-this-mac"
            leading={
              <Uno2IconTile>
                <LaptopIcon />
              </Uno2IconTile>
            }
            /* this-computer-ok: desktop only — the row shows only in the desktop app */
            title="This Mac"
            description="Let bots use your files and apps here."
            trailing={
              <PrimaryButton
                disabled={props.thisMac === "authorizing"}
                onClick={props.onAuthorizeThisMac}
                data-testid="canon-authorize-mac"
              >
                {props.thisMac === "authorizing" ? <Loader2Icon className="animate-spin" /> : null}
                {props.thisMac === "authorizing" ? "Authorizing…" : "Authorize"}
              </PrimaryButton>
            }
          />
        ) : null}
        {adding ? <AddComputerRow add={props.addComputer} another={another} /> : null}
        {props.computers.map((row) => (
          <Uno2Row
            key={row.id}
            testId={`canon-computer-${row.id}`}
            leading={
              <Uno2IconTile>
                {row.kind === "mac" ? (
                  <LaptopIcon />
                ) : row.kind === "cloud" ? (
                  <CloudIcon />
                ) : (
                  <ServerIcon />
                )}
              </Uno2IconTile>
            }
            title={row.name}
            titleAddon={
              row.alwaysOn ? (
                <span className="shrink-0 rounded-md border border-border px-1.5 text-2xs text-muted-foreground">
                  Always on
                </span>
              ) : null
            }
            description={row.specs}
            trailing={
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 text-xs",
                  row.state === "online" ? "text-foreground" : "text-muted-foreground",
                )}
              >
                <StatusDot tone={row.state === "online" ? "ok" : "off"} />
                {stateLabel(row)}
              </span>
            }
          />
        ))}
        {props.computers.length === 0 && props.thisMac === "hidden" && !adding ? (
          <Uno2Row
            testId="canon-no-computers"
            leading={
              <Uno2IconTile>
                <LaptopIcon />
              </Uno2IconTile>
            }
            title="No computers yet"
            description="Add your Mac or a server any time."
          />
        ) : null}
        <Uno2Row
          testId="canon-ephemeral"
          leading={
            <Uno2IconTile>
              <TimerIcon />
            </Uno2IconTile>
          }
          title="Temporary cloud computers"
          description={computeHoursLine(props.hours)}
          trailing={<ReadyMark label="On" />}
        />
      </CanonList>

      <div className="flex flex-col gap-5">
        {adding ? null : (
          <TextAction
            onClick={props.onAddComputer}
            className="mx-auto text-[0.8125rem]"
            data-testid="canon-add-computer"
          >
            <PlusIcon />
            Add a computer
          </TextAction>
        )}
        {props.advanced}
      </div>
    </CanonScreen>
  );
}
