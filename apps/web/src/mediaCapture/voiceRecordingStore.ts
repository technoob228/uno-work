/**
 * Zustand store managing raw voice recordings waiting in composers (and
 * in-session blob URLs for instant playback in sent messages).
 *
 * Local save completes first so `localPath` is guaranteed immediately; Uno
 * Drive sync runs cleanly in the background and never blocks sending.
 *
 * @module mediaCapture/voiceRecordingStore
 */
import { create } from "zustand";

import { randomUUID } from "../lib/utils";
import { realRawMediaWriterDeps } from "./rawMediaRuntime";
import { type RawMediaWriterDeps, syncRawMediaToDrive, writeRawMediaLocal } from "./rawMediaWriter";
import { type VoiceRecordingForAgent, voiceRecordingFileName } from "./voiceRecording";

export type VoiceRecordingStatus =
  | "saving-local"
  | "syncing-drive"
  | "saved"
  | "saved-local"
  | "failed";

export interface VoiceRecordingDraft {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly durationMs: number;
  readonly startedAtIso: string;
  readonly endedAtIso: string;
  readonly previewUrl: string | null;
  readonly status: VoiceRecordingStatus;
  readonly localPath: string | null;
  readonly inProject: boolean;
  readonly driveKey: string | null;
  readonly shareUrl: string | null;
  readonly error: string | null;
}

export interface RecordVoiceClipInput {
  readonly threadKey: string;
  readonly environmentId: string | null;
  readonly projectCwd?: string | null | undefined;
  readonly clip: {
    readonly blob: Blob;
    readonly mimeType: string;
    readonly startedAtIso: string;
    readonly endedAtIso: string;
    readonly durationMs: number;
  };
}

export interface VoiceRecordingRuntime {
  readonly deps: (environmentId: string) => RawMediaWriterDeps;
  readonly createObjectUrl: (blob: Blob) => string;
  readonly revokeObjectUrl: (url: string) => void;
  readonly newId: () => string;
}

export const EMPTY_VOICE_CLIPS: ReadonlyArray<VoiceRecordingDraft> = [];

interface VoiceRecordingStoreState {
  readonly items: Readonly<Record<string, ReadonlyArray<VoiceRecordingDraft>>>;
  recordClip: (input: RecordVoiceClipInput) => Promise<string>;
  remove: (threadKey: string, id: string) => void;
  /** Awaits pending local disk writes (never Drive sync) up to `timeoutMs`. */
  waitForLocalSaves: (threadKey: string, timeoutMs?: number) => Promise<void>;
  /** Takes saved voice clips for the outgoing message and removes their chips. */
  take: (threadKey: string) => {
    readonly forAgent: ReadonlyArray<VoiceRecordingForAgent>;
    readonly items: ReadonlyArray<VoiceRecordingDraft>;
  };
  /** Restores chips if sending the message failed. */
  restore: (threadKey: string, items: ReadonlyArray<VoiceRecordingDraft>) => void;
  /** Moves pending voice clips from Home to the newly opened chat thread. */
  moveTo: (fromKey: string, toKey: string) => boolean;
}

let runtime: VoiceRecordingRuntime | null = null;
const localSavePromises = new Map<string, Promise<void>>();
const sentVoiceUrls = new Map<string, string>();

export function localVoiceUrl(name: string): string | null {
  return sentVoiceUrls.get(name) ?? null;
}

export function configureVoiceRecordingRuntime(next: VoiceRecordingRuntime) {
  runtime = next;
}

export function ensureVoiceRecordingRuntime() {
  if (runtime) return;
  runtime = {
    deps: realRawMediaWriterDeps,
    createObjectUrl: (blob) => URL.createObjectURL(blob),
    revokeObjectUrl: (url) => URL.revokeObjectURL(url),
    newId: () => randomUUID(),
  };
}

function getRuntime(): VoiceRecordingRuntime {
  ensureVoiceRecordingRuntime();
  return runtime!;
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
}

