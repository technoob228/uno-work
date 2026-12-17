/**
 * Live voice wave for the Quick Bar "listening" state.
 *
 * Driven directly by the shared `audioLevelRef` from `useDictation` /
 * `pcmCapture` — NEVER opens a second `getUserMedia` stream (preventing macOS
 * CoreAudio contention and dropped opening syllables). Falls back smoothly to
 * a subtle breathing animation while silent.
 *
 * @module components/uno2/SummonVoiceWave
 */
import { type RefObject, useEffect, useRef } from "react";

const BAR_COUNT = 16;

export function SummonVoiceWave(props: {
  readonly active: boolean;
  readonly levelRef?: RefObject<number> | undefined;
}) {
  const barsRef = useRef<(HTMLSpanElement | null)[]>([]);
  const levelRefProp = props.levelRef;

  useEffect(() => {
    if (!props.active) return;
    let cancelled = false;
    let frame = 0;
    const smoothed = Array.from({ length: BAR_COUNT }, () => 0.14);
    const startedAt = performance.now();

    const paint = () => {
      if (cancelled) return;
      const t = (performance.now() - startedAt) / 1000;
      const level = Math.max(0, Math.min(1, levelRefProp?.current ?? 0));
      for (let i = 0; i < BAR_COUNT; i += 1) {
        const center = 1 - Math.abs(i - (BAR_COUNT - 1) / 2) / (BAR_COUNT / 2);
        const breathing = 0.22 + 0.14 * Math.sin(t * 3.4 + i * 0.65);
        const voice = level * (0.35 + 0.65 * center) * (0.76 + 0.24 * Math.sin(t * 10 + i * 1.6));
        const target = Math.max(breathing, voice);
        smoothed[i] = smoothed[i]! + (target - smoothed[i]!) * 0.36;
        const bar = barsRef.current[i];
        if (bar) bar.style.transform = `scaleY(${Math.max(0.16, Math.min(1, smoothed[i]!))})`;
      }
      frame = requestAnimationFrame(paint);
    };

    frame = requestAnimationFrame(paint);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [levelRefProp, props.active]);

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
