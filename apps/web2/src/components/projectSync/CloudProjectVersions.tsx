/**
 * Versions of a project read from the account's cloud: how it was, by day, in
 * the person's words. "Restore" puts the project back as a new version (what
 * is there now stays in Versions); "Mark" keeps a version from being thinned
 * out after 90 days. No computer is involved.
 *
 * @module projectSync/CloudProjectVersions
 */
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { BookmarkIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { useDevMode } from "../../devMode";
import { cn } from "../../lib/utils";
import {
  listCloudVersions,
  markCloudVersion,
  restoreCloudVersion,
  type CloudVersion,
} from "../../uno2/projectStoreClient";
import { screenAuthorName, versionWhoLine } from "../files2/cloudProjects";
import { cloudQueryKeys } from "../files2/useCloudProjects";
import { isElectron } from "../../env";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { versionDay, versionTime } from "./projectSync.logic";

function byDay(versions: ReadonlyArray<CloudVersion>) {
  const days: Array<{ day: string; versions: CloudVersion[] }> = [];
  for (const version of versions) {
    const day = version.at ? versionDay(version.at) : "Earlier";
    const last = days.at(-1);
    if (last?.day === day) last.versions.push(version);
    else days.push({ day, versions: [version] });
  }
  return days;
}

export function CloudProjectVersions(props: { readonly cloudRef: string }) {
  const queryClient = useQueryClient();
  const devMode = useDevMode();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const queryKey = [...cloudQueryKeys.project(props.cloudRef), "versions"] as const;
  const history = useInfiniteQuery({
    queryKey,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => listCloudVersions(props.cloudRef, pageParam || undefined),
    getNextPageParam: (last) => (last.nextBefore > 0 ? last.nextBefore : undefined),
  });
  const versions = history.data?.pages.flatMap((page) => page.versions) ?? [];

  const goBack = async (version: CloudVersion) => {
    setWorking(version.version);
    try {
      await restoreCloudVersion(props.cloudRef, {
        version: version.version,
        author: {
          kind: "screen",
          name: screenAuthorName(
            typeof navigator === "undefined" ? "" : navigator.userAgent,
            isElectron,
          ),
        },
      });
      setConfirming(null);
      toastManager.add({
        type: "success",
        title: version.at ? `Restored ${versionTime(version.at)}` : "Restored",
        description: "What was there before stays in Versions.",
      });
      await queryClient.invalidateQueries({ queryKey: cloudQueryKeys.all });
    } catch {
      toastManager.add({ type: "error", title: "Couldn't restore it. Try again." });
    } finally {
      setWorking(null);
    }
  };

  const toggleKeep = async (version: CloudVersion) => {
    setWorking(`mark:${version.version}`);
    try {
      await markCloudVersion(props.cloudRef, version.version, !version.marked);
      await queryClient.invalidateQueries({ queryKey });
    } catch {
      toastManager.add({ type: "error", title: "Couldn't change it. Try again." });
    } finally {
      setWorking(null);
    }
  };

  if (history.isError)
    return <p className="text-xs text-muted-foreground">Couldn't load the versions.</p>;
  if (history.isPending) return <p className="text-xs text-muted-foreground">Loading…</p>;
  if (versions.length === 0)
    return <p className="text-xs text-muted-foreground">No versions yet.</p>;

  return (
    <div className="max-h-[60vh] space-y-3 overflow-y-auto" data-testid="cloud-project-versions">
      {byDay(versions).map((group) => (
        <div key={group.day} className="space-y-1">
          <div className="text-xs font-medium text-muted-foreground">{group.day}</div>
          <ul className="divide-y divide-border rounded-md border border-border">
            {group.versions.map((version) => {
              const newest = version.version === versions[0]?.version;
              return (
                <li key={version.version} className="text-xs" data-testid="cloud-project-version">
                  <div className="flex items-center gap-2 px-3 py-1.5">
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                      {version.at ? versionTime(version.at) : ""}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-foreground">
                      {versionWhoLine(version)}
                    </span>
                    {devMode ? (
                      <code className="shrink-0 font-mono text-muted-foreground">
                        {version.version.slice(0, 7)}
                      </code>
                    ) : null}
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={
                        version.marked ? "Marked: kept for good" : "Mark to keep for good"
                      }
                      title={version.marked ? "Marked: kept for good" : "Mark to keep for good"}
                      aria-pressed={version.marked}
                      disabled={working !== null}
                      onClick={() => void toggleKeep(version)}
                      data-testid="cloud-version-mark"
                    >
                      <BookmarkIcon className={cn(version.marked && "fill-current text-primary")} />
                    </Button>
                    {newest ? (
                      <span className="w-14 shrink-0 text-right text-muted-foreground">Now</span>
                    ) : (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={working !== null}
                        onClick={() => setConfirming(version.version)}
                      >
                        Restore
                      </Button>
                    )}
                  </div>
                  {confirming === version.version ? (
                    <div className="space-y-2 border-t border-border bg-muted/40 px-3 py-2">
                      <p className="text-foreground">
                        Put the whole project back as it was
                        {version.at ? ` at ${versionTime(version.at)}` : ""}? What is there now
                        stays in Versions.
                      </p>
                      <div className="flex gap-2">
                        <Button
                          size="xs"
                          disabled={working !== null}
                          onClick={() => void goBack(version)}
                          data-testid="cloud-version-restore"
                        >
                          {working === version.version ? (
                            <RefreshCwIcon className="animate-spin" />
                          ) : null}
                          Restore
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={working !== null}
                          onClick={() => setConfirming(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {history.hasNextPage ? (
        <Button
          size="xs"
          variant="ghost"
          disabled={history.isFetchingNextPage}
          onClick={() => void history.fetchNextPage()}
        >
          Show older
        </Button>
      ) : null}
    </div>
  );
}
