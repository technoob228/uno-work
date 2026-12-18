/**
 * Settings → Network → an exit's own panel (second level, a side sheet):
 * everything fine-grained lives here, not on the list — what carries it, the
 * address sites see, Check, where it works, what happens when it stops, Use /
 * Stop using on this computer, Remove.
 *
 * This computer's own proxy, configs and share links act through its daemon (Check,
 * Remove, Use here); the account's proxies and Uno addresses through the
 * console (stage 1b: Check, Remove, Change country / New IP once per 30
 * days). Buying another address stays in the console.
 *
 * @module components/uno2/NetworkExitPanel
 */
import { ChevronDownIcon, LoaderCircleIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { consoleLinks } from "../../account/accountOverview";
import { flagOf } from "../../lib/networkApi";
import {
  countryLabel,
  EXIT_TYPE_LABEL,
  type ExitCheck,
  type NetworkExitView,
} from "../../uno2/networkExits.logic";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetTitle,
} from "../ui/sheet";
import { AddressBadge, ExitIcon, ExitStatus } from "./networkExitParts";
import { PrimaryButton, QuietButton, TextAction } from "./uno2Layout";

function Fact(props: {
  readonly label: string;
  readonly children: ReactNode;
  readonly mono?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2 text-sm">
      <span className="shrink-0 text-muted-foreground">{props.label}</span>
      <span
        className={props.mono ? "min-w-0 truncate font-mono text-[13px]" : "min-w-0 text-right"}
      >
        {props.children}
      </span>
    </div>
  );
}

function place(country: string | null, city: string | null): string | null {
  const name = countryLabel(country);
  if (!name) return city;
  return [`${flagOf(country)} ${name}`.trim(), city].filter(Boolean).join(", ");
}

/** "Sites see 91.0.0.40, France, 120 ms" — what the last check saw. */
export function checkWords(check: ExitCheck): string {
  if (!check.ok) return check.reason ?? "No answer.";
  return [
    `Sites see ${check.ip ?? "an address"}`,
    countryLabel(check.country),
    check.latencyMs !== null ? `${Math.round(check.latencyMs)} ms` : null,
  ]
    .filter(Boolean)
    .join(", ");
}

function nextChangeWords(at: string | null): string {
  if (!at) return "Changes once every 30 days.";
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "Changes once every 30 days.";
  return `Next change on ${date.toLocaleDateString("en", { month: "short", day: "numeric" })}.`;
}

function failWords(exit: NetworkExitView): string {
  if (exit.kind === "computer") {
    return `If ${exit.label} is turned off, computers on it go offline instead of using another address.`;
  }
  if (exit.onlyOn) {
    return `If this exit stops, ${exit.onlyOn} goes offline instead of using its own connection.`;
  }
  return "If this exit stops, computers on it go offline instead of using another address.";
}

