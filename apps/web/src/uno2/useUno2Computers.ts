/**
 * Unified Computers list for Uno Work 2.0: live Uno Work machines, local
 * computer connectors and thin `uno-connect` hands registered via the
 * 1-command dialog — plus labels for where a bot task runs.
 *
 * @module uno2/useUno2Computers
 */
import { useMemo } from "react";
import { create } from "zustand";

import { accountTransport } from "../account/unoAccount";
import { usePrimaryEnvironmentDescriptor } from "../environments/primary";
import { useSavedEnvironmentRuntimeStore } from "../environments/runtime";
import { useMachineRows } from "../hooks/useMachineRows";
import type { MachineRow } from "../components/settings/machineRows";
import { useMyComputers } from "../localComputer/useMyComputers";
import { useMyComputersHostId } from "../computersLifecycle/useComputers";
import { useHiddenCloudSessionEnvironmentIds } from "./cloudSessionSignIns";
import { HAND_PROTOCOL_V1, normalizeComputerHandStatus } from "./handProtocol";
import type { ConnectedComputer } from "./types";

// ── Thin-connected hands registry (client-side preview + real daemon merge) ──

interface ThinHandsState {
  readonly hands: readonly ConnectedComputer[];
  readonly addHand: (hand: ConnectedComputer) => void;
  readonly removeHand: (id: string) => void;
}

const SAMPLE_COMPUTERS: readonly ConnectedComputer[] = [
  {
    id: "macbook-pro",
    name: "MacBook Pro",
    kind: "mac",
    status: "online",
    protocol: HAND_PROTOCOL_V1,
    serverVersion: "uno-connect 1.0.0",
    detail: "This Mac",
    capabilities: ["exec", "files", "local-gpu"],
    source: "thin-connect",
    lastSeenAt: "2026-12-10T14:00:00Z",
  },
  {
    id: "harness-box",
    name: "harness-box",
    kind: "cloud_vm",
    status: "online",
    protocol: HAND_PROTOCOL_V1,
    serverVersion: "uno-connect 1.0.0",
    detail: "Always on · AI host",
    capabilities: ["harness-host"],
    isHarnessHost: true,
    boxId: 101,
    source: "thin-connect",
    lastSeenAt: "2026-12-10T14:00:00Z",
  },
  {
    id: "contabo-eu",
    name: "contabo-eu",
    kind: "vps",
    status: "idle",
    protocol: HAND_PROTOCOL_V1,
    serverVersion: "0.0.198",
    detail: "Outside server",
    capabilities: ["exec", "files"],
    source: "thin-connect",
    lastSeenAt: "2026-12-10T13:48:00Z",
  },
];

/**
 * Sample computers appear only in a local preview with no Uno account and no
 * real machines — never next to someone's real computers.
 */
export function shouldShowSampleComputers(input: {
  readonly liveComputerCount: number;
  readonly accountConnected: boolean;
}): boolean {
  return input.liveComputerCount === 0 && !input.accountConnected;
}

export const useThinHandsStore = create<ThinHandsState>((set) => ({
  hands: [],
  addHand: (hand) =>
    set((state) => ({
      hands: [hand, ...state.hands.filter((item) => item.id !== hand.id)],
    })),
  removeHand: (id) =>
    set((state) => ({
      hands: state.hands.filter((item) => item.id !== id),
    })),
}));

// ── Persistent computers vs. background boxes ──────────────────────────────

type PartitionRow = Pick<MachineRow, "kind" | "status" | "isSavedConnection" | "isPrimary"> & {
  readonly label?: string | undefined;
  readonly box: { readonly status: string; readonly workMachine?: boolean | undefined } | null;
};

export interface AccountComputersPartition<Row> {
  /** The person's real computers: what the sidebar counts and Computers lists. */
  readonly computers: readonly Row[];
  /** Temporary sandboxes (non-Work boxes) running right now. */
  readonly ephemeralRunningCount: number;
  /** Archived boxes still on the account (they live in Uno Console). */
  readonly archivedCount: number;
}

