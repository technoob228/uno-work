/**
 * Project sync — "On all my computers": a project folder kept the same on
 * every computer of the person through their Uno cloud, and its keys kept in
 * the Uno vault (never in the synced files). The daemon of each computer
 * syncs its own projects; the client shows the status and the choices.
 *
 * @module ProjectSync
 */
import { Schema } from "effect";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * What a project row says:
 * - `off`: not on all computers;
 * - `synced` ✓, `syncing` ↻;
 * - `conflict` ⚠ — a file changed on two computers; the newer one is kept,
 *   the person may pick Keep mine / Keep theirs;
 * - `too-big`, `blocked`, `error`: needs the person (the message says why);
 * - `empty`: nothing to sync yet.
 */
export const ProjectSyncState = Schema.Literals([
  "off",
  "synced",
  "syncing",
  "conflict",
  "too-big",
  "blocked",
  "error",
  "empty",
]);
export type ProjectSyncState = typeof ProjectSyncState.Type;

export const ProjectSyncSide = Schema.Literals(["mine", "theirs"]);
export type ProjectSyncSide = typeof ProjectSyncSide.Type;

export const ProjectSyncConflict = Schema.Struct({
  files: Schema.Array(Schema.String),
  /** Which version is in the folder now, per file (the newer one). */
  kept: Schema.Record(Schema.String, ProjectSyncSide),
  /** The other computer's name, when known. */
  from: Schema.NullOr(Schema.String),
  /** Who changed it, when that was someone else (a project shared with a team). */
  person: Schema.optional(Schema.NullOr(Schema.String)),
  at: Schema.String,
});
export type ProjectSyncConflict = typeof ProjectSyncConflict.Type;

export const ProjectSyncMode = Schema.Literals(["snapshot", "git"]);
export type ProjectSyncMode = typeof ProjectSyncMode.Type;

/** Where a project can live besides the Uno cloud. */
export const ProjectSyncHostProvider = Schema.Literals(["github", "gitlab"]);
export type ProjectSyncHostProvider = typeof ProjectSyncHostProvider.Type;

/**
 * The project's private repository on GitHub or GitLab: it is a git project,
 * and what's committed is pushed and pulled by itself.
 */
export const ProjectSyncHost = Schema.Struct({
  provider: ProjectSyncHostProvider,
  /** `owner/name`. */
  repository: Schema.String,
  url: Schema.String,
  /** The git remote on this computer. */
  remote: Schema.String,
});
export type ProjectSyncHost = typeof ProjectSyncHost.Type;

/** A project someone shared with this person: it lives in the owner's Uno cloud. */
export const ProjectSyncTeam = Schema.Struct({
  /** The console's project id (`/api/v1/work/team/projects/{id}`). */
  id: Schema.Number,
  /** How the owner is called. */
  owner: Schema.String,
});
export type ProjectSyncTeam = typeof ProjectSyncTeam.Type;

export const ProjectSyncEntry = Schema.Struct({
  projectId: ProjectId,
  enabled: Schema.Boolean,
  /** The name it has in the Uno cloud (same on every computer). */
  name: Schema.NullOr(Schema.String),
  mode: Schema.NullOr(ProjectSyncMode),
  state: ProjectSyncState,
  message: Schema.String,
  lastSyncedAt: Schema.NullOr(Schema.String),
  conflict: Schema.NullOr(ProjectSyncConflict),
  /**
   * Files waiting on this computer: something that looks like a key is inside
   * (names only, the value never leaves the daemon). The rest of the project
   * still syncs; the row stays `synced` and says so.
   */
  held: Schema.optional(Schema.Array(Schema.String)),
  /** Set for a project that also lives in a GitHub or GitLab repository. */
  host: Schema.optional(Schema.NullOr(ProjectSyncHost)),
  /** Set for a project someone else owns. */
  team: Schema.optional(Schema.NullOr(ProjectSyncTeam)),
  /**
   * Edits here that haven't reached the cloud yet, since when (ISO); null —
   * everything is in the cloud. The cloud hears it too ("On the Mac there are
   * edits since 14:00"). Absent from older computers.
   */
  dirtySince: Schema.optional(Schema.NullOr(Schema.String)),
  /**
   * Keys of this computer's `.env` the person hasn't decided about yet: they
   * stay here until then. Absent from older computers.
   */
  keysWaiting: Schema.optional(Schema.Number),
});
export type ProjectSyncEntry = typeof ProjectSyncEntry.Type;

