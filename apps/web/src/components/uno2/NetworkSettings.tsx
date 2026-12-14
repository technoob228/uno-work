/**
 * Work 2.0 Settings → Network (Misha 14.12: "есть обычный и clean IP, их
 * может быть один или несколько на аккаунт… можно добавить кастомный экзит
 * через прокси или VPN-конфиг… очень просто и не пугать юзера настройками,
 * но чтобы те, кому надо, могли найти").
 *
 * First level: one sentence about where things go out, the account's exits
 * as one list (flag, name, Clean / Datacenter / Working / Not checked, the address,
 * who uses it), one Add exit, and "Who uses what" folded. No fields besides
 * Add exit; everything is Automatic until somebody picks otherwise. A click
 * on an exit opens its panel (`NetworkExitPanel`) with everything else.
 *
 * Data and actions: `uno2/useNetworkExits` (stage 1a — this computer's
 * daemon; stage 1b — the account's network in the console, same model).
 * Spec: `strategy/uno-2.0/NETWORK_ACCOUNT_EXITS_SPEC.md`.
 *
 * @module components/uno2/NetworkSettings
 */
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { consoleLinks } from "../../account/accountOverview";
import { AccountHttpError } from "../../account/unoAccount";
import { networkErrorMessage } from "../../lib/networkApi";
import { cn } from "../../lib/utils";
import {
  exitWhereWords,
  isLocalDaemonExit,
  type NetworkAssignment,
  type NetworkExitView,
  type NetworkModel,
  AUTOMATIC,
} from "../../uno2/networkExits.logic";
import { connectionOverrides } from "../../uno2/connectionExits.logic";
import { useConnectionExits } from "../../uno2/useConnectionExits";
import { useNetworkExits } from "../../uno2/useNetworkExits";
import { useConnectedComputers } from "../../uno2/useUno2Computers";
import { useFluidBots } from "../../uno2/useUno2Data";
import { SettingsPageContainer } from "../settings/settingsLayout";
import { NetworkAddExitDialog } from "./NetworkAddExitDialog";
import { NetworkAssignments } from "./NetworkAssignments";
import { AiConnectionExitRows, BotExitRows } from "./NetworkConnectionRows";
import { NetworkExitPanel } from "./NetworkExitPanel";
import { AddressBadge, ExitIcon, ExitStatus } from "./networkExitParts";
import { PrimaryButton, TextAction, Uno2Row } from "./uno2Layout";

