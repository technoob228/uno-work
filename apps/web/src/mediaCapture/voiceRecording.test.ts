import { describe, expect, it } from "vitest";

import {
  VOICE_CO_DIRECTOR_HINT,
  appendVoiceRecordingsToPrompt,
  buildVoiceRecordingBlock,
  extensionForAudioMime,
  extractVoiceRecordingBlocks,
  voiceRecordingFileName,
} from "./voiceRecording";

describe("voiceRecording naming and MIME helpers", () => {
  it("picks clean extensions matching the recorder MIME type", () => {
    expect(extensionForAudioMime("audio/webm;codecs=opus")).toBe("webm");
    expect(extensionForAudioMime("audio/webm")).toBe("webm");
    expect(extensionForAudioMime("audio/mp4")).toBe("m4a");
    expect(extensionForAudioMime("audio/mp4;codecs=mp4a.40.2")).toBe("m4a");
    expect(extensionForAudioMime("audio/ogg;codecs=opus")).toBe("ogg");
  });

  it("produces shell-safe timestamped filenames", () => {
    const date = new Date(2026, 11, 16, 20, 9, 6);
    expect(voiceRecordingFileName(date, "audio/webm;codecs=opus")).toBe(
      "voice-2026-12-16-20-09-06.webm",
    );
    expect(voiceRecordingFileName(date, "audio/mp4")).toBe("voice-2026-12-16-20-09-06.m4a");
  });
});

describe("voiceRecording XML formatting and extraction", () => {
  const sample = {
    name: 'voice-2026-12-16-20-09-06 "take 1".webm',
    durationMs: 42_400,
    startedAtIso: "2026-12-16T20:09:06.000Z",
    localPath: "/Users/misha/uno-project/.uno/media/2026-12/voice-2026-12-16-20-09-06.webm",
    driveKey: "Recordings/2026-12/voice-2026-12-16-20-09-06.webm",
    shareUrl: "https://api.getuno.xyz/d/tok?a=1&b=2",
  };

  it("formats <voice_recording> with metadata attributes and co-director handoff", () => {
    const block = buildVoiceRecordingBlock(sample);
    expect(block).toContain("<voice_recording ");
    expect(block).toContain('duration="0:42"');
    expect(block).toContain('timestamp="2026-12-16T20:09:06.000Z"');
    expect(block).toContain(`path="${sample.localPath}"`);
    expect(block).toContain(`drive_key="${sample.driveKey}"`);
    expect(block).toContain('link="https://api.getuno.xyz/d/tok?a=1&amp;b=2"');
    expect(block).toContain(VOICE_CO_DIRECTOR_HINT);
    expect(block).toContain("</voice_recording>");
  });

  it("round-trips a single voice block cleanly without leaking XML into visible text", () => {
    const payload = appendVoiceRecordingsToPrompt("Cut the silence at 0:08 and render.", [sample]);
    const extracted = extractVoiceRecordingBlocks(payload);
    expect(extracted.text).toBe("Cut the silence at 0:08 and render.");
    expect(extracted.recordings).toEqual([
      {
        name: sample.name,
        duration: "0:42",
        timestamp: sample.startedAtIso,
        localPath: sample.localPath,
        driveKey: sample.driveKey,
        shareUrl: sample.shareUrl,
      },
    ]);
  });

  it("extracts multiple voice blocks recorded in the same message", () => {
    const second = {
      name: "voice-2026-12-16-20-10-00.webm",
      durationMs: 12_000,
      startedAtIso: "2026-12-16T20:10:00.000Z",
      localPath: "/Users/misha/Recordings/2026-12/voice-2026-12-16-20-10-00.webm",
      driveKey: null,
      shareUrl: null,
    };
    const payload = appendVoiceRecordingsToPrompt("Take 1 and take 2", [sample, second]);
    const extracted = extractVoiceRecordingBlocks(payload);
    expect(extracted.text).toBe("Take 1 and take 2");
    expect(extracted.recordings).toHaveLength(2);
    expect(extracted.recordings[1]).toEqual({
      name: second.name,
      duration: "0:12",
      timestamp: second.startedAtIso,
      localPath: second.localPath,
      driveKey: null,
      shareUrl: null,
    });
  });

  it("handles voice-only messages with no typed text and leaves ordinary messages untouched", () => {
    const voiceOnly = appendVoiceRecordingsToPrompt("", [sample]);
    const extracted = extractVoiceRecordingBlocks(voiceOnly);
    expect(extracted.text).toBe("");
    expect(extracted.recordings).toHaveLength(1);

    expect(extractVoiceRecordingBlocks("plain text <voice_recording broken")).toEqual({
      text: "plain text <voice_recording broken",
      recordings: [],
    });
    expect(appendVoiceRecordingsToPrompt("hello", [])).toBe("hello");
  });
});
