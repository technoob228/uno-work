import { describe, expect, it } from "vitest";

import { isHashedStaticAsset, isMissingStaticAssetPath } from "./staticCompression.ts";
import { selectServerStaticDir } from "./uno2Static.ts";

describe("selectServerStaticDir", () => {
  const staticDir = "/srv/dist/client";
  const staticDir2 = "/srv/dist/client2";

  it("defaults to classic UI in both web and desktop modes", () => {
    expect(
      selectServerStaticDir({
        mode: "web",
        pathname: "/",
        searchParams: new URLSearchParams(),
        uno2EnabledInSettings: false,
        staticDir,
        staticDir2,
      }),
    ).toEqual({ variant: "classic", dir: staticDir });

    expect(
      selectServerStaticDir({
        mode: "desktop",
        pathname: "/",
        searchParams: new URLSearchParams(),
        uno2EnabledInSettings: true,
        staticDir,
        staticDir2,
      }),
    ).toEqual({ variant: "classic", dir: staticDir });
  });

  it("serves client2 in web mode only when ServerSettings.uno2Enabled is true and client2 exists", () => {
    expect(
      selectServerStaticDir({
        mode: "web",
        pathname: "/settings",
        searchParams: new URLSearchParams(),
        uno2EnabledInSettings: true,
        staticDir,
        staticDir2,
      }),
    ).toEqual({ variant: "uno2", dir: staticDir2 });

    // Query parameter cannot override web mode setting.
    expect(
      selectServerStaticDir({
        mode: "web",
        pathname: "/",
        searchParams: new URLSearchParams("uno2=1"),
        uno2EnabledInSettings: false,
        staticDir,
        staticDir2,
      }),
    ).toEqual({ variant: "classic", dir: staticDir });

    // Falls back to classic when client2 is absent.
    expect(
      selectServerStaticDir({
        mode: "web",
        pathname: "/",
        searchParams: new URLSearchParams(),
        uno2EnabledInSettings: true,
        staticDir,
        staticDir2: undefined,
      }),
    ).toEqual({ variant: "classic", dir: staticDir });
  });

  it("serves client2 in desktop mode via ?uno2=1 or subresource Referer", () => {
    expect(
      selectServerStaticDir({
        mode: "desktop",
        pathname: "/",
        searchParams: new URLSearchParams("uno2=1"),
        uno2EnabledInSettings: false,
        staticDir,
        staticDir2,
      }),
    ).toEqual({ variant: "uno2", dir: staticDir2 });

    expect(
      selectServerStaticDir({
        mode: "desktop",
        pathname: "/uno-mark.svg",
        searchParams: new URLSearchParams(),
        referer: "http://127.0.0.1:3773/?uno2=1#/summon",
        uno2EnabledInSettings: false,
        staticDir,
        staticDir2,
      }),
    ).toEqual({ variant: "uno2", dir: staticDir2 });

    expect(
      selectServerStaticDir({
        mode: "desktop",
        pathname: "/",
        searchParams: new URLSearchParams("uno2=0"),
        referer: "http://127.0.0.1:3773/?uno2=1",
        uno2EnabledInSettings: true,
        staticDir,
        staticDir2,
      }),
    ).toEqual({ variant: "classic", dir: staticDir });
  });

  it("keeps /assets/ and /assets2/ strictly separated regardless of switch state", () => {
    expect(
      selectServerStaticDir({
        mode: "web",
        pathname: "/assets/main-Abc12345.js",
        searchParams: new URLSearchParams(),
        uno2EnabledInSettings: true,
        staticDir,
        staticDir2,
      }),
    ).toEqual({ variant: "classic", dir: staticDir });

    expect(
      selectServerStaticDir({
        mode: "web",
        pathname: "/assets2/main-Xyz98765.js",
        searchParams: new URLSearchParams(),
        uno2EnabledInSettings: false,
        staticDir,
        staticDir2,
      }),
    ).toEqual({ variant: "uno2", dir: staticDir2 });
  });
});

describe("staticCompression asset path rules", () => {
  it("recognizes both /assets/ and /assets2/ as hashed and build asset paths", () => {
    expect(isHashedStaticAsset("/assets/main-Abc12345.js")).toBe(true);
    expect(isHashedStaticAsset("/assets2/main-Xyz98765.js")).toBe(true);
    expect(isHashedStaticAsset("/assets2/style-Abc12345.css")).toBe(true);
    expect(isHashedStaticAsset("/assets2/logo.svg")).toBe(false);

    expect(isMissingStaticAssetPath("/assets/missing.js")).toBe(true);
    expect(isMissingStaticAssetPath("/assets2/missing.js")).toBe(true);
    expect(isMissingStaticAssetPath("/settings/developer")).toBe(false);
  });
});
