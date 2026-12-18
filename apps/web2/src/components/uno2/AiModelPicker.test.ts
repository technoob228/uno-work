import { describe, expect, it } from "vitest";

import { groupBaseModels, splitModelLabelAndEffort } from "../../uno2/aiSetup.logic";
import { filterModelGroups, modelSaveErrorText } from "./AiModelPicker";

describe("model picker", () => {
  it("a refused pick reads as words, not HTTP", () => {
    expect(modelSaveErrorText(new Error('HTTP 400: {"error":"INVALID_REQUEST"}'))).toBe(
      "The bot service doesn't take this choice yet. The bot keeps what it had.",
    );
    expect(modelSaveErrorText(new Error("Can't reach bot service"))).toMatch(/Couldn't reach/);
  });

  it("search keeps the models whose name or plan has every word", () => {
    const groups = [
      {
        source: "a",
        label: "Gemini (personal)",
        unavailable: null,
        models: [
          { id: "n", label: "Neon" },
          { id: "c", label: "Carbon" },
        ],
      },
      {
        source: "uno",
        label: "Uno AI",
        unavailable: null,
        models: [{ id: "o", label: "Opus 5.5" }],
      },
    ];
    expect(filterModelGroups(groups, "carb").map((g) => g.models.map((m) => m.label))).toEqual([
      ["Carbon"],
    ]);
    expect(filterModelGroups(groups, "gemini neon")[0]!.models.map((m) => m.label)).toEqual([
      "Neon",
    ]);
    expect(filterModelGroups(groups, "zzz")).toEqual([]);
    expect(filterModelGroups(groups, "  ")).toBe(groups);
  });

  it("collapses reasoning-suffixed variants into one base model with ordered reasoning levels", () => {
    const grouped = groupBaseModels([
      { id: "neon-xhigh", label: "Gemini 4 Neon (XHigh)" },
      { id: "neon-low", label: "Gemini 4 Neon (Low)" },
      { id: "neon-high", label: "Gemini 4 Neon (High)" },
      { id: "neon-med", label: "Gemini 4 Neon (Medium)" },
      { id: "carbon", label: "Gemini 4 Carbon" },
    ]);
    expect(grouped).toHaveLength(2);
    expect(grouped[0]!.label).toBe("Gemini 4 Neon");
    expect(grouped[0]!.defaultModelId).toBe("neon-high");
    expect(grouped[0]!.variants.map((v) => v.label)).toEqual(["Low", "Medium", "High", "XHigh"]);
    expect(grouped[1]!.label).toBe("Gemini 4 Carbon");
    expect(grouped[1]!.variants).toEqual([]);
  });

  it("splits base model name and reasoning label cleanly", () => {
    expect(splitModelLabelAndEffort("Gemini 4 Neon (XHigh)")).toEqual({
      modelName: "Gemini 4 Neon",
      effortLabel: "XHigh",
    });
    expect(splitModelLabelAndEffort("Opus 5.5", "max")).toEqual({
      modelName: "Opus 5.5",
      effortLabel: "Max",
    });
    expect(splitModelLabelAndEffort("Opus 5.5")).toEqual({
      modelName: "Opus 5.5",
      effortLabel: null,
    });
  });
});
