import { DEFAULT_CLIENT_SETTINGS, ClientSettingsSchema } from "@t3tools/contracts/settings";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  decideDeviceSetup,
  decideFirstRunSetup,
  type FirstRunSetupInput,
  hasSeenWork2Setup,
  WORK2_SETUP_SEEN_MARKER,
  work2SetupSeenPatch,
} from "./work2SetupOnce";

const onboardedBeforeUpdate: FirstRunSetupInput = {
  authenticated: true,
  skipDesktopStageOnboarding: false,
  arrivingWithIntent: false,
  pathname: "/",
  onboardingCompleted: true,
  featureFlags: { unoWorkV2: true },
  unoWorkV2: true,
};

describe("Work 2.0 setup: shown once after an update", () => {
  it("offers the new setup once to someone who finished the old onboarding", () => {
    expect(decideFirstRunSetup(onboardedBeforeUpdate)).toBe("work2-once");
  });

  it("never again once it has been opened (finished, skipped or left halfway)", () => {
    const seen = {
      ...onboardedBeforeUpdate,
      ...work2SetupSeenPatch(onboardedBeforeUpdate.featureFlags),
    };
    expect(decideFirstRunSetup(seen)).toBe("none");
    expect(hasSeenWork2Setup(seen.featureFlags)).toBe(true);
  });

  it("recording it keeps the person's other flags", () => {
    expect(work2SetupSeenPatch({ unoWorkV2: true, proactivity: false }).featureFlags).toEqual({
      unoWorkV2: true,
      proactivity: false,
      [WORK2_SETUP_SEEN_MARKER]: true,
    });
    expect(work2SetupSeenPatch(undefined).featureFlags).toEqual({
      [WORK2_SETUP_SEEN_MARKER]: true,
    });
  });

  it("classic mode (Work 2.0 off) never gets it", () => {
    expect(decideFirstRunSetup({ ...onboardedBeforeUpdate, unoWorkV2: false })).toBe("none");
  });

  it("fresh install: the normal first run, not a second offer", () => {
    expect(decideFirstRunSetup({ ...onboardedBeforeUpdate, onboardingCompleted: false })).toBe(
      "first-run",
    );
    expect(
      decideFirstRunSetup({
        ...onboardedBeforeUpdate,
        ...work2SetupSeenPatch(onboardedBeforeUpdate.featureFlags),
      }),
    ).toBe("none");
  });

  it("does not interrupt sign-in, pairing, the summon bar, the setup itself or an arrival", () => {
    expect(decideFirstRunSetup({ ...onboardedBeforeUpdate, authenticated: false })).toBe("none");
    expect(
      decideFirstRunSetup({ ...onboardedBeforeUpdate, skipDesktopStageOnboarding: true }),
    ).toBe("none");
    expect(decideFirstRunSetup({ ...onboardedBeforeUpdate, arrivingWithIntent: true })).toBe(
      "none",
    );
    for (const pathname of ["/onboarding", "/pair", "/summon"]) {
      expect(decideFirstRunSetup({ ...onboardedBeforeUpdate, pathname })).toBe("none");
      expect(
        decideFirstRunSetup({ ...onboardedBeforeUpdate, onboardingCompleted: false, pathname }),
      ).toBe("none");
    }
  });

  it("stored settings without the marker decode as never seen", () => {
    const stored = Schema.decodeUnknownSync(ClientSettingsSchema)({ onboardingCompleted: true });
    expect(hasSeenWork2Setup(stored.featureFlags)).toBe(false);
  });

  it("the marker survives the shell's save/load round trip (same schema an older shell has)", () => {
    const stored = Schema.decodeUnknownSync(ClientSettingsSchema)(
      JSON.parse(
        JSON.stringify({
          ...DEFAULT_CLIENT_SETTINGS,
          ...work2SetupSeenPatch(DEFAULT_CLIENT_SETTINGS.featureFlags),
        }),
      ),
    );
    expect(hasSeenWork2Setup(stored.featureFlags)).toBe(true);
  });
});

describe("a second browser or phone on a computer that is set up", () => {
  it("goes straight in instead of asking for the setup again", () => {
    expect(decideDeviceSetup({ machineOnboarded: true, gaveUp: false })).toBe("enter");
  });

  it("waits for the computer's answer before showing the first step", () => {
    expect(decideDeviceSetup({ machineOnboarded: null, gaveUp: false })).toBe("wait");
  });

  it("a new computer, or one that doesn't answer, gets the setup", () => {
    expect(decideDeviceSetup({ machineOnboarded: false, gaveUp: false })).toBe("setup");
    expect(decideDeviceSetup({ machineOnboarded: null, gaveUp: true })).toBe("setup");
  });
});
