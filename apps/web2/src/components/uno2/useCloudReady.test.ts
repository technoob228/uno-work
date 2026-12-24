import type { EnvironmentId, UnoBox } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import type { SelfUpdateStatus } from "../../selfUpdate/selfUpdate";
import { isInvisibleBaseHost } from "../../uno2/baseHost.logic";
import type { WorkComputerPolicyRecord } from "../../uno2/workComputersPolicy";
import type { MachineRow } from "../settings/machineRows";
import { openOwnComputer } from "./accessCard.logic";
import { allowOwnComputer, makeCloudReady } from "./cloudReady.logic";
import {
  buildCloudReadySnapshots,
  type CloudReadyRuntime,
  createCloudReadyDeps,
} from "./useCloudReady";

const envId = (id: string) => id as EnvironmentId;

const box = (id: number, patch: Partial<UnoBox> = {}): UnoBox => ({
  id,
  name: `cloud-${id}`,
  status: "running",
  os: "ubuntu",
  ramMb: 4096,
  vcpu: 2,
  diskGb: 40,
  ssh: null,
  publicIp: null,
  internalIp: null,
  createdAt: "2026-12-01T00:00:00Z",
  sleepDeadlineAt: null,
  workMachine: true,
  lastActiveAt: "2026-12-20T00:00:00Z",
  ...patch,
});

const row = (patch: Partial<MachineRow> = {}): MachineRow => ({
  key: "env-cloud-1",
  environmentId: envId("env-cloud-1"),
  label: "cloud-1",
  kind: "uno_box",
  status: "online",
  detail: "",
  projects: [],
  box: box(1),
  inRegistry: true,
  isSavedConnection: true,
  isPrimary: false,
  isDefault: false,
  identity: {
    environmentId: envId("env-cloud-1"),
    label: "cloud-1",
    monogram: "C1",
    colorSlot: 0,
    isMonogramOverridden: false,
  },
  ...patch,
});

const status = (patch: Partial<SelfUpdateStatus> = {}): SelfUpdateStatus => ({
  supported: true,
  canUpdate: true,
  currentVersion: "0.0.230",
  latestVersion: "0.0.236",
  available: true,
  state: "idle",
  step: null,
  error: null,
  fromVersion: null,
  toVersion: null,
  rolledBack: false,
  startedAt: null,
  finishedAt: null,
  workingAgents: 0,
  waiting: null,
  ...patch,
});

const isBaseHost = (candidate: Parameters<typeof isInvisibleBaseHost>[0]) =>
  isInvisibleBaseHost(candidate, { byName: true });

