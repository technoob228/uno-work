/**
 * Files 2.0 — where the things in the browser come from: the person's
 * projects (one per project, whatever computers it is on), Uno Drive (the
 * account's storage), the bots' docs, Recents and Shared links gathered from
 * every computer, and a computer's own folders when the person opens one.
 *
 * Uno Drive is the account's, but the browser reaches it through a running
 * Work ("hand"): the one serving this page, else any connected one.
 *
 * @module components/files2/useFinderData
 */
import {
  isAssistantProjectId,
  type EnvironmentId,
  type FilesEntry,
  type FilesShare,
} from "@t3tools/contracts";
import { keepPreviousData, useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";

import { usePrimaryEnvironmentId } from "../../environments/primary";
import { useMachineRows } from "../../hooks/useMachineRows";
import { useSettings } from "../../hooks/useSettings";
import { HOME_FOLDER_TITLE } from "../../lib/homeFolder";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import { selectProjectsAcrossEnvironments, useStore } from "../../store";
import type { BotDocSummary, BotProfile } from "../../uno2/types";
import { useAllBotDocs, useFluidBots } from "../../uno2/useUno2Data";
import { driveRecentQueryOptions, driveStateQueryOptions } from "../drive/driveApi";
import {
  cloudListQueryOptions,
  filesListQueryOptions,
  filesRecentQueryOptions,
  filesSharesQueryOptions,
} from "../files/filesApi";
import { fileKindOf, NATURAL_COLLATOR, type FileKind } from "../files/fileTypes";
import {
  isCloudTooBig,
  type CloudProject,
  type CloudTreeEntry,
} from "../../uno2/projectStoreClient";
import { isElectron } from "../../env";
import {
  CLOUD_PROBE_MS,
  chooseProjectSource,
  cloudChildPath,
  cloudOnlyKey,
  joinCloudProjects,
} from "./cloudProjects";
import { isRecentsNoiseFile, type FolderRef } from "./finderModel";
import { cloudTreeQueryOptions, preparingLine, useCloudProjects } from "./useCloudProjects";

// ── Items ────────────────────────────────────────────────────────────────────

export type ItemTarget =
  | {
      readonly type: "fs";
      readonly environmentId: EnvironmentId;
      readonly path: string;
      readonly entry: FilesEntry;
    }
  | { readonly type: "project"; readonly project: FinderProject }
  /** A file or folder of a project in the cloud; `path` from the project's top ("/docs/a.md"). */
  | {
      readonly type: "cloud";
      readonly ref: string;
      readonly path: string;
      readonly entry: CloudTreeEntry;
    }
  | { readonly type: "drive"; readonly key: string; readonly folder: boolean }
  | { readonly type: "bot"; readonly bot: BotProfile }
  | { readonly type: "doc"; readonly bot: BotProfile; readonly doc: BotDocSummary }
  | { readonly type: "share"; readonly environmentId: EnvironmentId; readonly share: FilesShare };

export type FinderItemKind = FileKind | "project" | "bot" | "doc";

export interface FinderItem {
  /** Unique in its folder: a path, a Drive key, a project key, a bot or doc id. */
  readonly id: string;
  readonly name: string;
  readonly isFolder: boolean;
  readonly kind: FinderItemKind;
  readonly size: number | null;
  readonly modifiedAt: string | null;
  readonly hidden?: boolean;
  /** Recents, Shared: where it lives ("fishcode", "Uno Drive"). */
  readonly where?: string | null;
  readonly target: ItemTarget;
}

export interface FolderListing {
  readonly items: ReadonlyArray<FinderItem>;
  readonly isPending: boolean;
  /** What the wait is, when it is more than loading ("Preparing the project…"). */
  readonly pendingLine?: string | null;
  readonly error: unknown;
  /** fs: the computer's home folder, as its listing says. */
  readonly homePath: string | null;
}

// ── Computers and the hand ───────────────────────────────────────────────────

export interface FinderComputer {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly online: boolean;
  readonly cloud: boolean;
}

/** The person's computers Files can show: connected to this app at least once. */
export function useFinderComputers(): ReadonlyArray<FinderComputer> {
  const rows = useMachineRows();
  return useMemo(
    () =>
      rows.flatMap((row) =>
        row.environmentId === null
          ? []
          : [
              {
                environmentId: row.environmentId as EnvironmentId,
                label: row.label,
                online: row.status === "online",
                cloud: row.kind === "uno_box",
              },
            ],
      ),
    [rows],
  );
}

/**
 * The Work that carries account-wide requests (Uno Drive): an online Uno cloud
 * computer first (always linked to the account's Drive), else this page's Work
 * when online, else any online computer.
 */
export function useFinderHand(computers: ReadonlyArray<FinderComputer>): EnvironmentId | null {
  const primary = usePrimaryEnvironmentId();
  return useMemo(() => {
    const primaryOnline = primary && computers.find((c) => c.environmentId === primary && c.online);
    if (primaryOnline?.cloud) return primary;
    const onlineCloud = computers.find((c) => c.cloud && c.online);
    if (onlineCloud) return onlineCloud.environmentId;
    if (primaryOnline) return primary;
    return computers.find((computer) => computer.online)?.environmentId ?? primary ?? null;
  }, [computers, primary]);
}

// ── Projects ─────────────────────────────────────────────────────────────────

export interface FinderProjectMember {
  readonly projectId: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly root: string;
  readonly name: string;
  readonly online: boolean;
}

export interface FinderProject {
  readonly key: string;
  readonly name: string;
  readonly updatedAt: string | null;
  /** Every computer the project is on, the one to open first at the top. */
  readonly members: ReadonlyArray<FinderProjectMember>;
  /** The project in the account's cloud; null — not there, or the cloud isn't open here. */
  readonly cloud: CloudProject | null;
}

/**
 * One entry per project, whatever computers it lives on, and the projects that
 * are only in the account's cloud; A→Z. `cloudPending`: the cloud's first
 * answer is on its way (a project link may point at a cloud-only project).
 */
export function useFinderProjects(computers: ReadonlyArray<FinderComputer>): {
  readonly projects: ReadonlyArray<FinderProject>;
  readonly cloudOpen: boolean;
  readonly cloudPending: boolean;
} {
  const cloud = useCloudProjects();
  const projects = useStore(useShallow(selectProjectsAcrossEnvironments));
  const groupingMode = useSettings((settings) => settings.sidebarProjectGroupingMode);
  const groupingOverrides = useSettings((settings) => settings.sidebarProjectGroupingOverrides);
  const primary = usePrimaryEnvironmentId();
  return useMemo(() => {
    const byId = new Map(computers.map((computer) => [computer.environmentId as string, computer]));
    const groups = buildSidebarProjectSnapshots({
      projects: projects.filter(
        (project) => !isAssistantProjectId(project.id) && project.name !== HOME_FOLDER_TITLE,
      ),
      settings: {
        sidebarProjectGroupingMode: groupingMode,
        sidebarProjectGroupingOverrides: groupingOverrides,
      },
      primaryEnvironmentId: primary,
      resolveEnvironmentLabel: (id) => byId.get(id)?.label ?? null,
    });
    const local = groups.map((group): Omit<FinderProject, "cloud"> => {
      const members = group.memberProjects
        .map(
          (member): FinderProjectMember => ({
            projectId: member.id,
            environmentId: member.environmentId,
            environmentLabel: byId.get(member.environmentId)?.label ?? "Computer",
            root: member.cwd,
            name: member.name,
            online: byId.get(member.environmentId)?.online ?? false,
          }),
        )
        // Online first; this page's Work first among them.
        .toSorted(
          (a, b) =>
            Number(b.online) - Number(a.online) ||
            Number(b.environmentId === primary) - Number(a.environmentId === primary),
        );
      return {
        key: group.projectKey,
        name: group.displayName,
        updatedAt: group.updatedAt ?? null,
        members,
      };
    });
    const joined = joinCloudProjects(local, cloud.projects, (entry) => ({
      key: cloudOnlyKey(entry.ref),
      name: entry.title,
      updatedAt: entry.head?.at ?? null,
      members: [],
    })).toSorted((a, b) => NATURAL_COLLATOR.compare(a.name, b.name));
    return {
      projects: joined,
      cloudOpen: cloud.projects !== null,
      cloudPending: cloud.isPending,
    };
  }, [
    cloud.isPending,
    cloud.projects,
    computers,
    groupingMode,
    groupingOverrides,
    primary,
    projects,
  ]);
}

/**
 * Projects the cloud can't serve this session — it didn't show the top in time,
 * or its history is past what the cloud unpacks: read from a computer that is on.
 */
const cloudSkipped = new Set<string>();
const cloudSkipListeners = new Set<() => void>();

/** Read this project through a computer that is on, from now on in this session. */
export function skipCloudFor(ref: string): void {
  if (!ref || cloudSkipped.has(ref)) return;
  cloudSkipped.add(ref);
  for (const listener of cloudSkipListeners) listener();
}

function useCloudSkipped(ref: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      cloudSkipListeners.add(listener);
      return () => cloudSkipListeners.delete(listener);
    },
    () => cloudSkipped.has(ref),
  );
}

