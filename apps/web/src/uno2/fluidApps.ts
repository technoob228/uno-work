/**
 * Fluid Apps showcase model & catalog (Uno Work 2.0, BLUEPRINT.md §§4, 6).
 *
 * A Fluid App does not live on one server: it combines an instant cloud UI
 * with Spark serverless functions, ephemeral compute from the CU-hours pool,
 * local computer files via `hand_protocol_v1`, and local network devices.
 *
 * @module uno2/fluidApps
 */
import type { FluidAppCapability, FluidAppManifest } from "./types";

export const FLUID_APP_CAPABILITY_META: Readonly<
  Record<FluidAppCapability, { readonly label: string; readonly short: string }>
> = {
  cloud_ui: { label: "Облачный UI", short: "Cloud UI" },
  spark: { label: "Spark Serverless", short: "Spark" },
  render_farm: { label: "Рендер-ферма (пул CU-ч)", short: "Рендер-ферма" },
  local_files: { label: "Локальные файлы (Mac / VPS)", short: "Локальные файлы" },
  local_gpu: { label: "Локальный GPU", short: "Local GPU" },
  devices: { label: "Устройства в сети (DMX / камеры)", short: "Устройства" },
  s3_drive: { label: "S3 / Uno Drive", short: "S3 / Drive" },
  kv_data: { label: "Сервис данных (KV / Spaces)", short: "KV / Spaces" },
};

export const BUILTIN_FLUID_APPS: readonly FluidAppManifest[] = [
  {
    id: "uno-cut",
    name: "Uno Cut",
    emoji: "🎬",
    tagline: "Флюидный видеоредактор: локальные исходники + облачная рендер-ферма",
    description:
      "Открывается мгновенно в Uno Work: лёгкая таймлайн-логика работает на Spark и KV, прокси и 4K-рендер раздаются на эфемерные ВМ из свободного пула CU-часов, а исходники читаются напрямую с вашего Mac по hand_protocol_v1.",
    status: "live",
    featured: true,
    capabilities: ["cloud_ui", "spark", "render_farm", "local_files", "s3_drive", "devices"],
    openRoute: "/bots/uno-cut",
    metricsLabel: "до 15 эфемерных узлов · резерв Always-On защищён",
  },
  {
    id: "uno-docs-studio",
    name: "Uno Docs & Decks",
    emoji: "📄",
    tagline: "Совместные документы, таблицы и отчёты поверх Uno Drive",
    description:
      "Мгновенный веб-интерфейс с доступом к локальным проектам и облачному S3. Боты могут собирать и обновлять отчёты без развёртывания отдельного сервера.",
    status: "ready",
    capabilities: ["cloud_ui", "s3_drive", "kv_data", "local_files"],
    openRoute: "/files",
    metricsLabel: "S3 + локальный кэш",
  },
  {
    id: "uno-device-deck",
    name: "Uno Device Deck",
    emoji: "🎛️",
    tagline: "Пульт локальных устройств и медиа в сети",
    description:
      "Управляет камерами, ТВ, колонками и DMX/OSC-контроллерами через подключённый Mac или Raspberry Pi по тонкому протоколу hand_protocol_v1.",
    status: "beta",
    capabilities: ["cloud_ui", "spark", "devices", "local_files"],
    openRoute: "/computers",
    metricsLabel: "hand_protocol_v1 · LAN bridge",
  },
];

export function filterFluidApps(
  apps: readonly FluidAppManifest[],
  query: string,
  capabilityFilter?: FluidAppCapability | "all",
): readonly FluidAppManifest[] {
  const needle = query.trim().toLowerCase();
  return apps.filter((app) => {
    if (
      capabilityFilter &&
      capabilityFilter !== "all" &&
      !app.capabilities.includes(capabilityFilter)
    ) {
      return false;
    }
    if (!needle) return true;
    return (
      app.name.toLowerCase().includes(needle) ||
      app.tagline.toLowerCase().includes(needle) ||
      app.description.toLowerCase().includes(needle)
    );
  });
}
