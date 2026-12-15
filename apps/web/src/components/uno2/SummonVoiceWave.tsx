/**
 * Live voice wave for the Quick Bar "listening" state.
 *
 * Opens its own analyser on the microphone while recording (the recorder in
 * `useDictation` keeps its own stream), so the bars follow the real voice
 * level. Without microphone access it falls back to a calm breathing wave so
 * the state still reads as "recording" at a glance.
 *
 * @module components/uno2/SummonVoiceWave
 */
import { useEffect, useRef } from "react";

const BAR_COUNT = 24;

export function SummonVoiceWave(props: { readonly active: boolean }) {
  const barsRef = useRef<(HTMLSpanElement | null)[]>([]);

  useEffect(() => {
    if (!props.active) return;
    let cancelled = false;
    let frame = 0;
    let stream: MediaStream | null = null;
    let audioContext: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    let data: Uint8Array<ArrayBuffer> | null = null;
    const smoothed = Array.from({ length: BAR_COUNT }, () => 0.08);
    const startedAt = performance.now();

    const paint = () => {
      if (cancelled) return;
      const t = (performance.now() - startedAt) / 1000;
      let level = 0;
      if (analyser && data) {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const sample of data) {
          const v = (sample - 128) / 128;
          sum += v * v;
        }
        level = Math.min(1, Math.sqrt(sum / data.length) * 7);
      }
      for (let i = 0; i < BAR_COUNT; i += 1) {
        const center = 1 - Math.abs(i - (BAR_COUNT - 1) / 2) / (BAR_COUNT / 2);
        const breathing = 0.3 + 0.22 * Math.sin(t * 3 + i * 0.6);
        const voice = level * (0.35 + 0.65 * center) * (0.75 + 0.25 * Math.sin(t * 9 + i * 1.7));
        const target = Math.max(breathing, voice);
        smoothed[i] = smoothed[i]! + (target - smoothed[i]!) * 0.35;
        const bar = barsRef.current[i];
        if (bar) bar.style.transform = `scaleY(${Math.max(0.14, Math.min(1, smoothed[i]!))})`;
      }
      frame = requestAnimationFrame(paint);
    };

    void (async () => {
      try {
        if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;
        const media = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (cancelled) {
          for (const track of media.getTracks()) track.stop();
          return;
        }
        stream = media;
        audioContext = new AudioContext();
        analyser = audioContext.createAnalyser();
        analyser.fftSize = 512;
        data = new Uint8Array(new ArrayBuffer(analyser.fftSize));
        audioContext.createMediaStreamSource(media).connect(analyser);
      } catch {
        // No analyser: the breathing wave still shows that recording is on.
      }
    })();
    frame = requestAnimationFrame(paint);

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      if (stream) for (const track of stream.getTracks()) track.stop();
      void audioContext?.close().catch(() => undefined);
    };
  }, [props.active]);

  return (
    <span aria-hidden className="summon-wave" data-testid="summon-voice-wave">
      {Array.from({ length: BAR_COUNT }, (_, i) => (
        <span
          // Fixed-length decorative bars; index is the identity.
          key={i}
          ref={(el) => {
            barsRef.current[i] = el;
          }}
          className="summon-wave-bar"
        />
      ))}
    </span>
  );
}
