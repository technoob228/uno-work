import { describe, expect, it } from "vitest";

import {
  createInitialDesktopUpdateState,
  isUpdateReady,
  reduceDesktopUpdateStateOnCheckFailure,
  reduceDesktopUpdateStateOnCheckStart,
  reduceDesktopUpdateStateOnDownloadComplete,
  reduceDesktopUpdateStateOnDownloadFailure,
  reduceDesktopUpdateStateOnDownloadProgress,
  reduceDesktopUpdateStateOnDownloadStart,
  reduceDesktopUpdateStateOnInstallFailure,
  reduceDesktopUpdateStateOnNoUpdate,
  reduceDesktopUpdateStateOnUpdateAvailable,
  shouldReplaceReadyUpdate,
} from "./updateMachine.ts";

const runtimeInfo = {
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
} as const;

describe("updateMachine", () => {
  it("clears transient errors when a check starts", () => {
    const state = reduceDesktopUpdateStateOnCheckStart(
      {
        ...createInitialDesktopUpdateState("1.0.0", runtimeInfo, "latest"),
        enabled: true,
        status: "error",
        message: "network",
        errorContext: "check",
        canRetry: true,
      },
      "2026-03-04T00:00:00.000Z",
    );

    expect(state.status).toBe("checking");
    expect(state.message).toBeNull();
    expect(state.errorContext).toBeNull();
    expect(state.canRetry).toBe(false);
  });

  it("records a check failure without exposing an action", () => {
    const state = reduceDesktopUpdateStateOnCheckFailure(
      {
        ...createInitialDesktopUpdateState("1.0.0", runtimeInfo, "latest"),
        enabled: true,
        status: "checking",
      },
      "network unavailable",
      "2026-03-04T00:00:00.000Z",
    );

    expect(state.status).toBe("error");
    expect(state.errorContext).toBe("check");
    expect(state.canRetry).toBe(true);
  });

  it("preserves available version on download failure for retry", () => {
    const state = reduceDesktopUpdateStateOnDownloadFailure(
      {
        ...createInitialDesktopUpdateState("1.0.0", runtimeInfo, "latest"),
        enabled: true,
        status: "downloading",
        availableVersion: "1.1.0",
        downloadPercent: 43,
      },
      "checksum mismatch",
    );

    expect(state.status).toBe("available");
    expect(state.availableVersion).toBe("1.1.0");
    expect(state.errorContext).toBe("download");
    expect(state.canRetry).toBe(true);
  });

  it("transitions to downloaded and then preserves install retry state", () => {
    const downloaded = reduceDesktopUpdateStateOnDownloadComplete(
      {
        ...createInitialDesktopUpdateState("1.0.0", runtimeInfo, "latest"),
        enabled: true,
        status: "downloading",
        availableVersion: "1.1.0",
      },
      "1.1.0",
    );
    const failedInstall = reduceDesktopUpdateStateOnInstallFailure(
      downloaded,
      "backend shutdown timed out",
    );

    expect(downloaded.status).toBe("downloaded");
    expect(downloaded.downloadedVersion).toBe("1.1.0");
    expect(failedInstall.status).toBe("downloaded");
    expect(failedInstall.errorContext).toBe("install");
    expect(failedInstall.canRetry).toBe(true);
  });

  it("clears stale download state when no update is available", () => {
    const state = reduceDesktopUpdateStateOnNoUpdate(
      {
        ...createInitialDesktopUpdateState("1.0.0", runtimeInfo, "latest"),
        enabled: true,
        status: "error",
        availableVersion: "1.1.0",
        downloadedVersion: "1.1.0",
        message: "old failure",
        errorContext: "download",
        canRetry: true,
      },
      "2026-03-04T00:00:00.000Z",
    );

    expect(state.status).toBe("up-to-date");
    expect(state.availableVersion).toBeNull();
    expect(state.downloadedVersion).toBeNull();
    expect(state.message).toBeNull();
    expect(state.errorContext).toBeNull();
  });

  it("tracks available, download start, and progress cleanly", () => {
    const available = reduceDesktopUpdateStateOnUpdateAvailable(
      {
        ...createInitialDesktopUpdateState("1.0.0", runtimeInfo, "latest"),
        enabled: true,
        status: "checking",
      },
      "1.1.0",
      "2026-03-04T00:00:00.000Z",
    );
    const downloading = reduceDesktopUpdateStateOnDownloadStart(available);
    const progress = reduceDesktopUpdateStateOnDownloadProgress(downloading, 55.5);

    expect(available.status).toBe("available");
    expect(available.channel).toBe("latest");
    expect(downloading.status).toBe("downloading");
    expect(downloading.downloadPercent).toBe(0);
    expect(progress.downloadPercent).toBe(55.5);
    expect(progress.errorContext).toBeNull();
  });
});

