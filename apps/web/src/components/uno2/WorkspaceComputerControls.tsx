/**
 * The computer, one click away in every Work 2.0 place (Home, Apps, Files,
 * Bots — WORK_V2_SIMPLIFICATION.md §1): the same compact chip as a chat's
 * header (`ComputerChip`: status, switcher, sleep / wake / Boost, details) and,
 * where asked, the Terminal button.
 *
 * No computer known yet (a fresh browser, an isolated test without a store):
 * nothing at all, never a broken chip.
 *
 * @module components/uno2/WorkspaceComputerControls
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useContext } from "react";

import { usePrimaryEnvironmentId } from "../../environments/primary";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { useStore } from "../../store";
import { useSpaceScope } from "../../spaces";
import { ComputerChip } from "../computer/home/ComputerChip";
import { useOverviewComputers } from "../computer/home/ComputersOverview";
import { HomeTerminalButton } from "../computer/home/HomeTerminalButton";
import { useComputerLinkDown } from "../computer/home/useComputerConnection";
import { useHomeLaunchers } from "../computer/useHomeLaunchers";
import { SidebarShowButtonHidden } from "../sidebar/SidebarShowButton";

/** The computer a workspace view is about: the one picked, else this machine. */
export function useWorkspaceEnvironmentId(): EnvironmentId | null {
  const primary = usePrimaryEnvironmentId();
  const active = useStore((state) => state.activeEnvironmentId);
  return active ?? primary;
}

export function WorkspaceComputerControls(props: {
  /** Another computer than the active one (Files on a picked computer). */
  readonly environmentId?: EnvironmentId | null;
  /** Show the Terminal button before the chip. */
  readonly terminal?: boolean;
}) {
  const fallback = useWorkspaceEnvironmentId();
  const environmentId = props.environmentId ?? fallback;
  if (environmentId === null) return null;
  return <Controls environmentId={environmentId} terminal={props.terminal === true} />;
}

function Controls(props: { readonly environmentId: EnvironmentId; readonly terminal: boolean }) {
  return (
    <div className="flex shrink-0 items-center gap-1.5" data-testid="workspace-computer-controls">
      {props.terminal ? <Terminal environmentId={props.environmentId} /> : null}
      <ComputerChip environmentId={props.environmentId} />
    </div>
  );
}

function Terminal(props: { readonly environmentId: EnvironmentId }) {
  const computers = useOverviewComputers();
  // A space is its computer: its Terminal has nowhere else to go.
  const space = useSpaceScope();
  const linkDown = useComputerLinkDown(props.environmentId);
  const launchers = useHomeLaunchers(props.environmentId);
  return (
    <HomeTerminalButton
      computers={space === null ? computers : []}
      homeId={props.environmentId}
      linkDown={linkDown}
      onOpen={() => void launchers.openTerminal()}
    />
  );
}

/**
 * Files' header: the chip only with Work 2.0 on, and not when Files sits in
 * the right panel beside a chat (the chat's header has its own).
 */
export function FilesComputerChip(props: { readonly environmentId: EnvironmentId | null }) {
  const v2 = useFeatureFlag("unoWorkV2");
  const inPanel = useContext(SidebarShowButtonHidden);
  if (!v2 || inPanel || props.environmentId === null) return null;
  return <WorkspaceComputerControls environmentId={props.environmentId} />;
}
