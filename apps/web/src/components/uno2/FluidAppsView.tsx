/**
 * Apps screen (`/apps`, BLUEPRINT.md §§4, 6), two calm lists:
 *
 * - Running on your computers — the live apps from the active computer; Open
 *   shows them in Uno Work's right panel, next to whatever you're doing.
 * - Uno apps — fluid apps (Uno Cut and friends): an icon tile, one plain
 *   sentence, one muted capability line and one quiet `Open`.
 *
 * One quiet line under the lists leads to Sites & hosting and the App Store.
 *
 * @module components/uno2/FluidAppsView
 */
import { useNavigate } from "@tanstack/react-router";
import {
  AppWindowIcon,
  ChevronRightIcon,
  ClapperboardIcon,
  FileTextIcon,
  GlobeIcon,
  SearchIcon,
  ShoppingBagIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

import {
  BUILTIN_FLUID_APPS,
  filterFluidApps,
  FLUID_APP_CAPABILITY_META,
} from "../../uno2/fluidApps";
import type { FluidAppManifest } from "../../uno2/types";
import type { ProgramTile } from "../computer/programModel";
import { useProgramTiles } from "../computer/useProgramTiles";
import { usePanelOpener } from "./usePanelOpener";
import {
  QuietButton,
  Uno2IconTile,
  Uno2Page,
  Uno2PageHeader,
  Uno2Row,
  Uno2Section,
} from "./uno2Layout";

const APP_ICONS: Readonly<Record<string, typeof AppWindowIcon>> = {
  "uno-cut": ClapperboardIcon,
  "uno-docs-studio": FileTextIcon,
  "uno-device-deck": SlidersHorizontalIcon,
};

/** `Mac files · Cloud render · Storage` — the first three capabilities, plain text. */
export function capabilityLine(app: FluidAppManifest): string {
  return app.capabilities
    .slice(0, 3)
    .map((cap) => FLUID_APP_CAPABILITY_META[cap].short)
    .join(" · ");
}

function AppDescription(props: { readonly line: string; readonly meta?: string }) {
  return (
    <>
      <span className="block">{props.line}</span>
      {props.meta ? (
        <span className="mt-1 block text-xs text-muted-foreground/80">{props.meta}</span>
      ) : null}
    </>
  );
}

/** The running tile that serves a fluid app (Uno Cut installed on a computer), if any. */
export function tileForFluidApp(
  app: Pick<FluidAppManifest, "id" | "name">,
  tiles: readonly Pick<ProgramTile, "key" | "name" | "openUrl" | "status">[],
): Pick<ProgramTile, "key" | "name" | "openUrl" | "status"> | null {
  const name = app.name.toLowerCase();
  return (
    tiles.find(
      (tile) =>
        tile.openUrl !== null &&
        tile.status === "running" &&
        (tile.key.toLowerCase().includes(app.id) || tile.name.toLowerCase() === name),
    ) ?? null
  );
}

function TileIcon(props: { readonly tile: ProgramTile }) {
  return (
    <Uno2IconTile>
      {props.tile.iconImage ? (
        <img src={props.tile.iconImage} alt="" className="size-5 rounded-sm object-contain" />
      ) : (
        <AppWindowIcon />
      )}
    </Uno2IconTile>
  );
}

function MoreLink(props: { readonly onClick: () => void; readonly children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      className="inline-flex cursor-pointer items-center gap-1.5 text-muted-foreground transition-colors hover:text-foreground [&_svg]:size-3.5"
    >
      {props.children}
      <ChevronRightIcon className="opacity-60" />
    </button>
  );
}

export function FluidAppsView() {
  const navigate = useNavigate();
  const { tiles, hasStore, loading } = useProgramTiles();
  const openInPanel = usePanelOpener();
  const [query, setQuery] = useState("");

  const fluidApps = useMemo(() => filterFluidApps(BUILTIN_FLUID_APPS, query), [query]);
  const installed = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? tiles.filter((tile) => tile.name.toLowerCase().includes(needle)) : tiles;
  }, [query, tiles]);

  const openFluidApp = (app: FluidAppManifest) => {
    const tile = tileForFluidApp(app, tiles);
    if (tile?.openUrl) {
      openInPanel({ url: tile.openUrl, name: app.name });
    } else if (app.openRoute === "/files") {
      void navigate({ to: "/files" });
    } else if (app.openRoute === "/computers") {
      void navigate({ to: "/computers" });
    } else if (app.externalUrl) {
      window.open(app.externalUrl, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <Uno2Page testId="fluid-apps-view" width="wide">
      <Uno2PageHeader
        title="Apps"
        description="What runs on your computers, and Uno apps that span them."
        action={
          <label className="relative block">
            <span className="sr-only">Search apps</span>
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search"
              className="h-8 w-44 rounded-lg border border-border bg-background pr-3 pl-8 text-[13px] text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-foreground/25"
            />
          </label>
        }
      />

      {installed.length > 0 ? (
        <Uno2Section
          label="On your computers"
          aside={`${installed.filter((tile) => tile.status === "running").length} running`}
          testId="apps-running"
        >
          {installed.map((tile) => (
            <Uno2Row
              key={tile.key}
              testId={`program-tile-${tile.key}`}
              leading={<TileIcon tile={tile} />}
              title={tile.name}
              description={tile.caption}
              trailing={
                tile.openUrl ? (
                  <QuietButton
                    onClick={() => openInPanel({ url: tile.openUrl!, name: tile.name })}
                    data-testid={`open-program-${tile.key}`}
                  >
                    Open
                  </QuietButton>
                ) : (
                  <QuietButton onClick={() => void navigate({ to: "/computer" })}>
                    Details
                  </QuietButton>
                )
              }
            />
          ))}
        </Uno2Section>
      ) : loading ? null : (
        <p className="-mb-4 px-1 text-[13px] text-muted-foreground" data-testid="apps-none-running">
          Nothing runs on this computer yet. Add apps from the App Store or ask a bot to set one up.
        </p>
      )}

      <Uno2Section label="Uno apps" testId="fluid-apps-list">
        {fluidApps.length === 0 ? (
          <Uno2Row title="Nothing matches" description="Try another word." />
        ) : (
          fluidApps.map((app) => {
            const Icon = APP_ICONS[app.id] ?? AppWindowIcon;
            const openable =
              Boolean(app.openRoute || app.externalUrl) || tileForFluidApp(app, tiles) !== null;
            return (
              <Uno2Row
                key={app.id}
                testId={`fluid-app-card-${app.id}`}
                leading={
                  <Uno2IconTile>
                    <Icon />
                  </Uno2IconTile>
                }
                title={
                  <>
                    {app.name}
                    {app.status === "beta" ? (
                      <span className="ms-2 text-xs font-normal text-muted-foreground">Beta</span>
                    ) : null}
                  </>
                }
                description={<AppDescription line={app.tagline} meta={capabilityLine(app)} />}
                trailing={
                  openable ? (
                    <QuietButton
                      onClick={() => openFluidApp(app)}
                      data-testid={`open-fluid-app-${app.id}`}
                    >
                      Open
                    </QuietButton>
                  ) : (
                    <span
                      className="text-xs text-muted-foreground"
                      data-testid={`fluid-app-soon-${app.id}`}
                    >
                      Not on your computers yet
                    </span>
                  )
                }
              />
            );
          })
        )}
      </Uno2Section>

      <nav
        aria-label="More apps"
        className="-mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 px-1 text-[13px]"
      >
        <MoreLink onClick={() => void navigate({ to: "/sites" })}>
          <GlobeIcon />
          Sites & hosting
        </MoreLink>
        {hasStore ? (
          <MoreLink onClick={() => void navigate({ to: "/computer", search: { store: "1" } })}>
            <ShoppingBagIcon />
            App Store
          </MoreLink>
        ) : null}
      </nav>
    </Uno2Page>
  );
}
