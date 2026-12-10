import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { resolveSelfUpdateView, type SelfUpdateStatus } from "../selfUpdate/selfUpdate";
import { resolveStaleBundleNotice, switchReloadUrl, type StaleBundlePage } from "../staleBundle";
import { resolveServerConfigVersionMismatch } from "../versionSkew";
import {
  buildThinConnectCommand,
  evaluateHandProtocolCompatibility,
  HAND_PROTOCOL_V1,
  isHandProtocolCompatible,
  normalizeComputerHandStatus,
  parseHandProtocol,
  shouldSuppressVersionMismatchBanner,
} from "./handProtocol";

describe("handProtocol", () => {
  it("parses and validates hand_protocol_v1", () => {
    expect(parseHandProtocol("hand_protocol_v1")).toEqual({
      raw: "hand_protocol_v1",
      major: 1,
    });
    expect(parseHandProtocol("  HAND_PROTOCOL_V2  ")).toEqual({
      raw: "hand_protocol_v2",
      major: 2,
    });
    expect(parseHandProtocol("invalid")).toBeNull();
    expect(isHandProtocolCompatible(HAND_PROTOCOL_V1)).toBe(true);
    expect(isHandProtocolCompatible("hand_protocol_v0")).toBe(false);
    expect(isHandProtocolCompatible("hand_protocol_v2")).toBe(false);
  });

  it("treats compatible hand_protocol_v1 as fully decoupled from client version", () => {
    const result = evaluateHandProtocolCompatibility({
      handProtocol: HAND_PROTOCOL_V1,
      serverVersion: "0.0.190",
      clientVersion: "0.0.205",
      cloudBotMode: true,
    });
    expect(result).toEqual({
      status: "compatible",
      compatible: true,
      requiresUpdate: false,
      protocol: "hand_protocol_v1",
      badgeLabel: "hand_protocol_v1",
      warning: null,
    });
    expect(shouldSuppressVersionMismatchBanner({ handProtocol: HAND_PROTOCOL_V1 })).toBe(true);
  });

  it("warns only when the hand protocol itself is incompatible", () => {
    const older = evaluateHandProtocolCompatibility({
      handProtocol: "hand_protocol_v0",
      serverVersion: "0.0.205",
      clientVersion: "0.0.205",
    });
    expect(older.compatible).toBe(false);
    expect(older.requiresUpdate).toBe(true);
    // Human wording only: no protocol ids or package names in the UI text.
    expect(older.warning).toContain("Update the Uno connector");
    expect(older.warning).not.toContain("hand_protocol");

    const newer = evaluateHandProtocolCompatibility({
      handProtocol: "hand_protocol_v2",
      serverVersion: "0.0.205",
      clientVersion: "0.0.205",
    });
    expect(newer.compatible).toBe(false);
    expect(newer.requiresUpdate).toBe(true);
    expect(newer.warning).toContain("Update Uno Work");
    expect(shouldSuppressVersionMismatchBanner({ handProtocol: "hand_protocol_v2" })).toBe(false);
  });

  it("builds 1-command connect snippets for curl and CLI including harness host mode", () => {
    const curlCmd = buildThinConnectCommand({
      name: "contabo-eu",
      token: "tok_123",
      mode: "curl",
    });
    expect(curlCmd).toContain("curl -fsSL https://get.uno.place/connect.sh | sh -s --");
    expect(curlCmd).toContain("--name contabo-eu");
    expect(curlCmd).toContain("--protocol hand_protocol_v1");
    expect(curlCmd).toContain("--token tok_123");

    const harnessCmd = buildThinConnectCommand({
      name: "harness box!",
      token: "tok_456",
      mode: "cli",
      harnessHost: true,
    });
    expect(harnessCmd).toBe(
      "uno connect --name harness-box --protocol hand_protocol_v1 --token tok_456 --role harness-host --no-local-exec",
    );
  });

  it("normalizes machine statuses into online / idle / offline", () => {
    expect(normalizeComputerHandStatus("online")).toBe("online");
    expect(normalizeComputerHandStatus("sleeping")).toBe("idle");
    expect(normalizeComputerHandStatus("idle")).toBe("idle");
    expect(normalizeComputerHandStatus("offline")).toBe("offline");
    expect(normalizeComputerHandStatus("unknown")).toBe("offline");
  });
});

