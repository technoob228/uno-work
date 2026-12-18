/**
 * "+ Task" on Home's Tasks card asks the Home composer to read as a new task
 * ("New task for Cooper…") instead of only moving the cursor into "Message
 * Cooper" (night QA 18.12, №26). The hint holds until focus leaves the
 * composer or the message is sent.
 *
 * @module uno2/newTaskHint
 */
import { useCallback, useEffect, useState } from "react";

const NEW_TASK_EVENT = "uno2:new-task";

export function requestNewTaskHint(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(NEW_TASK_EVENT));
}

export function newTaskPlaceholder(botName: string): string {
  return `New task for ${botName}…`;
}

export function useNewTaskHint(): readonly [boolean, () => void] {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const show = () => setOn(true);
    window.addEventListener(NEW_TASK_EVENT, show);
    return () => window.removeEventListener(NEW_TASK_EVENT, show);
  }, []);
  const clear = useCallback(() => setOn(false), []);
  return [on, clear] as const;
}
