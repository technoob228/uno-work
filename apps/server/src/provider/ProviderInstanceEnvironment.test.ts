import { describe, expect, it } from "vitest";

import { mergeProviderInstanceEnvironment } from "./ProviderInstanceEnvironment.ts";

describe("mergeProviderInstanceEnvironment", () => {
  it("overrides inherited environment values and preserves empty strings", () => {
    expect(
      mergeProviderInstanceEnvironment(
        [
          { name: "OPENROUTER_API_KEY", value: "sk-or-test", sensitive: true },
          { name: "ANTHROPIC_API_KEY", value: "", sensitive: false },
        ],
        { ANTHROPIC_API_KEY: "inherited", PATH: "/bin" },
      ),
    ).toMatchObject({
      OPENROUTER_API_KEY: "sk-or-test",
      ANTHROPIC_API_KEY: "",
      PATH: "/bin",
    });
  });

  it("applies per-connection Network exit unset/set overlays and lets explicit instance env win", () => {
    const directEnv = mergeProviderInstanceEnvironment(
      [],
      {
        PATH: "/bin",
        HTTP_PROXY: "http://uno:tok@127.0.0.1:4000",
        HTTPS_PROXY: "http://uno:tok@127.0.0.1:4000",
        ALL_PROXY: "http://uno:tok@127.0.0.1:4000",
      },
      { set: {}, unset: ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"] },
    );
    expect(directEnv.HTTP_PROXY).toBeUndefined();
    expect(directEnv.HTTPS_PROXY).toBeUndefined();
    expect(directEnv.ALL_PROXY).toBeUndefined();
    expect(directEnv.PATH).toBe("/bin");

    const pinnedEnv = mergeProviderInstanceEnvironment(
      [{ name: "CLAUDE_CODE_USE_BEDROCK", value: "1", sensitive: false }],
      { PATH: "/bin", HTTPS_PROXY: "http://uno:global@127.0.0.1:4000" },
      {
        set: {
          HTTP_PROXY: "http://uno:work@127.0.0.1:5000",
          HTTPS_PROXY: "http://uno:work@127.0.0.1:5000",
        },
        unset: [],
      },
    );
    expect(pinnedEnv.HTTPS_PROXY).toBe("http://uno:work@127.0.0.1:5000");
    expect(pinnedEnv.CLAUDE_CODE_USE_BEDROCK).toBe("1");
  });
});
