/**
 * Parsers for Uno control-plane payloads, plus the one HTTP helper every
 * control-plane call goes through.
 *
 * Kept free of Effect so the same functions serve the Effect-based
 * `UnoCloudService` and the Promise-based provisioning job, and so they can be
 * unit-tested against recorded payloads without a runtime.
 */
import type { UnoBox, UnoBoxConnection, UnoMachineClass } from "@t3tools/contracts";

export function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

/** Console `class`: "standard" | "performance"; anything else is unknown (null). */
export function parseUnoMachineClass(value: unknown): UnoMachineClass | null {
  return value === "standard" || value === "performance" ? value : null;
}

export function parseUnoBox(raw: unknown): UnoBox | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asNumber(record["id"], -1);
  if (id < 0) return null;
  return {
    id,
    name: asString(record["name"]) || `box-${id}`,
    status: asString(record["status"]) || "unknown",
    os: asString(record["os"]),
    ramMb: asNumber(record["ram_mb"]),
    vcpu: asNumber(record["vcpu"]),
    diskGb: asNumber(record["disk_gb"]),
    ssh: asNullableString(record["ssh"]),
    publicIp: asNullableString(record["public_ip"]),
    internalIp: asNullableString(record["internal_ip"]),
    createdAt: asNullableString(record["created_at"]),
    sleepDeadlineAt: asNullableString(record["sleep_deadline_at"]),
    hostname: asNullableString(record["hostname"]),
    url: asNullableString(record["url"]),
    workMachine: record["work_machine"] === true || record["role"] === "work",
    ...withMachineClass(record["class"]),
    ...withEconomyMeta(record),
    ...(isServiceHostRecord(record) ? { serviceHost: true } : {}),
  };
}

/** Console box roles of the account's own service machines (token VM and task hands). */
const SERVICE_HOST_ROLES: ReadonlySet<string> = new Set(["harness", "harness_hands"]);

/**
 * The account's own service machine — the token VM where AI plans sign in, or
 * a task's hands — by the console's own marks (`role`, `host_kind`), never by
 * name. Such a box is not one of the person's computers.
 */
export function isServiceHostRecord(record: Record<string, unknown>): boolean {
  const role = record["role"];
  return (
    (typeof role === "string" && SERVICE_HOST_ROLES.has(role)) || record["host_kind"] === "token_vm"
  );
}

/** `economy.last_active_at` and whether auto-sleep is explicitly off (`alwaysOn`). */
function withEconomyMeta(record: Record<string, unknown>): {
  lastActiveAt?: string;
  alwaysOn?: boolean;
} {
  const economy = asRecord(record["economy"]);
  if (!economy) return {};
  const at = asNullableString(economy["last_active_at"]);
  const alwaysOn = economy["enabled"] === false && economy["locked"] !== true;
  return {
    ...(at ? { lastActiveAt: at } : {}),
    ...(alwaysOn ? { alwaysOn: true } : {}),
  };
}

function withMachineClass(value: unknown): { machineClass?: UnoMachineClass } {
  const machineClass = parseUnoMachineClass(value);
  return machineClass ? { machineClass } : {};
}

/**
 * Accepts both `{ boxes: [...] }` (list endpoint) and a bare array; anything
 * that is not a box is dropped rather than failing the whole list.
 */
export function parseUnoBoxList(raw: unknown): ReadonlyArray<UnoBox> {
  const list = Array.isArray(raw) ? raw : (asRecord(raw)?.["boxes"] ?? []);
  if (!Array.isArray(list)) return [];
  return list.map(parseUnoBox).filter((box): box is UnoBox => box !== null);
}

/**
 * `POST /api/v1/boxes/{id}/work/session` answers `{ url, hostname, expires_at }`.
 * Null when there is no usable pairing URL — the caller decides whether that
 * is a retryable "daemon not up yet" or a hard failure.
 */
export function parseUnoBoxConnection(raw: unknown, boxId: number): UnoBoxConnection | null {
  const record = asRecord(raw);
  if (!record) return null;
  const url = asString(record["url"]);
  if (url.length === 0) return null;
  return {
    boxId,
    url,
    hostname: asString(record["hostname"]),
    expiresAt: asNullableString(record["expires_at"]),
  };
}

