/**
 * Fluid Apps showcase model & catalog (Uno Work 2.0, BLUEPRINT.md §§4, 6).
 *
 * An app here does not live on one server: it combines an instant cloud UI
 * with cloud functions, short-lived render workers, files on a connected
 * computer, and devices on the local network.
 *
 * @module uno2/fluidApps
 */
import type { FluidAppCapability, FluidAppManifest } from "./types";

export const FLUID_APP_CAPABILITY_META: Readonly<
  Record<FluidAppCapability, { readonly label: string; readonly short: string }>
> = {
  cloud_ui: { label: "Opens in the browser", short: "Cloud app" },
  spark: { label: "Cloud functions", short: "Cloud functions" },
  render_farm: { label: "Cloud render workers", short: "Cloud render" },
  local_files: { label: "Files on your Mac or server", short: "Mac files" },
  local_gpu: { label: "Your Mac's GPU", short: "Mac GPU" },
  devices: { label: "Devices on your network", short: "Local devices" },
  s3_drive: { label: "Uno Drive storage", short: "Storage" },
  kv_data: { label: "App data", short: "Data" },
};

/** Capabilities are listed most-telling first; rows show the first three. */
export const BUILTIN_FLUID_APPS: readonly FluidAppManifest[] = [
  {
    id: "uno-cut",
    name: "Uno Cut",
    emoji: "🎬",
    tagline: "Video editor using local Mac footage and cloud render workers.",
    description:
      "Opens instantly. Reads footage straight from your Mac and sends proxy and 4K renders to cloud workers, so your own computers stay free.",
    status: "live",
    featured: true,
    capabilities: ["local_files", "render_farm", "s3_drive", "cloud_ui", "spark", "devices"],
    // Opens the running Uno Cut from one of your computers (matched by name in Apps).
  },
  {
    id: "uno-docs-studio",
    name: "Uno Docs",
    emoji: "📄",
    tagline: "Shared docs, sheets and reports on top of Uno Drive.",
    description:
      "Works in the browser with your local projects and Uno Drive. Bots can write and update reports without a server of their own.",
    status: "ready",
    capabilities: ["cloud_ui", "s3_drive", "local_files", "kv_data"],
    openRoute: "/files",
  },
  {
    id: "uno-device-deck",
    name: "Uno Device Deck",
    emoji: "🎛️",
    tagline: "Control cameras, screens and speakers on your network from anywhere.",
    description:
      "Talks to cameras, TVs, speakers and lighting controllers through a connected Mac or Raspberry Pi.",
    status: "beta",
    capabilities: ["devices", "local_files", "cloud_ui", "spark"],
    openRoute: "/computers",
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
