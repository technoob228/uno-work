/**
 * pcmCapture - real-time 16 kHz mono PCM microphone capture for live dictation.
 *
 * Captures Float32 frames from `getUserMedia` via an inline `AudioWorklet`
 * (falling back to `ScriptProcessorNode` if AudioWorklet is unavailable),
 * downsamples to 16-bit signed little-endian PCM at 16 kHz, streams ~200 ms
 * chunks to the caller, exposes live normalized RMS levels via `onLevel` (so
 * visual waveforms never open a second `getUserMedia` stream), and keeps a
 * bounded copy so we can transparently fall back to WAV batch transcription
 * (and Retry) if the streaming gateway is busy.
 */

import { UNO_TRANSCRIBE_STREAM_SAMPLE_RATE } from "@t3tools/contracts";

const DEFAULT_CHUNK_MS = 200;
/** ~10 MB raw PCM ≈ 5.5 minutes at 16 kHz 16-bit mono, comfortably within batch limits. */
const MAX_STORED_PCM_BYTES = 10 * 1024 * 1024;
const MIN_SPEECH_PEAK = 0.012;

export interface PcmCaptureResult {
  readonly pcmChunks: readonly Uint8Array[];
  readonly sampleRate: number;
  readonly durationMs: number;
  readonly maxPeak: number;
}

export interface PcmDictationCapture {
  readonly startedAt: number;
  readonly sampleRate: number;
  readonly stop: () => PcmCaptureResult;
  readonly cancel: () => void;
}

export function isPcmCaptureSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.AudioContext !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}

/** Linear-interpolation downsample from arbitrary AudioContext rate to target PCM16. */
export function downsampleFloat32ToInt16(
  input: Float32Array,
  inputSampleRate: number,
  outputSampleRate: number,
): Int16Array {
  if (input.length === 0 || inputSampleRate <= 0 || outputSampleRate <= 0) {
    return new Int16Array(0);
  }

  if (inputSampleRate === outputSampleRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const s = Math.max(-1, Math.min(1, input[i] ?? 0));
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    }
    return out;
  }

  const ratio = inputSampleRate / outputSampleRate;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = input[idx] ?? 0;
    const s1 = input[Math.min(idx + 1, input.length - 1)] ?? s0;
    const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
    out[i] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
  }
  return out;
}

export function int16ToLittleEndianBytes(samples: Int16Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i += 1) {
    view.setInt16(i * 2, samples[i] ?? 0, true);
  }
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }
  return btoa(binary);
}

/** Wrap raw 16-bit mono little-endian PCM chunks in a standard 44-byte RIFF WAV header. */
export function encodeWavFromPcm16(chunks: readonly Uint8Array[], sampleRate: number): Blob {
  let dataLength = 0;
  for (const chunk of chunks) dataLength += chunk.byteLength;

  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataLength, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataLength, true);

  const out = new Uint8Array(buffer);
  let offset = 44;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export function hasSpeechEnergy(maxPeak: number): boolean {
  return maxPeak >= MIN_SPEECH_PEAK;
}

/** Compute normalized 0..1 visual voice level from a Float32 PCM frame. */
export function computeFrameVoiceLevel(frame: Float32Array): number {
  if (frame.length === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < frame.length; i += 1) {
    const s = frame[i] ?? 0;
    sumSquares += s * s;
  }
  return Math.min(1, Math.sqrt(sumSquares / frame.length) * 6.5);
}

const WORKLET_SOURCE = `
class UnoPcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel && channel.length > 0) {
      this.port.postMessage(new Float32Array(channel));
    }
    return true;
  }
}
registerProcessor("uno-pcm-capture", UnoPcmCaptureProcessor);
`;

async function acquireMicrophoneStream(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (firstErr) {
    const name = firstErr instanceof Error ? firstErr.name : "";
    if (
      name === "NotAllowedError" ||
      name === "PermissionDeniedError" ||
      name === "NotFoundError" ||
      name === "DevicesNotFoundError"
    ) {
      throw firstErr;
    }
    // Retry once without audio DSP constraints (helps with macOS Screen Recording or Continuity mic).
    return await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  }
}

