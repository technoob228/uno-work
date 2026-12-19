import { describe, expect, it } from "vitest";

import {
  assessComputePoolCreate,
  calcComputePoolCU,
  parseSubscriptionPlanMax,
  parseUnoComputePool,
  type UnoComputePoolState,
} from "./unoCloud.ts";

const healthyPool = (overrides: Partial<UnoComputePoolState> = {}): UnoComputePoolState => ({
  plan: "plus",
  monthlyPoolCuHours: 200,
  alwaysOnReservedCuHours: 0,
  ephemeralUsedCuHours: 10,
  freeCuHours: 190,
  ephemeralRunning: 1,
  runningInstantCu: 1,
  ephemeralConcurrencyCap: 20,
  planConcurrencyUnlimited: true,
  maxConcurrentInstantVms: 20,
  overdraftEnabled: false,
  balanceUsd: 0,
  ...overrides,
});

const plusPlanMax = { ramMb: 8192, vcpu: 4, diskGb: 100 };

describe("parseUnoComputePool", () => {
  it("parses valid payload including running_instant_cu and rejects invalid payloads", () => {
    expect(parseUnoComputePool(null)).toBeNull();
    expect(parseUnoComputePool({})).toBeNull();
    const parsed = parseUnoComputePool({
      plan: "plus",
      monthly_pool_cu_hours: 200,
      always_on_reserved_cu_hours: 50,
      ephemeral_used_cu_hours: 10,
      free_cu_hours: 140,
      ephemeral_running: 2,
      running_instant_cu: 3.5,
      ephemeral_concurrency_cap: 20,
      plan_concurrency_unlimited: true,
      max_concurrent_instant_vms: 20,
      overdraft_enabled: true,
      balance_usd: 12.5,
    });
    expect(parsed).toEqual({
      plan: "plus",
      monthlyPoolCuHours: 200,
      alwaysOnReservedCuHours: 50,
      ephemeralUsedCuHours: 10,
      freeCuHours: 140,
      ephemeralRunning: 2,
      runningInstantCu: 3.5,
      ephemeralConcurrencyCap: 20,
      planConcurrencyUnlimited: true,
      maxConcurrentInstantVms: 20,
      overdraftEnabled: true,
      balanceUsd: 12.5,
    });
  });
});

describe("parseSubscriptionPlanMax", () => {
  it("reads plan_limits.max_box and disk_gb directly from box-subscription", () => {
    expect(
      parseSubscriptionPlanMax({
        plan: "plus",
        plan_limits: {
          max_box: { ram_mb: 8192, vcpu: 4 },
          disk_gb: 100,
        },
      }),
    ).toEqual({ ramMb: 8192, vcpu: 4, diskGb: 100 });
    expect(parseSubscriptionPlanMax(null)).toBeNull();
    expect(
      parseSubscriptionPlanMax({ plan_limits: { max_box: { ram_mb: 0, vcpu: 4 }, disk_gb: 100 } }),
    ).toBeNull();
  });
});

describe("assessComputePoolCreate", () => {
  it("fails closed when planMax is missing (Mac/desktop or resizeOptions error)", () => {
    const res = assessComputePoolCreate({
      pool: healthyPool(),
      planMax: null,
      ramMb: 2048,
      vcpu: 2,
      diskGb: 20,
    });
    expect(res.fitsInPaidPool).toBe(false);
    expect(res.reason).toContain("plan size limits");
  });

  it("accounts for runningInstantCu in the 15-minute burst budget", () => {
    // Requested 2 CU + already running 6 CU = 8 CU -> 15 min burst requires 2.0 CU-h.
    expect(calcComputePoolCU(2, 2048)).toBe(2);
    const tight = assessComputePoolCreate({
      pool: healthyPool({ freeCuHours: 1.5, runningInstantCu: 6 }),
      planMax: plusPlanMax,
      ramMb: 2048,
      vcpu: 2,
      diskGb: 20,
    });
    expect(tight.fitsInPaidPool).toBe(false);

    const enough = assessComputePoolCreate({
      pool: healthyPool({ freeCuHours: 2.0, runningInstantCu: 6 }),
      planMax: plusPlanMax,
      ramMb: 2048,
      vcpu: 2,
      diskGb: 20,
    });
    expect(enough.fitsInPaidPool).toBe(true);
  });

  it("allows in-pool shape within planMax and rejects oversize or missing pool", () => {
    expect(
      assessComputePoolCreate({
        pool: healthyPool(),
        planMax: plusPlanMax,
        ramMb: 4096,
        vcpu: 2,
        diskGb: 40,
      }).fitsInPaidPool,
    ).toBe(true);

    expect(
      assessComputePoolCreate({
        pool: healthyPool(),
        planMax: plusPlanMax,
        ramMb: 16384,
        vcpu: 2,
        diskGb: 40,
      }).fitsInPaidPool,
    ).toBe(false);

    expect(
      assessComputePoolCreate({
        pool: null,
        planMax: plusPlanMax,
        ramMb: 2048,
        vcpu: 2,
        diskGb: 20,
      }).fitsInPaidPool,
    ).toBe(false);
  });
});