/**
 * The project's cloud entry when it is read from the cloud, else null (read
 * through a computer, as before). The cloud first (`chooseProjectSource`);
 * with a computer on, the cloud must show the project's top within
 * `CLOUD_PROBE_MS`, else the computer is read — quietly, for this session.
 */
export function useCloudSource(project: FinderProject | null): CloudProject | null {
  const primary = usePrimaryEnvironmentId();
  const cloud = project?.cloud ?? null;
  const computerOn = project?.members.some((member) => member.online) ?? false;
  const source = useMemo(() => {
    if (!project || !cloud) return "computer";
    return chooseProjectSource({
      inCloud: true,
      desktop: isElectron,
      localHere: project.members.some((member) => member.environmentId === primary),
      computerOn,
      hands: cloud.hands,
    });
  }, [cloud, computerOn, primary, project]);
  const key = cloud?.ref ?? "";
  const skipped = useCloudSkipped(key);
  const probing = source === "cloud" && computerOn && !skipped;
  const top = useQuery({
    ...cloudTreeQueryOptions(key, "/", cloud?.head?.version ?? null),
    enabled: probing,
  });
  const settled = top.data !== undefined;
  useEffect(() => {
    if (!probing || settled) return;
    if (top.isError) {
      skipCloudFor(key);
      return;
    }
    const timer = setTimeout(() => skipCloudFor(key), CLOUD_PROBE_MS);
    return () => clearTimeout(timer);
  }, [key, probing, settled, top.isError]);
  if (source !== "cloud" || !cloud) return null;
  if (computerOn && (skipped || top.isError)) return null;
  return cloud;
}

