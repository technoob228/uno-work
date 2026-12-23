/**
 * One screen gives way to the next: the old one lifts away, then the new one
 * settles in. Steps and questions change through this, so the whole setup
 * moves in one way. Reduced motion: an instant change.
 *
 * @module components/onboarding/canon/SoftSwap
 */
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { cn } from "../../../lib/utils";

const LEAVE_MS = 220;

const reducedMotion = () =>
  typeof window !== "undefined" &&
  (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

export function SoftSwap(props: {
  /** A new id is a new screen; the same id just updates. */
  readonly id: string;
  readonly className?: string | undefined;
  /** The new screen is in place (not on the first one). */
  readonly onShown?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const { id, onShown } = props;
  const [shownId, setShownId] = useState(id);
  const leaving = shownId !== id;
  // What was on the screen last, kept while it leaves.
  const last = useRef(props.children);
  useLayoutEffect(() => {
    if (!leaving) last.current = props.children;
  });
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setShownId(id), reducedMotion() ? 0 : LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [id, leaving]);

  const first = useRef(true);
  const onShownRef = useRef(onShown);
  onShownRef.current = onShown;
  useLayoutEffect(() => {
    if (first.current) first.current = false;
    else onShownRef.current?.();
  }, [shownId]);

  return (
    <div
      key={shownId}
      inert={leaving}
      className={cn(props.className, leaving ? "uno-onb-leave" : null)}
    >
      {leaving ? last.current : props.children}
    </div>
  );
}