/** A project in the person's Uno cloud that isn't on this computer yet. */
export const ProjectSyncElsewhere = Schema.Struct({
  name: Schema.String,
  updatedAt: Schema.NullOr(Schema.String),
  /** The computer that saved it last, when known. */
  from: Schema.NullOr(Schema.String),
  mode: ProjectSyncMode,
  /** Set for a project someone shared with this person. */
  team: Schema.optional(Schema.NullOr(ProjectSyncTeam)),
  /** Shared, and nothing is saved in it yet: nothing to get, it comes once there is. */
  waiting: Schema.optional(Schema.Boolean),
});
export type ProjectSyncElsewhere = typeof ProjectSyncElsewhere.Type;

/** A project on this computer that the sync can be offered to. */
export const ProjectSyncProjectRef = Schema.Struct({
  projectId: ProjectId,
  title: Schema.String,
  /** How big it is, when that is why it's asked about. */
  sizeBytes: Schema.optional(Schema.Number),
});
export type ProjectSyncProjectRef = typeof ProjectSyncProjectRef.Type;

export const ProjectSyncSnapshot = Schema.Struct({
  /** False when this computer can't reach the person's Uno cloud (not signed in). */
  available: Schema.Boolean,
  unavailableReason: Schema.NullOr(Schema.String),
  projects: Schema.Array(ProjectSyncEntry),
  elsewhere: Schema.Array(ProjectSyncElsewhere),
  /** The first project that started syncing by itself: its one line, once. */
  intro: Schema.optional(Schema.NullOr(ProjectSyncProjectRef)),
  /** Projects from before sync was on by default: the one question, once. Empty: nothing to ask. */
  askAbout: Schema.optional(Schema.Array(ProjectSyncProjectRef)),
  /**
   * What `askAbout` asks. `older` (or absent): turn sync on for projects from
   * before it was on by default. `big`: these projects are bigger than a project
   * usually may be (`sizeBytes`), but can go if the person says so — keep them
   * on all computers (`answerOld` with `turnOn: true`) or only on this one.
   */
  askKind: Schema.optional(Schema.Literals(["older", "big"])),
  /**
   * The project's versions live in the cloud: new ones made elsewhere come
   * here in seconds, every project syncs unless it says otherwise. False or
   * absent: the console doesn't do that yet, sync works as it always did.
   */
  cloudLive: Schema.optional(Schema.Boolean),
});
export type ProjectSyncSnapshot = typeof ProjectSyncSnapshot.Type;

export const ProjectSyncProjectInput = Schema.Struct({ projectId: ProjectId });
export type ProjectSyncProjectInput = typeof ProjectSyncProjectInput.Type;

/**
 * `asksKeys`: this window lets the person choose a project's keys. Where the
 * last window can't, nobody would ever be asked, so keys go along with a
 * project that starts syncing, as they did before there was a choice.
 */
export const ProjectSyncStatusInput = Schema.Struct({ asksKeys: Schema.optional(Schema.Boolean) });
export type ProjectSyncStatusInput = typeof ProjectSyncStatusInput.Type;

export const ProjectSyncSetEnabledInput = Schema.Struct({
  projectId: ProjectId,
  enabled: Schema.Boolean,
});
export type ProjectSyncSetEnabledInput = typeof ProjectSyncSetEnabledInput.Type;

export const ProjectSyncResolveInput = Schema.Struct({
  projectId: ProjectId,
  keep: Schema.Literals(["mine", "theirs", "dismiss"]),
});
export type ProjectSyncResolveInput = typeof ProjectSyncResolveInput.Type;

export const ProjectSyncIntroSeenInput = Schema.Struct({});
export type ProjectSyncIntroSeenInput = typeof ProjectSyncIntroSeenInput.Type;

export const ProjectSyncAnswerInput = Schema.Struct({ turnOn: Schema.Boolean });
export type ProjectSyncAnswerInput = typeof ProjectSyncAnswerInput.Type;

