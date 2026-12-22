import { describe, expect, it, vi } from "vitest";

import { GrowingFile } from "./growingFile";
import { LiveRecording } from "./liveRecording";
import { glueAnswers, INITIAL_SAVE, INITIAL_WATCH, type PipelineDeps, runSave, runWatch } from "./pipeline";
import type { RecordingItem } from "./pipeline";

const MB = 1024 * 1024;
const bytes = (size: number, fill: number) => new Blob([new Uint8Array(size).fill(fill)]);

/** A disk behind a connection that can drop before or after a write lands. */
function disk() {
  const files = new Map<string, Buffer>();
  let trouble: Array<"lost-before" | "lost-after"> = [];
  let offline = false;
  const path = (input: { cwd: string; relativePath: string }) => `${input.cwd}/${input.relativePath}`;
  return {
    files,
    fail: (...next: typeof trouble) => (trouble = next),
    setOffline: (value: boolean) => (offline = value),
    writeFile: vi.fn(async (input: { cwd: string; relativePath: string; contents: string; mode?: string }) => {
      const next = trouble.shift();
      if (offline || next === "lost-before") throw new Error("offline");
      const piece = Buffer.from(input.contents, "base64");
      const before = input.mode === "append" ? (files.get(path(input)) ?? Buffer.alloc(0)) : Buffer.alloc(0);
      files.set(path(input), Buffer.concat([before, piece]));
      if (next === "lost-after") throw new Error("no answer");
      return {};
    }),
    fileSize: async (at: string) => (offline ? null : (files.get(at)?.length ?? null)),
  };
}

function growing(on = disk()) {
  const file = new GrowingFile(
    { cwd: "/home/me", relativePath: "a.webm" },
    {
      writeFile: on.writeFile,
      fileSize: () => on.fileSize("/home/me/a.webm"),
      sleep: async () => undefined,
    },
  );
  return { on, file, onDisk: () => on.files.get("/home/me/a.webm") };
}

describe("GrowingFile", () => {
  const whole = async (parts: readonly Blob[]) => Buffer.from(await new Blob([...parts]).arrayBuffer());

  it("writes while recording and leaves only the tail for the end", async () => {
    const { on, file, onDisk } = growing();
    const parts = [bytes(2 * MB, 1), bytes(2 * MB, 2), bytes(1000, 3)];
    file.push(parts[0]!);
    await vi.waitFor(() => expect(onDisk()?.length).toBe(2 * MB));
    file.push(parts[1]!);
    file.push(parts[2]!);
    expect(await file.finish(4 * MB + 1000)).toBe(true);
    expect(onDisk()!.equals(await whole(parts))).toBe(true);
    expect(on.writeFile.mock.calls[0]![0]).not.toHaveProperty("mode");
  });

  it("neither doubles nor skips a piece whose answer got lost", async () => {
    for (const trouble of ["lost-before", "lost-after"] as const) {
      const { on, file, onDisk } = growing();
      const parts = [bytes(2 * MB, 1), bytes(2 * MB, 2), bytes(2 * MB, 3)];
      file.push(parts[0]!);
      await vi.waitFor(() => expect(onDisk()?.length).toBe(2 * MB));
      on.fail(trouble);
      file.push(parts[1]!);
      file.push(parts[2]!);
      expect(await file.finish(6 * MB)).toBe(true);
      expect(onDisk()!.equals(await whole(parts))).toBe(true);
    }
  });

  it("says no when the disk doesn't have it all, so the file is written whole", async () => {
    const away = growing();
    away.on.setOffline(true);
    away.file.push(bytes(2 * MB, 1));
    expect(await away.file.finish(2 * MB)).toBe(false);

    const touched = growing();
    touched.file.push(bytes(2 * MB, 1));
    await vi.waitFor(() => expect(touched.onDisk()?.length).toBe(2 * MB));
    touched.on.files.set("/home/me/a.webm", Buffer.alloc(5));
    expect(await touched.file.finish(2 * MB)).toBe(false);
  });
});

it("glueAnswers puts the parts in order on the recording's clock", () => {
  const glued = glueAnswers([
    { startMs: 90_000, answer: { speech: "Second.", visual: "B", timeline: [{ t: 2, say: "later" }] } },
    { startMs: 0, answer: { speech: "First.", visual: "A", timeline: [{ t: 1, say: "early" }] } },
  ]);
  expect(glued.speech).toBe("First. Second.");
  expect(glued.visual).toBe("A\n\nB");
  expect((glued.timeline as Array<{ t: number }>).map((entry) => entry.t)).toEqual([1, 92]);
});

