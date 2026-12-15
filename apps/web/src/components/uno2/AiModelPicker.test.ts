import { describe, expect, it } from "vitest";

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
});