/** Account Compute Pool snapshot from `GET /api/v1/compute/pool`. */
export interface UnoComputePoolState {
  readonly plan: string;
  readonly monthlyPoolCuHours: number;
  readonly alwaysOnReservedCuHours: number;
  readonly ephemeralUsedCuHours: number;
  readonly freeCuHours: number;
  readonly ephemeralRunning: number;
  readonly runningInstantCu: number;
  readonly ephemeralConcurrencyCap: number;
  readonly planConcurrencyUnlimited: boolean;
  readonly maxConcurrentInstantVms: number;
  readonly overdraftEnabled: boolean;
  readonly balanceUsd: number;
}

export interface UnoSubscriptionPlanMax {
  readonly ramMb: number;
  readonly vcpu: number;
  readonly diskGb: number;
}

/** Parse plan box size limits directly from `GET /api/v1/box-subscription`. */
export function parseSubscriptionPlanMax(raw: unknown): UnoSubscriptionPlanMax | null {
  const sub = asRecord(raw);
  const limits = asRecord(sub?.["plan_limits"]);
  const maxBox = asRecord(limits?.["max_box"]);
  const ramMb = asNumber(maxBox?.["ram_mb"], 0);
  const vcpu = asNumber(maxBox?.["vcpu"], 0);
  const diskGb = asNumber(limits?.["disk_gb"], 0);
  if (ramMb <= 0 || vcpu <= 0 || diskGb <= 0) return null;
  return { ramMb, vcpu, diskGb };
}

export function parseUnoComputePool(raw: unknown): UnoComputePoolState | null {
  const record = asRecord(raw);
  if (!record) return null;
  if (
    typeof record["monthly_pool_cu_hours"] !== "number" &&
    typeof record["free_cu_hours"] !== "number"
  ) {
    return null;
  }
  return {
    plan: asString(record["plan"]),
    monthlyPoolCuHours: asNumber(record["monthly_pool_cu_hours"]),
    alwaysOnReservedCuHours: asNumber(record["always_on_reserved_cu_hours"]),
    ephemeralUsedCuHours: asNumber(record["ephemeral_used_cu_hours"]),
    freeCuHours: asNumber(record["free_cu_hours"]),
    ephemeralRunning: asNumber(record["ephemeral_running"]),
    runningInstantCu: asNumber(record["running_instant_cu"]),
    ephemeralConcurrencyCap: asNumber(record["ephemeral_concurrency_cap"]),
    planConcurrencyUnlimited: record["plan_concurrency_unlimited"] === true,
    maxConcurrentInstantVms: asNumber(record["max_concurrent_instant_vms"]),
    overdraftEnabled: record["overdraft_enabled"] === true,
    balanceUsd: asNumber(record["balance_usd"]),
  };
}

/** Same CU formula as backend `computepool.CalcCU`: 0.25 (<=256 MB), 0.50 (<=512 MB), else max(vCPU, ceil(RAM/1024)). */
export function calcComputePoolCU(vcpu: number, ramMb: number): number {
  const safeVcpu = vcpu < 1 ? 1 : vcpu;
  if (ramMb > 0 && ramMb <= 256 && safeVcpu <= 1) return 0.25;
  if (ramMb > 256 && ramMb <= 512 && safeVcpu <= 1) return 0.5;
  const ramCu = ramMb > 0 ? Math.max(1, Math.ceil(ramMb / 1024)) : 1;
  return Math.max(safeVcpu, ramCu);
}

/** 15-minute burst runway (0.25 h), matching backend `computepool.BurstBudgetWindowHours`. */
const POOL_BURST_WINDOW_HOURS = 0.25;

export interface ComputePoolCreateAssessment {
  readonly fitsInPaidPool: boolean;
  readonly reason?: string;
}

/**
 * Checks whether creating a computer of the requested shape fits strictly
 * within the account's already-paid Compute Pool and plan limits (no overdraft,
 * no extra purchases). Returns `fitsInPaidPool: false` whenever pool state is
 * missing or headroom is insufficient, so the caller fails safe and asks Allow.
 */
