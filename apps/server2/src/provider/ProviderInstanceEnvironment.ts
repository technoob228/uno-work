import type { ProviderInstanceEnvironment } from "@t3tools/contracts";

import type { NetworkExitEnvironment } from "../network/NetworkService.ts";
import { isInheritableHarnessEnv } from "../secretRedaction.ts";

/**
 * Окружение демона без секретов Uno, которые харнессу не нужны
 * (см. isInheritableHarnessEnv). Всё, что харнессу положено, драйвер
 * добавляет поверх явно.
 */
export function sanitizeInheritedHarnessEnvironment(
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  let next: NodeJS.ProcessEnv | undefined;
  for (const [name, value] of Object.entries(baseEnv)) {
    if (isInheritableHarnessEnv(name, value)) continue;
    next ??= { ...baseEnv };
    delete next[name];
  }
  return next ?? baseEnv;
}

export function mergeProviderInstanceEnvironment(
  environment: ProviderInstanceEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
  networkEnvironment?: NetworkExitEnvironment,
): NodeJS.ProcessEnv {
  const inherited = sanitizeInheritedHarnessEnvironment(baseEnv);
  const hasNetworkChanges =
    networkEnvironment !== undefined &&
    (networkEnvironment.unset.length > 0 || Object.keys(networkEnvironment.set).length > 0);
  if ((!environment || environment.length === 0) && !hasNetworkChanges) {
    return inherited;
  }

  const next: NodeJS.ProcessEnv = { ...inherited };
  if (networkEnvironment) {
    for (const name of networkEnvironment.unset) {
      delete next[name];
    }
    for (const [name, value] of Object.entries(networkEnvironment.set)) {
      next[name] = value;
    }
  }
  // Переменные экземпляра задал сам владелец для этого харнесса — их не чистим.
  if (environment) {
    for (const variable of environment) {
      next[variable.name] = variable.value;
    }
  }
  return next;
}