export async function startPcmDictationCapture(options: {
  readonly sampleRate?: number;
  readonly chunkMs?: number;
  readonly onChunk: (pcmBytes: Uint8Array) => void;
  readonly onLevel?: (level: number) => void;
}): Promise<PcmDictationCapture> {
  const targetRate = options.sampleRate ?? UNO_TRANSCRIBE_STREAM_SAMPLE_RATE;
  const chunkSamples = Math.max(
    800,
    Math.round((targetRate * (options.chunkMs ?? DEFAULT_CHUNK_MS)) / 1000),
  );

  const stream = await acquireMicrophoneStream();

  let audioContext: AudioContext;
  try {
    audioContext = new AudioContext({ sampleRate: targetRate });
  } catch {
    audioContext = new AudioContext();
  }
  if (audioContext.state === "suspended") {
    await audioContext.resume().catch(() => {});
  }

  const source = audioContext.createMediaStreamSource(stream);
  const muteGain = audioContext.createGain();
  muteGain.gain.value = 0;
  muteGain.connect(audioContext.destination);

  const startedAt = Date.now();
  let stopped = false;
  let maxPeak = 0;
  let totalStoredBytes = 0;
  const recordedChunks: Uint8Array[] = [];
  let accumulator: Int16Array = new Int16Array(chunkSamples);
  let accLen = 0;

  const emitChunk = (samples: Int16Array) => {
    if (samples.length === 0) return;
    const bytes = int16ToLittleEndianBytes(samples);
    if (totalStoredBytes + bytes.byteLength <= MAX_STORED_PCM_BYTES) {
      recordedChunks.push(bytes);
      totalStoredBytes += bytes.byteLength;
    }
    options.onChunk(bytes);
  };

  const handleFloatFrame = (frame: Float32Array) => {
    if (stopped || frame.length === 0) return;
    let framePeak = 0;
    let sumSquares = 0;
    for (let i = 0; i < frame.length; i += 1) {
      const s = frame[i] ?? 0;
      const a = Math.abs(s);
      if (a > framePeak) framePeak = a;
      sumSquares += s * s;
    }
    if (framePeak > maxPeak) maxPeak = framePeak;
    if (options.onLevel) {
      options.onLevel(Math.min(1, Math.sqrt(sumSquares / frame.length) * 6.5));
    }

    const pcm16 = downsampleFloat32ToInt16(frame, audioContext.sampleRate, targetRate);
    let offset = 0;
    while (offset < pcm16.length) {
      const take = Math.min(chunkSamples - accLen, pcm16.length - offset);
      accumulator.set(pcm16.subarray(offset, offset + take), accLen);
      accLen += take;
      offset += take;
      if (accLen >= chunkSamples) {
        emitChunk(accumulator);
        accumulator = new Int16Array(chunkSamples);
        accLen = 0;
      }
    }
  };

  let processorNode: AudioNode | null = null;
  let workletNode: AudioWorkletNode | null = null;
  const handleWorkletMessage = (event: Event) => {
    const data = (event as MessageEvent<unknown>).data;
    if (data instanceof Float32Array) {
      handleFloatFrame(data);
    }
  };

  if (audioContext.audioWorklet) {
    try {
      const blob = new Blob([WORKLET_SOURCE], { type: "application/javascript" });
      const blobUrl = URL.createObjectURL(blob);
      try {
        await audioContext.audioWorklet.addModule(blobUrl);
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
      workletNode = new AudioWorkletNode(audioContext, "uno-pcm-capture");
      workletNode.port.addEventListener("message", handleWorkletMessage);
      workletNode.port.start();
      source.connect(workletNode);
      workletNode.connect(muteGain);
      processorNode = workletNode;
    } catch {
      workletNode = null;
    }
  }

  if (!processorNode) {
    const scriptNode = audioContext.createScriptProcessor(4096, 1, 1);
    scriptNode.addEventListener("audioprocess", (event: AudioProcessingEvent) => {
      handleFloatFrame(event.inputBuffer.getChannelData(0));
    });
    source.connect(scriptNode);
    scriptNode.connect(muteGain);
    processorNode = scriptNode;
  }

  const teardown = () => {
    options.onLevel?.(0);
    if (workletNode) {
      workletNode.port.removeEventListener("message", handleWorkletMessage);
      workletNode.port.close();
    }
    try {
      source.disconnect();
      processorNode?.disconnect();
      muteGain.disconnect();
    } catch {
      // Already disconnected.
    }
    for (const track of stream.getTracks()) track.stop();
    void audioContext.close().catch(() => {});
  };

  return {
    startedAt,
    sampleRate: targetRate,
    stop: () => {
      if (!stopped) {
        stopped = true;
        if (accLen > 0) {
          emitChunk(accumulator.subarray(0, accLen));
          accLen = 0;
        }
        teardown();
      }
      return {
        pcmChunks: recordedChunks,
        sampleRate: targetRate,
        durationMs: Math.max(0, Date.now() - startedAt),
        maxPeak,
      };
    },
    cancel: () => {
      if (stopped) return;
      stopped = true;
      accLen = 0;
      recordedChunks.length = 0;
      teardown();
    },
  };
}
