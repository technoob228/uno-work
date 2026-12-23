/**
 * Console-backed bot execution policy for personal Macs (`connect_computers`):
 * - Reads `botExecEnabled`, `botAllowedFolders`, `localPolicy` from `GET /api/v1/work/computers`;
 * - Saves `{ botExecEnabled, botAllowedFolders }` via `PATCH /api/v1/work/computers/{id}`.
 *
 * Graceful degradation: returns empty when signed out or on consoles predating Wave 2B.
 *
 * @module uno2/workComputersPolicy
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { accountRequest, accountTransport } from "../account/unoAccount";
import { computerHostNamesMatch } from "./useUno2Computers";

export interface WorkComputerLocalPolicy {
  readonly alwaysBlocked?: readonly string[];
  readonly allowedFolders?: readonly string[];
  readonly [key: string]: unknown;
}

export interface WorkComputerPolicyRecord {
  readonly id: string;
  readonly name: string;
  readonly online?: boolean;
  readonly botExecEnabled: boolean;
  readonly botAllowedFolders: readonly string[];
  readonly localPolicy: WorkComputerLocalPolicy | null;
}

export interface UpdateWorkComputerPolicyInput {
  readonly computerId: string;
  readonly botExecEnabled?: boolean;
  readonly botAllowedFolders?: readonly string[];
}

export const WORK_COMPUTERS_POLICY_KEY = ["uno2", "work-computers-policy"] as const;

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item ?? "").trim()).filter(Boolean);
}

function parseLocalPolicy(raw: unknown): WorkComputerLocalPolicy | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const alwaysBlockedRaw = rec["alwaysBlocked"] ?? rec["always_blocked"] ?? rec["blocked"];
  const allowedFoldersRaw = rec["allowedFolders"] ?? rec["allowed_folders"];
  return {
    ...rec,
    ...(Array.isArray(alwaysBlockedRaw)
      ? { alwaysBlocked: readStringArray(alwaysBlockedRaw) }
      : {}),
    ...(Array.isArray(allowedFoldersRaw)
      ? { allowedFolders: readStringArray(allowedFoldersRaw) }
      : {}),
  };
}

/** Accepts `{ computers: [...] }` or a bare array; supports camelCase & snake_case keys. */
export function parseWorkComputersPolicy(body: unknown): readonly WorkComputerPolicyRecord[] {
  const list = Array.isArray(body)
    ? body
    : body && typeof body === "object" && Array.isArray((body as { computers?: unknown }).computers)
      ? (body as { computers: unknown[] }).computers
      : [];
  return list.flatMap((raw): WorkComputerPolicyRecord[] => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
    const item = raw as Record<string, unknown>;
    const rawId = item["id"] ?? item["computer_id"];
    const id =
      typeof rawId === "number" || (typeof rawId === "string" && rawId.trim() !== "")
        ? String(rawId).trim()
        : "";
    if (!id) return [];
    const name =
      typeof item["name"] === "string" && item["name"].trim()
        ? item["name"].trim()
        : typeof item["hostname"] === "string" && item["hostname"].trim()
          ? item["hostname"].trim()
          : `Computer ${id}`;
    const enabledRaw = item["botExecEnabled"] ?? item["bot_exec_enabled"];
    const foldersRaw = item["botAllowedFolders"] ?? item["bot_allowed_folders"];
    const policyRaw = item["localPolicy"] ?? item["local_policy"];
    const online = typeof item["online"] === "boolean" ? item["online"] : undefined;
    return [
      {
        id,
        name,
        ...(online !== undefined ? { online } : {}),
        botExecEnabled: enabledRaw === true,
        botAllowedFolders: readStringArray(foldersRaw),
        localPolicy: parseLocalPolicy(policyRaw),
      },
    ];
  });
}

export function matchWorkComputerPolicy(
  records: readonly WorkComputerPolicyRecord[],
  target: {
    readonly id?: string | null;
    readonly helperComputerId?: string | null;
    readonly aliasIds?: readonly string[];
    readonly name?: string | null;
  },
): WorkComputerPolicyRecord | null {
  const candidateIds = new Set(
    [target.helperComputerId, target.id, ...(target.aliasIds ?? [])]
      .filter((v): v is string => typeof v === "string" && v.trim() !== "")
      .map((v) => v.trim().replace(/^computer:/, "")),
  );
  for (const record of records) {
    if (candidateIds.has(record.id)) return record;
  }
  if (target.name) {
    for (const record of records) {
      if (computerHostNamesMatch(target.name, record.name)) return record;
    }
  }
  return null;
}

/**
 * A new bot of the owner has the owner's connected computers from the start, each named: `"*"` never opens a
 * personal computer. What it can do there is still the computer's own switch and folders.
 */
export function ownComputersAccess(
  records: readonly Pick<WorkComputerPolicyRecord, "id">[],
): { readonly allowed_computers: readonly string[]; readonly personal_mac_ids: readonly string[] } {
  const hands = records
    .map((record) => record.id.replace(/^computer:/, ""))
    .filter((id) => /^\d+$/.test(id))
    .map((id) => `computer:${id}`);
  return { allowed_computers: hands, personal_mac_ids: hands };
}

export async function listWorkComputersPolicy(): Promise<readonly WorkComputerPolicyRecord[]> {
  if (accountTransport() === "none") return [];
  const raw = await accountRequest("GET", "/api/v1/work/computers");
  return parseWorkComputersPolicy(raw);
}

export async function updateWorkComputerPolicy(
  input: UpdateWorkComputerPolicyInput,
): Promise<WorkComputerPolicyRecord | null> {
  const body: Record<string, unknown> = {};
  if (input.botExecEnabled !== undefined) {
    body["botExecEnabled"] = input.botExecEnabled;
  }
  if (input.botAllowedFolders !== undefined) {
    body["botAllowedFolders"] = [...input.botAllowedFolders];
  }
  const raw = await accountRequest(
    "PATCH",
    `/api/v1/work/computers/${encodeURIComponent(input.computerId)}`,
    body,
  );
  const parsed = parseWorkComputersPolicy(
    raw && typeof raw === "object" && "computer" in (raw as Record<string, unknown>)
      ? [(raw as { computer: unknown }).computer]
      : [raw],
  );
  return parsed[0] ?? null;
}

export function useWorkComputersPolicy(enabled = true) {
  const query = useQuery({
    queryKey: WORK_COMPUTERS_POLICY_KEY,
    queryFn: async () => {
      try {
        return await listWorkComputersPolicy();
      } catch {
        return [] as readonly WorkComputerPolicyRecord[];
      }
    },
    enabled: enabled && accountTransport() !== "none",
    staleTime: 15_000,
    retry: false,
  });
  return { ...query, computers: query.data ?? [] };
}

export function useUpdateWorkComputerPolicy() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateWorkComputerPolicyInput) => updateWorkComputerPolicy(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: WORK_COMPUTERS_POLICY_KEY });
    },
  });
}