describe("client/server version decoupling in Uno Work 2.0", () => {
  const browserOnWork: StaleBundlePage = {
    onWorkProxyHost: true,
    isElectron: false,
    isLite: false,
    bundleVersion: "0.0.205",
  };

  it("suppresses versionSkew drift when environment speaks hand_protocol_v1 or cloud mode is enabled", () => {
    expect(
      resolveServerConfigVersionMismatch({
        environment: {
          environmentId: EnvironmentId.make("vps-1"),
          label: "Contabo VPS",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "0.0.190",
          handProtocol: "hand_protocol_v1",
          capabilities: { repositoryIdentity: true },
        },
      }),
    ).toBeNull();

    expect(
      resolveServerConfigVersionMismatch(
        {
          environment: {
            environmentId: EnvironmentId.make("vps-2"),
            label: "Legacy VPS",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "0.0.190",
            capabilities: { repositoryIdentity: true },
          },
        },
        { decoupledClientServer: true },
      ),
    ).toBeNull();
  });

  it("flags versionSkew when handProtocol is genuinely incompatible", () => {
    const mismatch = resolveServerConfigVersionMismatch({
      environment: {
        environmentId: EnvironmentId.make("vps-bad"),
        label: "Old Protocol VPS",
        platform: { os: "linux", arch: "x64" },
        serverVersion: "0.0.205",
        handProtocol: "hand_protocol_v0",
        capabilities: { repositoryIdentity: true },
      },
    });
    expect(mismatch).toMatchObject({
      protocolIncompatible: true,
      handProtocol: "hand_protocol_v0",
    });
  });

  it("suppresses staleBundle reload and banner for hand_protocol_v1 or Uno Work 2.0 cloud mode", () => {
    const thinVps = {
      environmentId: "env-vps",
      isPrimary: false,
      unoBoxId: 2507,
      serverVersion: "0.0.198",
      handProtocol: "hand_protocol_v1",
    } as const;

    expect(switchReloadUrl(browserOnWork, thinVps)).toBeNull();
    expect(resolveStaleBundleNotice(browserOnWork, thinVps)).toBeNull();

    // Cloud bot mode suppresses release-mismatch banners on legacy VPS too.
    expect(
      resolveStaleBundleNotice(
        { ...browserOnWork, cloudBotMode: true },
        {
          environmentId: "env-legacy",
          isPrimary: true,
          unoBoxId: 395,
          serverVersion: "0.0.198",
        },
      ),
    ).toBeNull();

    // Real protocol incompatibility STILL triggers a warning banner.
    expect(
      resolveStaleBundleNotice(
        { ...browserOnWork, cloudBotMode: true },
        { ...thinVps, handProtocol: "hand_protocol_v2" },
      ),
    ).toMatchObject({
      kind: "protocol_incompatible",
      handProtocol: "hand_protocol_v2",
    });
  });

  it("suppresses SelfUpdate 'available' nag banner for thin hands while keeping protocol alerts", () => {
    const availableStatus: SelfUpdateStatus = {
      supported: true,
      canUpdate: true,
      currentVersion: "0.0.198",
      latestVersion: "0.0.205",
      available: true,
      state: "idle",
      step: null,
      error: null,
      fromVersion: null,
      toVersion: null,
      rolledBack: false,
      startedAt: null,
      finishedAt: null,
    };

    expect(
      resolveSelfUpdateView({
        status: availableStatus,
        clientVersion: "0.0.205",
        now: Date.now(),
        pageLoadedAt: Date.now() - 60_000,
        handProtocol: "hand_protocol_v1",
      }),
    ).toBeNull();

    expect(
      resolveSelfUpdateView({
        status: availableStatus,
        clientVersion: "0.0.205",
        now: Date.now(),
        pageLoadedAt: Date.now() - 60_000,
        cloudBotMode: true,
      }),
    ).toBeNull();

    expect(
      resolveSelfUpdateView({
        status: availableStatus,
        clientVersion: "0.0.205",
        now: Date.now(),
        pageLoadedAt: Date.now() - 60_000,
        handProtocol: "hand_protocol_v0",
      }),
    ).toMatchObject({
      kind: "protocol_incompatible",
      protocol: "hand_protocol_v0",
    });
  });
});