export const useVoiceRecordingStore = create<VoiceRecordingStoreState>((set, get) => {
  const patchById = (id: string, patch: Partial<VoiceRecordingDraft>) => {
    set((state) => {
      for (const [key, list] of Object.entries(state.items)) {
        const index = list.findIndex((item) => item.id === id);
        if (index === -1) continue;
        const nextList = list.map((item, idx) => (idx === index ? { ...item, ...patch } : item));
        return { items: { ...state.items, [key]: nextList } };
      }
      return state;
    });
  };

  return {
    items: {},

    recordClip: async (input) => {
      const rt = getRuntime();
      const id = rt.newId();
      const startedDate = new Date(input.clip.startedAtIso);
      const validDate = Number.isNaN(startedDate.getTime()) ? new Date() : startedDate;
      const name = voiceRecordingFileName(validDate, input.clip.mimeType);
      const previewUrl =
        typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
          ? rt.createObjectUrl(input.clip.blob)
          : null;

      const draft: VoiceRecordingDraft = {
        id,
        name,
        mimeType: input.clip.mimeType,
        sizeBytes: input.clip.blob.size,
        durationMs: input.clip.durationMs,
        startedAtIso: input.clip.startedAtIso,
        endedAtIso: input.clip.endedAtIso,
        previewUrl,
        status: "saving-local",
        localPath: null,
        inProject: false,
        driveKey: null,
        shareUrl: null,
        error: null,
      };

      set((state) => ({
        items: {
          ...state.items,
          [input.threadKey]: [...(state.items[input.threadKey] ?? []), draft],
        },
      }));

      if (!input.environmentId) {
        patchById(id, {
          status: "failed",
          error: "No computer connected — couldn't save raw audio.",
        });
        return id;
      }

      const deps = rt.deps(input.environmentId);
      let resolveLocalDone!: () => void;
      const localDone = new Promise<void>((resolve) => {
        resolveLocalDone = resolve;
      });
      localSavePromises.set(id, localDone);

      void (async () => {
        try {
          const local = await writeRawMediaLocal(deps, {
            blob: input.clip.blob,
            fileName: name,
            projectCwd: input.projectCwd,
            date: validDate,
          });
          patchById(id, {
            status: "syncing-drive",
            localPath: local.localPath,
            inProject: local.inProject,
            error: null,
          });
          resolveLocalDone();
          localSavePromises.delete(id);

          const drive = await syncRawMediaToDrive(deps, {
            localPath: local.localPath,
            fileName: name,
            sizeBytes: input.clip.blob.size,
            blob: input.clip.blob,
            homePath: local.homePath,
            drivePrefix: local.drivePrefix,
            createShareLink: true,
          });
          if (drive.driveKey) {
            patchById(id, {
              status: "saved",
              driveKey: drive.driveKey,
              shareUrl: drive.shareUrl,
              error: null,
            });
          } else {
            patchById(id, {
              status: "saved-local",
              error: drive.error,
            });
          }
        } catch (error) {
          patchById(id, {
            status: "failed",
            error: errorText(error, "Couldn't save raw voice audio."),
          });
          resolveLocalDone();
          localSavePromises.delete(id);
        }
      })();

      return id;
    },

    remove: (threadKey, id) => {
      const rt = getRuntime();
      const existing = get().items[threadKey] ?? [];
      const removed = existing.find((item) => item.id === id);
      if (!removed) return;
      if (removed.previewUrl) rt.revokeObjectUrl(removed.previewUrl);
      localSavePromises.delete(id);
      set((state) => {
        const nextList = (state.items[threadKey] ?? []).filter((item) => item.id !== id);
        if (nextList.length === 0) {
          const nextItems = { ...state.items };
          delete nextItems[threadKey];
          return { items: nextItems };
        }
        return { items: { ...state.items, [threadKey]: nextList } };
      });
    },

    waitForLocalSaves: async (threadKey, timeoutMs = 3_000) => {
      const list = get().items[threadKey] ?? [];
      const pending = list
        .map((item) => localSavePromises.get(item.id))
        .filter((promise): promise is Promise<void> => promise !== undefined);
      if (pending.length === 0) return;
      await Promise.race([
        Promise.all(pending),
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
    },

    take: (threadKey) => {
      const list = get().items[threadKey] ?? [];
      if (list.length === 0) return { forAgent: [], items: [] };
      const ready = list.filter((item) => item.localPath !== null || item.driveKey !== null);
      const forAgent: VoiceRecordingForAgent[] = ready.map((item) => ({
        name: item.name,
        durationMs: item.durationMs,
        startedAtIso: item.startedAtIso,
        localPath: item.localPath,
        driveKey: item.driveKey,
        shareUrl: item.shareUrl,
      }));
      for (const item of ready) {
        if (item.previewUrl) sentVoiceUrls.set(item.name, item.previewUrl);
      }
      set((state) => {
        const nextItems = { ...state.items };
        delete nextItems[threadKey];
        return { items: nextItems };
      });
      return { forAgent, items: list };
    },

    restore: (threadKey, items) => {
      if (items.length === 0) return;
      for (const item of items) sentVoiceUrls.delete(item.name);
      set((state) => ({
        items: {
          ...state.items,
          [threadKey]: [...items, ...(state.items[threadKey] ?? [])],
        },
      }));
    },

    moveTo: (fromKey, toKey) => {
      const list = get().items[fromKey];
      if (!list || list.length === 0 || fromKey === toKey) return false;
      set((state) => {
        const nextItems = { ...state.items };
        delete nextItems[fromKey];
        nextItems[toKey] = [...(nextItems[toKey] ?? []), ...list];
        return { items: nextItems };
      });
      return true;
    },
  };
});

/** Test helper: clears store state and in-flight maps. */
export function resetVoiceRecordingStoreForTests() {
  localSavePromises.clear();
  sentVoiceUrls.clear();
  useVoiceRecordingStore.setState({ items: {} });
}