/** The computer a project opens on: the one asked for, else the first online. */
export function projectMemberFor(
  project: FinderProject | null | undefined,
  environmentId: string | undefined,
): FinderProjectMember | null {
  if (!project) return null;
  return (
    (environmentId
      ? project.members.find((member) => member.environmentId === environmentId)
      : undefined) ??
    project.members[0] ??
    null
  );
}

// ── Bots' docs ───────────────────────────────────────────────────────────────

/**
 * Bots' docs: `useFluidBots` stays lightweight (one cached query) so Places
 * knows whether "Bot docs" exists, while the N+1 per-bot `listDocs` fan-out
 * (`useAllBotDocs`) only activates when `loadDocs` is true (place active or
 * hovered).
 */
export function useFinderDocs(loadDocs: boolean) {
  const bots = useFluidBots({ enabled: true });
  const docs = useAllBotDocs(loadDocs ? bots.bots : []);
  return useMemo(
    () => ({
      hasBots: bots.bots.length > 0,
      groups: loadDocs ? (docs.data ?? []).filter((group) => group.docs.length > 0) : [],
      isPending: loadDocs && (bots.isPending || (bots.bots.length > 0 && docs.isPending)),
      error: loadDocs ? (bots.error ?? docs.error ?? null) : null,
    }),
    [bots.bots.length, bots.error, bots.isPending, docs.data, docs.error, docs.isPending, loadDocs],
  );
}

// ── One folder ───────────────────────────────────────────────────────────────

function fsItem(environmentId: EnvironmentId, entry: FilesEntry): FinderItem {
  const isFolder = entry.kind === "directory";
  return {
    id: entry.path,
    name: entry.name,
    isFolder,
    kind: fileKindOf(entry.name, isFolder),
    size: isFolder ? null : entry.size,
    modifiedAt: entry.modifiedAt,
    hidden: entry.hidden,
    target: { type: "fs", environmentId, path: entry.path, entry },
  };
}

