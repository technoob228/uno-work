import { describe, expect, it } from "vitest";
import { ProviderDriverKind, type ModelCapabilities } from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";

import { providerModelsFromSettings } from "./providerSnapshot.ts";

const OPENCODE_CUSTOM_MODEL_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "variant",
      label: "Reasoning",
      type: "select",
      options: [{ id: "medium", label: "Medium", isDefault: true }],
      currentValue: "medium",
    },
    {
      id: "agent",
      label: "Agent",
      type: "select",
      options: [{ id: "build", label: "Build", isDefault: true }],
      currentValue: "build",
    },
  ],
});

describe("providerModelsFromSettings", () => {
  it("applies the provided capabilities to custom models", () => {
    const models = providerModelsFromSettings(
      [],
      ProviderDriverKind.make("opencode"),
      ["openai/gpt-5"],
      OPENCODE_CUSTOM_MODEL_CAPABILITIES,
    );

    expect(models).toEqual([
      {
        slug: "openai/gpt-5",
        name: "openai/gpt-5",
        isCustom: true,
        capabilities: OPENCODE_CUSTOM_MODEL_CAPABILITIES,
      },
    ]);
  });

  // 21.12: Misha's own settings on Mac and on 395 carry a manual
  // `claude-opus-5-6` customModels entry — a stopgap from before the built-in
  // catalog and auto-updater shipped. Once a release makes it a real built-in
  // (version-gated), it must not also show up as a second, custom entry.
  it("does not duplicate a custom model that the built-in list already covers", () => {
    const models = providerModelsFromSettings(
      [
        {
          slug: "claude-opus-5-6",
          name: "Claude Opus 5.6",
          isCustom: false,
          capabilities: OPENCODE_CUSTOM_MODEL_CAPABILITIES,
        },
      ],
      ProviderDriverKind.make("claudeAgent"),
      ["claude-opus-5-6"],
      OPENCODE_CUSTOM_MODEL_CAPABILITIES,
    );

    expect(models).toEqual([
      {
        slug: "claude-opus-5-6",
        name: "Claude Opus 5.6",
        isCustom: false,
        capabilities: OPENCODE_CUSTOM_MODEL_CAPABILITIES,
      },
    ]);
  });
});