describe("buildCloudReadySnapshots", () => {
  it("returns null when the account cloud list is not known here", () => {
    expect(
      buildCloudReadySnapshots({
        primaryEnvironmentId: null,
        cloud: { connected: true, error: null },
        machines: [row()],
        savedLastConnectedById: {},
        isBaseHost,
      }),
    ).toBeNull();
    expect(
      buildCloudReadySnapshots({
        primaryEnvironmentId: envId("env-mac"),
        cloud: { connected: false, error: null },
        machines: [row()],
        savedLastConnectedById: {},
        isBaseHost,
      }),
    ).toBeNull();
    expect(
      buildCloudReadySnapshots({
        primaryEnvironmentId: envId("env-mac"),
        cloud: { connected: true, error: "offline" },
        machines: [row()],
        savedLastConnectedById: {},
        isBaseHost,
      }),
    ).toBeNull();
  });

  it("keeps own cloud Work computers, flags archived and service hosts, and picks the main cloud", () => {
    const snapshots = buildCloudReadySnapshots({
      primaryEnvironmentId: envId("env-mac"),
      cloud: { connected: true, error: null },
      machines: [
        row({ key: "env-mac", environmentId: envId("env-mac"), kind: "computer", box: null, isPrimary: true }),
        row({ key: "env-ssh", environmentId: envId("env-ssh"), kind: "server", box: null }),
        row({ key: "box:2", environmentId: null, box: box(2, { workMachine: false }) }),
        row({ key: "box:3", environmentId: null, box: box(3, { status: "deleted" }) }),
        row({
          key: "box:4",
          environmentId: null,
          label: "old-archive",
          status: "offline",
          box: box(4, { status: "archived" }),
        }),
        row({
          key: "box:5",
          environmentId: envId("env-token"),
          label: "token-vm",
          box: box(5, { name: "token-vm", serviceHost: true }),
        }),
        row({
          key: "box:6",
          environmentId: null,
          label: "older-cloud",
          status: "sleeping",
          box: box(6, { status: "sleeping", lastActiveAt: "2026-12-10T00:00:00Z" }),
        }),
        row({
          key: "env-cloud-7",
          environmentId: envId("env-cloud-7"),
          label: "main-cloud",
          status: "sleeping",
          isDefault: true,
          box: box(7, { status: "sleeping", lastActiveAt: "2026-12-12T00:00:00Z" }),
        }),
      ],
      savedLastConnectedById: {},
      isBaseHost,
    });

    expect(snapshots).toEqual([
      expect.objectContaining({ id: "box:4", archived: true, own: true, main: false, canWake: false }),
      expect.objectContaining({ id: "box:5", archived: false, own: false, main: false }),
      expect.objectContaining({ id: "box:6", archived: false, own: true, online: false, canWake: true, main: false }),
      expect.objectContaining({ id: "env-cloud-7", archived: false, own: true, online: false, canWake: true, main: true }),
    ]);
  });
});

