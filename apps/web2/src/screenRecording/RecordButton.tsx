/**
 * Loom Work: the Record button of the composer (next to Attach and Dictate).
 * Idle → a small popover: what to record (screen / window / tab), camera and
 * microphone switches, Start. While recording → the same button stops it.
 * Home shows it as a pill, "Show the agent" (`chip`).
 */
import { AppWindowIcon, CameraIcon, MonitorIcon, PanelTopIcon, VideoIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "../env";
import { cn } from "../lib/utils";
import { Button } from "../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { Switch } from "../components/ui/switch";
import { ensureRecordingRuntime } from "./recordingRuntime";
import {
  type CaptureSource,
  isCameraRecordingSupported,
  isScreenRecordingSupported,
} from "./recordingLogic";
import { useScreenRecordingStore } from "./recordingStore";

const SOURCES: ReadonlyArray<{
  readonly id: CaptureSource;
  readonly label: string;
  readonly hint: string;
  readonly icon: typeof MonitorIcon;
}> = [
  { id: "screen", label: "Screen", hint: "Everything you show", icon: MonitorIcon },
  { id: "window", label: "Window", hint: "One app", icon: AppWindowIcon },
  { id: "tab", label: "Tab", hint: "A browser tab, with its sound", icon: PanelTopIcon },
  { id: "camera", label: "Camera", hint: "Just you and your microphone", icon: CameraIcon },
];

const AFTER_DONE = [
  { withAgent: true, label: "With the agent", hint: "Watches live, answers after Done" },
  { withAgent: false, label: "Just record", hint: "Waits in the box until you send" },
] as const;

export function screenRecordingAvailable(): boolean {
  if (typeof window === "undefined") return false;
  const env = {
    mediaDevices: navigator.mediaDevices,
    MediaRecorder: typeof MediaRecorder === "undefined" ? undefined : MediaRecorder,
    isSecureContext: window.isSecureContext,
  };
  return isScreenRecordingSupported(env) || isCameraRecordingSupported(env);
}

export function RecordButton(props: {
  readonly threadKey: string | null;
  readonly environmentId: string | null;
  readonly projectCwd?: string | null;
  readonly compact?: boolean;
  readonly disabled?: boolean;
  /**
   * Home's pill "Show the agent" instead of the composer's camera icon; the
   * popover is the same. `className` is the pill's look, `testId` its id.
   */
  readonly chip?: { readonly className: string; readonly testId: string };
}) {
  const [open, setOpen] = useState(false);
  const options = useScreenRecordingStore((state) => state.options);
  const setOptions = useScreenRecordingStore((state) => state.setOptions);
  const phase = useScreenRecordingStore((state) => state.session.phase);
  const start = useScreenRecordingStore((state) => state.start);
  const stop = useScreenRecordingStore((state) => state.stop);
  const busy = phase !== "idle";
  // The desktop app shows the system's picker (screens and windows), no tabs.
  const sources = isElectron ? SOURCES.filter((source) => source.id !== "tab") : SOURCES;

  if (busy && props.chip) {
    return (
      <button
        type="button"
        aria-label="Stop recording"
        title="Stop recording"
        data-testid={props.chip.testId}
        data-recording="true"
        className={cn(props.chip.className, "text-red-500")}
        disabled={phase === "starting" || phase === "finishing"}
        onClick={() => void stop("person")}
      >
        <span className="size-2.5 shrink-0 animate-pulse rounded-[2px] bg-current" />
        Stop recording
      </button>
    );
  }

  if (busy) {
    return (
      <Button
        variant="ghost"
        size="icon-sm"
        type="button"
        aria-label="Stop recording"
        title="Stop recording"
        data-testid="record-button"
        data-recording="true"
        className="animate-pulse text-red-500 hover:text-red-500"
        disabled={phase === "starting" || phase === "finishing"}
        onClick={() => void stop("person")}
      >
        <span className="size-3 rounded-[3px] bg-current" />
      </Button>
    );
  }

  const begin = () => {
    if (!props.threadKey || !props.environmentId) return;
    ensureRecordingRuntime();
    setOpen(false);
    void start({
      threadKey: props.threadKey,
      environmentId: props.environmentId,
      projectCwd: props.projectCwd ?? null,
    });
  };
  const cameraOnly = options.source === "camera";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {props.chip ? (
        <PopoverTrigger
          data-testid={props.chip.testId}
          title="Record your screen — the agent watches it and does what you show"
          disabled={props.disabled || !props.threadKey}
          className={cn(props.chip.className, "disabled:cursor-not-allowed disabled:opacity-50")}
        >
          <VideoIcon className="size-3.5 shrink-0 text-muted-foreground" />
          Show the agent
        </PopoverTrigger>
      ) : (
        <PopoverTrigger
          data-testid="record-button"
          aria-label="Record your screen"
          title="Record your screen — the agent watches it and does what you show"
          disabled={props.disabled || !props.threadKey}
          className={cn(
            "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-muted/80 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50",
            props.compact ? "size-8" : "size-8 sm:size-7",
          )}
        >
          <VideoIcon className="size-4" />
        </PopoverTrigger>
      )}
      <PopoverPopup
        side={props.chip ? "bottom" : "top"}
        align="start"
        className="w-[20rem]"
        data-testid="record-popup"
      >
        <div className="flex flex-col gap-3">
          <div>
            <div className="text-sm font-semibold">Show the agent</div>
            <div className="text-xs text-muted-foreground">
              {cameraOnly
                ? "Record yourself on camera and talk. Saved locally and to Uno Drive so the agent can watch or edit it."
                : "Record your screen and talk. Saved locally and to Uno Drive, the agent watches it and does what you showed."}
            </div>
          </div>
          <div
            className={cn("grid gap-1.5", sources.length >= 4 ? "grid-cols-4" : "grid-cols-3")}
            role="radiogroup"
            aria-label="What to record"
          >
            {sources.map((source) => {
              const Icon = source.icon;
              const selected = options.source === source.id;
              return (
                <button
                  key={source.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  title={source.hint}
                  data-testid={`record-source-${source.id}`}
                  onClick={() => setOptions({ source: source.id })}
                  className={cn(
                    "flex flex-col items-center gap-1 rounded-md border px-2 py-2 text-xs hover:bg-accent",
                    selected ? "border-primary bg-accent font-medium" : "border-input",
                  )}
                >
                  <Icon className="size-4" />
                  {source.label}
                </button>
              );
            })}
          </div>
          {!cameraOnly ? (
            <label className="flex items-center justify-between gap-2 text-sm">
              <span>
                Camera
                <span className="block text-xs text-muted-foreground">
                  Circle on screen + separate raw track
                </span>
              </span>
              <Switch
                data-testid="record-camera"
                checked={options.camera}
                onCheckedChange={(checked) => setOptions({ camera: checked })}
              />
            </label>
          ) : null}
          <label className="flex items-center justify-between gap-2 text-sm">
            <span>
              Microphone
              <span className="block text-xs text-muted-foreground">
                The agent hears what you say
              </span>
            </span>
            <Switch
              data-testid="record-microphone"
              checked={options.microphone}
              onCheckedChange={(checked) => setOptions({ microphone: checked })}
            />
          </label>
          <div
            className="grid grid-cols-2 gap-1.5"
            role="radiogroup"
            aria-label="What happens after Done"
          >
            {AFTER_DONE.map((choice) => {
              const selected = (options.sendWhileRecording !== false) === choice.withAgent;
              return (
                <button
                  key={choice.label}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={choice.withAgent ? "record-with-agent" : "record-just-record"}
                  onClick={() => setOptions({ sendWhileRecording: choice.withAgent })}
                  className={cn(
                    "flex flex-col items-start gap-0.5 rounded-md border px-2.5 py-2 text-left text-xs hover:bg-accent",
                    selected ? "border-primary bg-accent font-medium" : "border-input",
                  )}
                >
                  {choice.label}
                  <span className="font-normal text-muted-foreground">{choice.hint}</span>
                </button>
              );
            })}
          </div>
          <Button data-testid="record-start" onClick={begin} className="w-full">
            <span className="size-2.5 rounded-full bg-red-400 ring-2 ring-primary-foreground/30" />
            Start recording
          </Button>
          <div className="text-pretty text-2xs leading-snug text-muted-foreground">
            {cameraOnly
              ? "Up to 60 minutes. Saved into your project and synced to Uno Drive."
              : `Up to 60 minutes. ${isElectron ? "macOS" : "Your browser"} asks what to share next.`}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
