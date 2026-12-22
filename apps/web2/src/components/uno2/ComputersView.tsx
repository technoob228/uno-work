/**
 * Computers screen (CONTRACTS.md §3): every connected computer in ONE list —
 * your Mac, outside servers and cloud computers.
 *
 * Each row: name, a small status dot, one muted line (`Cloud computer · Connected`,
 * `Mac · Asleep`, the same words as Home — computerState) and a quiet `···` menu. Protocol
 * versions stay out of sight; a computer says "Needs an update" only when its
 * connection protocol is genuinely incompatible.
 *
 * @module components/uno2/ComputersView
 */
import { useNavigate } from "@tanstack/react-router";
import {
  CloudIcon,
  CopyIcon,
  CpuIcon,
  ExternalLinkIcon,
  LaptopIcon,
  PlusIcon,
  ServerIcon,
  SettingsIcon,
  UnplugIcon,
} from "lucide-react";
import { useMemo, useState } from "react";

import { APP_VERSION } from "../../branding";
import { cn } from "../../lib/utils";
import { computerState, type ComputerState } from "../../uno2/computerState.logic";
import { evaluateHandProtocolCompatibility } from "../../uno2/handProtocol";
import { summarizeComputersForSidebar } from "../../uno2/sidebar2.logic";
import type { ComputerHandKind, ConnectedComputer } from "../../uno2/types";
import { useVisibleComputersSummary } from "../../uno2/baseHosts";
import { useThinHandsStore } from "../../uno2/useUno2Data";
import { AddComputerDialog } from "../localComputer/AddComputerPanel";
import { Menu, MenuItem, MenuPopup, MenuSeparator } from "../ui/menu";
import { toastManager } from "../ui/toast";
import {
  MoreMenuTrigger,
  PrimaryButton,
  Uno2IconTile,
  Uno2Page,
  Uno2PageHeader,
  Uno2Row,
  Uno2Section,
} from "./uno2Layout";

export function KindIcon({ kind }: { readonly kind: ComputerHandKind }) {
  if (kind === "mac") return <LaptopIcon />;
  if (kind === "cloud_vm") return <CloudIcon />;
  if (kind === "vps") return <ServerIcon />;
  return <CpuIcon />;
}

/** `Cloud computer · Connected`, `Mac · Asleep`, `External VPS · Needs an update`. */
export function describeComputer(
  computer: ConnectedComputer,
  needsUpdate: boolean,
  /** What the live readings say runs near the limit (as on Home), when known. */
  strained: "disk" | "memory" | "cpu" | null = null,
): string {
  const place =
    computer.kind === "cloud_vm"
      ? computer.alwaysOn || computer.isHarnessHost
        ? "Cloud · Always on"
        : "Cloud computer"
      : computer.kind === "vps"
        ? "External VPS"
        : computer.kind === "mac"
          ? "Mac"
          : "Device";
  // The same word as Home and the bot's chips (computerState).
  return `${place} · ${computerState({ status: computer.status, needsUpdate, strained }).word}`;
}

/** `5 tasks running in Uno cloud · 15 archived`, or null when there is nothing in the background. */
export function describeBackgroundBoxes(input: {
  readonly ephemeralRunningCount: number;
  readonly archivedCount: number;
}): string | null {
  const parts: string[] = [];
  if (input.ephemeralRunningCount > 0) {
    parts.push(
      `${input.ephemeralRunningCount} ${input.ephemeralRunningCount === 1 ? "task" : "tasks"} running in Uno cloud`,
    );
  }
  if (input.archivedCount > 0) parts.push(`${input.archivedCount} archived`);
  return parts.length === 0 ? null : parts.join(" · ");
}

export const UNO_CONSOLE_URL = "https://console.uno.place/";

/** The row's state (word + dot, as everywhere) and whether the connection protocol needs an update. */
export function computerHealth(
  computer: ConnectedComputer,
  strained: "disk" | "memory" | "cpu" | null = null,
): {
  readonly state: ComputerState;
  readonly needsUpdate: boolean;
} {
  const compat = evaluateHandProtocolCompatibility({
    handProtocol: computer.protocol,
    serverVersion: computer.serverVersion,
    clientVersion: APP_VERSION,
    cloudBotMode: true,
  });
  return {
    state: computerState({ status: computer.status, needsUpdate: compat.requiresUpdate, strained }),
    needsUpdate: compat.requiresUpdate,
  };
}