function ExitRow(props: { readonly exit: NetworkExitView; readonly onOpen: () => void }) {
  const { exit } = props;
  const where = exitWhereWords(exit);
  return (
    <button
      type="button"
      onClick={props.onOpen}
      data-testid={`network-exit-${exit.id}`}
      data-state={exit.state}
      className="flex w-full cursor-pointer items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-hidden"
    >
      <ExitIcon exit={exit} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium text-foreground">{exit.label}</span>
          <AddressBadge exit={exit} />
        </span>
        {/* Narrow: the address may shorten, the status wraps whole (QA 14.12). */}
        <span className="flex min-w-0 flex-wrap gap-x-1 text-xs text-muted-foreground sm:hidden">
          {where ? <span className="max-w-full truncate">{where}</span> : null}
          <ExitStatus exit={exit} besideBadge />
        </span>
      </span>
      <span
        className={cn(
          "hidden w-36 shrink-0 truncate text-xs text-muted-foreground sm:block",
          exit.ip && "font-mono",
        )}
      >
        {where}
      </span>
      {/* Never cut the status ("1 comput…", QA 14.12): it wraps to a second line. */}
      <ExitStatus
        exit={exit}
        besideBadge
        className="hidden w-40 shrink-0 text-right text-xs break-words sm:block"
      />
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

/** The screen without data plumbing: what tests render. */
export function NetworkSettingsView(props: {
  readonly model: NetworkModel | null;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly onAdd: () => void;
  readonly onOpenExit: (exit: NetworkExitView) => void;
  readonly onAssign: (assignment: NetworkAssignment, value: string) => void;
  readonly assignmentsOpen?: boolean;
  /** Ask the console again when the account's part didn't load. */
  readonly onRetry?: () => void;
  readonly retrying?: boolean;
  /** AI connections and bots for "Who uses what". */
  readonly connections?: ReactNode;
  readonly connectionOverrides?: number;
}) {
  const { model } = props;
  return (
    <SettingsPageContainer>
      <div
        className="flex flex-wrap items-end justify-between gap-4 px-1"
        data-testid="settings-network"
      >
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-semibold">Network</h1>
          <p
            className={cn(
              "text-sm",
              model?.alert ? "text-destructive-foreground" : "text-muted-foreground",
            )}
            data-testid="network-headline"
          >
            {model ? model.headline : props.loading ? "Looking at your exits…" : ""}
          </p>
        </div>
        <PrimaryButton
          onClick={props.onAdd}
          disabled={!model?.canAddProxy}
          data-testid="network-add-exit"
        >
          <PlusIcon />
          Add exit
        </PrimaryButton>
      </div>

      {model ? (
        <>
          <section className="flex flex-col gap-2.5" data-testid="network-exits">
            <h2 className="px-1 text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
              Exits to the internet
            </h2>
            <div className="overflow-hidden rounded-xl border border-border bg-card divide-y divide-border">
              {model.exits.map((exit) => (
                <ExitRow key={exit.id} exit={exit} onOpen={() => props.onOpenExit(exit)} />
              ))}
              {model.loadIssue ? (
                <p
                  className="flex items-center gap-2 px-5 py-3 text-xs text-muted-foreground"
                  data-testid="network-load-issue"
                >
                  <span className="min-w-0 flex-1">
                    {model.loadIssue === "addresses"
                      ? "Couldn't load your Uno addresses."
                      : "Couldn't load your proxies."}
                  </span>
                  {props.onRetry ? (
                    <TextAction
                      onClick={props.onRetry}
                      disabled={props.retrying === true}
                      data-testid="network-load-retry"
                    >
                      {props.retrying ? "Retrying…" : "Retry"}
                    </TextAction>
                  ) : null}
                </p>
              ) : model.offerClean ? (
                <p
                  className="px-5 py-3 text-xs text-muted-foreground"
                  data-testid="network-offer-clean"
                >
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
              ) : null}
            </div>
            {!model.available ? (
              <p className="px-1 text-xs text-muted-foreground" data-testid="network-unavailable">
                Uno Work on {model.thisComputer} can't add exits yet. Update it to add your own.
              </p>
            ) : null}
          </section>

          <NetworkAssignments
            assignments={model.assignments}
            overrides={model.overrides}
            busy={props.busy}
            onPick={props.onAssign}
            initialOpen={props.assignmentsOpen === true}
            extra={props.connections}
            extraOverrides={props.connectionOverrides ?? 0}
          />
        </>
      ) : props.loading ? (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <Uno2Row title="Loading your exits" description="One moment." />
        </div>
      ) : null}
    </SettingsPageContainer>
  );
}

export function NetworkSettings() {
  const network = useNetworkExits();
  const { model, daemon } = network;
  const connections = useConnectionExits(network.environmentId);
  const bots = useFluidBots().bots;
  const computers = useConnectedComputers();
  const [openExitId, setOpenExitId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);

  const openExit = model?.exits.find((exit) => exit.id === openExitId) ?? null;
  const effective = daemon?.enabled ? daemon.exitId : null;
  const busy =
    network.assign.isPending ||
    network.addProxy.isPending ||
    network.addConfig.isPending ||
    network.remove.isPending;

  // The console's refusals (1b) are read as they come; the daemon's have their own sentence.
  const fail = (set: (message: string) => void) => (error: unknown) =>
    set(
      error instanceof AccountHttpError
        ? error.status === 403
          ? "Uno can't change this from here yet. Nothing was changed."
          : "Uno didn't take it. Try again."
        : networkErrorMessage(error),
    );

  return (
    <>
      <NetworkSettingsView
        model={model}
        loading={network.loading}
        busy={busy}
        onAdd={() => {
          setAddError(null);
          setAdding(true);
        }}
        onOpenExit={(exit) => {
          setPanelError(null);
          setOpenExitId(exit.id);
        }}
        onAssign={(assignment, value) => network.assign.mutate({ assignment, value })}
        onRetry={network.retryAccount}
        retrying={network.retryingAccount}
        connections={
          connections.rows.length > 0 || bots.length > 0 ? (
            <>
              <AiConnectionExitRows
                exits={connections}
                computerName={model?.thisComputer ?? "your computer"}
              />
              <BotExitRows bots={bots} computers={computers} />
            </>
          ) : null
        }
        connectionOverrides={connectionOverrides(connections.rows)}
      />
      <NetworkAddExitDialog
        open={adding}
        onOpenChange={setAdding}
        canAddProxy={model?.canAddProxy ?? false}
        canAddConfig={model?.canAddConfig ?? false}
        canAddLinks={model?.canAddLinks ?? false}
        thisComputer={model?.thisComputer ?? "your computer"}
        savedProxy={model?.savedProxy ?? null}
        accountOpen={model?.accountOpen ?? false}
        busy={network.addProxy.isPending || network.addConfig.isPending}
        error={addError}
        onAdd={(request) => {
          setAddError(null);
          const done = { onSuccess: () => setAdding(false), onError: fail(setAddError) };
          if (request.kind === "proxy") network.addProxy.mutate(request.proxy, done);
          else network.addConfig.mutate({ conf: request.conf, label: request.label }, done);
        }}
      />
      <NetworkExitPanel
        exit={openExit}
        inUseHere={openExit !== null && openExit.id === effective && isLocalDaemonExit(effective)}
        busy={busy || network.changeAddress.isPending}
        checking={network.check.isPending}
        countries={model?.countries ?? []}
        error={panelError}
        onClose={() => setOpenExitId(null)}
        onCheck={(exit) => network.check.mutate(exit, { onError: fail(setPanelError) })}
        onUseHere={(exit, use) => {
          const here = model?.assignments.find((assignment) => assignment.current);
          if (!here) return;
          network.assign.mutate(
            { assignment: here, value: use ? exit.id : AUTOMATIC },
            { onError: fail(setPanelError) },
          );
        }}
        onChangeAddress={(exit, country) =>
          network.changeAddress.mutate(country ? { exit, country } : { exit }, {
            onError: fail(setPanelError),
          })
        }
        onRemove={(exit) =>
          network.remove.mutate(exit, {
            onSuccess: () => setOpenExitId(null),
            onError: fail(setPanelError),
          })
        }
      />
    </>
  );
}
