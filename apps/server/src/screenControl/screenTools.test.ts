import { Effect, Result } from "effect";
import { describe, expect, it } from "vitest";

import { runUnoWorkTool, UnoWorkToolError, type UnoWorkToolDeps } from "../unoWork/tools.ts";
import { letterAsks } from "../unoWork/policy.ts";
import type { ScreenDriverResult } from "./ScreenDriver.ts";
import {
  driverStep,
  forgetStaleAnswer,
  hiddenScreenTools,
  isPrivateApp,
  readWindows,
  SCREEN_TOOL_NAMES,
  screenTools,
  stepsLine,
  type ScreenPermission,
} from "./screenTools.ts";

const OWN_PID = 7;
const WINDOWS = [
  {
    pid: 10,
    window_id: 1,
    app_name: "Calculator",
    title: "Calculator",
    is_on_screen: true,
    z_index: 1,
  },
  { pid: 11, window_id: 2, app_name: "Notes", title: "Shopping", is_on_screen: true, z_index: 5 },
  { pid: 12, window_id: 3, app_name: "1Password", title: "Vault", is_on_screen: true, z_index: 3 },
  {
    pid: OWN_PID,
    window_id: 4,
    app_name: "Electron",
    title: "Uno",
    is_on_screen: true,
    z_index: 9,
  },
  {
    pid: 14,
    window_id: 6,
    app_name: "Google Chrome",
    title: "Uno Work - Google Chrome",
    is_on_screen: true,
    z_index: 8,
  },
  { pid: 15, window_id: 7, app_name: "Mail", title: "", is_on_screen: true, z_index: 0 },
  { pid: 13, window_id: 5, app_name: "Helper", title: "", is_on_screen: false, z_index: 0 },
];

function setup(
  options: {
    readonly granted?: Partial<Record<ScreenPermission, boolean>>;
    readonly runtimeMode?: UnoWorkToolDeps["caller"]["runtimeMode"];
    readonly boundary?: UnoWorkToolDeps["caller"]["boundary"];
    readonly platform?: NodeJS.Platform;
  } = {},
) {
  const calls: Array<{ readonly tool: string; readonly args: Record<string, unknown> }> = [];
  const opened: Array<ScreenPermission> = [];
  const asked: Array<string | undefined> = [];
  let stops = 0;
  let letters = 0;
  const reply = (tool: string, args: Record<string, unknown>): Partial<ScreenDriverResult> => {
    if (tool === "check_permissions") {
      return {
        structuredContent: { accessibility: true, screen_recording: true, ...options.granted },
      };
    }
    if (tool === "list_windows") {
      return {
        structuredContent: {
          windows: WINDOWS.filter((entry) => args.pid === undefined || entry.pid === args.pid),
        },
      };
    }
    return { content: [{ type: "text", text: `${tool} done` }], structuredContent: { pid: 10 } };
  };
  const tools = screenTools({
    fail: (message) => new UnoWorkToolError({ message }),
    ownPids: new Set([OWN_PID]),
    platform: options.platform ?? "darwin",
    noteLetterRead: () =>
      Effect.sync(() => {
        letters += 1;
      }),
    openPermission: (permission) => opened.push(permission),
    driver: () => ({
      stop: () => {
        stops += 1;
      },
      call: async (tool, args) => {
        calls.push({ tool, args: { ...args } });
        return { content: [], structuredContent: {}, isError: false, ...reply(tool, args) };
      },
    }),
  });
  const deps = {
    home: "/home/me",
    caller: {
      threadId: "chat-1",
      threadTitle: "Chat",
      runtimeMode: options.runtimeMode ?? "full-access",
      boundary: options.boundary ?? null,
    },
    requestApproval: (input: { readonly detail?: string }) => {
      asked.push(input.detail);
      return Effect.succeed("denied" as const);
    },
  } as unknown as UnoWorkToolDeps;
  const run = async (name: string, args: Record<string, unknown> = {}) => {
    const tool = tools.find((entry) => entry.name === name)!;
    const result = await Effect.runPromise(Effect.result(runUnoWorkTool(tool, deps, args)));
    return Result.isSuccess(result)
      ? { ok: true as const, value: result.success }
      : { ok: false as const, message: result.failure.message };
  };
  return {
    run,
    calls,
    opened,
    asked,
    stops: () => stops,
    letters: () => letters,
    did: () => calls.map((c) => c.tool),
  };
}

const CLICK = {
  app: "Calculator",
  pid: 10,
  windowId: 1,
  steps: [{ do: "click", role: "button", name: "7" }],
};