/** A new folder with its own git and a first version, before it becomes a project. */
export const ProjectSyncStartRepositoryInput = Schema.Struct({
  folder: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export type ProjectSyncStartRepositoryInput = typeof ProjectSyncStartRepositoryInput.Type;

/** Publish the project as a private repository and keep it in step from then on. */
export const ProjectSyncConnectHostInput = Schema.Struct({
  projectId: ProjectId,
  provider: ProjectSyncHostProvider,
  /** `name`, or `owner/name`. */
  repository: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
});
export type ProjectSyncConnectHostInput = typeof ProjectSyncConnectHostInput.Type;

/** One saved version of a project: "how it was". */
export const ProjectVersionFile = Schema.Struct({
  path: Schema.String,
  change: Schema.Literals(["added", "changed", "removed"]),
});
export type ProjectVersionFile = typeof ProjectVersionFile.Type;

export const ProjectVersion = Schema.Struct({
  /** Shown only in Dev Mode. */
  id: Schema.String,
  at: Schema.String,
  person: Schema.NullOr(Schema.String),
  computer: Schema.NullOr(Schema.String),
  /** The person looking at it saved it: shown as "You". Absent from older computers. */
  mine: Schema.optional(Schema.Boolean),
  /** What it says about itself; null for a version saved by itself. */
  note: Schema.NullOr(Schema.String),
  files: Schema.Array(ProjectVersionFile),
  moreFiles: Schema.Number,
});
export type ProjectVersion = typeof ProjectVersion.Type;

export const ProjectSyncHistoryInput = Schema.Struct({
  projectId: ProjectId,
  skip: Schema.optional(Schema.Number),
});
export type ProjectSyncHistoryInput = typeof ProjectSyncHistoryInput.Type;

export const ProjectSyncHistory = Schema.Struct({
  mode: ProjectSyncMode,
  versions: Schema.Array(ProjectVersion),
  more: Schema.Boolean,
});
export type ProjectSyncHistory = typeof ProjectSyncHistory.Type;

export const ProjectSyncRestoreInput = Schema.Struct({
  projectId: ProjectId,
  version: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  /** Only these files; the whole project when absent. */
  files: Schema.optional(Schema.Array(Schema.String)),
});
export type ProjectSyncRestoreInput = typeof ProjectSyncRestoreInput.Type;

/** The folder's files by what happens to them. Keys of `.env` are the third class. */
export const ProjectSyncFiles = Schema.Struct({
  mode: ProjectSyncMode,
  /** How many files travel. */
  synced: Schema.Number,
  /** What stays here; `yours`: the person chose it, so they can undo it. */
  localOnly: Schema.Array(Schema.Struct({ path: Schema.String, yours: Schema.Boolean })),
  /** Key files in the folder, by name: never travel, in any project. */
  keyFiles: Schema.Array(Schema.String),
  /** More entries than the list shows. */
  more: Schema.Number,
});
export type ProjectSyncFiles = typeof ProjectSyncFiles.Type;

export const ProjectSyncSetLocalOnlyInput = Schema.Struct({
  projectId: ProjectId,
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
  localOnly: Schema.Boolean,
});
export type ProjectSyncSetLocalOnlyInput = typeof ProjectSyncSetLocalOnlyInput.Type;

export const ProjectSyncGetHereInput = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  /** The project's team: it is someone else's, shared with this person. */
  teamId: Schema.optional(Schema.Number),
});
export type ProjectSyncGetHereInput = typeof ProjectSyncGetHereInput.Type;

export const ProjectSyncGetHereResult = Schema.Struct({
  projectId: ProjectId,
  entry: ProjectSyncEntry,
});
export type ProjectSyncGetHereResult = typeof ProjectSyncGetHereResult.Type;

export const ProjectSyncArriveInput = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  teamId: Schema.Number,
});
export type ProjectSyncArriveInput = typeof ProjectSyncArriveInput.Type;

/** A shared project coming to this computer without anyone asking on it. */
export const ProjectSyncArrival = Schema.Struct({
  /**
   * here: it's on this computer. waiting: nothing is saved in it yet.
   * taken: another of the person's computers took it, here it stays Get it here.
   * gone: it isn't shared with this person any more, or teams aren't on.
   */
  outcome: Schema.Literals(["here", "waiting", "taken", "gone"]),
  entry: Schema.optional(ProjectSyncEntry),
});
export type ProjectSyncArrival = typeof ProjectSyncArrival.Type;

