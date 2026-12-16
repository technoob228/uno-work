import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { resolveBotProjectCwd } from "./rawMediaRuntime";
import { appendVoiceRecordingsToPrompt, extractVoiceRecordingBlocks } from "./voiceRecording";
import { VoiceRecordingChips, VoiceRecordingMessagePills } from "./VoiceRecordingChips";
import type { VoiceRecordingDraft } from "./voiceRecordingStore";

function sampleDraft(overrides: Partial<VoiceRecordingDraft> = {}): VoiceRecordingDraft {
  return {
    id: "v1",
    name: "voice-2026-12-16-20-15-05.webm",
    mimeType: "audio/webm",
    sizeBytes: 120_000,
    durationMs: 42_000,
    startedAtIso: "2026-12-16T20:15:05.000Z",
    endedAtIso: "2026-12-16T20:15:47.000Z",
    previewUrl: null,
    status: "saved",
    localPath: "/Users/misha/uno-project/.uno/media/2026-12/voice-2026-12-16-20-15-05.webm",
    inProject: true,
    driveKey: "Recordings/2026-12/voice-2026-12-16-20-15-05.webm",
    shareUrl: "https://api.getuno.xyz/d/v1",
    error: null,
    ...overrides,
  };
}

describe("VoiceRecordingChips and VoiceRecordingMessagePills", () => {
  it("renders calm removable composer chip showing project save and duration", () => {
    const html = renderToStaticMarkup(
      <VoiceRecordingChips threadKey="t1" clips={[sampleDraft()]} />,
    );
    expect(html).toContain("Сохранено в проект");
    expect(html).toContain("0:42");
    expect(html).toContain("voice-recording-chip-remove");
    expect(html).not.toContain("<voice_recording");
  });

  it("renders Recordings label when saved outside a project", () => {
    const html = renderToStaticMarkup(
      <VoiceRecordingChips
        threadKey="t1"
        clips={[
          sampleDraft({
            inProject: false,
            localPath: "/Users/misha/Recordings/2026-12/voice-2026-12-16-20-15-05.webm",
            status: "saved-local",
          }),
        ]}
      />,
    );
    expect(html).toContain("Сохранено в Recordings");
  });

  it("renders sent voice pills cleanly without dumping raw XML", () => {
    const payload = appendVoiceRecordingsToPrompt("Please edit this take", [
      {
        name: "voice-2026-12-16-20-15-05.webm",
        durationMs: 42_000,
        startedAtIso: "2026-12-16T20:15:05.000Z",
        localPath: "/Users/misha/uno-project/.uno/media/2026-12/voice-2026-12-16-20-15-05.webm",
        driveKey: "Recordings/2026-12/voice-2026-12-16-20-15-05.webm",
        shareUrl: "https://api.getuno.xyz/d/v1",
      },
    ]);
    const extracted = extractVoiceRecordingBlocks(payload);
    expect(extracted.text).toBe("Please edit this take");
    const html = renderToStaticMarkup(
      <VoiceRecordingMessagePills recordings={extracted.recordings} />,
    );
    expect(html).toContain("voice-2026-12-16-20-15-05.webm");
    expect(html).toContain("0:42");
    expect(html).toContain("В проекте");
    expect(html).not.toContain("&lt;voice_recording");
    expect(html).not.toContain("co-director");
  });
});

describe("resolveBotProjectCwd", () => {
  const projects = [
    { environmentId: "env-mac", name: "uno-project", cwd: "/Users/misha/uno-project" },
    { environmentId: "env-cloud", name: "seersite", cwd: "/home/uno/seersite" },
  ];

  it("resolves a verified local project cwd on the current environment", () => {
    expect(resolveBotProjectCwd({ projects: ["uno-project"] }, "env-mac", projects)).toBe(
      "/Users/misha/uno-project",
    );
  });

  it("returns null when the bot's project is only on another environment (safe fallback to Recordings)", () => {
    expect(resolveBotProjectCwd({ projects: ["seersite"] }, "env-mac", projects)).toBeNull();
    expect(resolveBotProjectCwd({ projects: [] }, "env-mac", projects)).toBeNull();
  });
});
