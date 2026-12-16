import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RawMediaWriterDeps } from "./rawMediaWriter";
import {
  configureVoiceRecordingRuntime,
  localVoiceUrl,
  resetVoiceRecordingStoreForTests,
  useVoiceRecordingStore,
} from "./voiceRecordingStore";

const flush = async () => {
  for (let i = 0; i < 15; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

function makeDeps(overrides: Partial<RawMediaWriterDeps> = {}): RawMediaWriterDeps {
  return {
    homePath: vi.fn(async () => "/Users/misha"),
    readFile: vi.fn(async () => ({ content: "# exclude\n", encoding: "utf8" as const })),
    writeFile: vi.fn(async () => ({})),
    driveState: vi.fn(async () => ({
      available: true,
      message: null,
      bucketId: 9,
      usedBytes: 0,
      quotaBytes: 10 * 1024 ** 3,
    })),
    copyToCloud: vi.fn(async () => ({ files: 1, skipped: [] })),
    shareCreate: vi.fn(async () => ({ url: "https://api.getuno.xyz/d/voice-1" })),
    removePaths: vi.fn(async () => ({})),
    ...overrides,
  };
}

let seq = 0;

beforeEach(() => {
  seq = 0;
  resetVoiceRecordingStoreForTests();
});

describe("useVoiceRecordingStore", () => {
  it("saves locally first, syncs to Drive with removeSource: false, and takes metadata for agent", async () => {
    const deps = makeDeps();
    configureVoiceRecordingRuntime({
      deps: () => deps,
      createObjectUrl: () => `blob:voice-${++seq}`,
      revokeObjectUrl: vi.fn(),
      newId: () => `v-${++seq}`,
    });

    const store = useVoiceRecordingStore.getState();
    await store.recordClip({
      threadKey: "thread-1",
      environmentId: "env-1",
      projectCwd: "/Users/misha/uno-project",
      clip: {
        blob: new Blob([new Uint8Array(1024)], { type: "audio/webm" }),
        mimeType: "audio/webm",
        startedAtIso: "2026-12-16T20:09:06.000Z",
        endedAtIso: "2026-12-16T20:09:48.000Z",
        durationMs: 42_000,
      },
    });
    await flush();

    const list = useVoiceRecordingStore.getState().items["thread-1"] ?? [];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      status: "saved",
      inProject: true,
      durationMs: 42_000,
      localPath: expect.stringMatching(
        /^\/Users\/misha\/uno-project\/\.uno\/media\/2026-12\/voice-.*\.webm$/,
      ),
      driveKey: expect.stringMatching(/^Recordings\/2026-12\/voice-.*\.webm$/),
      shareUrl: "https://api.getuno.xyz/d/voice-1",
    });

    const taken = useVoiceRecordingStore.getState().take("thread-1");
    expect(taken.forAgent).toHaveLength(1);
    expect(taken.forAgent[0]!.localPath).toContain(".uno/media/2026-12/");
    expect(localVoiceUrl(taken.forAgent[0]!.name)).toMatch(/^blob:voice-/);
    expect(useVoiceRecordingStore.getState().items["thread-1"]).toBeUndefined();
  });

  it("never blocks sending when Drive sync hangs or is offline", async () => {
    const deps = makeDeps({
      copyToCloud: () => new Promise(() => undefined), // hangs forever
    });
    configureVoiceRecordingRuntime({
      deps: () => deps,
      createObjectUrl: () => "blob:v",
      revokeObjectUrl: vi.fn(),
      newId: () => "v-1",
    });

    await useVoiceRecordingStore.getState().recordClip({
      threadKey: "bot:cooper",
      environmentId: "env-1",
      projectCwd: null,
      clip: {
        blob: new Blob([new Uint8Array(512)], { type: "audio/mp4" }),
        mimeType: "audio/mp4",
        startedAtIso: "2026-12-16T20:09:06.000Z",
        endedAtIso: "2026-12-16T20:09:16.000Z",
        durationMs: 10_000,
      },
    });

    // waitForLocalSaves resolves immediately once local write finishes, NOT waiting on Drive!
    await useVoiceRecordingStore.getState().waitForLocalSaves("bot:cooper");
    const taken = useVoiceRecordingStore.getState().take("bot:cooper");
    expect(taken.forAgent).toHaveLength(1);
    expect(taken.forAgent[0]!.localPath).toMatch(
      /^\/Users\/misha\/Recordings\/2026-12\/voice-.*\.m4a$/,
    );
    expect(taken.forAgent[0]!.driveKey).toBeNull();
  });

  it("supports removing a chip and moving chips from Home to a new thread while Drive sync finishes", async () => {
    let finishDrive!: () => void;
    const deps = makeDeps({
      copyToCloud: () =>
        new Promise((resolve) => {
          finishDrive = () => resolve({ files: 1, skipped: [] });
        }),
    });
    const revoke = vi.fn();
    configureVoiceRecordingRuntime({
      deps: () => deps,
      createObjectUrl: () => `blob:v-${++seq}`,
      revokeObjectUrl: revoke,
      newId: () => `v-${++seq}`,
    });

    const id = await useVoiceRecordingStore.getState().recordClip({
      threadKey: "home:env-1",
      environmentId: "env-1",
      clip: {
        blob: new Blob([new Uint8Array(256)], { type: "audio/webm" }),
        mimeType: "audio/webm",
        startedAtIso: "2026-12-16T20:09:06.000Z",
        endedAtIso: "2026-12-16T20:09:11.000Z",
        durationMs: 5_000,
      },
    });
    await useVoiceRecordingStore.getState().waitForLocalSaves("home:env-1");
    expect(useVoiceRecordingStore.getState().moveTo("home:env-1", "thread-99")).toBe(true);
    expect(useVoiceRecordingStore.getState().items["home:env-1"]).toBeUndefined();

    // Completing Drive sync after moveTo still patches the moved item!
    finishDrive();
    await flush();
    const moved = useVoiceRecordingStore.getState().items["thread-99"]?.[0];
    expect(moved?.status).toBe("saved");
    expect(moved?.driveKey).toMatch(/^Recordings\/2026-12\/voice-/);

    useVoiceRecordingStore.getState().remove("thread-99", id);
    expect(useVoiceRecordingStore.getState().items["thread-99"]).toBeUndefined();
    expect(revoke).toHaveBeenCalledTimes(1);
  });
});
