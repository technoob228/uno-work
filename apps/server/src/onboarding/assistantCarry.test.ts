import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import type { Automation } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SHIPPED_ASSISTANT_INSTRUCTIONS } from "../manager/assistantInstructionsHistory.ts";
import {
  CARRY_MEMORY_MAX_CHARS,
  carryStep,
  lookAtCarry,
  makeOldSchedules,
  type OldSchedulesDeps,
  ownInstructions,
  readCarriedMemory,
  rememberedFile,
} from "./assistantCarry.ts";
import { ScheduleCarry } from "./scheduleCarry.ts";

const SECRET = `sk-proj-${"Ab3dE5fG7h".repeat(5)}`;
const NEXT = "2099-01-10T08:00:00Z";

let dir: string;
beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "carry-"));
});
afterEach(() => fsp.rm(dir, { recursive: true, force: true }));

const automation = (id: number, over: Partial<Automation> = {}): Automation =>
  ({
    id,
    boxId: 5,
    assistant: "assistant-home",
    assistantName: "Uno",
    name: `Job ${id}`,
    instruction: `Do the job ${id}`,
    enabled: true,
    trigger: { kind: "schedule", cron: "0 9 * * *", timezone: "Europe/Lisbon", label: "Daily" },
    executor: { kind: "assistant" },
    status: "ok",
    statusDetail: null,
    manageUrl: null,
    nextRunAt: NEXT,
    lastRun: null,
    createdAt: NEXT,
    updatedAt: NEXT,
    ...over,
  }) as Automation;

const task = (id: number, workspace: string, over: Record<string, unknown> = {}) => ({
  id,
  name: `Old ${id}`,
  box_id: 5,
  cron_expr: "30 7 * * 1",
  timezone: "Europe/Lisbon",
  command: `uno-work assistant-turn --workspace '${workspace}' --name 'Old' --timeout-sec 60 --prompt 'Say it'\\''s Monday'`,
  state: "active",
  next_run_at: NEXT,
  ...over,
});

function console_(input: { automations?: Automation[]; tasks?: object[]; status?: number }) {
  const asked: string[] = [];
  let list = input.automations ?? [];
  const deps: OldSchedulesDeps = {
    automations: {
      list: async () => ({ available: true, reason: null, automations: list }),
      setEnabled: async (id, enabled) => {
        asked.push(`${id} ${enabled ? "on" : "off"}`);
        list = list.map((one) => (one.id === id ? { ...one, enabled, nextRunAt: null } : one));
        return list.find((one) => one.id === id)!;
      },
      runs: async () => [],
      runNow: async () => undefined,
    },
    console: async (method, at) => {
      if (method !== "GET") asked.push(`${method} ${at}`);
      if (input.status) return { status: input.status, body: null };
      const tasks = input.tasks ?? [];
      const id = Number(at.split("/")[4]);
      if (at.endsWith("/pause")) {
        return {
          status: 200,
          body: { ...tasks.find((one) => (one as { id: number }).id === id), state: "paused" },
        };
      }
      return at.endsWith("/runs")
        ? { status: 200, body: { runs: [{ id: 3, started_at: NEXT, status: "running" }] } }
        : { status: 200, body: { tasks } };
    },
    boxId: 5,
    workspaceRoot: dir,
  };
  return { deps, asked };
}

const look = (deps: OldSchedulesDeps, over: { present?: boolean; withMemory?: boolean } = {}) => {
  const old = makeOldSchedules(deps);
  return lookAtCarry({
    present: over.present ?? true,
    computerId: "env-1",
    old,
    carry: new ScheduleCarry({ file: path.join(dir, "journal.json"), computerId: "env-1", old }),
    memory: () => readCarriedMemory({ workspaceRoot: dir, stateDir: dir }),
    rememberedFile: rememberedFile(dir),
    withMemory: over.withMemory ?? true,
  });
};

describe("the memory", () => {
  it("goes whole, without secrets, and tells only how many there were", async () => {
    const notes = `# Notes\n${Array.from({ length: 300 }, (_, i) => `- line ${i} about the shop`).join("\n")}`;
    await fsp.writeFile(path.join(dir, "NOTES.md"), `${notes}\nkey ${SECRET}\n`);
    await fsp.writeFile(path.join(dir, "USER.md"), "# About the person\nAna, lives in Lisbon");
    await fsp.writeFile(path.join(dir, "SOUL.md"), "# Character\n");
    const { memory } = await look(console_({}).deps);
    expect(memory!.notes).toContain("- line 0 about");
    expect(memory!.notes).toContain("- line 299 about");
    expect(memory!.instructions).toBe("# About the person\nAna, lives in Lisbon");
    expect(memory).toMatchObject({ hidden: 1, cut: false });
    expect(JSON.stringify(memory)).not.toContain(SECRET);
    // Without being asked for it the words stay here.
    expect(await look(console_({}).deps, { withMemory: false })).not.toHaveProperty("memory");
  });

  it("too long, the oldest notes are left out by whole lines, and that is said", async () => {
    const line = `- ${"word ".repeat(40)}`;
    await fsp.writeFile(path.join(dir, "NOTES.md"), `- first\n${`${line}\n`.repeat(1_500)}- last`);
    const memory = await readCarriedMemory({ workspaceRoot: dir, stateDir: dir });
    expect(memory.cut).toBe(true);
    expect(memory.notes.length).toBeLessThanOrEqual(CARRY_MEMORY_MAX_CHARS);
    expect(memory.notes.startsWith("- word")).toBe(true);
    expect(memory.notes.endsWith("- last")).toBe(true);
  });

  it("of the instructions only what the person wrote: the rest is about Uno 1.x", () => {
    const uno = SHIPPED_ASSISTANT_INSTRUCTIONS.at(-1)!;
    expect(ownInstructions(uno, null)).toBe("");
    const lines = uno.split("\n");
    const edited = [...lines.slice(0, 9), "Always answer in rhymes.", ...lines.slice(9)].join("\n");
    expect(ownInstructions(edited, uno)).toBe("Always answer in rhymes.");
  });

  it("a bot that has it already is known, till it changes", async () => {
    await fsp.writeFile(path.join(dir, "NOTES.md"), "The shop opens at nine");
    const { deps } = console_({});
    const first = await look(deps);
    expect(first).toMatchObject({ has_memory: true, memory_in: null });
    const carry = new ScheduleCarry({ file: "", computerId: "", old: makeOldSchedules(deps) });
    await carryStep(
      carry,
      { action: "remembered", bot_id: "uno", sum: first.memory_sum },
      rememberedFile(dir),
    );
    expect((await look(deps)).memory_in).toBe("uno");
    await fsp.writeFile(path.join(dir, "NOTES.md"), "The shop opens at ten");
    expect((await look(deps)).memory_in).toBeNull();
  });
});

