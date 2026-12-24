/**
 * Console-backed personal Mac bot execution policy section (`GET / PATCH /api/v1/work/computers/{id}`).
 * Lets the person toggle `botExecEnabled`, manage `botAllowedFolders`, and inspect the
 * always-blocked L4 safety summary from Computer Settings on both Web and Desktop.
 *
 * @module components/settings/MacBotPolicySection
 */
import { PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

import {
  useUpdateWorkComputerPolicy,
  type WorkComputerPolicyRecord,
} from "../../uno2/workComputersPolicy";
import { addToList } from "../localComputer/myComputerTrust.logic";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { MacBotSafetySummary } from "./MacBotSafetySummary";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function MacBotPolicySection(props: {
  readonly record: WorkComputerPolicyRecord;
  readonly label?: string;
  /**
   * When the local `ChatRequestsSettingsSection` already renders the main switch
   * and safety summary on the same page, render only the Allowed Folders section
   * to avoid showing duplicate Mac bot-access cards.
   */
  readonly foldersOnly?: boolean;
}) {
  const { record, foldersOnly = false } = props;
  const label = props.label?.trim() || record.name;
  const update = useUpdateWorkComputerPolicy();
  const [folderDraft, setFolderDraft] = useState("");

  const save = (patch: {
    readonly botExecEnabled?: boolean;
    readonly botAllowedFolders?: readonly string[];
  }) => {
    void update
      .mutateAsync({
        computerId: record.id,
        botExecEnabled: patch.botExecEnabled ?? record.botExecEnabled,
        botAllowedFolders: patch.botAllowedFolders ?? record.botAllowedFolders,
      })
      .catch((cause: unknown) => {
        toastManager.add({
          type: "error",
          title: "Couldn't save Mac bot access",
          description: cause instanceof Error ? cause.message : String(cause),
        });
      });
  };

  const hasWholeHome = record.botAllowedFolders.some((folder) => folder === "~" || folder === "~/");
  const nextFolders = addToList(record.botAllowedFolders, folderDraft);
  const addFolder = () => {
    if (!nextFolders) return;
    save({ botAllowedFolders: nextFolders });
    setFolderDraft("");
  };
  const openWholeHome = () => {
    const external = record.botAllowedFolders.filter(
      (folder) => folder !== "~" && folder !== "~/" && !folder.startsWith("~/"),
    );
    save({ botAllowedFolders: ["~", ...external] });
  };

  return (
    <div data-testid="mac-bot-policy-section">
      <SettingsSection
        title={foldersOnly ? `Allowed folders on ${label}` : `Bot access on ${label}`}
      >
        {!foldersOnly ? (
          <SettingsRow
            title={`Allow bots on ${label}`}
            description="General tasks always run in Uno cloud. Only bots you allow in Bot Settings → Access → Computers can work here. Passwords, Keychain, SSH keys, and .env files stay closed."
            control={
              <Switch
                checked={record.botExecEnabled}
                disabled={update.isPending}
                onCheckedChange={(checked) => save({ botExecEnabled: Boolean(checked) })}
                aria-label={`Allow bots on ${label}`}
                data-testid={`mac-bot-exec-toggle-${record.id}`}
              />
            }
          />
        ) : null}

        <div
          className={
            foldersOnly ? "px-4 py-3 sm:px-5" : "border-t border-border/60 px-4 py-3 sm:px-5"
          }
          data-testid="mac-bot-folders"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-medium text-foreground">Allowed folders for bots</div>
            {!hasWholeHome ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={update.isPending}
                data-testid={`mac-bot-open-whole-home-${record.id}`}
                onClick={openWholeHome}
              >
                Open the whole home folder
              </Button>
            ) : null}
          </div>
          <p className="mt-0.5 text-2xs text-muted-foreground">
            Bots read and start tasks in these folders on {label}. Commands they run are not
            limited to these folders and run without asking. Passwords, Keychain, SSH keys, and
            .env files stay closed.
          </p>
          {record.botAllowedFolders.length === 0 ? (
            <p className="mt-2 text-xs text-muted-foreground">No folders added yet.</p>
          ) : (
            <ul className="mt-2 flex flex-col gap-1">
              {record.botAllowedFolders.map((folder) => {
                const isWholeHome = folder === "~" || folder === "~/";
                const shown = isWholeHome ? "Whole home folder" : folder;
                return (
                  <li key={folder} className="flex min-h-7 items-center gap-2">
                    {isWholeHome ? (
                      <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                        {shown}
                      </span>
                    ) : (
                      <code className="min-w-0 flex-1 truncate font-mono text-xs" title={folder}>
                        {folder}
                      </code>
                    )}
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={update.isPending}
                      aria-label={`Remove ${shown}`}
                      className="text-muted-foreground hover:text-foreground"
                      onClick={() =>
                        save({
                          botAllowedFolders: record.botAllowedFolders.filter((f) => f !== folder),
                        })
                      }
                    >
                      <XIcon />
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          <form
            className="mt-2.5 flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              addFolder();
            }}
          >
            <Input
              size="sm"
              value={folderDraft}
              placeholder="~/projects/my-site"
              aria-label="Add allowed folder for bots"
              className="font-mono text-xs"
              data-testid={`mac-bot-folder-input-${record.id}`}
              onChange={(event) => setFolderDraft(event.target.value)}
            />
            <Button
              type="submit"
              size="xs"
              variant="outline"
              disabled={update.isPending || nextFolders === null}
              data-testid={`mac-bot-folder-add-${record.id}`}
            >
              <PlusIcon />
              Add
            </Button>
          </form>
        </div>

        {!foldersOnly ? (
          <MacBotSafetySummary
            testId={`mac-bot-policy-safety-${record.id}`}
            {...(record.localPolicy?.alwaysBlocked
              ? { alwaysBlocked: record.localPolicy.alwaysBlocked }
              : {})}
          />
        ) : null}
      </SettingsSection>
    </div>
  );
}
