/**
 * A file named in a bot's answer, as a chip: a click opens it on the right. The
 * cloud copy first; a computer that is on only when the cloud has no such file.
 * A name that is no file anywhere stays the words the bot wrote.
 *
 * @module components/chat/CloudFileMention
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { QueryClientContext, useQueries, useQuery } from "@tanstack/react-query";
import { type ReactNode, useContext, useMemo } from "react";

import { cn } from "../../lib/utils";
import { placeComputerFile } from "../../navigation/fileComputer.logic";
import { findComputerWithFile, useFileComputers } from "../../navigation/useFileComputers";
import { computerFileTab } from "../../navigation/useOpenComputerFile";
import { cloudTreeQueryOptions, useCloudProjects } from "../files2/useCloudProjects";
import { makeCloudFileTab, useOptionalPreviewPane } from "../preview/PreviewPaneContext";
import { type CloudFilePlace, cloudFilePlaces, computerFilePlaces } from "./cloudFileMention.logic";
import { VscodeEntryIcon } from "./VscodeEntryIcon";

export interface CloudFileMentionProps {
  readonly mention: string;
  readonly label: string;
  /** The bot's projects: a path without a project is one of theirs. */
  readonly projects: ReadonlyArray<string>;
  readonly isStreaming: boolean;
  readonly theme: "light" | "dark";
  readonly className?: string | undefined;
  readonly children?: ReactNode;
}

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The first place the cloud has the file at; null: not there; undefined: still looking. */
function useCloudFile(props: CloudFileMentionProps): CloudFilePlace | null | undefined {
  const { projects: cloud, isPending } = useCloudProjects();
  const places = useMemo(
    () => (cloud ? cloudFilePlaces(props.mention, cloud, props.projects) : []),
    [cloud, props.mention, props.projects],
  );
  const folders = useQueries({
    queries: places.map((place) => ({
      ...cloudTreeQueryOptions(
        place.ref,
        parentOf(place.path),
        cloud?.find((project) => project.ref === place.ref)?.head?.version ?? null,
      ),
      enabled: !props.isStreaming,
    })),
  });
  for (const [index, place] of places.entries()) {
    const folder = folders[index];
    const name = nameOf(place.path);
    if (folder?.data?.entries.some((entry) => entry.name === name && entry.kind === "file")) {
      return place;
    }
    if (folder?.isPending) return undefined;
  }
  return isPending ? undefined : null;
}

function CloudFileMentionInner(props: CloudFileMentionProps) {
  const preview = useOptionalPreviewPane();
  const inCloud = useCloudFile(props);
  const computers = useFileComputers();
  const { mention, projects } = props;
  const onComputers = useMemo(() => {
    if (/^(?:\/|[A-Za-z]:[\\/])/.test(mention) && !mention.endsWith("/")) {
      const placed = placeComputerFile({ path: mention, environmentId: null, computers });
      const order = placed.kind === "search" ? placed.order : [];
      return order.map((environmentId) => ({ environmentId, path: mention }));
    }
    return computerFilePlaces(mention, computers, projects);
  }, [computers, mention, projects]);
  const search = useQuery({
    queryKey: ["botFileOnComputers", onComputers] as const,
    queryFn: async () => {
      for (const place of onComputers) {
        const found = await findComputerWithFile(place.path, [place.environmentId]);
        if (found) return { environmentId: found, path: place.path };
      }
      return null;
    },
    enabled: inCloud === null && !props.isStreaming && onComputers.length > 0,
    staleTime: 60_000,
    retry: 0,
  });

  const tab = inCloud
    ? makeCloudFileTab(inCloud)
    : search.data
      ? computerFileTab(search.data.path, search.data.environmentId as EnvironmentId)
      : null;
  if (!tab || !preview) return <>{props.children}</>;
  return (
    <a
      href={inCloud ? inCloud.path : tab.path}
      title="Open beside the chat"
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        preview.openFile(tab);
      }}
      data-testid="bot-file-chip"
      className={cn("chat-markdown-file-link", props.className)}
    >
      <VscodeEntryIcon
        pathValue={tab.name}
        kind="file"
        theme={props.theme}
        className="chat-markdown-file-link-icon size-3.5 shrink-0"
      />
      <span className="chat-markdown-file-link-label truncate">{props.label}</span>
    </a>
  );
}

/** Outside the app (a text drawn with no data behind it) the words stay words. */
export function CloudFileMention(props: CloudFileMentionProps) {
  return useContext(QueryClientContext) ? (
    <CloudFileMentionInner {...props} />
  ) : (
    <>{props.children}</>
  );
}
