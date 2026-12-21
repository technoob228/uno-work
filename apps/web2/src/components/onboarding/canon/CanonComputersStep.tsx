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
import { CloudIcon, LaptopIcon, Loader2Icon, PlusIcon, ServerIcon } from "lucide-react";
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
  QuietButton,
  StatusDot,
  TextAction,
  Uno2IconTile,
  Uno2Row,
  Uno2Section,
} from "../../uno2/uno2Layout";
import { ReadyMark } from "./CanonAiStep";
import { CanonStepTitle } from "./CanonShell";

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

function ComputeHoursBar(props: { readonly hours: CanonComputeHours }) {
  const total = Math.max(1, props.hours.monthlyHours);
  const reserved = Math.min(100, (props.hours.reservedHours / total) * 100);
  const used = Math.min(100 - reserved, (props.hours.usedHours / total) * 100);
  return (
    <div className="mt-3 flex flex-col gap-1.5" data-testid="canon-compute-bar">
      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
        {reserved > 0 ? (
          <div className="h-full bg-foreground/25" style={{ width: `${reserved}%` }} />
        ) : null}
        {used > 0 ? <div className="h-full bg-primary" style={{ width: `${used}%` }} /> : null}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-2xs text-muted-foreground tabular-nums">
        <span>{Math.round(props.hours.monthlyHours)} h a month</span>
        {props.hours.reservedHours > 0 ? (
          <span>{Math.round(props.hours.reservedHours)} h kept for always-on computers</span>
        ) : null}
        <span>{Math.round(props.hours.usedHours)} h used</span>
      </div>
    </div>
  );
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
    <div className="flex flex-col gap-7" data-testid="canon-step-computers">
      <CanonStepTitle
        title="Where your bots work"
        lead="Your computers and the Uno cloud. Bots pick the right place for each task and work there in the background."
      />

      <Uno2Section
        label="Your computers"
        aside={
          adding ? null : (
            <TextAction onClick={props.onAddComputer} data-testid="canon-add-computer">
              <PlusIcon />
              Add a computer
            </TextAction>
          )
        }
        testId="canon-computers"
      >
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
            description="Let bots use your files and apps here. No terminal needed."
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
            description="Bots use temporary cloud computers. Add your Mac or a server any time."
            trailing={
              <QuietButton onClick={props.onAddComputer}>
                <PlusIcon />
                Add a computer
              </QuietButton>
            }
          />
        ) : null}
      </Uno2Section>

      <Uno2Section
        label="Temporary cloud computers"
        aside={<ReadyMark label="On" />}
        testId="canon-ephemeral"
      >
        <div className="px-5 py-4">
          <div className="text-sm font-medium text-foreground">{computeHoursLine(props.hours)}</div>
          <p className="mt-1 text-[0.8125rem] leading-snug text-muted-foreground">
            A clean computer for each build, test or long task, turned off when done. Nothing to set
            up.
          </p>
          {props.hours ? <ComputeHoursBar hours={props.hours} /> : null}
        </div>
      </Uno2Section>

      {props.advanced}
    </div>
  );
}
