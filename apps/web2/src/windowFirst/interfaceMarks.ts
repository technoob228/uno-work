/**
 * What the desktop shell reads off the page to know how it is doing.
 *
 *   unoInterface — the page can speak for itself: it tells about a server that
 *     did not start (otherwise the shell shows its own dialog; main.ts).
 *   unoMounted — the app is up and works with this computer. The shell's
 *     over-the-air health check (uiOta) and the launch check read it, so with
 *     "window first" it waits until the server confirmed the computer.
 */
import { isComputerConfirmed, whenComputerConfirmed } from "./primaryComputer";

export function markInterfaceShown(): void {
  document.documentElement.dataset.unoInterface = "1";
}

export function markInterfaceMounted(): void {
  markInterfaceShown();
  const mounted = () => {
    document.documentElement.dataset.unoMounted = "1";
  };
  if (isComputerConfirmed()) mounted();
  else void whenComputerConfirmed().then(mounted);
}