export function NetworkExitPanel(props: {
  readonly exit: NetworkExitView | null;
  readonly inUseHere: boolean;
  readonly busy: boolean;
  readonly checking: boolean;
  readonly countries: ReadonlyArray<{ readonly code: string; readonly name: string }>;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onChangeAddress: (exit: NetworkExitView, country: string | null) => void;
  readonly onCheck: (exit: NetworkExitView) => void;
  readonly onUseHere: (exit: NetworkExitView, use: boolean) => void;
  readonly onRemove: (exit: NetworkExitView) => void;
}) {
  const { exit } = props;
  const [confirmRemove, setConfirmRemove] = useState(false);
  return (
    <Sheet
      open={exit !== null}
      onOpenChange={(open) => {
        if (!open) {
          setConfirmRemove(false);
          props.onClose();
        }
      }}
    >
      <SheetPopup side="right" className="max-w-sm" data-testid="network-exit-panel">
        {exit ? (
          <>
            <SheetHeader>
              <div className="flex items-center gap-3 pe-8">
                <ExitIcon exit={exit} />
                <div className="min-w-0">
                  <SheetTitle className="truncate">{exit.label}</SheetTitle>
                  <SheetDescription>
                    <ExitStatus exit={exit} /> {exit.note ? `· ${exit.note}` : null}
                  </SheetDescription>
                </div>
              </div>
            </SheetHeader>
            <SheetPanel className="flex flex-col gap-5">
              <PanelBody
                exit={exit}
                inUseHere={props.inUseHere}
                busy={props.busy}
                checking={props.checking}
                countries={props.countries}
                onCheck={props.onCheck}
                onUseHere={props.onUseHere}
                onChangeAddress={props.onChangeAddress}
              />
              {props.error ? (
                <p className="text-xs text-destructive-foreground" data-testid="network-exit-error">
                  {props.error}
                </p>
              ) : null}
              {(exit.ref.source === "daemon" && exit.ref.local) ||
              exit.ref.source === "account-proxy" ? (
                <div className="border-t border-border pt-4">
                  {confirmRemove ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="flex-1 text-sm">
                        Remove {exit.label}?
                        {props.inUseHere ? ` ${exit.onlyOn ?? "It"} goes back to Automatic.` : ""}
                      </span>
                      <QuietButton onClick={() => setConfirmRemove(false)}>Cancel</QuietButton>
                      <PrimaryButton
                        disabled={props.busy}
                        onClick={() => {
                          setConfirmRemove(false);
                          props.onRemove(exit);
                        }}
                        data-testid="network-exit-remove-confirm"
                      >
                        Remove
                      </PrimaryButton>
                    </div>
                  ) : (
                    <TextAction
                      className="text-[13px]"
                      onClick={() => setConfirmRemove(true)}
                      data-testid="network-exit-remove"
                    >
                      Remove
                    </TextAction>
                  )}
                </div>
              ) : null}
            </SheetPanel>
          </>
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}

function PanelBody(props: {
  readonly exit: NetworkExitView;
  readonly inUseHere: boolean;
  readonly busy: boolean;
  readonly checking: boolean;
  readonly countries: ReadonlyArray<{ readonly code: string; readonly name: string }>;
  readonly onCheck: (exit: NetworkExitView) => void;
  readonly onUseHere: (exit: NetworkExitView, use: boolean) => void;
  readonly onChangeAddress: (exit: NetworkExitView, country: string | null) => void;
}) {
  const { exit } = props;
  const where = place(exit.country, exit.city);
  const users = exit.usedBy;

  if (exit.kind === "uno_datacenter") {
    return (
      <div className="flex flex-col gap-3 text-sm">
        <p>
          A cloud computer without a Uno address goes out from the data center it runs in. Sites see
          a hosting company: more captchas, and some sites block it.
        </p>
        <p className="text-muted-foreground">
          Want sites to see a home address? Clean addresses come with paid plans.{" "}
          <a
            href={consoleLinks.plans}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-foreground underline-offset-2 hover:underline"
          >
            See plans
          </a>
        </p>
      </div>
    );
  }

  const local = exit.ref.source === "daemon" && exit.ref.local;
  return (
    <>
      <div className="divide-y divide-border/60">
        {exit.type ? <Fact label="Type">{EXIT_TYPE_LABEL[exit.type]}</Fact> : null}
        {where ? <Fact label="Where">{where}</Fact> : null}
        {exit.ip ? (
          <Fact label="Address" mono>
            {exit.ip}
          </Fact>
        ) : null}
        {exit.network ? <Fact label="Network">{exit.network}</Fact> : null}
        <Fact label={exit.addressType === "unknown" ? "Status" : "Sites see it as"}>
          <AddressBadge exit={exit} />
        </Fact>
        {users !== null ? (
          <Fact label="Used by">
            {users.length === 0 ? "Nothing yet" : users.map((user) => user.name).join(", ")}
          </Fact>
        ) : null}
      </div>

      {exit.kind === "own_proxy" || (exit.kind === "own_tunnel" && exit.checkable) ? (
        <div className="flex items-center gap-3">
          <p
            className="min-w-0 flex-1 text-xs text-muted-foreground"
            data-testid="network-exit-check"
          >
            {props.checking ? (
              <span className="inline-flex items-center gap-1.5">
                <LoaderCircleIcon className="size-3.5 animate-spin" />
                Checking…
              </span>
            ) : exit.check ? (
              <span className={exit.check.ok ? undefined : "text-destructive-foreground"}>
                {checkWords(exit.check)}
              </span>
            ) : (
              "Not checked yet"
            )}
          </p>
          <QuietButton
            disabled={props.checking}
            onClick={() => props.onCheck(exit)}
            data-testid="network-exit-check-button"
          >
            Check
          </QuietButton>
        </div>
      ) : exit.kind === "own_tunnel" ? (
        <p className="text-xs text-muted-foreground" data-testid="network-exit-check">
          {exit.check
            ? checkWords(exit.check)
            : `Uno checks it while ${exit.onlyOn ?? "a computer"} uses it.`}
        </p>
      ) : null}

      <div className="flex flex-col gap-2 text-xs text-muted-foreground">
        {exit.onlyOn ? <p>Works on {exit.onlyOn} only.</p> : null}
        <p>{failWords(exit)}</p>
        {exit.change && !exit.change.allowed ? <p>{nextChangeWords(exit.change.nextAt)}</p> : null}
      </div>

      {exit.change?.allowed ? (
        <ChangeAddress
          exit={exit}
          countries={props.countries}
          busy={props.busy}
          onChange={(country) => props.onChangeAddress(exit, country)}
        />
      ) : null}

      {local ? (
        <div>
          {props.inUseHere ? (
            <QuietButton
              disabled={props.busy}
              onClick={() => props.onUseHere(exit, false)}
              data-testid="network-exit-use"
            >
              Back to Automatic
            </QuietButton>
          ) : (
            <PrimaryButton
              disabled={props.busy}
              onClick={() => props.onUseHere(exit, true)}
              data-testid="network-exit-use"
            >
              Use on {exit.onlyOn ?? "your computer"}
            </PrimaryButton>
          )}
        </div>
      ) : exit.kind === "uno_clean" ? (
        <a
          href={consoleLinks.plans}
          target="_blank"
          rel="noreferrer"
          className="w-fit text-[13px] font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          Add another address
        </a>
      ) : null}
    </>
  );
}

/** 1b: another country, or a new IP in the same one (once per 30 days). */
function ChangeAddress(props: {
  readonly exit: NetworkExitView;
  readonly countries: ReadonlyArray<{ readonly code: string; readonly name: string }>;
  readonly busy: boolean;
  readonly onChange: (country: string | null) => void;
}) {
  const others = props.countries.filter((country) => country.code !== props.exit.country);
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="network-exit-change">
      {others.length > 0 ? (
        <Menu>
          <MenuTrigger
            disabled={props.busy}
            data-testid="network-exit-change-country"
            className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-border bg-transparent px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-muted/60 disabled:opacity-40"
          >
            Change country
            <ChevronDownIcon className="size-3.5 text-muted-foreground" />
          </MenuTrigger>
          <MenuPopup align="start" side="bottom" className="max-h-72 min-w-48">
            {others.map((country) => (
              <MenuItem key={country.code} onClick={() => props.onChange(country.code)}>
                {flagOf(country.code)} {country.name}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      ) : null}
      <QuietButton
        disabled={props.busy}
        onClick={() => props.onChange(null)}
        data-testid="network-exit-new-ip"
      >
        New IP
      </QuietButton>
      <span className="w-full text-xs text-muted-foreground">
        Once every 30 days. Computers on it move with it.
      </span>
    </div>
  );
}
