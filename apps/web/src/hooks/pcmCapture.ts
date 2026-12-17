/**
 * pcmCapture - real-time 16 kHz mono PCM microphone capture for live dictation.
 *
 * Captures Float32 frames from `getUserMedia` via an inline `AudioWorklet`
 * (falling back to `ScriptProcessorNode` if AudioWorklet is unavailable).
 * The audio context and worklet are built once per page (`prewarmPcmCapture`)
 * and the Quick Bar can keep the microphone warm while it is on screen
 * (`holdWarmMicrophone`), so a take starts at the press with a ~350 ms
 * pre-roll instead of losing the first words. It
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

/** Speech that starts right at the key press is kept from a warm microphone. */
export const PCM_PRE_ROLL_MS = 350;
/** How long the microphone stays warm after the Quick Bar hides. */
export const WARM_MIC_LINGER_MS = 120_000;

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

// ---------------------------------------------------------------------------
// One audio graph per page: the AudioContext and worklet module are built
// once (pre-initialised), and a "warm" microphone can stay attached so the
// next take starts at the press with a short pre-roll.
// ---------------------------------------------------------------------------

type FrameListener = (frame: Float32Array) => void;

interface MicGraph {
  readonly context: AudioContext;
  readonly listeners: Set<FrameListener>;
  /** Last ~PCM_PRE_ROLL_MS of frames, oldest first. */
  readonly ring: Float32Array[];
  ringSamples: number;
  closed: boolean;
  readonly close: () => void;
}

let sharedContext: AudioContext | null = null;
let sharedWorklet: Promise<boolean> | null = null;
let warmGraph: Promise<MicGraph> | null = null;
let warmHolds = 0;
let warmReleaseTimer: ReturnType<typeof setTimeout> | null = null;
let openGraphs = 0;

function getSharedContext(sampleRate: number): AudioContext {
  if (
    sharedContext &&
    sharedContext.state !== "closed" &&
    sharedContext.sampleRate === sampleRate
  ) {
    return sharedContext;
  }
  try {
    sharedContext = new AudioContext({ sampleRate });
  } catch {
    sharedContext = new AudioContext();
  }
  sharedWorklet = null;
  return sharedContext;
}

