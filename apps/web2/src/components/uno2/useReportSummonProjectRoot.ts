import type { DesktopSummonBridge } from "@t3tools/contracts";
import { useEffect, useRef } from "react";

/**
 * Reports the human-selected local project folder to the desktop main process
 * once whenever the selection changes (never per model action).
 */
export function useReportSummonProjectRoot(
  bridge: Pick<DesktopSummonBridge, "setProjectRoot"> | undefined,
  projectRoot: string | null | undefined,
  options?: { readonly clearOnUnmount?: boolean },
): void {
  const normalized =
    typeof projectRoot === "string" && projectRoot.trim().length > 0 ? projectRoot.trim() : null;
  const lastReportedRef = useRef<string | null | undefined>(undefined);
  const bridgeRef = useRef(bridge);
  bridgeRef.current = bridge;

  useEffect(() => {
    const setProjectRoot = bridge?.setProjectRoot;
    if (!setProjectRoot) return;
    if (lastReportedRef.current === normalized) return;
    lastReportedRef.current = normalized;
    void setProjectRoot(normalized).catch(() => undefined);
  }, [bridge?.setProjectRoot, normalized]);

  useEffect(() => {
    if (!options?.clearOnUnmount) return;
    return () => {
      if (lastReportedRef.current !== null && lastReportedRef.current !== undefined) {
        lastReportedRef.current = null;
        void bridgeRef.current?.setProjectRoot?.(null).catch(() => undefined);
      }
    };
  }, [options?.clearOnUnmount]);
}