describe("an update that is downloaded and waits for a restart", () => {
  const checkedAt = "2026-12-25T04:00:00.000Z";
  const initial = {
    ...createInitialDesktopUpdateState("0.0.239", runtimeInfo, "latest"),
    enabled: true,
  };
  const ready = reduceDesktopUpdateStateOnDownloadComplete(initial, "0.0.240");
  /** Everything a window draws the restart button from. */
  const stillReady = { ...ready, checkedAt };

  it("is replaced by a newer version only", () => {
    expect(isUpdateReady(ready)).toBe(true);
    expect(shouldReplaceReadyUpdate(ready, "0.0.242")).toBe(true);
    expect(shouldReplaceReadyUpdate(ready, "0.1.0")).toBe(true);
    // The updater compares with 0.0.239, which runs, and offers 0.0.240 again.
    expect(shouldReplaceReadyUpdate(ready, "0.0.240")).toBe(false);
    // The feed was turned back.
    expect(shouldReplaceReadyUpdate(ready, "0.0.239")).toBe(false);
    expect(shouldReplaceReadyUpdate(ready, "0.0.99")).toBe(false);
    expect(shouldReplaceReadyUpdate(ready, "0.0.243-nightly.20261225.1")).toBe(false);
    expect(shouldReplaceReadyUpdate(initial, "0.0.242")).toBe(false);
  });

  it("compares nightlies by their date", () => {
    const nightly = reduceDesktopUpdateStateOnDownloadComplete(
      { ...initial, channel: "nightly" },
      "0.0.240-nightly.20261224.9",
    );
    expect(shouldReplaceReadyUpdate(nightly, "0.0.240-nightly.20261224.10")).toBe(true);
    expect(shouldReplaceReadyUpdate(nightly, "0.0.240-nightly.20261223.11")).toBe(false);
  });

  it("does not blink while a check goes on", () => {
    expect(reduceDesktopUpdateStateOnCheckStart(ready, checkedAt)).toBe(ready);
  });

  it("stays when the check finds a version, none, or no network", () => {
    expect(reduceDesktopUpdateStateOnUpdateAvailable(ready, "0.0.242", checkedAt)).toEqual(
      stillReady,
    );
    expect(reduceDesktopUpdateStateOnNoUpdate(ready, checkedAt)).toEqual(stillReady);
    expect(
      reduceDesktopUpdateStateOnCheckFailure(ready, "net::ERR_INTERNET_DISCONNECTED", checkedAt),
    ).toEqual(stillReady);
  });

  it("stays while the newer one downloads and when that breaks off", () => {
    expect(reduceDesktopUpdateStateOnDownloadProgress(ready, 40)).toBe(ready);
    expect(reduceDesktopUpdateStateOnDownloadFailure(ready, "connection lost")).toBe(ready);
  });

  it("becomes the newer one when that is downloaded whole", () => {
    const next = reduceDesktopUpdateStateOnDownloadComplete(ready, "0.0.242");
    expect(next.status).toBe("downloaded");
    expect(next.downloadedVersion).toBe("0.0.242");
    expect(shouldReplaceReadyUpdate(next, "0.0.240")).toBe(false);
  });

  it("keeps the reason of a restart that failed", () => {
    const failed = reduceDesktopUpdateStateOnInstallFailure(ready, "disk is read-only");
    expect(reduceDesktopUpdateStateOnCheckStart(failed, checkedAt).message).toBe(
      "disk is read-only",
    );
    expect(shouldReplaceReadyUpdate(failed, "0.0.242")).toBe(true);
  });
});
