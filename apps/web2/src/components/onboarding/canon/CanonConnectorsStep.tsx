/**
 * Step 3 · Apps. What the account already connected shows up by itself
 * (every account of it); the rest connect in one click. Optional.
 *
 * @module components/onboarding/canon/CanonConnectorsStep
 */
import {
  BookOpenIcon,
  FolderGit2Icon,
  HardDriveIcon,
  Loader2Icon,
  MailIcon,
  PlusIcon,
  type LucideIcon,
  LayoutGridIcon,
} from "lucide-react";

import type { CanonConnectorId, CanonConnectorRow } from "../../../uno2/onboarding/canon/canonFlow";
import { QuietButton, TextAction, Uno2IconTile, Uno2Row, Uno2Section } from "../../uno2/uno2Layout";
import { ReadyMark } from "./CanonAiStep";
import { CanonStepTitle } from "./CanonShell";

const ICON: Readonly<Record<CanonConnectorId, LucideIcon>> = {
  gmail: MailIcon,
  "google-drive": HardDriveIcon,
  notion: BookOpenIcon,
  github: FolderGit2Icon,
  microsoft: LayoutGridIcon,
};

export function CanonConnectorsStep(props: {
  readonly rows: readonly CanonConnectorRow[];
  readonly busy: CanonConnectorId | null;
  readonly onConnect: (id: CanonConnectorId) => void;
}) {
  const connected = props.rows.filter((r) => r.connected);
  const missing = props.rows.filter((r) => !r.connected);
  const row = (r: CanonConnectorRow) => {
    const Icon = ICON[r.id];
    return (
      <Uno2Row
        key={r.id}
        testId={`canon-connector-${r.id}`}
        leading={
          <Uno2IconTile>
            <Icon />
          </Uno2IconTile>
        }
        title={r.title}
        description={r.connected ? r.accounts.join(", ") || "Connected" : r.pitch}
        trailing={
          r.connected ? (
            <>
              <TextAction
                onClick={() => props.onConnect(r.id)}
                disabled={props.busy !== null}
                data-testid={`canon-connector-add-${r.id}`}
              >
                <PlusIcon />
                Account
              </TextAction>
              <ReadyMark label="Connected" />
            </>
          ) : (
            <QuietButton
              onClick={() => props.onConnect(r.id)}
              disabled={props.busy !== null}
              data-testid={`canon-connector-connect-${r.id}`}
            >
              {props.busy === r.id ? <Loader2Icon className="animate-spin" /> : null}
              {props.busy === r.id ? "Opening…" : "Connect"}
            </QuietButton>
          )
        }
      />
    );
  };

  return (
    <div className="flex flex-col gap-7" data-testid="canon-step-connectors">
      <CanonStepTitle
        title="Connect your apps"
        lead="Bots read and act in the apps you connect. What your account already has is here. Skip any, bots ask when they need one."
      />
      {connected.length > 0 ? (
        <Uno2Section
          label="Already connected"
          aside={`${connected.length}`}
          testId="canon-connectors-connected"
        >
          {connected.map(row)}
        </Uno2Section>
      ) : null}
      {missing.length > 0 ? (
        <Uno2Section label="Add in one click" testId="canon-connectors-missing">
          {missing.map(row)}
        </Uno2Section>
      ) : null}
      <p className="px-1 text-xs text-muted-foreground">
        Telegram and Slack connect to a bot after launch, in its settings.
      </p>
    </div>
  );
}
