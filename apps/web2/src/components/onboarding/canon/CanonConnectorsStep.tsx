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
import { QuietButton, TextAction, Uno2IconTile, Uno2Row } from "../../uno2/uno2Layout";
import { ReadyMark } from "./CanonAiStep";
import { CanonList, CanonScreen, CanonTitle } from "./CanonShell";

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
  // What they have first; the rest is an offer.
  const rows = props.rows.toSorted((a, b) => Number(b.connected) - Number(a.connected));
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
    <CanonScreen testId="canon-step-connectors">
      <CanonTitle
        title="The apps you live in."
        lead="Bots read and act in the ones you connect. Skip any: a bot asks when it needs one."
      />
      <CanonList testId="canon-connectors">{rows.map(row)}</CanonList>
    </CanonScreen>
  );
}