export function projectItem(project: FinderProject): FinderItem {
  return {
    id: project.key,
    name: project.name,
    isFolder: true,
    kind: "project",
    size: null,
    modifiedAt: project.cloud?.head?.at ?? project.updatedAt,
    target: { type: "project", project },
  };
}

const EMPTY: ReadonlyArray<FinderItem> = [];

function cloudItem(ref: string, folder: string, entry: CloudTreeEntry): FinderItem {
  const isFolder = entry.kind === "dir";
  const path = cloudChildPath(folder, entry.name);
  return {
    id: path,
    name: entry.name,
    isFolder,
    kind: fileKindOf(entry.name, isFolder),
    size: isFolder ? null : entry.size,
    modifiedAt: null,
    hidden: entry.name.startsWith("."),
    target: { type: "cloud", ref, path, entry },
  };
}

/** The items of one folder of any place. */
export function useFolderListing(
  ref: FolderRef,
  input: {
    readonly projects: ReadonlyArray<FinderProject>;
    readonly hand: EnvironmentId | null;
    readonly showHidden: boolean;
    readonly docs: ReturnType<typeof useFinderDocs>;
  },
): FolderListing {
  const fsEnvironment = ref.kind === "fs" ? (ref.environmentId as EnvironmentId) : null;
  const fs = useQuery({
    ...filesListQueryOptions(fsEnvironment, ref.kind === "fs" ? ref.path : null, input.showHidden),
    enabled: ref.kind === "fs" && fsEnvironment !== null,
    placeholderData: keepPreviousData,
  });
  const driveState = useQuery({
    ...driveStateQueryOptions(input.hand),
    enabled: ref.kind === "drive" && input.hand !== null,
  });
  const bucketId = driveState.data?.available ? driveState.data.bucketId : null;
  const drive = useQuery({
    ...cloudListQueryOptions(input.hand, bucketId ?? 0, ref.kind === "drive" ? ref.prefix : ""),
    enabled: ref.kind === "drive" && input.hand !== null && bucketId !== null,
  });
  const cloudRef = ref.kind === "cloud" ? ref.ref : "";
  const cloudVersion =
    input.projects.find((project) => project.cloud?.ref === cloudRef)?.cloud?.head?.version ?? null;
  const cloudTree = useQuery({
    ...cloudTreeQueryOptions(cloudRef, ref.kind === "cloud" ? ref.path : "/", cloudVersion),
    enabled: ref.kind === "cloud",
    placeholderData: keepPreviousData,
  });
  // A folder deeper in the project may be past the cloud's limits: the whole
  // project then goes through a computer that is on (none on: one calm line).
  const tooBig = ref.kind === "cloud" && isCloudTooBig(cloudTree.error);
  useEffect(() => {
    if (tooBig) skipCloudFor(cloudRef);
  }, [cloudRef, tooBig]);

  return useMemo((): FolderListing => {
    switch (ref.kind) {
      case "projects":
        return {
          items: input.projects.map(projectItem),
          isPending: false,
          error: null,
          homePath: null,
        };
      case "cloud": {
        const entries = cloudTree.data?.entries ?? [];
        return {
          items: entries
            .map((entry) => cloudItem(ref.ref, ref.path, entry))
            .filter((item) => input.showHidden || !item.hidden),
          isPending: cloudTree.isPending && cloudTree.data === undefined,
          pendingLine: preparingLine(cloudTree.failureReason),
          error: cloudTree.error,
          homePath: null,
        };
      }
      case "fs": {
        const entries = fs.data?.entries ?? [];
        return {
          items: entries.map((entry) => fsItem(ref.environmentId as EnvironmentId, entry)),
          isPending: fs.isPending && fs.data === undefined,
          error: fs.error,
          homePath: fs.data?.rootPath ?? null,
        };
      }
      case "drive": {
        if (input.hand === null) {
          return { items: EMPTY, isPending: false, error: new Error("offline"), homePath: null };
        }
        if (driveState.data && !driveState.data.available) {
          return {
            items: EMPTY,
            isPending: false,
            error: new Error(driveState.data.message ?? "Uno Drive isn't available."),
            homePath: null,
          };
        }
        if (drive.data && !drive.data.listingSupported) {
          return {
            items: EMPTY,
            isPending: false,
            error: new Error("Uno Drive can't show its files here yet."),
            homePath: null,
          };
        }
        const folders = (drive.data?.folders ?? [])
          // `.uno-git/` holds the projects' synced history: not files to browse.
          .filter((folder) => input.showHidden || !folder.name.startsWith("."))
          .map(
            (folder): FinderItem => ({
              id: folder.prefix,
              name: folder.name,
              isFolder: true,
              kind: "folder",
              size: null,
              modifiedAt: null,
              target: { type: "drive", key: folder.prefix, folder: true },
            }),
          );
        const objects = (drive.data?.objects ?? [])
          .filter((object) => input.showHidden || !object.name.startsWith("."))
          .map(
            (object): FinderItem => ({
              id: object.key,
              name: object.name,
              isFolder: false,
              kind: fileKindOf(object.name),
              size: object.size,
              modifiedAt: object.modifiedAt,
              target: { type: "drive", key: object.key, folder: false },
            }),
          );
        return {
          items: [...folders, ...objects],
          isPending: driveState.isPending || (bucketId !== null && drive.isPending),
          error: driveState.error ?? drive.error,
          homePath: null,
        };
      }
      case "docs":
        return {
          items: input.docs.groups.map(
            (group): FinderItem => ({
              id: group.bot.id,
              name: group.bot.name,
              isFolder: true,
              kind: "bot",
              size: null,
              modifiedAt: group.docs[0]?.updated_at ?? null,
              target: { type: "bot", bot: group.bot },
            }),
          ),
          isPending: input.docs.isPending,
          error: input.docs.error,
          homePath: null,
        };
      case "botDocs": {
        const group = input.docs.groups.find((candidate) => candidate.bot.id === ref.botId);
        return {
          items: (group?.docs ?? []).map(
            (doc): FinderItem => ({
              id: doc.id,
              name: doc.title || "Untitled",
              isFolder: false,
              kind: "doc",
              size: null,
              modifiedAt: doc.updated_at,
              target: { type: "doc", bot: group!.bot, doc },
            }),
          ),
          isPending: input.docs.isPending,
          error: input.docs.error,
          homePath: null,
        };
      }
      case "recents":
      case "shared":
        // Listed by useRecents / useShared: they gather from every computer.
        return { items: EMPTY, isPending: false, error: null, homePath: null };
    }
  }, [
    bucketId,
    cloudTree.data,
    cloudTree.error,
    cloudTree.failureReason,
    cloudTree.isPending,
    drive.data,
    drive.error,
    drive.isPending,
    driveState.data,
    driveState.error,
    driveState.isPending,
    fs.data,
    fs.error,
    fs.isPending,
    input.docs,
    input.hand,
    input.projects,
    input.showHidden,
    ref,
  ]);
}