function boxLifecycle(row: PartitionRow): string {
  return row.box ? row.box.status.trim().toLowerCase() : "";
}

/**
 * The account carries every box it ever had: archived ones and the temporary
 * sandboxes bots and builds spin up. Only real computers belong on the
 * Computers screen and in the sidebar count; the rest is two quiet numbers.
 *
 * - archived / deleted box → not a computer (archived ones are counted);
 * - non-Work box (`workMachine === false`) not saved here and not serving
 *   this UI → an ephemeral sandbox (counted while running).
 */
export function partitionAccountComputers<Row extends PartitionRow>(
  rows: readonly Row[],
): AccountComputersPartition<Row> {
  const computers: Row[] = [];
  let ephemeralRunningCount = 0;
  let archivedCount = 0;
  for (const row of rows) {
    const lifecycle = boxLifecycle(row);
    if (lifecycle === "archived") {
      archivedCount += 1;
      continue;
    }
    if (lifecycle === "deleted") continue;
    const ephemeral =
      row.kind === "uno_box" &&
      row.box !== null &&
      row.box.workMachine === false &&
      !row.isSavedConnection &&
      !row.isPrimary;
    if (ephemeral) {
      if (row.status === "online") ephemeralRunningCount += 1;
      continue;
    }
    computers.push(row);
  }
  return { computers, ephemeralRunningCount, archivedCount };
}

export interface ConnectedComputersSummary {
  readonly computers: readonly ConnectedComputer[];
  readonly ephemeralRunningCount: number;
  readonly archivedCount: number;
}

/** The person's computers only: archived boxes and sandboxes left out. */
export function useConnectedComputers(): readonly ConnectedComputer[] {
  return useConnectedComputersSummary().computers;
}

/**
 * Unified list of connected hands for the Computers entity: merges live Uno
 * Work machines (`useMachineRows`, sandboxes and archived boxes partitioned
 * out), local computer connectors (`useMyComputers`), and thin `uno-connect`
 * hands (`hand_protocol_v1`).
 */
export function useConnectedComputersSummary(): ConnectedComputersSummary {
  const allMachineRows = useMachineRows();
  const primaryDescriptor = usePrimaryEnvironmentDescriptor();
  const runtimeById = useSavedEnvironmentRuntimeStore((state) => state.byId);
  const myComputersHostId = useMyComputersHostId();
  const myComputers = useMyComputers(myComputersHostId);
  const thinHands = useThinHandsStore((state) => state.hands);
  const signInConnections = useHiddenCloudSessionEnvironmentIds();

  return useMemo(() => {
    const {
      computers: machineRows,
      ephemeralRunningCount,
      archivedCount,
    } = partitionAccountComputers(withoutSignInConnections(allMachineRows, signInConnections));
    const out: ConnectedComputer[] = [];
    const seenIds = new Set<string>();

    for (const row of machineRows) {
      const envId = row.environmentId;
      const descriptor =
        envId && primaryDescriptor?.environmentId === envId
          ? primaryDescriptor
          : envId
            ? (runtimeById[envId]?.descriptor ?? runtimeById[envId]?.serverConfig?.environment)
            : null;
      const id = envId ?? row.key;
      seenIds.add(id);
      out.push({
        id,
        name: row.label,
        kind: row.kind === "uno_box" ? "cloud_vm" : row.kind === "computer" ? "mac" : "vps",
        status: normalizeComputerHandStatus(row.status),
        protocol: descriptor?.handProtocol ?? HAND_PROTOCOL_V1,
        serverVersion: descriptor?.serverVersion ?? null,
        detail: row.detail,
        capabilities: ["exec", "files"],
        environmentId: envId,
        boxId: row.box?.id ?? null,
        source: "daemon",
      });
    }

    for (const local of myComputers.computers) {
      if (seenIds.has(local.id)) continue;
      seenIds.add(local.id);
      out.push({
        id: local.id,
        name: local.name,
        kind: "mac",
        status: local.online ? "online" : "offline",
        protocol: HAND_PROTOCOL_V1,
        serverVersion: null,
        detail: local.online ? "Connected" : "Offline",
        capabilities: ["exec", "files", "local-gpu"],
        source: "local-helper",
      });
    }

    for (const hand of thinHands) {
      if (seenIds.has(hand.id)) continue;
      seenIds.add(hand.id);
      out.push(hand);
    }

    if (
      shouldShowSampleComputers({
        liveComputerCount: out.length,
        accountConnected: accountTransport() !== "none",
      })
    ) {
      return { computers: [...SAMPLE_COMPUTERS], ephemeralRunningCount, archivedCount };
    }

    return { computers: out, ephemeralRunningCount, archivedCount };
  }, [
    allMachineRows,
    myComputers.computers,
    primaryDescriptor,
    runtimeById,
    signInConnections,
    thinHands,
  ]);
}

