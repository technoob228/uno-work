import { describe, expect, it } from "vitest";

import { harnessHostPlan, hostedCommand } from "./harnessHost.ts";

const daemon = {
  UNO_WORK_HARNESS_LINK: "/opt/uno/uno-chat-link",
  UNO_WORK_HARNESS_HOST_URL: "wss://host.example",
  UNO_WORK_HARNESS_HOST_TOKEN_FILE: "/etc/uno/key",
};

describe("harnessHostPlan", () => {
  it("is off until every part of it is set", () => {
    expect(harnessHostPlan("claude", {}, [], {})).toBeNull();
    for (const name of Object.keys(daemon)) {
      expect(harnessHostPlan("claude", {}, [], { ...daemon, [name]: " " })).toBeNull();
    }
    expect(harnessHostPlan("claude", {}, [], daemon)?.url).toBe("wss://host.example");
  });

  it("can be narrowed to one agent", () => {
    const only = { ...daemon, UNO_WORK_HARNESS_HOST_AGENTS: "codex" };
    expect(harnessHostPlan("claude", {}, [], only)).toBeNull();
    expect(harnessHostPlan("codex", {}, [], only)).not.toBeNull();
  });

  it("leaves an agent on a key here", () => {
    expect(harnessHostPlan("claude", { ANTHROPIC_AUTH_TOKEN: "k" }, [], daemon)).toBeNull();
    expect(harnessHostPlan("codex", { OPENAI_API_KEY: "k" }, [], daemon)).toBeNull();
    expect(harnessHostPlan("codex", {}, ["-c", 'model_provider="uno"'], daemon)).toBeNull();
  });
});

describe("hostedCommand", () => {
  it("passes the agent's own arguments through untouched", () => {
    const plan = harnessHostPlan("codex", {}, [], daemon);
    if (!plan) throw new Error("no plan");
    const { command, args } = hostedCommand(plan, "codex", ["app-server", "--", "x"], "/home/p");
    expect(command).toBe("/opt/uno/uno-chat-link");
    expect(args.slice(args.indexOf("--") + 1)).toEqual(["app-server", "--", "x"]);
    expect(args).toContain("/home/p");
  });
});
