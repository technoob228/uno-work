import type { PluginsSnapshot, ServerPlugin } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangleIcon, Loader2Icon, PuzzleIcon } from "lucide-react";
import { Fragment, useCallback, useEffect, useState } from "react";

import { useDevMode } from "../../devMode";
import { getPrimaryEnvironmentConnection } from "../../environments/runtime";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { makePluginPanelFile, useOptionalPreviewPane } from "../preview/PreviewPaneContext";
import { toastManager } from "../ui/toast";
import { FeatureDisabledPanel } from "./FeatureDisabledPanel";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

/** `embedded`: inside Work 2.0 Settings → App (a tab), no own container. */
export function ExtensionsSettingsPanel({
  embedded = false,
}: { readonly embedded?: boolean } = {}) {
  const Page = embedded ? Fragment : SettingsPageContainer;
  const devMode = useDevMode();
  const pluginsEnabled = useFeatureFlag("plugins");
  const [snapshot, setSnapshot] = useState<PluginsSnapshot | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  // Outside the app shell (an isolated view, a test) there is no panel to open.
  const openFile = useOptionalPreviewPane()?.openFile ?? null;
  const navigate = useNavigate();

  // Правая панель в настройках скрыта, поэтому после открытия вкладки уводим
  // пользователя обратно в чат — иначе «Открыть панель» выглядит как no-op.
  const handleOpenPanel = useCallback(
    (plugin: ServerPlugin) => {
      if (!plugin.panel || !openFile) return;
      openFile(makePluginPanelFile(plugin.id, plugin.panel.title));
      void navigate({ to: "/" });
    },
    [navigate, openFile],
  );

  // Plugins live on this app's own computer; without one (a browser with no
  // computer connected yet) there is nothing to list.
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    try {
      return getPrimaryEnvironmentConnection().client.server.subscribePlugins((next) => {
        setSnapshot(next);
      });
    } catch {
      setUnavailable(true);
      return undefined;
    }
  }, []);

  const handleToggle = useCallback(async (plugin: ServerPlugin) => {
    setTogglingId(plugin.id);
    try {
      const next = await getPrimaryEnvironmentConnection().client.server.setPluginEnabled({
        pluginId: plugin.id,
        enabled: !plugin.enabled,
      });
      setSnapshot(next);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't turn the plugin on or off",
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setTogglingId(null);
    }
  }, []);

  const handleApprove = useCallback(async (plugin: ServerPlugin) => {
    if (!plugin.manifestHash) return;
    setApprovingId(plugin.id);
    try {
      const next = await getPrimaryEnvironmentConnection().client.server.approvePlugin({
        pluginId: plugin.id,
        manifestHash: plugin.manifestHash,
      });
      setSnapshot(next);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Could not approve the plugin",
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setApprovingId(null);
    }
  }, []);

  const plugins = snapshot?.plugins ?? [];

  if (!pluginsEnabled) {
    return <FeatureDisabledPanel feature="Plugins" />;
  }

  return (
    <Page>
      <SettingsSection title="Plugins" icon={<PuzzleIcon className="size-3.5" />}>
        {unavailable && snapshot === null ? (
          <SettingsRow title="No computer connected" description="Plugins run on your computer." />
        ) : snapshot === null ? (
          <SettingsRow
            title={<Loader2Icon className="size-4 animate-spin text-muted-foreground" />}
            description="Loading…"
          />
        ) : plugins.length === 0 ? (
          <SettingsRow
            title="Nothing here yet"
            description="Ask a bot in chat to extend the app, for example: “send me a digest of commits every evening at 7 pm”. It will build a plugin and it will show up here."
          />
        ) : (
          plugins.map((plugin) => (
            <PluginRow
              key={plugin.id}
              plugin={plugin}
              toggling={togglingId === plugin.id}
              approving={approvingId === plugin.id}
              onToggle={() => void handleToggle(plugin)}
              onApprove={() => void handleApprove(plugin)}
              onOpenPanel={openFile ? () => handleOpenPanel(plugin) : null}
            />
          ))
        )}
      </SettingsSection>

      {devMode && snapshot !== null ? (
        <p className="px-1 text-xs text-muted-foreground">
          A plugin is a{" "}
          <code className="rounded bg-muted px-1 py-0.5 text-[11px]">&lt;id&gt;.json</code> file or
          a <code className="rounded bg-muted px-1 py-0.5 text-[11px]">&lt;id&gt;/plugin.json</code>{" "}
          folder in{" "}
          <code className="rounded bg-muted px-1 py-0.5 text-[11px]">{snapshot.pluginsDir}</code>.
          Changes apply without a restart. Hooks react to app events, crons run on a schedule, and a
          plugin panel opens as a tab in the right panel.
        </p>
      ) : null}
    </Page>
  );
}

