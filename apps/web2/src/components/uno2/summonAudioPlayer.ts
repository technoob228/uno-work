/**
 * Gapless low-latency Web Audio PCM player for streaming TTS chunks
 * (ElevenLabs WebSocket `pcm_24000` signed 16-bit little-endian mono).
 *
 * Schedules incoming chunks back-to-back on an `AudioContext` timeline for
 * seamless speech playback and instant (< 5 ms) cancellation on Esc / hide.
 *
 * @module components/uno2/summonAudioPlayer
 */
import type { DesktopTtsAudioChunkEvent } from "@t3tools/contracts";

export interface SummonPcmAudioPlayer {
  readonly pushChunk: (chunk: DesktopTtsAudioChunkEvent, onFirstAudioPlay?: () => void) => void;
  readonly stop: () => void;
  readonly dispose: () => void;
}

function decodePcm16ToFloat32(base64: string): Float32Array {
  const binary = window.atob(base64);
  const byteLen = binary.length;
  const sampleCount = Math.floor(byteLen / 2);
  const floats = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    const lo = binary.charCodeAt(i * 2);
    const hi = binary.charCodeAt(i * 2 + 1);
    const signed = ((hi << 8) | lo) << 16 >> 16;
    floats[i] = signed / 32_768;
  }
  return floats;
}

export function createSummonPcmAudioPlayer(): SummonPcmAudioPlayer {
  let ctx: AudioContext | null = null;
  let activeSessionId: string | null = null;
  let nextStartTime = 0;
  let startedSession = false;
  const activeSources = new Set<AudioBufferSourceNode>();

  function ensureContext(sampleRate: number): AudioContext | null {
    if (typeof window === "undefined") return null;
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!ctx || ctx.state === "closed") {
      ctx = new AudioCtx({ sampleRate });
      nextStartTime = ctx.currentTime;
    }
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => undefined);
    }
    return ctx;
  }

  function stop(): void {
    activeSessionId = null;
    startedSession = false;
    for (const source of activeSources) {
      try {
        source.stop();
        source.disconnect();
      } catch {
        // ignore already-stopped sources
      }
    }
    activeSources.clear();
    if (ctx && ctx.state !== "closed") {
      nextStartTime = ctx.currentTime;
    }
  }

  function pushChunk(chunk: DesktopTtsAudioChunkEvent, onFirstAudioPlay?: () => void): void {
    if (!chunk.pcmBase64) return;
    if (activeSessionId !== chunk.sessionId) {
      stop();
      activeSessionId = chunk.sessionId;
      startedSession = false;
    }
    const audioCtx = ensureContext(chunk.sampleRate || 24_000);
    if (!audioCtx) return;

    const samples = decodePcm16ToFloat32(chunk.pcmBase64);
    if (samples.length === 0) return;

    const buffer = audioCtx.createBuffer(1, samples.length, chunk.sampleRate || 24_000);
    buffer.getChannelData(0).set(samples);

    const source = audioCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(audioCtx.destination);
    const startAt = Math.max(audioCtx.currentTime + 0.01, nextStartTime);
    nextStartTime = startAt + buffer.duration;
    activeSources.add(source);
    source.addEventListener("ended", () => {
      activeSources.delete(source);
    });
    source.start(startAt);
    if (!startedSession) {
      startedSession = true;
      onFirstAudioPlay?.();
    }
  }

  function dispose(): void {
    stop();
    if (ctx && ctx.state !== "closed") {
      void ctx.close().catch(() => undefined);
    }
    ctx = null;
  }

  return { pushChunk, stop, dispose };
}
