import { describe, expect, it } from "vitest";

import {
  bytesToBase64,
  computeFrameVoiceLevel,
  downsampleFloat32ToInt16,
  encodeWavFromPcm16,
  hasSpeechEnergy,
  int16ToLittleEndianBytes,
} from "./pcmCapture";

describe("downsampleFloat32ToInt16", () => {
  it("downsamples 48kHz to 16kHz preserving signal bounds", () => {
    const input = new Float32Array(480);
    input.fill(0.5);
    const out = downsampleFloat32ToInt16(input, 48_000, 16_000);
    expect(out.length).toBe(160);
    expect(out[0]).toBe(Math.round(0.5 * 0x7fff));
  });

  it("clamps samples outside [-1, 1]", () => {
    const input = new Float32Array([-2, 2]);
    const out = downsampleFloat32ToInt16(input, 16_000, 16_000);
    expect(out[0]).toBe(-32768);
    expect(out[1]).toBe(32767);
  });
});

describe("encodeWavFromPcm16", () => {
  it("writes a valid 44-byte RIFF PCM WAV header followed by payload", async () => {
    const chunk = int16ToLittleEndianBytes(new Int16Array([0, 1000, -1000]));
    const wav = encodeWavFromPcm16([chunk], 16_000);
    const buf = await wav.arrayBuffer();
    const view = new DataView(buf);

    expect(buf.byteLength).toBe(44 + chunk.byteLength);
    expect(String.fromCharCode(...new Uint8Array(buf, 0, 4))).toBe("RIFF");
    expect(String.fromCharCode(...new Uint8Array(buf, 8, 4))).toBe("WAVE");
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(chunk.byteLength);
    expect(view.getInt16(46, true)).toBe(1000);
    expect(view.getInt16(48, true)).toBe(-1000);
  });
});

describe("bytesToBase64, hasSpeechEnergy and computeFrameVoiceLevel", () => {
  it("round-trips bytes cleanly", () => {
    const bytes = new Uint8Array([1, 2, 3, 255]);
    expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
  });

  it("distinguishes dead silence from speech and computes clamped voice level", () => {
    expect(hasSpeechEnergy(0)).toBe(false);
    expect(hasSpeechEnergy(0.004)).toBe(false);
    expect(hasSpeechEnergy(0.05)).toBe(true);
    expect(computeFrameVoiceLevel(new Float32Array([0, 0, 0]))).toBe(0);
    expect(computeFrameVoiceLevel(new Float32Array([0.1, -0.1, 0.1, -0.1]))).toBeCloseTo(0.65, 2);
    expect(computeFrameVoiceLevel(new Float32Array([1, -1]))).toBe(1);
  });
});