/**
 * Плагин с неодобренным манифестом не исполняется, даже если включён: хуки,
 * кроны и панель заработают только после «Approve» (одобряется ровно
 * показанный манифест — сервер сверяет хэш).
 */
export function pluginNeedsApproval(plugin: ServerPlugin): boolean {
  return plugin.valid && plugin.approval !== undefined && plugin.approval !== "approved";
}

function PluginRow({
  plugin,
  toggling,
  approving,
  onToggle,
  onApprove,
  onOpenPanel,
}: {
  plugin: ServerPlugin;
  toggling: boolean;
  approving: boolean;
  onToggle: () => void;
  onApprove: () => void;
  /** Null where there is no panel to open (outside the app shell). */
  onOpenPanel: (() => void) | null;
}) {
  const needsApproval = pluginNeedsApproval(plugin);
  const summaryParts = [
    ...(plugin.panel ? [`panel: ${plugin.panel.title}`] : []),
    ...(plugin.hooks.length > 0
      ? [`hooks: ${plugin.hooks.map((hook) => hook.on).join(", ")}`]
      : []),
    ...(plugin.crons.length > 0
      ? [`crons: ${plugin.crons.map((cron) => cron.label).join(", ")}`]
      : []),
  ];
  const lastRun = plugin.recentRuns[0];

  return (
    <SettingsRow
      title={
        <span className="flex items-center gap-2">
          {plugin.name}
          {plugin.version ? (
            <span className="text-[11px] text-muted-foreground">v{plugin.version}</span>
          ) : null}
          {!plugin.valid ? <AlertTriangleIcon className="size-3.5 text-destructive" /> : null}
        </span>
      }
      description={
        <span className="space-y-0.5">
          {plugin.description ? <span className="block">{plugin.description}</span> : null}
          {!plugin.valid && plugin.error ? (
            <span className="block text-destructive">{plugin.error}</span>
          ) : null}
          {needsApproval ? (
            <span className="block text-amber-600 dark:text-amber-400">
              {plugin.approval === "changed"
                ? "Needs approval: manifest changed"
                : "Needs approval: new plugin"}{" "}
              — it will not run until you review what it does and approve.
            </span>
          ) : null}
          {needsApproval && (plugin.hooks.length > 0 || plugin.crons.length > 0) ? (
            <span className="block space-y-0.5 font-mono text-[11px]">
              {plugin.hooks.map((hook) => (
                <span key={`hook:${hook.on}:${hook.command ?? ""}`} className="block break-all">
                  on {hook.on}: {hook.command ?? "?"}
                </span>
              ))}
              {plugin.crons.map((cron) => (
                <span key={`cron:${cron.label}:${cron.command ?? ""}`} className="block break-all">
                  {cron.label}: {cron.command ?? "?"}
                </span>
              ))}
            </span>
          ) : null}
          {summaryParts.length > 0 ? (
            <span className="block font-mono text-[11px]">{summaryParts.join(" · ")}</span>
          ) : null}
          {lastRun ? (
            <span className="block text-[11px]">
              Last run: {lastRun.ok ? "ok" : "error"} · {new Date(lastRun.at).toLocaleString()} ·{" "}
              {lastRun.trigger}
              {!lastRun.ok && lastRun.detail ? ` — ${lastRun.detail}` : ""}
            </span>
          ) : null}
        </span>
      }
      control={
        plugin.valid ? (
          <span className="flex items-center gap-2">
            {needsApproval ? (
              <button
                type="button"
                disabled={approving || !plugin.manifestHash}
                onClick={onApprove}
                className="rounded-md border border-input bg-accent px-3 py-1.5 text-xs text-accent-foreground hover:bg-accent/80"
              >
                Approve
              </button>
            ) : null}
            {plugin.panel && plugin.enabled && !needsApproval && onOpenPanel ? (
              <button
                type="button"
                onClick={onOpenPanel}
                className="rounded-md border border-input px-3 py-1.5 text-xs text-foreground hover:bg-accent"
              >
                Open panel
              </button>
            ) : null}
            <button
              type="button"
              disabled={toggling}
              onClick={onToggle}
              className="inline-flex overflow-hidden rounded-md border border-input text-xs"
              aria-label={plugin.enabled ? "Turn off plugin" : "Turn on plugin"}
            >
              <span
                className={
                  plugin.enabled
                    ? "bg-accent px-3 py-1.5 text-accent-foreground"
                    : "px-3 py-1.5 text-muted-foreground"
                }
              >
                On
              </span>
              <span
                className={
                  plugin.enabled
                    ? "px-3 py-1.5 text-muted-foreground"
                    : "bg-accent px-3 py-1.5 text-accent-foreground"
                }
              >
                Off
              </span>
            </button>
          </span>
        ) : null
      }
    />
  );
}
