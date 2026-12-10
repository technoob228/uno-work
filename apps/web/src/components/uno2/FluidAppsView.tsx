/**
 * Fluid Apps showcase screen (`/apps`, BLUEPRINT.md §§4, 6):
 * - Featured fluid apps (Uno Cut — cloud UI + Spark + ephemeral render farm +
 *   local Mac files + network devices)
 * - Merges installed computer apps (`useProgramTiles`) so existing apps stay
 *   one click away
 *
 * Strictly zero colored side stripes.
 *
 * @module components/uno2/FluidAppsView
 */
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUpRightIcon,
  CloudIcon,
  CpuIcon,
  FolderIcon,
  HardDriveIcon,
  LayersIcon,
  SearchIcon,
  ShoppingBagIcon,
  SparklesIcon,
} from "lucide-react";
import { useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import {
  BUILTIN_FLUID_APPS,
  filterFluidApps,
  FLUID_APP_CAPABILITY_META,
} from "../../uno2/fluidApps";
import type { FluidAppCapability, FluidAppManifest } from "../../uno2/types";
import { useProgramTiles } from "../computer/useProgramTiles";
import { SidebarShowButton } from "../sidebar/SidebarShowButton";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";

const CAPABILITY_FILTERS: readonly {
  readonly id: FluidAppCapability | "all";
  readonly label: string;
}[] = [
  { id: "all", label: "Все приложения" },
  { id: "render_farm", label: "Рендер-ферма" },
  { id: "spark", label: "Spark" },
  { id: "local_files", label: "Локальные файлы" },
  { id: "devices", label: "Устройства" },
];

function FluidAppCard(props: { readonly app: FluidAppManifest; readonly onOpen: () => void }) {
  return (
    <div
      data-testid={`fluid-app-card-${props.app.id}`}
      className={cn(
        "flex flex-col gap-3 rounded-2xl border bg-card p-5 transition-colors",
        props.app.featured ? "border-primary/40 bg-primary/4" : "border-border",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl border border-border bg-background text-xl">
            {props.app.emoji}
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold text-foreground">{props.app.name}</h3>
              <Badge
                variant={
                  props.app.status === "live"
                    ? "success"
                    : props.app.status === "beta"
                      ? "warning"
                      : "info"
                }
                size="sm"
              >
                {props.app.status === "live"
                  ? "Флюидное приложение"
                  : props.app.status === "beta"
                    ? "Beta"
                    : "Готово"}
              </Badge>
            </div>
            <p className="mt-0.5 text-xs font-medium text-muted-foreground">{props.app.tagline}</p>
          </div>
        </div>
        <Button size="sm" onClick={props.onOpen} data-testid={`open-fluid-app-${props.app.id}`}>
          Открыть
          <ArrowUpRightIcon className="size-3.5" />
        </Button>
      </div>

      <p className="text-xs leading-relaxed text-muted-foreground">{props.app.description}</p>

      <div className="flex flex-wrap gap-1.5">
        {props.app.capabilities.map((cap) => (
          <Badge key={cap} variant="outline" size="sm">
            {FLUID_APP_CAPABILITY_META[cap].short}
          </Badge>
        ))}
      </div>

      {props.app.metricsLabel ? (
        <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-background/70 px-3 py-1.5 text-[11px] text-muted-foreground">
          <SparklesIcon className="size-3.5 text-primary" />
          <span>{props.app.metricsLabel}</span>
        </div>
      ) : null}
    </div>
  );
}

export function FluidAppsView() {
  const navigate = useNavigate();
  const { tiles, hasStore } = useProgramTiles();
  const [query, setQuery] = useState("");
  const [capability, setCapability] = useState<FluidAppCapability | "all">("all");

  const fluidApps = useMemo(
    () => filterFluidApps(BUILTIN_FLUID_APPS, query, capability),
    [capability, query],
  );

  const openFluidApp = (app: FluidAppManifest) => {
    if (app.openRoute === "/bots/uno-cut") {
      void navigate({ to: "/bots/$botId", params: { botId: "uno-cut" } });
      return;
    }
    if (app.openRoute === "/files") {
      void navigate({ to: "/files" });
      return;
    }
    if (app.openRoute === "/computers") {
      void navigate({ to: "/computers" });
      return;
    }
    if (app.externalUrl) {
      window.open(app.externalUrl, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden bg-background text-foreground">
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto"
        data-testid="fluid-apps-view"
      >
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <SidebarShowButton />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base font-semibold">Приложения — Флюидный компьютер</h1>
                <Badge variant="info" size="sm">
                  {BUILTIN_FLUID_APPS.length} флюидных
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                Софт не привязан к одному серверу: облачный UI + Spark + эфемерные ВМ из пула часов
                + локальные файлы Mac.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/sites" })}>
              <CloudIcon className="size-4" />
              Сайты и хостинг
            </Button>
            {hasStore ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void navigate({ to: "/computer", search: { store: "1" } })}
              >
                <ShoppingBagIcon className="size-4" />
                App Store
              </Button>
            ) : null}
          </div>
        </header>

        <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-5 sm:px-6">
          {/* Search & capability filters */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-56 flex-1">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Поиск приложений…"
                className="pl-8 text-xs"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {CAPABILITY_FILTERS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setCapability(item.id)}
                  className={cn(
                    "cursor-pointer rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors",
                    capability === item.id
                      ? "border-primary bg-primary/10 text-foreground"
                      : "border-border bg-card text-muted-foreground hover:text-foreground",
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* Featured Fluid Apps */}
          <section className="flex flex-col gap-3">
            <div className="grid gap-4 lg:grid-cols-2">
              {fluidApps.map((app) => (
                <div key={app.id} className={app.featured ? "lg:col-span-2" : undefined}>
                  <FluidAppCard app={app} onOpen={() => openFluidApp(app)} />
                </div>
              ))}
            </div>
          </section>

          {/* How Fluid Apps compose compute & storage */}
          <section className="grid gap-3 sm:grid-cols-4">
            {[
              {
                icon: SparklesIcon,
                title: "Spark + KV",
                desc: "Мгновенный бэкенд и состояние без дежурных ВМ",
              },
              {
                icon: CpuIcon,
                title: "Эфемерные ВМ",
                desc: "Рендер-фермы и сборки из свободного пула CU-ч",
              },
              {
                icon: FolderIcon,
                title: "Локальный Mac",
                desc: "Доступ к тяжёлым исходникам по hand_protocol_v1",
              },
              {
                icon: HardDriveIcon,
                title: "S3 / Uno Drive",
                desc: "Общие медиафайлы, артефакты и результаты рендера",
              },
            ].map((pillar) => {
              const Icon = pillar.icon;
              return (
                <div
                  key={pillar.title}
                  className="flex flex-col gap-1.5 rounded-xl border border-border bg-card p-3.5"
                >
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                    <Icon className="size-3.5 text-primary" />
                    {pillar.title}
                  </span>
                  <p className="text-[11px] text-muted-foreground">{pillar.desc}</p>
                </div>
              );
            })}
          </section>

          {/* Installed computer apps */}
          {tiles.length > 0 ? (
            <section className="flex flex-col gap-2.5">
              <div className="flex items-center gap-2">
                <LayersIcon className="size-4 text-muted-foreground" />
                <h2 className="text-sm font-semibold">Приложения на подключённых компьютерах</h2>
                <Badge variant="secondary" size="sm">
                  {tiles.length}
                </Badge>
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {tiles.map((tile) => (
                  <button
                    key={tile.key}
                    type="button"
                    onClick={() => {
                      if (tile.openUrl) {
                        void navigate({
                          to: "/app",
                          search: {
                            url: tile.openUrl,
                            name: tile.name,
                            ...(tile.icon ? { icon: tile.icon } : {}),
                          },
                        });
                      } else {
                        void navigate({ to: "/computer", search: { app: tile.key } });
                      }
                    }}
                    className="flex cursor-pointer items-center gap-3 rounded-xl border border-border bg-card p-3 text-left transition-colors hover:bg-accent/50"
                  >
                    <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-base">
                      {tile.icon}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{tile.name}</p>
                      <p className="truncate text-xs text-muted-foreground">{tile.status}</p>
                    </div>
                    <ArrowUpRightIcon className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </SidebarInset>
  );
}
