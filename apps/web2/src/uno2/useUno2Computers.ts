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
import { isInvisibleBaseHost } from "./baseHost.logic";
import { HAND_PROTOCOL_V1, normalizeComputerHandStatus } from "./handProtocol";
import { samplesOnly } from "./sampleData";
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
    detail: "Laptop",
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
 * Sample computers appear only in a `?demo=1` tab with no Uno account and no
 * real machines — never without `?demo=1` and never next to real computers.
 */
export function shouldShowSampleComputers(input: {
  readonly liveComputerCount: number;
  readonly accountConnected: boolean;
  readonly samplesOnly?: boolean;
}): boolean {
  const inSamples = input.samplesOnly ?? samplesOnly();
  return inSamples && input.liveComputerCount === 0 && !input.accountConnected;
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
 * Normalize a computer's display/Bonjour name or OS hostname into a comparable
 * stem so a macOS ComputerName ("Mikhail’s MacBook Air (2)") and LocalHostName
 * ("Mikhails-MacBook-Air" / "Mikhails-MacBook-Air.local") resolve to the same
 * physical machine when OS and arch also match.
 */
function parseComputerHostKey(name: string): {
  readonly base: string;
  readonly bonjourNum: string | null;
} {
  let cleaned = name
    .trim()
    .replace(/\.local$/i, "")
    .trim();
  const bonjourMatch = /\s*\((\d+)\)$/.exec(cleaned);
  const bonjourNum = bonjourMatch?.[1] ?? null;
  if (bonjourMatch) {
    cleaned = cleaned.slice(0, bonjourMatch.index).trim();
  }
  const base = cleaned
    .replace(/['’‘`´]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return { base, bonjourNum };
}

function normalizePlatformOs(os: string | null | undefined): string | null {
  const cleaned = os?.trim().toLowerCase() ?? "";
  if (!cleaned || cleaned === "unknown") return null;
  if (cleaned === "macos" || cleaned === "osx") return "darwin";
  return cleaned;
}

function normalizePlatformArch(arch: string | null | undefined): string | null {
  const cleaned = arch?.trim().toLowerCase() ?? "";
  if (!cleaned || cleaned === "other") return null;
  if (cleaned === "x86_64" || cleaned === "amd64") return "x64";
  if (cleaned === "aarch64") return "arm64";
  return cleaned;
}

export function computerHostNamesMatch(daemonName: string, localName: string): boolean {
  const a = parseComputerHostKey(daemonName);
  const b = parseComputerHostKey(localName);
  if (!a.base || !b.base) return false;
  if (a.base === b.base) return true;
  if (a.bonjourNum && b.base === `${a.base}-${a.bonjourNum}`) return true;
  if (b.bonjourNum && a.base === `${b.base}-${b.bonjourNum}`) return true;
  return false;
}

export interface DaemonComputerCandidate {
  readonly computer: ConnectedComputer;
  readonly os?: string | null | undefined;
  readonly arch?: string | null | undefined;
}

export interface LocalHelperComputerCandidate {
  readonly id: string;
  readonly name: string;
  readonly os: string;
  readonly arch: string;
  readonly online: boolean;
}

/**
 * Merge "My computers" local-helper entries into the daemon computers list
 * without duplicating the same physical laptop/desktop (e.g. macOS desktop
 * daemon "Mikhail’s MacBook Air (2)" + helper "Mikhails-MacBook-Air").
 * Only personal computer daemons (`kind === "mac"`) are eligible, and OS/arch
 * must agree whenever both sides report them.
 */
export function mergeLocalHelperComputers(
  daemonCandidates: readonly DaemonComputerCandidate[],
  localHelpers: readonly LocalHelperComputerCandidate[],
): ConnectedComputer[] {
  const out: ConnectedComputer[] = daemonCandidates.map((entry) => entry.computer);
  const seenIds = new Set<string>(out.map((comp) => comp.id));
  const claimedDaemonIndexes = new Set<number>();

  for (const local of localHelpers) {
    if (seenIds.has(local.id)) continue;
    const localOs = normalizePlatformOs(local.os);
    const localArch = normalizePlatformArch(local.arch);

    let matchIndex = -1;
    for (let i = 0; i < daemonCandidates.length; i += 1) {
      if (claimedDaemonIndexes.has(i)) continue;
      const candidate = daemonCandidates[i]!;
      if (candidate.computer.kind !== "mac") continue;
      const daemonOs = normalizePlatformOs(candidate.os);
      const daemonArch = normalizePlatformArch(candidate.arch);
      if (daemonOs && localOs && daemonOs !== localOs) continue;
      if (daemonArch && localArch && daemonArch !== localArch) continue;
      if (computerHostNamesMatch(candidate.computer.name, local.name)) {
        matchIndex = i;
        break;
      }
    }

    if (matchIndex !== -1) {
      claimedDaemonIndexes.add(matchIndex);
      seenIds.add(local.id);
      const existing = out[matchIndex]!;
      const aliasIds = existing.aliasIds ? [...existing.aliasIds, local.id] : [local.id];
      out[matchIndex] = {
        ...existing,
        aliasIds,
        helperComputerId: existing.helperComputerId ?? local.id,
        connectedViaHelper: true,
        ...(existing.status === "offline" && local.online ? { status: "online" as const } : {}),
      };
      continue;
    }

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
      helperComputerId: local.id,
      connectedViaHelper: true,
      source: "local-helper",
    });
  }

  return out;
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
    const daemonCandidates: DaemonComputerCandidate[] = [];

    for (const row of machineRows) {
      const envId = row.environmentId;
      const descriptor =
        envId && primaryDescriptor?.environmentId === envId
          ? primaryDescriptor
          : envId
            ? (runtimeById[envId]?.descriptor ?? runtimeById[envId]?.serverConfig?.environment)
            : null;
      const id = envId ?? row.key;
      daemonCandidates.push({
        computer: {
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
          ...(row.box?.serviceHost === true ? { serviceHost: true } : {}),
          ...(row.box?.alwaysOn === true ? { alwaysOn: true } : {}),
          source: "daemon",
        },
        os: descriptor?.platform?.os ?? null,
        arch: descriptor?.platform?.arch ?? null,
      });
    }

    const out = mergeLocalHelperComputers(daemonCandidates, myComputers.computers);
    const seenIds = new Set<string>(out.flatMap((comp) => [comp.id, ...(comp.aliasIds ?? [])]));

    for (const hand of thinHands) {
      if (seenIds.has(hand.id)) continue;
      seenIds.add(hand.id);
      out.push(hand);
    }

    if (
      shouldShowSampleComputers({
        liveComputerCount: out.length,
        accountConnected: accountTransport() !== "none",
        samplesOnly: samplesOnly(),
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
 * The account's own service machine (token VM), never one of the person's
 * computers — one rule for every list, in `baseHost.logic.ts`. Components
 * use `useInvisibleBaseHost` / `useVisibleComputers` (`baseHosts.ts`).
 */
export { isInvisibleBaseHost };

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
 * the raw `computer:` prefix. The account's service machine is Uno cloud too.
 */
export function handLabel(
  hand: string | null | undefined,
  computers: readonly Pick<
    ConnectedComputer,
    "id" | "name" | "environmentId" | "boxId" | "aliasIds" | "isHarnessHost" | "serviceHost"
  >[] = [],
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
      (comp.boxId !== null && comp.boxId !== undefined && String(comp.boxId) === ref) ||
      (comp.aliasIds?.includes(ref) ?? false),
  );
  if (match) return isInvisibleBaseHost(match) ? UNO_CLOUD_LABEL : match.name;
  return /^\d+$/.test(ref) ? `Computer ${ref}` : ref;
}

/** `computer:<id>` for a connected computer (its box number when it is an Uno box). */
export function handIdForComputer(comp: Pick<ConnectedComputer, "id" | "boxId">): string {
  return comp.boxId !== null && comp.boxId !== undefined
    ? `computer:${comp.boxId}`
    : `computer:${comp.id}`;
}

export type BotComputerCategory = "cloud" | "personal_mac" | "local_only";

const LOCAL_DAEMON_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Classify a computer for Bot Settings → Access → Computers:
 * - `"cloud"`: Uno cloud box (`boxId != null`) — selectable, saved as `computer:<boxId>`.
 * - `"personal_mac"`: Connected personal Mac (`My computers` / `uno-connect` helper, standalone or
 *   merged with the local app daemon) — explicit opt-in checkbox (OFF by default, never granted by `"*"`).
 * - `"local_only"`: Local app environment UUID with no cloud box and no helper — hidden from
 *   a bot's Access list and never saved (cloud bots cannot reach a raw local app UUID).
 */
export function classifyComputerForBot(
  comp: Pick<ConnectedComputer, "boxId" | "source" | "connectedViaHelper">,
): BotComputerCategory {
  if (comp.boxId !== null && comp.boxId !== undefined) return "cloud";
  if (comp.source === "local-helper" || comp.connectedViaHelper === true) return "personal_mac";
  return "local_only";
}

/**
 * The `allowed_computers` hand id for a bot, or `null` when this computer must
 * never be written into `allowed_computers` (local app UUID without a helper id).
 */
export function botHandIdForComputer(
  comp: Pick<
    ConnectedComputer,
    "id" | "boxId" | "source" | "connectedViaHelper" | "helperComputerId" | "aliasIds"
  >,
): string | null {
  const category = classifyComputerForBot(comp);
  if (category === "cloud") return `computer:${comp.boxId}`;
  if (category === "personal_mac") {
    const helperId =
      comp.helperComputerId?.trim() ||
      (comp.source === "local-helper" ? comp.id.trim() : comp.aliasIds?.[0]?.trim()) ||
      "";
    if (!helperId || LOCAL_DAEMON_UUID_RE.test(helperId)) return null;
    return helperId.startsWith("computer:") ? helperId : `computer:${helperId}`;
  }
  return null;
}
