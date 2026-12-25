/**
 * The keys of one project in its settings: which travel, which stay, and the
 * ones nobody has decided about. A tick is the whole decision and works at
 * once. A key that went to the cloud before doesn't leave it by itself when its
 * tick goes: the row says it is still there and offers to take it out.
 *
 * @module components/projectKeys/ProjectKeysSection
 */
import {
  PROJECT_KEYS_LINE,
  type EnvironmentId,
  type ProjectId,
  type ProjectSecretEntry,
  type ProjectSecretsList,
  type ProjectSyncEntry,
} from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRoundIcon, TrashIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { readEnvironmentApi } from "../../environmentApi";
import { newKeysLabel } from "../../projectKeys/keysDraft";
import { useRefreshProjectSync } from "../projectSync/useProjectSync";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { TextAction } from "../uno2/uno2Layout";

export const projectSecretsKey = (environmentId: EnvironmentId, projectId: ProjectId) =>
  ["projectSecrets", environmentId, projectId] as const;

const fail = (title: string, error: unknown) =>
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : String(error),
  });

/** What a key's row says about where it is. */
export function keyPlace(secret: ProjectSecretEntry, synced: boolean, owner: string | null): string {
  if (secret.inVault) return owner ? `from ${owner}` : "all computers";
  if (synced && secret.choice === "new") return "new";
  // Let go, and the vault doesn't have it yet: the next sync takes it.
  if (synced && secret.choice === "send") return "on its way";
  return "the computer";
}

