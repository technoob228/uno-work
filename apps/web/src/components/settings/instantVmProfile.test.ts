import { BOT_PROTECTED_CONFIRMATION_CODE } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";
import {
  computeInstantVmBilledCu,
  describeInstantVmNetworkExit,
  formatTaskEnvironmentPassport,
  isBotProtectedConfirmationRequired,
  selectInstantVmProfile,
} from "./instantVmProfile";

describe("selectInstantVmProfile", () => {
  it("computes fractional CU below 1 GB and integer CU at 1 GB+", () => {
    expect(computeInstantVmBilledCu(256, 1)).toBe(0.25);
    expect(computeInstantVmBilledCu(512, 1)).toBe(0.5);
    expect(computeInstantVmBilledCu(1024, 1)).toBe(1);
    expect(computeInstantVmBilledCu(2048, 2)).toBe(2);
    expect(computeInstantVmBilledCu(4096, 4)).toBe(4);
  });

  it("auto-selects 512 MB for lightweight scripts and checks", () => {
    const profile = selectInstantVmProfile("Summarize this JSON file and format table");
    expect(profile.ramMb).toBe(512);
    expect(profile.vcpu).toBe(1);
    expect(profile.billedCu).toBe(0.5);
    expect(profile.tier).toBe("light");
  });

  it("auto-selects 1 GB for general coding/CLI tasks", () => {
    const profile = selectInstantVmProfile("Run python script to parse API results");
    expect(profile.ramMb).toBe(1024);
    expect(profile.vcpu).toBe(1);
    expect(profile.billedCu).toBe(1);
    expect(profile.tier).toBe("standard");
  });

  it("auto-selects 2 GB for builds and test suites", () => {
    const profile = selectInstantVmProfile("Run bun run test and typecheck across backend");
    expect(profile.ramMb).toBe(2048);
    expect(profile.vcpu).toBe(2);
    expect(profile.billedCu).toBe(2);
    expect(profile.tier).toBe("build");
  });

  it("auto-selects 4 GB for browser/playwright/heavy compilation tasks", () => {
    const profile = selectInstantVmProfile({
      description: "Capture Playwright Chromium screenshots of settings",
      needsBrowser: true,
    });
    expect(profile.ramMb).toBe(4096);
    expect(profile.vcpu).toBe(4);
    expect(profile.billedCu).toBe(4);
    expect(profile.tier).toBe("heavy");
  });

  it("honors explicit presets including custom project image", () => {
    expect(selectInstantVmProfile({ preset: "512mb" }).ramMb).toBe(512);
    expect(selectInstantVmProfile({ preset: "1gb" }).ramMb).toBe(1024);
    expect(selectInstantVmProfile({ preset: "2gb" }).ramMb).toBe(2048);
    expect(selectInstantVmProfile({ preset: "4gb" }).ramMb).toBe(4096);

    const custom = selectInstantVmProfile({
      preset: "custom_image",
      customImage: "uno-project-dev:latest",
    });
    expect(custom.tier).toBe("custom");
    expect(custom.customImage).toBe("uno-project-dev:latest");
    expect(custom.label).toContain("uno-project-dev:latest");
  });

  it("describes network exits cleanly", () => {
    expect(describeInstantVmNetworkExit("any").shortLabel).toBe("Fastest (any)");
    expect(describeInstantVmNetworkExit("account:clean-nl").label).toBe("Account exit (clean-nl)");
    expect(describeInstantVmNetworkExit("none").label).toBe("No internet (isolated)");
  });

  it("formats compact task environment passport for both Instant and Persistent VMs", () => {
    const instantProfile = selectInstantVmProfile({ preset: "1gb" });
    const instantPassport = formatTaskEnvironmentPassport({
      vmMode: "instant",
      profile: instantProfile,
      networkExit: "any",
      aiExecutionMode: "api_zero_host",
      botProtected: true,
    });
    expect(instantPassport.oneLine).toContain("Instant VM · 1 GB · 1 vCPU (1 CU)");
    expect(instantPassport.oneLine).toContain("Network: Fastest (any)");
    expect(instantPassport.oneLine).toContain("AI: 0-host API");
    expect(instantPassport.oneLine).toContain("Persistent VMs: Bot-protected");

    const persistentPassport = formatTaskEnvironmentPassport({
      vmMode: "persistent",
      vmName: "uno-work",
      profile: selectInstantVmProfile({ preset: "2gb" }),
      networkExit: "account:clean-nl",
      aiExecutionMode: "oauth_cloud_session",
      botProtected: true,
    });
    expect(persistentPassport.oneLine).toContain("Persistent VM · uno-work");
    expect(persistentPassport.oneLine).toContain("AI: OAuth session");
    expect(persistentPassport.oneLine).toContain("Bot-protected · human confirmation required");
  });

  it("detects BOT_PROTECTED_CONFIRMATION_REQUIRED payloads and errors", () => {
    expect(isBotProtectedConfirmationRequired({ code: BOT_PROTECTED_CONFIRMATION_CODE })).toBe(
      true,
    );
    expect(isBotProtectedConfirmationRequired({ bot_protected: true })).toBe(true);
    expect(
      isBotProtectedConfirmationRequired(
        new Error(`403 ${BOT_PROTECTED_CONFIRMATION_CODE}: confirm first`),
      ),
    ).toBe(true);
    expect(isBotProtectedConfirmationRequired({ code: "OTHER_ERROR" })).toBe(false);
  });
});