export function assessComputePoolCreate(input: {
  readonly pool: UnoComputePoolState | null;
  readonly planMax?: {
    readonly ramMb: number;
    readonly vcpu: number;
    readonly diskGb: number;
  } | null;
  readonly ramMb: number;
  readonly vcpu: number;
  readonly diskGb: number;
}): ComputePoolCreateAssessment {
  const { pool, planMax, ramMb, vcpu, diskGb } = input;
  if (!planMax) {
    return {
      fitsInPaidPool: false,
      reason: "Could not verify your plan size limits; needs your approval.",
    };
  }
  if (ramMb > planMax.ramMb || vcpu > planMax.vcpu || diskGb > planMax.diskGb) {
    return {
      fitsInPaidPool: false,
      reason: `Requested size (${ramMb} MB RAM, ${vcpu} vCPU, ${diskGb} GB disk) exceeds your plan limit (${planMax.ramMb} MB, ${planMax.vcpu} vCPU, ${planMax.diskGb} GB).`,
    };
  }
  if (!pool) {
    return {
      fitsInPaidPool: false,
      reason: "Could not verify Compute Pool headroom; needs your approval.",
    };
  }
  if (pool.ephemeralConcurrencyCap <= 0 || pool.ephemeralRunning >= pool.ephemeralConcurrencyCap) {
    return {
      fitsInPaidPool: false,
      reason: `Compute Pool concurrency limit reached (${pool.ephemeralRunning}/${pool.ephemeralConcurrencyCap} running).`,
    };
  }
  const requestedCu = calcComputePoolCU(vcpu, ramMb);
  const runningInstantCu = Math.max(0, pool.runningInstantCu ?? 0);
  const minNeededCuHours = pool.planConcurrencyUnlimited
    ? (runningInstantCu + requestedCu) * POOL_BURST_WINDOW_HOURS
    : 0;
  if (pool.freeCuHours <= 0 || pool.freeCuHours + 1e-9 < minNeededCuHours) {
    return {
      fitsInPaidPool: false,
      reason: pool.overdraftEnabled
        ? `Included Compute Pool is exhausted (${pool.freeCuHours.toFixed(2)} CU-h free); creating this computer would use paid overdraft.`
        : `Included Compute Pool is exhausted (${pool.freeCuHours.toFixed(2)} CU-h free).`,
    };
  }
  return { fitsInPaidPool: true };
}

export interface UnoWorkImage {
  readonly id: number;
  readonly state: string;
}

/**
 * `GET /api/v1/work/image` answers `{ image_id, name, state, ... }` — the image
 * the control plane launches Uno Work machines from (`BOX_WORK_IMAGE_ID`).
 * Null for anything else, including the plain-text 404 of a control plane that
 * does not have the route yet.
 */
export function parseUnoWorkImage(raw: unknown): UnoWorkImage | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asNumber(record["image_id"], -1);
  if (!Number.isInteger(id) || id <= 0) return null;
  return { id, state: asString(record["state"]) };
}

/** HTTP status of a failed control-plane call, or null when it never got an answer. */
export function controlPlaneErrorStatus(cause: unknown): number | null {
  if (cause instanceof ControlPlaneHttpError) return cause.status;
  const message = cause instanceof Error ? cause.message : String(cause);
  const match = /^(?:HTTP )?(\d{3})\b/.exec(message);
  return match ? Number(match[1]) : null;
}

export class ControlPlaneHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ControlPlaneHttpError";
    this.status = status;
  }
}

/**
 * What the console answers while a computer boots or wakes:
 * `409 WORK_MACHINE_STARTING` with `Retry-After: 3`.
 */
export const WORK_MACHINE_STARTING_CODE = "WORK_MACHINE_STARTING";
export const WORK_MACHINE_STARTING_RETRY_MS = 3_000;
/** How long a "connect" waits for the computer before it gives up. */
export const WORK_MACHINE_STARTING_WAIT_MS = 60_000;
export const WORK_MACHINE_STILL_STARTING_MESSAGE =
  "The computer is still starting. Try again in a moment.";

export function isWorkMachineStartingError(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  return message.includes(WORK_MACHINE_STARTING_CODE);
}

/**
 * Connecting to a computer that was just created or woken: the console says
 * "still starting, retry shortly", so wait and ask again instead of showing
 * the person an error they would fix by pressing the same button. Any other
 * failure goes out at once; after the wait the person gets plain words.
 */
export async function retryWhileWorkMachineStarts<T>(
  call: () => Promise<T>,
  deps: {
    readonly sleep?: (ms: number) => Promise<void>;
    readonly now?: () => number;
  } = {},
): Promise<T> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const now = deps.now ?? Date.now;
  const deadline = now() + WORK_MACHINE_STARTING_WAIT_MS;
  for (;;) {
    try {
      return await call();
    } catch (cause) {
      if (!isWorkMachineStartingError(cause)) throw cause;
      if (now() + WORK_MACHINE_STARTING_RETRY_MS > deadline) {
        throw new Error(WORK_MACHINE_STILL_STARTING_MESSAGE, { cause });
      }
      await sleep(WORK_MACHINE_STARTING_RETRY_MS);
    }
  }
}