describe("a recording sent while it goes on", () => {
  function setup(describeAnswer = vi.fn<PipelineDeps["describe"]>()) {
    const on = disk();
    let heard = 0;
    describeAnswer.mockImplementation(async () => {
      heard += 1;
      return { speech: `Words ${heard}.`, visual: "" };
    });
    const deps: PipelineDeps = {
      homePath: async () => "/home/me",
      writeFile: on.writeFile as PipelineDeps["writeFile"],
      fileSize: on.fileSize,
      driveState: async () => ({ available: false, message: null, bucketId: null, usedBytes: 0, quotaBytes: 0 }),
      copyToCloud: async () => ({ files: 0, skipped: [] }),
      shareCreate: async () => ({ url: "" }),
      describe: describeAnswer,
      removePaths: vi.fn(async (paths: string[]) => paths.forEach((path) => on.files.delete(path))),
      deleteCloud: async () => ({}),
    };
    const live = new LiveRecording("rec1", deps);
    live.begin({ mainName: "rec.webm", cameraName: null, projectCwd: null, date: new Date("2026-12-22T12:00:00Z") });
    return { on, deps, live, describeAnswer };
  }
  const part = (startMs: number) => ({
    blob: bytes(1000, 7),
    startMs,
    durationMs: 90_000,
    mimeType: "video/webm",
    events: [],
  });
  const finished = (live: LiveRecording, size: number): RecordingItem => ({
    id: "rec1",
    threadKey: "t",
    environmentId: "e",
    name: "rec.webm",
    mimeType: "video/webm",
    sizeBytes: size,
    durationMs: 100_000,
    blob: bytes(size, 1),
    previewUrl: "blob:x",
    agentParts: [
      { blob: bytes(1000, 7), startMs: 0, durationMs: 90_000 },
      { blob: bytes(500, 7), startMs: 90_000, durationMs: 10_000 },
    ],
    agentCopyMimeType: "video/webm",
    hasVoice: true,
    width: 1280,
    height: 720,
    events: [],
    liveFrames: [],
    createdAt: "2026-12-22T12:00:00Z",
    save: INITIAL_SAVE,
    watch: INITIAL_WATCH,
    prefilled: false,
    streamed: live,
  });

  it("after Done only the tail is written and watched", async () => {
    const { on, deps, live, describeAnswer } = setup();
    live.pushMain(bytes(3 * MB, 1));
    live.addPart(part(0));
    await vi.waitFor(() => expect(describeAnswer).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect([...on.files].some(([path]) => path.endsWith("rec.webm"))).toBe(true));
    live.pushMain(bytes(100, 1));
    on.writeFile.mockClear();

    const item = finished(live, 3 * MB + 100);
    await runSave(item, deps, () => undefined);
    const mainWrites = on.writeFile.mock.calls.filter(([input]) => input.relativePath.endsWith("rec.webm"));
    expect(mainWrites.map(([input]) => Buffer.from(input.contents, "base64").length)).toEqual([100]);

    let watch = {};
    await runWatch(item, deps, (update) => (watch = { ...watch, ...update }));
    expect(describeAnswer).toHaveBeenCalledTimes(2);
    expect(watch).toMatchObject({ status: "done", speech: "Words 1. Words 2." });
  });

  it("a part that failed while recording is watched after Done", async () => {
    const { deps, live, describeAnswer } = setup();
    vi.useFakeTimers();
    describeAnswer.mockRejectedValueOnce(new Error("busy")).mockRejectedValueOnce(new Error("busy"));
    live.addPart(part(0));
    await vi.advanceTimersByTimeAsync(5_000);
    vi.useRealTimers();
    let watch = {};
    await runWatch(finished(live, 1000), deps, (update) => (watch = { ...watch, ...update }));
    expect(describeAnswer).toHaveBeenCalledTimes(4);
    expect(watch).toMatchObject({ status: "done" });
  });

  it("Discard deletes what was already written", async () => {
    const { on, live } = setup();
    live.pushMain(bytes(2 * MB, 1));
    await vi.waitFor(() => expect(on.files.size).toBe(1));
    await live.cancel();
    expect(on.files.size).toBe(0);
  });
});