export function ProjectKeysSection(props: {
  readonly target: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId };
  readonly entry: ProjectSyncEntry | null;
  /** Something else of the dialog is at work. */
  readonly busy: boolean;
}) {
  const { entry } = props;
  const { environmentId, projectId } = props.target;
  const api = readEnvironmentApi(environmentId);
  const queryClient = useQueryClient();
  const refresh = useRefreshProjectSync();
  const queryKey = projectSecretsKey(environmentId, projectId);
  const keys = useQuery({
    queryKey,
    queryFn: () => api!.projectSync.secretsList({ projectId }),
    enabled: !!api,
    retry: false,
  });
  const [working, setWorking] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [keyValue, setKeyValue] = useState("");
  /** What waits for the second press: out of the cloud only, or the key altogether. */
  const [removing, setRemoving] = useState<{ name: string; from: "cloud" | "all" } | null>(null);
  const busy = props.busy || working || !api;

  const secrets = keys.data?.secrets ?? [];
  const synced = keys.data?.synced === true;
  const owner = entry?.team?.owner ?? null;
  // An older Uno Work there says nothing about a choice: its list stays as it was.
  const choosable = secrets.filter((secret) => secret.inFile && secret.choice !== undefined);
  const fresh = synced ? choosable.filter((secret) => secret.choice === "new") : [];

  const act = async (title: string, run: () => Promise<ProjectSecretsList>) => {
    setWorking(true);
    try {
      queryClient.setQueryData(queryKey, await run());
      refresh(environmentId);
      return true;
    } catch (error) {
      fail(title, error);
      void queryClient.invalidateQueries({ queryKey });
      return false;
    } finally {
      setWorking(false);
    }
  };
  const choose = (names: readonly string[], send: boolean) =>
    act("Couldn't save that", () =>
      api!.projectSync.keysChoose({
        projectId,
        send: send ? names : [],
        keep: send ? [] : names,
      }),
    );
  const namesOf = (list: readonly ProjectSecretEntry[]) => list.map((secret) => secret.name);
  const saveKey = async () => {
    const name = keyName.trim();
    if (!name || !keyValue) return;
    const saved = await act(`Couldn't save ${name}`, () =>
      api!.projectSync.secretsSet({ projectId, name, value: keyValue }),
    );
    if (saved) {
      setKeyName("");
      setKeyValue("");
    }
  };

  return (
    <section className="space-y-2" data-testid="project-keys">
      <div className="flex items-center gap-2 text-sm font-medium text-foreground">
        <KeyRoundIcon className="size-4 text-muted-foreground" />
        Keys
        {synced && choosable.length > 1 ? (
          <span className="ml-auto flex items-center gap-3">
            <TextAction
              disabled={busy}
              onClick={() => void choose(namesOf(choosable), true)}
              data-testid="project-keys-all"
            >
              All
            </TextAction>
            <TextAction
              disabled={busy}
              onClick={() => void choose(namesOf(choosable), false)}
              data-testid="project-keys-none"
            >
              None
            </TextAction>
          </span>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        {owner
          ? `${owner} chooses which keys you get. They land in this project's .env on the computer. A key you add here stays here.`
          : synced
            ? choosable.length > 0
              ? "Ticked keys travel with the project, never in its files. The others stay on the computer."
              : PROJECT_KEYS_LINE
            : "API keys and tokens of this project, in its .env on the computer. Turn on On all my computers and choose which of them travel with it, never in its files."}
      </p>
      {keys.data?.vaultError ? (
        <p className="text-xs text-amber-600">{keys.data.vaultError}</p>
      ) : null}
      {fresh.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs"
          data-testid="project-keys-new"
        >
          <span className="min-w-48 flex-1 text-foreground">
            {newKeysLabel(fresh.length)}
            {fresh.length <= 3 ? (
              <>
                : <span className="font-mono break-all">{namesOf(fresh).join(", ")}</span>
              </>
            ) : null}
            . {fresh.length === 1 ? "It stays" : "They stay"} on the computer until you decide.
          </span>
          <span className="flex gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void choose(namesOf(fresh), false)}
            >
              Keep here
            </Button>
            <Button size="xs" disabled={busy} onClick={() => void choose(namesOf(fresh), true)}>
              {fresh.length === 1 ? "Send it" : "Send all"}
            </Button>
          </span>
        </div>
      ) : null}
      <ul className="max-h-80 divide-y divide-border overflow-y-auto rounded-md border border-border">
        {secrets.length === 0 ? (
          <li className="px-3 py-2 text-xs text-muted-foreground">No keys yet.</li>
        ) : (
          secrets.map((secret) => {
            const canChoose = synced && secret.inFile && secret.choice !== undefined;
            const left = canChoose && secret.choice === "keep" && secret.inVault;
            const asked = removing?.name === secret.name ? removing.from : null;
            return (
              <li key={secret.name} className="px-3 py-1.5 text-xs">
                <div className="flex items-center gap-2">
                  <label className="flex min-w-0 flex-1 items-center gap-2.5">
                    {canChoose ? (
                      <Checkbox
                        checked={secret.choice === "send"}
                        disabled={busy}
                        onCheckedChange={(next) => void choose([secret.name], next === true)}
                        data-testid={`project-key-${secret.name}`}
                      />
                    ) : null}
                    <code className="min-w-0 truncate font-mono text-foreground" title={secret.name}>
                      {secret.name}
                    </code>
                  </label>
                  <span className="shrink-0 text-muted-foreground">
                    {left ? "still in the cloud" : keyPlace(secret, synced, owner)}
                  </span>
                  {owner && secret.inVault ? null : (
                    <button
                      type="button"
                      aria-label={`Remove ${secret.name}`}
                      disabled={busy}
                      onClick={() => setRemoving({ name: secret.name, from: "all" })}
                      className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
                    >
                      <TrashIcon className="size-3.5" />
                    </button>
                  )}
                </div>
                {asked ? (
                  <RowNote testId={`project-key-left-${secret.name}`}>
                    <span className="min-w-48 flex-1">
                      {asked === "cloud"
                        ? "Take it out of the cloud? It stays in .env here. Computers that already got it keep their copy."
                        : secret.inVault
                          ? "Remove it here and from the cloud? This can’t be undone."
                          : "Remove it from .env here? This can’t be undone."}
                    </span>
                    <span className="flex gap-2">
                      <Button size="xs" variant="outline" onClick={() => setRemoving(null)}>
                        Leave it
                      </Button>
                      <Button
                        size="xs"
                        disabled={busy}
                        data-testid={`project-key-forget-${secret.name}`}
                        onClick={() =>
                          void act(`Couldn't remove ${secret.name}`, () =>
                            asked === "cloud"
                              ? api!.projectSync.keysForget({ projectId, names: [secret.name] })
                              : api!.projectSync.secretsRemove({ projectId, name: secret.name }),
                          ).then(() => setRemoving(null))
                        }
                      >
                        {asked === "cloud" ? "Take it out" : "Remove"}
                      </Button>
                    </span>
                  </RowNote>
                ) : left ? (
                  <RowNote testId={`project-key-left-${secret.name}`}>
                    <span className="min-w-0 flex-1">It was sent before.</span>
                    <TextAction
                      disabled={busy}
                      onClick={() => setRemoving({ name: secret.name, from: "cloud" })}
                    >
                      Take it out of the cloud
                    </TextAction>
                  </RowNote>
                ) : null}
              </li>
            );
          })
        )}
      </ul>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void saveKey();
        }}
      >
        <Input
          aria-label="Key name"
          placeholder="OPENAI_API_KEY"
          value={keyName}
          onChange={(event) => setKeyName(event.target.value)}
          className="w-44 font-mono"
        />
        <Input
          aria-label="Key value"
          type="password"
          autoComplete="off"
          placeholder="Value"
          value={keyValue}
          onChange={(event) => setKeyValue(event.target.value)}
          className="min-w-0 flex-1"
        />
        <Button type="submit" size="sm" disabled={!keyName.trim() || !keyValue || busy}>
          Save
        </Button>
      </form>
    </section>
  );
}

function RowNote(props: { readonly testId: string; readonly children: ReactNode }) {
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1 pb-1 pl-6.5 text-muted-foreground"
      data-testid={props.testId}
    >
      {props.children}
    </div>
  );
}
