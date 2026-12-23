import { useEffect, useState } from "react";

/** True once `ms` have passed since `since` (epoch ms); null — nothing is waited for. */
export function useWaitedFor(ms: number, since: number | null): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const left = since === null ? null : since + ms - Date.now();
    setOver(left !== null && left <= 0);
    if (left === null || left <= 0) return;
    const timer = window.setTimeout(() => setOver(true), left);
    return () => window.clearTimeout(timer);
  }, [ms, since]);
  return over;
}
