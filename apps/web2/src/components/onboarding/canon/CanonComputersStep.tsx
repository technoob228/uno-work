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
import { type ReactNode, useState } from "react";

import { cn } from "../../../lib/utils";
import {
  addComputerStatusLine,
  type CanonAddComputerState,
} from "../../../uno2/onboarding/canon/canonAddComputer";
import {
  type CanonComputeHours,
  type CanonComputerRow,
  computeHoursLine,
} from "../../../uno2/onboarding/canon/canonFlow";
import { CopyButton } from "../../computer/computerUi";
import { LOCAL_OS, LOCAL_OS_ORDER, type LocalOs } from "../../localComputer/connectComputer.logic";
import { SegmentedTabs } from "../../uno2/unifiedSettingsLayout";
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

/** The "Add your computer" row: one command for the person's own computer. */
export interface CanonAddComputerView {
  readonly open: boolean;
  readonly state: CanonAddComputerState;
  readonly os: LocalOs;
  /** A phone or tablet: the command runs on another computer. */
  readonly phone: boolean;
  readonly onOs: (os: LocalOs) => void;
  readonly onHide: () => void;
}

const OS_TABS = LOCAL_OS_ORDER.map((id) => ({ id, label: LOCAL_OS[id].label }));

function AddComputerRow(props: { readonly add: CanonAddComputerView; readonly another: boolean }) {
  const { add } = props;
  const [howTo, setHowTo] = useState(false);
  const terminal = LOCAL_OS[add.os].terminal;
  const line = addComputerStatusLine(add.state);
  const working = add.state.kind !== "command" || add.state.wait !== "again";
  return (
    <Uno2Row
      testId="canon-add-computer-row"
      leading={
        <Uno2IconTile>
          <PlusIcon />
        </Uno2IconTile>
      }
      title={props.another ? "Add another computer" : "Add your computer"}
      description="Your Mac, Windows or Linux computer. Bots use its files and apps while it’s on."
      trailing={
        <TextAction onClick={add.onHide} data-testid="canon-add-computer-hide">
          Hide
        </TextAction>
      }
    >
      <div className="mt-3 flex flex-col gap-2.5 sm:pl-12.5">
        <SegmentedTabs
          tabs={OS_TABS}
          value={add.os}
          onChange={(os) => {
            setHowTo(false);
            add.onOs(os);
          }}
          label="Your system"
          testId="canon-add-os"
        />
        {add.state.kind === "command" ? (
          <>
            <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
              <span>Paste into {terminal}:</span>
              <TextAction
                aria-expanded={howTo}
                onClick={() => setHowTo((open) => !open)}
                data-testid="canon-add-howto"
              >
                How to open {terminal}
              </TextAction>
            </div>
            {howTo ? (
              <div
                className="flex flex-col gap-1 rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
                data-testid="canon-add-howto-text"
              >
                {LOCAL_OS[add.os].howTo.map((text) => (
                  <p key={text}>{text}</p>
                ))}
              </div>
            ) : null}
            <div
              className="flex items-center gap-2 rounded-xl border border-border bg-muted/40 py-1.5 pr-1.5 pl-3"
              data-testid="canon-add-command"
            >
              <code className="min-w-0 flex-1 truncate font-mono text-xs" title={add.state.command}>
                {add.state.command}
              </code>
              <CopyButton value={add.state.command} label="command" />
            </div>
          </>
        ) : null}
        {add.phone ? (
          <p className="text-xs text-muted-foreground" data-testid="canon-add-phone-note">
            Run it on the computer you want to add, not on this phone.
          </p>
        ) : null}
        {line !== null ? (
          <p
            className="flex items-center gap-2 text-xs text-muted-foreground"
            aria-live="polite"
            data-testid={`canon-add-status-${add.state.kind}`}
          >
            {working ? <Loader2Icon className="size-3.5 shrink-0 animate-spin" /> : null}
            {line}
          </p>
        ) : null}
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
  readonly addComputer: CanonAddComputerView;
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
