import { describe, expect, it } from "vitest";

import { BUILTIN_FLUID_APPS, filterFluidApps } from "./fluidApps";

describe("fluidApps", () => {
  it("features Uno Cut with cloud UI, Spark, render farm, local files, S3 and devices", () => {
    const unoCut = BUILTIN_FLUID_APPS.find((app) => app.id === "uno-cut");
    expect(unoCut).toBeDefined();
    expect(unoCut?.featured).toBe(true);
    expect(unoCut?.capabilities).toEqual(
      expect.arrayContaining(["cloud_ui", "spark", "render_farm", "local_files", "s3_drive"]),
    );
  });

  it("filters fluid apps by search query and capability", () => {
    expect(filterFluidApps(BUILTIN_FLUID_APPS, "render").map((a) => a.id)).toEqual(["uno-cut"]);
    expect(filterFluidApps(BUILTIN_FLUID_APPS, "", "render_farm").map((a) => a.id)).toEqual([
      "uno-cut",
    ]);
    expect(filterFluidApps(BUILTIN_FLUID_APPS, "", "devices").map((a) => a.id)).toEqual([
      "uno-cut",
      "uno-device-deck",
    ]);
  });
});
