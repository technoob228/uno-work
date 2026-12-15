import { ProviderDriverKind, type ServerProviderModel } from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Menu, MenuPopup } from "../ui/menu";
import {
  type ModelEffortTraits,
  ModelEffortSubmenu,
  PermissionsMenu,
  modelEffortWord,
} from "./ModelEffort";

const CODEX = ProviderDriverKind.make("codex");

const neon: ServerProviderModel = {
  slug: "gpt-5.5",
  name: "Neon",
  isCustom: false,
  capabilities: createModelCapabilities({
    optionDescriptors: [
      {
        id: "reasoningEffort",
        label: "Reasoning",
        type: "select",
        options: [
          { id: "xhigh", label: "Extra High" },
          { id: "high", label: "High", isDefault: true },
        ],
        currentValue: "high",
      },
    ],
  }),
};

const plain: ServerProviderModel = {
  slug: "plain",
  name: "Plain",
  isCustom: false,
  capabilities: createModelCapabilities({ optionDescriptors: [] }),
};

function traits(model: ServerProviderModel, picked?: string): ModelEffortTraits {
  return {
    provider: CODEX,
    models: [model],
    model: model.slug,
    modelOptions: picked ? [{ id: "reasoningEffort", value: picked }] : undefined,
    prompt: "",
    onPromptChange: () => {},
    onModelOptionsChange: () => {},
  };
}

describe("effort in Work 2.0's model menu", () => {
  it("reads the level from what the model offers, and the picked one", () => {
    expect(modelEffortWord(traits(neon))).toBe("High");
    expect(modelEffortWord(traits(neon, "xhigh"))).toBe("Extra High");
  });

  it("draws nothing for a model with no levels", () => {
    expect(modelEffortWord(traits(plain))).toBeNull();
    expect(modelEffortWord(null)).toBeNull();
    const html = renderToStaticMarkup(
      <Menu open>
        <MenuPopup>
          <ModelEffortSubmenu traits={traits(plain)} />
        </MenuPopup>
      </Menu>,
    );
    expect(html).not.toContain("model-effort-row");
  });

  it("shows the access mode as a compact control", () => {
    const html = renderToStaticMarkup(
      <PermissionsMenu runtimeMode="full-access" onRuntimeModeChange={() => {}} />,
    );
    expect(html).toContain("model-picker-permissions");
  });
});