/**
 * The short-lived connections a plan's sign-in opens through at the personal
 * cloud session (`useCloudSession.ts`) are never computers of the person.
 */
export function withoutSignInConnections<Row extends { readonly environmentId?: string | null }>(
  rows: readonly Row[],
  signInConnections: readonly string[],
): readonly Row[] {
  if (signInConnections.length === 0) return rows;
  return rows.filter((row) => !row.environmentId || !signInConnections.includes(row.environmentId));
}

/**
 * The old way (`cloudSession.logic.ts`, `legacy`): the machines that keep the
 * account's AI sign-ins (`isHarnessHost`, or a `token-vm` / `sterile-token`
 * name) are part of the account's base, not one of the person's computers:
 * Home, Settings and pickers never list them. Components use
 * `useInvisibleBaseHost`, which drops the name rule on the new way.
 */
export function isInvisibleBaseHost(computer: {
  readonly name: string;
  readonly isHarnessHost?: boolean | undefined;
}): boolean {
  if (computer.isHarnessHost) return true;
  const lower = computer.name.toLowerCase();
  return lower.includes("token-vm") || lower.includes("sterile-token");
}

/**
 * Built-in places a task can run that aren't one of the person's computers.
 * To the person all are the account's own cloud: "Uno cloud" — including
 * `token-vm`, the personal cloud session an AI plan's tasks go to.
 */
export const UNO_CLOUD_LABEL = "Uno cloud";

export const BUILTIN_HANDS: readonly { readonly id: string; readonly label: string }[] = [
  { id: "ephemeral", label: UNO_CLOUD_LABEL },
  { id: "spark", label: UNO_CLOUD_LABEL },
  { id: "token-vm", label: UNO_CLOUD_LABEL },
];

/**
 * `ephemeral` / `spark` → Uno cloud, `computer:<id>` → the computer's name
 * when known (by id, environment or box number), else `Computer <id>`. Never
 * the raw `computer:` prefix.
 */
export function handLabel(
  hand: string | null | undefined,
  computers: readonly Pick<ConnectedComputer, "id" | "name" | "environmentId" | "boxId">[] = [],
): string {
  if (!hand) return UNO_CLOUD_LABEL;
  if (hand === "*") return "Any computer";
  const builtin = BUILTIN_HANDS.find((item) => item.id === hand || `computer:${item.id}` === hand);
  if (builtin) return builtin.label;
  const ref = hand.startsWith("computer:") ? hand.slice("computer:".length) : hand;
  const match = computers.find(
    (comp) =>
      comp.id === ref ||
      comp.environmentId === ref ||
      (comp.boxId !== null && comp.boxId !== undefined && String(comp.boxId) === ref),
  );
  if (match) return match.name;
  return /^\d+$/.test(ref) ? `Computer ${ref}` : ref;
}

/** `computer:<id>` for a connected computer (its box number when it is an Uno box). */
export function handIdForComputer(comp: Pick<ConnectedComputer, "id" | "boxId">): string {
  return comp.boxId !== null && comp.boxId !== undefined
    ? `computer:${comp.boxId}`
    : `computer:${comp.id}`;
}