/** The status dot, coloured as on Home (computerState). */
export function ComputerStateDot(props: { readonly state: ComputerState }) {
  return (
    <span
      aria-hidden
      title={props.state.word}
      className={cn("inline-block size-1.5 shrink-0 rounded-full", props.state.dot)}
    />
  );
}

/** `computer:<id>` on the clipboard: how a bot's settings name a computer. */
export async function copyComputerId(computer: ConnectedComputer): Promise<void> {
  const target = `computer:${computer.id}`;
  try {
    await navigator.clipboard.writeText(target);
    toastManager.add({ type: "success", title: "Computer ID copied" });
  } catch {
    toastManager.add({ type: "info", title: target });
  }
}

function ComputerRow(props: {
  readonly computer: ConnectedComputer;
  readonly onDisconnect?: () => void;
  readonly onOpenSettings: () => void;
}) {
  const { computer } = props;
  const { state, needsUpdate } = computerHealth(computer);

  return (
    <Uno2Row
      testId={`computer-hand-${computer.id}`}
      leading={
        <Uno2IconTile>
          <KindIcon kind={computer.kind} />
        </Uno2IconTile>
      }
      title={
        <span className="inline-flex items-center gap-2">
          {computer.name}
          <ComputerStateDot state={state} />
        </span>
      }
      description={describeComputer(computer, needsUpdate)}
      trailing={
        <Menu>
          <MoreMenuTrigger label={`${computer.name} options`} />
          <MenuPopup align="end" side="bottom" className="min-w-48">
            <MenuItem onClick={() => void copyComputerId(computer)}>
              <CopyIcon />
              Copy computer ID
            </MenuItem>
            <MenuItem onClick={props.onOpenSettings}>
              <SettingsIcon />
              Computer settings
            </MenuItem>
            {props.onDisconnect ? (
              <>
                <MenuSeparator />
                <MenuItem variant="destructive" onClick={props.onDisconnect}>
                  <UnplugIcon />
                  Disconnect
                </MenuItem>
              </>
            ) : null}
          </MenuPopup>
        </Menu>
      }
    />
  );
}

export function ComputersView() {
  const navigate = useNavigate();
  const { computers, ephemeralRunningCount, archivedCount } = useVisibleComputersSummary();
  const background = describeBackgroundBoxes({ ephemeralRunningCount, archivedCount });
  const removeHand = useThinHandsStore((state) => state.removeHand);
  const [connectOpen, setConnectOpen] = useState(false);
  const summary = useMemo(() => summarizeComputersForSidebar(computers), [computers]);

  return (
    <Uno2Page
      testId="computers-view"
      overlay={<AddComputerDialog open={connectOpen} onOpenChange={setConnectOpen} />}
    >
      <Uno2PageHeader
        title="Computers"
        description="Your Mac, servers and cloud computers, ready for every bot."
        action={
          <PrimaryButton
            onClick={() => setConnectOpen(true)}
            data-testid="open-connect-computer-btn"
          >
            <PlusIcon />
            Connect computer
          </PrimaryButton>
        }
      />

      <div className="flex flex-col gap-2.5">
        <Uno2Section
          label="Connected"
          aside={summary.total > 0 ? `${summary.online} of ${summary.total} online` : undefined}
        >
          {summary.ordered.length === 0 ? (
            <Uno2Row
              title="No computers yet"
              description="Connect a Mac or any server with one command."
            />
          ) : (
            summary.ordered.map((computer) => (
              <ComputerRow
                key={computer.id}
                computer={computer}
                // The computer clicked, not whichever one is active (`?machine=`).
                onOpenSettings={() =>
                  void navigate({
                    to: "/settings/computer",
                    search: computer.environmentId ? { machine: computer.environmentId } : {},
                  })
                }
                {...(computer.source === "thin-connect"
                  ? {
                      onDisconnect: () => {
                        removeHand(computer.id);
                        toastManager.add({ type: "info", title: `${computer.name} disconnected` });
                      },
                    }
                  : {})}
              />
            ))
          )}
        </Uno2Section>

        {background ? (
          <p
            className="px-1 text-xs text-muted-foreground"
            data-testid="computers-background-boxes"
          >
            {background} ·{" "}
            <a
              href={UNO_CONSOLE_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 underline-offset-2 transition-colors hover:text-foreground hover:underline"
            >
              Manage in Uno Console
              <ExternalLinkIcon className="size-3" aria-hidden />
            </a>
          </p>
        ) : null}
      </div>
    </Uno2Page>
  );
}