// ── Recents and Shared, from everywhere ──────────────────────────────────────

export interface WhereNames {
  /** A path on a computer → "fishcode" (its project) or the computer's name. */
  readonly label: (environmentId: string, path: string) => string;
}

/**
 * Keep a stable reference across renders for `useQueries` results so downstream
 * `useMemo` in `useRecents` / `useShared` doesn't rebuild and re-sort arrays on
 * every unrelated parent render.
 */
function useStableQueryResults<T>(
  results: ReadonlyArray<UseQueryResult<T>>,
): ReadonlyArray<UseQueryResult<T>> {
  const ref = useRef<ReadonlyArray<UseQueryResult<T>>>(results);
  const previous = ref.current;
  const same =
    previous.length === results.length &&
    previous.every((item, index) => {
      const next = results[index];
      return (
        next !== undefined &&
        item.data === next.data &&
        item.isPending === next.isPending &&
        item.isError === next.isError &&
        item.error === next.error &&
        item.fetchStatus === next.fetchStatus
      );
    });
  if (!same) ref.current = results;
  return ref.current;
}

/** Recently opened or changed by agents, on every online computer, plus Uno Drive. */
export function useRecents(
  computers: ReadonlyArray<FinderComputer>,
  hand: EnvironmentId | null,
  where: WhereNames,
  enabled: boolean,
): FolderListing {
  const online = useMemo(() => computers.filter((computer) => computer.online), [computers]);
  const rawLists = useQueries({
    queries: online.map((computer) => ({
      ...filesRecentQueryOptions(computer.environmentId),
      // Keep the list steady while browsing Recents instead of jumping on focus.
      refetchOnWindowFocus: false,
      enabled,
    })),
  });
  const lists = useStableQueryResults(rawLists);
  const driveState = useQuery({
    ...driveStateQueryOptions(hand),
    refetchOnWindowFocus: false,
    enabled: enabled && hand !== null,
  });
  const driveRecent = useQuery({
    ...driveRecentQueryOptions(hand, enabled && driveState.data?.available === true),
    refetchOnWindowFocus: false,
  });

  return useMemo((): FolderListing => {
    // Wait for every online computer's first answer before revealing the merged list
    // so Recents doesn't jump from 7 items to 67 under the cursor.
    const anyInitialPending = lists.some(
      (list) => list.isPending && list.data === undefined && list.fetchStatus !== "idle",
    );
    const items: Array<FinderItem & { readonly at: number }> = [];
    if (!anyInitialPending) {
      lists.forEach((list, index) => {
        const computer = online[index];
        if (!computer) return;
        for (const recent of list.data?.items ?? []) {
          if (recent.entry.hidden) continue;
          if (isRecentsNoiseFile(recent.entry.name, recent.entry.path)) continue;
          const item = fsItem(computer.environmentId, recent.entry);
          items.push({
            ...item,
            where: where.label(computer.environmentId, recent.entry.path),
            at: Date.parse(recent.at) || 0,
          });
        }
      });
      for (const file of driveRecent.data?.files ?? []) {
        if (isRecentsNoiseFile(file.name, file.key)) continue;
        items.push({
          id: `drive:${file.key}`,
          name: file.name,
          isFolder: false,
          kind: fileKindOf(file.name),
          size: file.size,
          modifiedAt: file.modifiedAt,
          where: "Uno Drive",
          target: { type: "drive", key: file.key, folder: false },
          at: file.modifiedAt ? Date.parse(file.modifiedAt) || 0 : 0,
        });
      }
    }
    const seen = new Set<string>();
    const sorted = items
      .toSorted((a, b) => b.at - a.at)
      .filter((item) => {
        const key = item.target.type === "fs" ? `${item.target.environmentId}:${item.id}` : item.id;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 100);
    return {
      items: sorted,
      isPending: anyInitialPending,
      error: lists.length > 0 && lists.every((list) => list.isError) ? lists[0]!.error : null,
      homePath: null,
    };
  }, [driveRecent.data?.files, lists, online, where]);
}

/** Files and folders shared by link, on every online computer. */
export function useShared(
  computers: ReadonlyArray<FinderComputer>,
  where: WhereNames,
): FolderListing & { readonly count: number } {
  const online = useMemo(() => computers.filter((computer) => computer.online), [computers]);
  const rawLists = useQueries({
    queries: online.map((computer) => filesSharesQueryOptions(computer.environmentId, null)),
  });
  const lists = useStableQueryResults(rawLists);

  return useMemo(() => {
    const now = Date.now();
    const items: FinderItem[] = [];
    lists.forEach((list, index) => {
      const computer = online[index];
      if (!computer) return;
      for (const share of list.data?.shares ?? []) {
        if (share.revokedAt) continue;
        if (share.expiresAt && Date.parse(share.expiresAt) < now) continue;
        items.push({
          id: `${computer.environmentId}:${share.id}`,
          name: share.name,
          isFolder: share.kind === "folder",
          kind: fileKindOf(share.name, share.kind === "folder"),
          size: null,
          modifiedAt: share.lastAccessedAt ?? share.createdAt,
          where: where.label(computer.environmentId, share.path),
          target: { type: "share", environmentId: computer.environmentId, share },
        });
      }
    });
    return {
      items,
      count: items.length,
      isPending: lists.some((list) => list.isPending && list.fetchStatus !== "idle"),
      error: null,
      homePath: null,
    };
  }, [lists, online, where]);
}
