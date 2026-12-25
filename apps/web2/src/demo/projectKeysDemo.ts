/**
 * Projects with keys for the demo (`?demo=assist&projectKeys=9`): the number is
 * how many keys each `.env` has, `&projectKeysAsk=10` makes the MacBook ask
 * about that many projects at once, `&projectKeysOn` has pitch-deck in the cloud
 * already (off without it). The computers answer from memory and by the
 * same rules as the real ones: a key goes only when it is ticked, a new one
 * waits, an unticked one stays in the cloud until the person takes it out. All
 * names are made up, and no value exists anywhere.
 */
import {
  type ProjectKeyChoice,
  type ProjectKeysLook,
  type ProjectSecretsList,
  type ProjectSyncEntry,
  type ProjectSyncSnapshot,
  WS_METHODS,
} from "@t3tools/contracts";

const params = new URLSearchParams(typeof location === "undefined" ? "" : location.search);
const ON = params.has("projectKeys");
const KEYS = Math.max(0, Number(params.get("projectKeys")) || 0);
const ASK = Math.max(0, Number(params.get("projectKeysAsk")) || 0);

const DECK_ON = params.has("projectKeysOn");

const COMMON = [
  "DATABASE_URL",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "MAIL_API_KEY",
  "SENTRY_DSN",
  "MAPS_API_KEY",
  "S3_ACCESS_KEY",
  "S3_SECRET_KEY",
  "PERSONAL_BANK_TOKEN",
];
const SERVICES = ["ANALYTICS", "SEARCH", "PAYMENTS", "SMS", "CDN", "QUEUE", "CACHE", "AUTH", "MAPS"];
const PARTS = ["API_KEY", "API_SECRET", "WEBHOOK_SECRET", "PROJECT_ID", "CLIENT_ID", "TOKEN"];
const NAMES = [
  ...COMMON,
  ...SERVICES.flatMap((service) => PARTS.map((part) => `${service}_${part}`)),
  "A_VERY_LONG_NAME_THAT_SOMEONE_GAVE_TO_A_KEY_OF_THE_PRODUCTION_ENVIRONMENT_IN_EUROPE",
];
const OLD = [
  "storefront",
  "orders-bot-with-a-rather-long-name-for-one-small-project",
  "billing-api",
  "recipes",
  "delivery-map",
  "newsletter",
  "price-list",
  "photo-archive",
  "loyalty-cards",
  "shift-planner",
];

interface Key {
  name: string;
  inFile: boolean;
  inVault: boolean;
  choice: ProjectKeyChoice;
}
interface Project {
  enabled: boolean;
  name: string;
  keys: Key[];
}

const names = NAMES.slice(0, KEYS);
const undecided = (): Key[] =>
  names.map((name) => ({ name, inFile: true, inVault: false, choice: "new" }));
/** Chosen long ago: one stays here, and one has appeared in `.env` since. */
const decided = (): Key[] =>
  names.map((name, index) =>
    index === names.length - 1
      ? { name, inFile: true, inVault: false, choice: "keep" }
      : index === names.length - 2
        ? { name, inFile: true, inVault: false, choice: "new" }
        : { name, inFile: true, inVault: true, choice: "send" },
  );

const mac = new Map<string, Project>([
  ["p-mac-landing", { enabled: true, name: "landing", keys: decided() }],
  ["p-mac-deck", { enabled: DECK_ON, name: "pitch-deck", keys: DECK_ON ? decided() : undecided() }],
  ...Array.from({ length: ASK }, (_, index): [string, Project] => [
    `p-mac-old-${index}`,
    { enabled: false, name: OLD[index % OLD.length]!, keys: undecided().slice(index % 3) },
  ]),
]);
let asking = ASK > 0;

const travels = (key: Key) => key.inVault;
const entryOf = (projectId: string, project: Project) =>
  ({
    projectId,
    enabled: project.enabled,
    name: project.name,
    mode: "snapshot",
    state: project.enabled ? "synced" : "off",
    message: "",
    lastSyncedAt: project.enabled ? new Date(Date.now() - 60_000).toISOString() : null,
    conflict: null,
    keysWaiting: project.enabled ? project.keys.filter((key) => key.choice === "new").length : 0,
  }) as unknown as ProjectSyncEntry;