describe("screen tools", () => {
  it("lists windows front first, without Uno Work, password apps and helpers", async () => {
    const { run } = setup();
    const result = await run("screen_windows");
    expect(result).toMatchObject({
      ok: true,
      value: { windows: [{ app: "Notes" }, { app: "Calculator" }, { app: "Mail" }] },
    });
  });

  it("acts in the named window, in the background, in the chat's own session", async () => {
    const { run, calls } = setup();
    expect((await run("screen_act", CLICK)).ok).toBe(true);
    expect(calls.at(-1)).toMatchObject({
      tool: "run_steps",
      args: {
        pid: 10,
        window_id: 1,
        delivery_mode: "background",
        session: "chat-1",
        steps: [{ tool: "click", args: { role: "button", name: "7" } }],
      },
    });
  });

  it("never reaches Uno Work's own windows or password apps", async () => {
    const { run, did } = setup();
    for (const target of [
      { pid: OWN_PID, windowId: 4 },
      { pid: 12, windowId: 3 },
    ]) {
      expect(await run("screen_look", target)).toMatchObject({
        ok: false,
        message: expect.stringContaining("off limits"),
      });
      expect((await run("screen_act", { ...CLICK, ...target })).ok).toBe(false);
    }
    expect((await run("screen_open_app", { app: "Passwords" })).ok).toBe(false);
    for (const app of ["com.unotools.work", "com.1password.1password", "com.bitwarden.desktop"]) {
      expect((await run("screen_open_app", { app })).ok, app).toBe(false);
    }
    // Uno Work in a browser has the same Allow buttons.
    expect(await run("screen_look", { pid: 14, windowId: 6 })).toMatchObject({
      message: expect.stringContaining("off limits"),
    });
    expect((await run("screen_open_app", { app: "/Applications/Uno Work.app" })).ok).toBe(false);
    expect(did()).not.toContain("run_steps");
    expect(did()).not.toContain("get_window_state");
    expect(did()).not.toContain("launch_app");
  });

  it("a missing permission: opens the right page, says what to press, looks afresh next time", async () => {
    const { run, opened, stops, did } = setup({ granted: { accessibility: false } });
    expect(await run("screen_act", CLICK)).toMatchObject({
      ok: false,
      message: expect.stringContaining("turn on Uno Work"),
    });
    expect(opened).toEqual(["accessibility"]);
    expect(stops()).toBe(1);
    expect(did()).toEqual(["check_permissions"]);
    const second = setup({ granted: { screen_recording: false } });
    await second.run("screen_windows");
    expect(second.opened).toEqual(["screen_recording"]);
  });

  it("in Ask mode the person allows it first and reads the app and the steps", async () => {
    const { run, asked, did } = setup({ runtimeMode: "approval-required" });
    await run("screen_act", {
      ...CLICK,
      steps: [...CLICK.steps, { do: "type", text: "hello", name: "Note" }],
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("click “7”, type “hello” in “Note”");
    expect(did()).not.toContain("run_steps");
    await run("screen_look", { pid: 10, windowId: 1 });
    expect(asked).toHaveLength(2);
  });

  it("an assistant held to its projects, and a computer without a driver, don't get it", async () => {
    const held = setup({ boundary: { roots: ["/p"], name: "Scout" } });
    expect(await held.run("screen_windows")).toMatchObject({
      message: expect.stringContaining("Scout works only in its own projects"),
    });
    const linux = setup({ platform: "linux" });
    expect(await linux.run("screen_windows")).toMatchObject({
      message: expect.stringContaining("only on a Mac"),
    });
    expect([...held.calls, ...linux.calls]).toEqual([]);
    expect(hiddenScreenTools("linux")).toEqual(SCREEN_TOOL_NAMES);
    expect(hiddenScreenTools("darwin")).toEqual([]);
  });

  it("the app named on the card is the window's", async () => {
    const { run, did } = setup();
    expect(await run("screen_act", { ...CLICK, app: "Notes" })).toMatchObject({
      message: expect.stringContaining("belongs to Calculator"),
    });
    expect(did()).not.toContain("run_steps");
  });

  it("a mail window marks the chat; after a letter, acting on the screen asks", async () => {
    const { run, letters } = setup();
    await run("screen_look", { pid: 10, windowId: 1 });
    expect(letters()).toBe(0);
    await run("screen_look", { pid: 15, windowId: 7 });
    expect(letters()).toBe(1);
    expect(letterAsks("screen_act", {})).toBe(true);
    expect(letterAsks("screen_open_app", {})).toBe(true);
    expect(letterAsks("screen_look", {})).toBe(false);
  });

  it("a bad step is explained before anyone is asked", async () => {
    const { run, asked } = setup({ runtimeMode: "approval-required" });
    expect(await run("screen_act", { ...CLICK, steps: [{ do: "click" }] })).toMatchObject({
      message: expect.stringContaining("needs a target"),
    });
    expect(asked).toEqual([]);
  });
});

describe("driverStep", () => {
  it("translates keys, waits and drags", () => {
    expect(driverStep({ do: "press", keys: "Return" })).toEqual({
      tool: "press_key",
      args: { key: "return" },
    });
    expect(driverStep({ do: "press", keys: "cmd+shift+n", expect: "New" })).toEqual({
      tool: "hotkey",
      args: { keys: ["cmd", "shift", "n"] },
      expect: [{ text: "New" }],
    });
    expect(driverStep({ do: "drag", x: 1, y: 2, toX: 3, toY: 4 })).toEqual({
      tool: "drag",
      args: { from_x: 1, from_y: 2, to_x: 3, to_y: 4 },
    });
    expect(driverStep({ do: "wait", expect: "Done" })).toMatchObject({
      wait_for: { text: "Done" },
    });
    expect(() => driverStep({ do: "press", keys: "cmd" })).toThrow(/press needs keys/);
  });
});

it("reads windows and names", () => {
  expect(readWindows({}).length).toBe(0);
  expect(isPrivateApp("Uno Work (Alpha)")).toBe(true);
  expect(isPrivateApp("Notes")).toBe(false);
  expect(stepsLine(Array.from({ length: 10 }, () => ({ do: "click", name: "A" })))).toContain(
    "and 2 more",
  );
});

it("drops an old copy's permission once, and only Uno Work's own", () => {
  const done = new Set<ScreenPermission>();
  expect(forgetStaleAnswer("accessibility", "com.unotools.work", done)).toEqual([
    "reset",
    "Accessibility",
    "com.unotools.work",
  ]);
  expect(forgetStaleAnswer("accessibility", "com.unotools.work", done)).toBeNull();
  expect(forgetStaleAnswer("screen_recording", "com.apple.Terminal", done)).toBeNull();
  expect(forgetStaleAnswer("screen_recording", undefined, done)).toBeNull();
  expect(done.has("screen_recording")).toBe(false);
});