describe("the schedules", () => {
  it("only its own by the clock move; the rest is counted and never touched", async () => {
    const { deps, asked } = console_({
      automations: [
        automation(1),
        automation(2, { enabled: false }),
        automation(3, { trigger: { kind: "call.ended" } }),
        automation(4, { assistant: "assistant-ada" }),
        automation(5, { executor: { kind: "chat", threadId: "t1" } }),
        automation(6, { trigger: { kind: "webhook" }, executor: { kind: "chat", threadId: "t1" } }),
        automation(7, { assistant: "assistant-ada", enabled: false }),
      ],
      tasks: [
        task(11, dir),
        task(12, "/other/assistant"),
        task(13, dir, { box_id: 6 }),
        task(14, dir, { command: "backup.sh" }),
        task(15, dir, { state: "paused" }),
      ],
    });
    const all = await look(deps);
    expect(all.schedules.map((one) => one.key)).toEqual([
      "computer:env-1/automation:1",
      "computer:env-1/routine:11",
    ]);
    expect(all.schedules[1]).toMatchObject({
      prompt: "Say it's Monday",
      cron: "30 7 * * 1",
      timezone: "Europe/Lisbon",
    });
    expect(all.stays).toEqual({ count: 5, titles: ["Job 3", "Job 4", "Job 5", "Job 6", "Old 12"] });
    expect(asked).toEqual([]);
    // Asked for one that isn't its own, the step finds nothing.
    const old = makeOldSchedules(deps);
    const carry = new ScheduleCarry({ file: path.join(dir, "j.json"), computerId: "env-1", old });
    for (const key of ["computer:env-1/automation:4", "computer:env-1/routine:12"]) {
      expect(await carryStep(carry, { action: "off", key, bot_id: "uno" }, "")).toEqual({
        state: "gone",
      });
    }
    const key = "computer:env-1/routine:11";
    expect(await carryStep(carry, { action: "off", key, bot_id: "uno" }, "")).toMatchObject({
      state: "off",
    });
    expect(asked).toEqual(["PATCH /api/v1/scheduled-tasks/11/pause"]);
  });

  it("one with a secret in its words stays, and its words stay here", async () => {
    const { deps } = console_({
      automations: [automation(1, { instruction: `Log in with ${SECRET}` })],
    });
    const { schedules } = await look(deps);
    expect(schedules[0]).toMatchObject({ title: "Job 1", prompt: "", stays: "secret" });
    expect(JSON.stringify(schedules)).not.toContain(SECRET);
  });

  it("one the bot can't repeat to the minute stays, and that is known before the press", async () => {
    const at = (cron: string, timezone = "Europe/Lisbon") =>
      ({ kind: "schedule", cron, timezone, label: "x" }) as const;
    const { deps } = console_({
      automations: [
        automation(1, { trigger: at("*/15 9-18 * * 1-5") }),
        automation(2, { trigger: at("0 9 1,15 * *") }),
        automation(3, { trigger: at("0 9 1 * 1") }),
        automation(4, { trigger: at("0 9 1 6 *") }),
        automation(5, { trigger: at("0 9 */2 * *") }),
        automation(6, { trigger: at("0 9 * * *", "Mars/Olympus") }),
        automation(7, { trigger: at("0 9 * * MON") }),
        automation(8, { instruction: "x".repeat(20_001) }),
      ],
    });
    const { schedules } = await look(deps);
    expect(schedules.map((one) => one.stays)).toEqual([
      undefined,
      undefined,
      "time",
      "time",
      "time",
      "time",
      "time",
      "text",
    ]);
  });

  it("no answer from the console isn't “no schedules”", async () => {
    expect((await look(console_({ status: 502 }).deps)).known).toBe(false);
    expect((await look(console_({ status: 403 }).deps)).known).toBe(true);
    expect(await look(console_({ status: 502 }).deps, { present: false })).toMatchObject({
      present: false,
      known: true,
    });
  });

  it("a step without its parts isn't one", async () => {
    const { deps } = console_({});
    const carry = new ScheduleCarry({
      file: path.join(dir, "j.json"),
      computerId: "env-1",
      old: makeOldSchedules(deps),
    });
    for (const body of [
      {},
      { action: "off" },
      { action: "off", key: "k" },
      { action: "on", key: "k", from: "soon" },
      { action: "drop", key: "k" },
    ]) {
      expect(await carryStep(carry, body, "")).toBeNull();
    }
    expect(await carryStep(carry, { action: "entries" }, "")).toEqual({ entries: [] });
  });
});