/**
 * What the person decided about a key of this computer's `.env`. `send`: it
 * goes to their private Uno vault. `keep`: it doesn't leave this computer.
 * `new`: nobody has decided, so it doesn't leave either.
 */
export const ProjectKeyChoice = Schema.Literals(["send", "keep", "new"]);
export type ProjectKeyChoice = typeof ProjectKeyChoice.Type;

/** A project key by name; values never cross to the client. */
export const ProjectSecretEntry = Schema.Struct({
  name: Schema.String,
  /** Kept in the Uno vault: travels with the project. */
  inVault: Schema.Boolean,
  /** In this computer's `.env` of the project. */
  inFile: Schema.Boolean,
  /** What the person said about it on this computer. Absent from older computers. */
  choice: Schema.optional(ProjectKeyChoice),
});
export type ProjectSecretEntry = typeof ProjectSecretEntry.Type;

export const ProjectSecretsList = Schema.Struct({
  projectId: ProjectId,
  /** On all my computers: keys go to the vault too. */
  synced: Schema.Boolean,
  secrets: Schema.Array(ProjectSecretEntry),
  /** Why the vault couldn't be read (the file's keys are still listed). */
  vaultError: Schema.NullOr(Schema.String),
});
export type ProjectSecretsList = typeof ProjectSecretsList.Type;

export const ProjectSecretSetInput = Schema.Struct({
  projectId: ProjectId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  value: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(65_536)),
});
export type ProjectSecretSetInput = typeof ProjectSecretSetInput.Type;

export const ProjectSecretRemoveInput = Schema.Struct({
  projectId: ProjectId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export type ProjectSecretRemoveInput = typeof ProjectSecretRemoveInput.Type;

const ProjectKeyNames = Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(128))).check(
  Schema.isMaxLength(2_000),
);

/** Which projects' keys to list before anything is sent: known ones by id, a folder by its path. */
export const ProjectKeysLookInput = Schema.Struct({
  targets: Schema.Array(
    Schema.Struct({
      projectId: Schema.optional(ProjectId),
      folder: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(4096))),
    }),
  ).check(Schema.isMaxLength(500)),
});
export type ProjectKeysLookInput = typeof ProjectKeysLookInput.Type;

/** A project's key files by name, with the names inside. Values never cross to the client. */
export const ProjectKeysLook = Schema.Struct({
  /** In the order of `targets`. */
  projects: Schema.Array(
    Schema.Struct({
      /** Keys of `.env` that can travel. */
      keys: Schema.Array(Schema.Struct({ name: Schema.String, choice: ProjectKeyChoice })),
      /** Other key files of the folder: nothing in them ever travels. */
      stay: Schema.Array(Schema.Struct({ file: Schema.String, keys: Schema.Number })),
    }),
  ),
});
export type ProjectKeysLook = typeof ProjectKeysLook.Type;

/**
 * The person's choice, kept per project on this computer. A key named in
 * neither list stays undecided: it was not on the screen they answered.
 */
export const ProjectKeysChooseInput = Schema.Struct({
  projectId: ProjectId,
  send: ProjectKeyNames,
  keep: ProjectKeyNames,
});
export type ProjectKeysChooseInput = typeof ProjectKeysChooseInput.Type;

/** Take keys the person keeps here out of the vault. They stay in this computer's `.env`. */
export const ProjectKeysForgetInput = Schema.Struct({
  projectId: ProjectId,
  names: ProjectKeyNames,
});
export type ProjectKeysForgetInput = typeof ProjectKeysForgetInput.Type;

/** The project's `.env` for a copy the person asked for, without the keys they keep here. */
export const ProjectEnvCopy = Schema.Struct({ text: Schema.NullOr(Schema.String) });
export type ProjectEnvCopy = typeof ProjectEnvCopy.Type;

/** The one line under every place keys are entered (decision 22.10). */
export const PROJECT_KEYS_LINE = "Keys travel with the project, never in its files.";

export class ProjectSyncError extends Schema.TaggedErrorClass<ProjectSyncError>()(
  "ProjectSyncError",
  { message: TrimmedNonEmptyString },
) {}