function ensureWorklet(context: AudioContext): Promise<boolean> {
  if (sharedWorklet) return sharedWorklet;
  sharedWorklet = (async () => {
    if (!context.audioWorklet) return false;
    const blobUrl = URL.createObjectURL(
      new Blob([WORKLET_SOURCE], { type: "application/javascript" }),
    );
    try {
      await context.audioWorklet.addModule(blobUrl);
      return true;
    } catch {
      return false;
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  })();
  return sharedWorklet;
}

/** Builds the audio context and capture worklet ahead of time (no microphone). */
export function prewarmPcmCapture(sampleRate: number = UNO_TRANSCRIBE_STREAM_SAMPLE_RATE): void {
  if (!isPcmCaptureSupported()) return;
  try {
    const context = getSharedContext(sampleRate);
    void ensureWorklet(context).then(() => {
      // Built, but idle: don't keep the audio device running until a take.
      if (openGraphs === 0 && context.state === "running") void context.suspend().catch(() => {});
    });
  } catch {
    // A later start builds it the normal way.
  }
}

async function openMicGraph(sampleRate: number): Promise<MicGraph> {
  const stream = await acquireMicrophoneStream();
  const context = getSharedContext(sampleRate);
  // Counted before resuming, so an idle-suspend from a prewarm can't race it.
  openGraphs += 1;
  if (context.state === "suspended") await context.resume().catch(() => {});
  const source = context.createMediaStreamSource(stream);
  const muteGain = context.createGain();
  muteGain.gain.value = 0;
  muteGain.connect(context.destination);

  const listeners = new Set<FrameListener>();
  const maxRingSamples = Math.round((context.sampleRate * PCM_PRE_ROLL_MS) / 1000);
  const graph: MicGraph = {
    context,
    listeners,
    ring: [],
    ringSamples: 0,
    closed: false,
    close: () => undefined,
  };
  const onFrame = (frame: Float32Array) => {
    if (graph.closed || frame.length === 0) return;
    graph.ring.push(frame);
    graph.ringSamples += frame.length;
    while (graph.ring.length > 1 && graph.ringSamples - graph.ring[0]!.length >= maxRingSamples) {
      graph.ringSamples -= graph.ring.shift()!.length;
    }
    for (const listener of listeners) listener(frame);
  };

  let node: AudioNode;
  let port: MessagePort | null = null;
  const handleMessage = (event: Event) => {
    const data = (event as MessageEvent<unknown>).data;
    if (data instanceof Float32Array) onFrame(data);
  };
  if (await ensureWorklet(context)) {
    const worklet = new AudioWorkletNode(context, "uno-pcm-capture");
    port = worklet.port;
    port.addEventListener("message", handleMessage);
    port.start();
    node = worklet;
  } else {
    const scriptNode = context.createScriptProcessor(2048, 1, 1);
    scriptNode.addEventListener("audioprocess", (event: AudioProcessingEvent) => {
      onFrame(new Float32Array(event.inputBuffer.getChannelData(0)));
    });
    node = scriptNode;
  }
  source.connect(node);
  node.connect(muteGain);

  (graph as { close: () => void }).close = () => {
    if (graph.closed) return;
    graph.closed = true;
    listeners.clear();
    if (port) {
      port.removeEventListener("message", handleMessage);
      port.close();
    }
    try {
      source.disconnect();
      node.disconnect();
      muteGain.disconnect();
    } catch {
      // Already disconnected.
    }
    for (const track of stream.getTracks()) track.stop();
    openGraphs = Math.max(0, openGraphs - 1);
    // Idle between takes: the context stays built but stops pulling audio.
    if (openGraphs === 0 && context.state === "running") void context.suspend().catch(() => {});
  };
  return graph;
}

/**
 * Keeps the microphone open while the Quick Bar is on screen so the next
 * take starts instantly with a pre-roll. Pair every call with
 * `releaseWarmMicrophone`.
 */
export async function holdWarmMicrophone(
  sampleRate: number = UNO_TRANSCRIBE_STREAM_SAMPLE_RATE,
): Promise<boolean> {
  if (!isPcmCaptureSupported()) return false;
  warmHolds += 1;
  if (warmReleaseTimer !== null) {
    clearTimeout(warmReleaseTimer);
    warmReleaseTimer = null;
  }
  if (!warmGraph) {
    const opening = openMicGraph(sampleRate);
    warmGraph = opening;
    opening.catch(() => {
      if (warmGraph === opening) warmGraph = null;
    });
  }
  try {
    await warmGraph;
    return true;
  } catch {
    return false;
  }
}

/** Lets the warm microphone go after `lingerMs` (0 = now). */
export function releaseWarmMicrophone(lingerMs: number = WARM_MIC_LINGER_MS): void {
  warmHolds = Math.max(0, warmHolds - 1);
  if (warmHolds > 0) return;
  if (warmReleaseTimer !== null) clearTimeout(warmReleaseTimer);
  const closeNow = () => {
    warmReleaseTimer = null;
    if (warmHolds > 0) return;
    const pending = warmGraph;
    warmGraph = null;
    void pending?.then((graph) => graph.close()).catch(() => undefined);
  };
  if (lingerMs <= 0) closeNow();
  else warmReleaseTimer = setTimeout(closeNow, lingerMs);
}

export function isMicrophoneWarm(): boolean {
  return warmGraph !== null;
}

let lastFirstFrameMs: number | null = null;

/** Press → first audio frame of the last take (ms), once; for the timings line. */
export function takeLastFirstFrameMs(): number | null {
  const ms = lastFirstFrameMs;
  lastFirstFrameMs = null;
  return ms;
}

export async function startPcmDictationCapture(options: {
  readonly sampleRate?: number;
  readonly chunkMs?: number;
  readonly onChunk: (pcmBytes: Uint8Array) => void;
  readonly onLevel?: (level: number) => void;
  /** Called once with ms from this call to the first audio frame (pre-roll counts). */
  readonly onFirstFrame?: (elapsedMs: number) => void;
}): Promise<PcmDictationCapture> {
  const calledAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  const targetRate = options.sampleRate ?? UNO_TRANSCRIBE_STREAM_SAMPLE_RATE;
  const chunkSamples = Math.max(
    800,
    Math.round((targetRate * (options.chunkMs ?? DEFAULT_CHUNK_MS)) / 1000),
  );

  // A warm microphone (or one still opening) is shared; otherwise this take owns its own.
  let graph: MicGraph | null = null;
  let owned = false;
  if (warmGraph) {
    graph = await warmGraph.catch(() => null);
    if (graph?.closed) graph = null;
  }
  if (!graph) {
    graph = await openMicGraph(targetRate);
    owned = true;
  }
  const micGraph = graph;
  const contextRate = micGraph.context.sampleRate;

  const startedAt = Date.now();
  let stopped = false;
  let firstFrameSeen = false;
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
    if (!firstFrameSeen) {
      firstFrameSeen = true;
      const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      lastFirstFrameMs = Math.round(Math.max(0, nowMs - calledAt));
      options.onFirstFrame?.(lastFirstFrameMs);
    }
    let framePeak = 0;
    let sumSquares = 0;
    for (let i = 0; i < frame.length; i += 1) {
      const sample = frame[i] ?? 0;
      const a = Math.abs(sample);
      if (a > framePeak) framePeak = a;
      sumSquares += sample * sample;
    }
    if (framePeak > maxPeak) maxPeak = framePeak;
    options.onLevel?.(Math.min(1, Math.sqrt(sumSquares / frame.length) * 6.5));

    const pcm16 = downsampleFloat32ToInt16(frame, contextRate, targetRate);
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

  // Pre-roll: what the warm microphone heard just before the press.
  if (!owned) {
    for (const frame of micGraph.ring.slice()) handleFloatFrame(frame);
  }
  micGraph.listeners.add(handleFloatFrame);

  const teardown = () => {
    options.onLevel?.(0);
    micGraph.listeners.delete(handleFloatFrame);
    if (owned) micGraph.close();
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