describe("createCloudReadyDeps", () => {
  const makeRuntime = (
    machines: readonly MachineRow[],
    patch: Partial<CloudReadyRuntime> = {},
  ) => {
    const fetchStatus = vi.fn(async (_id: EnvironmentId): Promise<SelfUpdateStatus | null> => status());
    const wakeBox = vi.fn(async () => envId("env-woken"));
    const updateWork = vi.fn(async (_id: EnvironmentId): Promise<"updated" | "waiting"> => "updated");
    const followWork = vi.fn(async (_id: EnvironmentId): Promise<"updated"> => "updated");
    const onStatusChanged = vi.fn();
    const onWork = vi.fn();
    const runtime: CloudReadyRuntime = {
      readSnapshot: () =>
        buildCloudReadySnapshots({
          primaryEnvironmentId: envId("env-mac"),
          cloud: { connected: true, error: null },
          machines,
          savedLastConnectedById: {},
          isBaseHost,
        }),
      fetchStatus,
      wakeBox,
      updateWork,
      followWork,
      onStatusChanged,
      onWork,
      ...patch,
    };
    return { runtime, fetchStatus, wakeBox, updateWork, followWork, onStatusChanged, onWork };
  };

  it("follows the order open -> update cloud -> tell bot", async () => {
    const order: string[] = [];
    const computer: WorkComputerPolicyRecord = {
      id: "7",
      name: "Laptop",
      botExecEnabled: false,
      botAllowedFolders: [],
      localPolicy: null,
    };
    const customUpdate = vi.fn(async () => {
      order.push("cloud");
      return "updated" as const;
    });
    const { runtime, onStatusChanged, onWork } = makeRuntime([row()], {
      updateWork: customUpdate,
    });

    const result = await allowOwnComputer({
      open: () =>
        openOwnComputer({ computerId: "7" }, ["~/work"], {
          list: async () => [computer],
          update: async () => {
            order.push("open");
          },
        }),
      readyCloud: () => makeCloudReady(createCloudReadyDeps(runtime)),
      tellBot: async () => {
        order.push("bot");
      },
    });

    expect(result).toEqual({ kind: "told", cloud: "updated" });
    expect(order).toEqual(["open", "cloud", "bot"]);
    expect(onWork).toHaveBeenCalled();
    expect(customUpdate).toHaveBeenCalledExactlyOnceWith(envId("env-cloud-1"));
    expect(onStatusChanged).toHaveBeenCalledExactlyOnceWith(envId("env-cloud-1"));
  });

  it("holds the bot on cloud update failure and retries without opening access again", async () => {
    const order: string[] = [];
    const computer: WorkComputerPolicyRecord = {
      id: "7",
      name: "Laptop",
      botExecEnabled: false,
      botAllowedFolders: [],
      localPolicy: null,
    };
    const updatePolicy = vi.fn(async () => {
      order.push("open");
    });
    const updateWork = vi
      .fn<CloudReadyRuntime["updateWork"]>()
      .mockRejectedValueOnce(new Error("restart failed"))
      .mockImplementationOnce(async () => {
        order.push("cloud-retry");
        return "updated";
      });
    const { runtime } = makeRuntime([row()], { updateWork });
    const tellBot = vi.fn(async () => {
      order.push("bot");
    });

    const first = await allowOwnComputer({
      open: () =>
        openOwnComputer({ computerId: "7" }, ["~/work"], {
          list: async () => [computer],
          update: updatePolicy,
        }),
      readyCloud: () => makeCloudReady(createCloudReadyDeps(runtime)),
      tellBot,
    });
    expect(first).toEqual({ kind: "held", cloud: "failed" });
    expect(updatePolicy).toHaveBeenCalledOnce();
    expect(tellBot).not.toHaveBeenCalled();

    const retry = await allowOwnComputer({
      readyCloud: () => makeCloudReady(createCloudReadyDeps(runtime)),
      tellBot,
    });
    expect(retry).toEqual({ kind: "told", cloud: "updated" });
    expect(updatePolicy).toHaveBeenCalledOnce();
    expect(tellBot).toHaveBeenCalledOnce();
    expect(order).toEqual(["open", "cloud-retry", "bot"]);
  });

  it("wakes an asleep main cloud, reads its status, and updates it when old", async () => {
    const asleepRow = row({
      key: "box:9",
      environmentId: null,
      label: "sleepy-cloud",
      status: "sleeping",
      box: box(9, { status: "sleeping" }),
    });
    const { runtime, wakeBox, updateWork, onStatusChanged } = makeRuntime([asleepRow]);

    const outcome = await makeCloudReady(createCloudReadyDeps(runtime));
    expect(outcome).toBe("updated");
    expect(wakeBox).toHaveBeenCalledExactlyOnceWith({ boxId: 9, label: "sleepy-cloud" });
    expect(updateWork).toHaveBeenCalledExactlyOnceWith(envId("env-woken"));
    expect(onStatusChanged).toHaveBeenCalledExactlyOnceWith(envId("env-woken"));
  });

  it("follows an already running update instead of starting a second one", async () => {
    const { runtime, updateWork, followWork, onStatusChanged } = makeRuntime([row()], {
      fetchStatus: vi.fn(async () => status({ state: "updating", step: "Installing" })),
    });

    const outcome = await makeCloudReady(createCloudReadyDeps(runtime));
    expect(outcome).toBe("updated");
    expect(followWork).toHaveBeenCalledExactlyOnceWith(envId("env-cloud-1"));
    expect(updateWork).not.toHaveBeenCalled();
    expect(onStatusChanged).toHaveBeenCalledExactlyOnceWith(envId("env-cloud-1"));
  });

  it("does not query archived or service clouds", async () => {
    const { runtime, fetchStatus } = makeRuntime([
      row({
        key: "env-service",
        environmentId: envId("env-service"),
        label: "token-vm",
        box: box(2, { name: "token-vm", serviceHost: true }),
      }),
      row({
        key: "env-archived",
        environmentId: envId("env-archived"),
        label: "old",
        box: box(3, { status: "archived" }),
      }),
    ]);

    const outcome = await makeCloudReady(createCloudReadyDeps(runtime));
    expect(outcome).toBe("no_cloud");
    expect(fetchStatus).not.toHaveBeenCalled();
  });
});
