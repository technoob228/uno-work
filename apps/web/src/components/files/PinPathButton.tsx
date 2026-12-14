/**
 * "Pin" for the folder being browsed or the file being viewed. Work 2.0 pins
 * to the account's "Pinned" (every device, the sidebar and Home); the classic
 * app keeps its computer's own pins.
 */
import { PinIcon, PinOffIcon } from "lucide-react";

import { useWorkspacePins } from "../../blocks/useWorkspacePins";
import { useActiveMachine } from "../../hooks/useActiveMachine";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { pathTitle } from "../../navigation/pins";
import { usePins } from "../../navigation/usePins";
import { Button } from "../ui/button";

function PinPathButtonView(props: { readonly pinned: boolean; readonly onToggle: () => void }) {
  const { pinned } = props;
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-pressed={pinned}
      title={pinned ? "Unpin from the sidebar" : "Pin to the sidebar"}
      className={pinned ? "text-primary" : undefined}
      onClick={props.onToggle}
    >
      {pinned ? <PinOffIcon /> : <PinIcon />}
      <span className="hidden 2xl:inline">{pinned ? "Unpin" : "Pin"}</span>
    </Button>
  );
}

function ClassicPinPathButton({ kind, path }: { kind: "file" | "folder"; path: string }) {
  const { isPinned, toggle } = usePins();
  return (
    <PinPathButtonView
      pinned={isPinned(kind, path)}
      onToggle={() => toggle({ kind, title: pathTitle(path), target: path })}
    />
  );
}

function WorkspacePinPathButton({ kind, path }: { kind: "file" | "folder"; path: string }) {
  const pins = useWorkspacePins();
  const { environmentId } = useActiveMachine();
  return (
    <PinPathButtonView
      pinned={pins.isPinned({ kind, path })}
      onToggle={() =>
        pins.toggle({
          kind,
          path,
          label: pathTitle(path),
          ...(environmentId ? { env_id: environmentId } : {}),
        })
      }
    />
  );
}

export function PinPathButton(props: { kind: "file" | "folder"; path: string }) {
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  return unoWorkV2 ? <WorkspacePinPathButton {...props} /> : <ClassicPinPathButton {...props} />;
}