const listOf = (projectId: string, project: Project) =>
  ({
    projectId,
    synced: project.enabled,
    secrets: project.keys.map((key) => ({ ...key })),
    vaultError: null,
  }) as unknown as ProjectSecretsList;
const send = (project: Project) => {
  if (!project.enabled) return;
  for (const key of project.keys) if (key.choice === "send") key.inVault = true;
};

/** landing on uno-work has only what the MacBook let go. */
function answerWork(tag: string): unknown {
  const landing = mac.get("p-mac-landing")!;
  switch (tag) {
    case WS_METHODS.projectSyncStatus:
      return {
        available: true,
        unavailableReason: null,
        projects: [
          { ...entryOf("p-work-landing", { ...landing, keys: [] }), projectId: "p-work-landing" },
        ],
        elsewhere: [],
      } as unknown as ProjectSyncSnapshot;
    case WS_METHODS.projectSecretsList:
      return {
        ...listOf("p-work-landing", landing),
        secrets: landing.keys
          .filter(travels)
          .map(({ name }) => ({ name, inFile: true, inVault: true, choice: "send" })),
      };
    default:
      return undefined;
  }
}

export function answerProjectKeysRpc(machineKey: string, tag: string, body: unknown): unknown {
  if (!ON) return undefined;
  if (machineKey === "work" && tag !== WS_METHODS.projectSecretsLook) return answerWork(tag);
  const input = (body ?? {}) as {
    projectId?: string;
    enabled?: boolean;
    turnOn?: boolean;
    name?: string;
    send?: string[];
    keep?: string[];
    names?: string[];
    targets?: { projectId?: string }[];
  };
  if (tag === WS_METHODS.projectSecretsLook) {
    return {
      projects: (input.targets ?? []).map((target) => ({
        keys: (mac.get(target.projectId ?? "")?.keys ?? undecided()).map(({ name, choice }) => ({
          name,
          choice,
        })),
        stay: KEYS > 0 ? [{ file: ".env.local", keys: 3 }] : [],
      })),
    } satisfies ProjectKeysLook;
  }
  if (machineKey !== "mac") return undefined;
  if (tag === WS_METHODS.projectSyncStatus) {
    return {
      available: true,
      unavailableReason: null,
      projects: [...mac]
        .filter(([id]) => !asking || !id.startsWith("p-mac-old"))
        .map(([id, project]) => entryOf(id, project)),
      elsewhere: [],
      askAbout: asking
        ? [...mac]
            .filter(([id]) => id.startsWith("p-mac-old"))
            .map(([projectId, project]) => ({ projectId, title: project.name }))
        : [],
    } as unknown as ProjectSyncSnapshot;
  }
  if (tag === WS_METHODS.projectSyncAnswerOld) {
    asking = false;
    for (const [id, project] of mac) {
      if (!id.startsWith("p-mac-old")) continue;
      project.enabled = input.turnOn === true;
      send(project);
    }
    return answerProjectKeysRpc("mac", WS_METHODS.projectSyncStatus, {});
  }
  const project = mac.get(input.projectId ?? "");
  if (!project) return undefined;
  const id = input.projectId!;
  switch (tag) {
    case WS_METHODS.projectSyncSetEnabled:
      project.enabled = input.enabled === true;
      send(project);
      return entryOf(id, project);
    case WS_METHODS.projectSyncFiles:
      return { mode: "snapshot", synced: 214, localOnly: [], keyFiles: [".env"], more: 0 };
    case WS_METHODS.projectSyncHistory:
      return { mode: "snapshot", versions: [], more: false };
    case WS_METHODS.projectSecretsList:
      return listOf(id, project);
    case WS_METHODS.projectSecretsChoose:
      for (const key of project.keys) {
        if (input.send?.includes(key.name)) key.choice = "send";
        if (input.keep?.includes(key.name)) key.choice = "keep";
      }
      send(project);
      return listOf(id, project);
    case WS_METHODS.projectSecretsForget:
      for (const key of project.keys) if (input.names?.includes(key.name)) key.inVault = false;
      return listOf(id, project);
    case WS_METHODS.projectSecretsRemove:
      project.keys = project.keys.filter((key) => key.name !== input.name);
      return listOf(id, project);
    default:
      return undefined;
  }
}
