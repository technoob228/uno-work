/**
 * Apps screen (`/apps`, BLUEPRINT.md §§4, 6): one calm list.
 *
 * Each app: a monochrome icon tile, its name, one plain sentence, one muted
 * capability line (`Mac files · Cloud render · Storage` — plain text, not
 * pills) and one quiet `Open` button. One quiet line under the list leads to
 * the apps on your computers, Sites & hosting and the App Store.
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
import { useProgramTiles } from "../computer/useProgramTiles";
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
  const { tiles, hasStore } = useProgramTiles();
  const [query, setQuery] = useState("");

  const fluidApps = useMemo(() => filterFluidApps(BUILTIN_FLUID_APPS, query), [query]);
  const installed = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? tiles.filter((tile) => tile.name.toLowerCase().includes(needle)) : tiles;
  }, [query, tiles]);

  const openFluidApp = (app: FluidAppManifest) => {
    if (app.openRoute === "/bots/uno-cut") {
      void navigate({ to: "/bots/$botId", params: { botId: "uno-cut" } });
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
        description="Software that spans your Mac, cloud functions, and render pool."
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

      <Uno2Section label="Uno apps" testId="fluid-apps-list">
        {fluidApps.length === 0 ? (
          <Uno2Row title="Nothing matches" description="Try another word." />
        ) : (
          fluidApps.map((app) => {
            const Icon = APP_ICONS[app.id] ?? AppWindowIcon;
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
                  <QuietButton
                    onClick={() => openFluidApp(app)}
                    data-testid={`open-fluid-app-${app.id}`}
                  >
                    Open
                  </QuietButton>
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
        {installed.length > 0 ? (
          <MoreLink onClick={() => void navigate({ to: "/computer" })}>
            <AppWindowIcon />
            {installed.length === 1
              ? "1 app on your computers"
              : `${installed.length} apps on your computers`}
          </MoreLink>
        ) : null}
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
