import { Button } from "../ui/button";

export function Uno2FilesOfflineState(props: {
  readonly line: string;
  readonly showActions: boolean;
  readonly fallbackLabel?: string | null;
  readonly onSwitchFallback?: () => void;
  readonly onRetry?: () => void;
}) {
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground"
      data-testid="files2-folder-state"
    >
      <span>{props.line}</span>
      {props.showActions ? (
        <div className="flex flex-wrap items-center justify-center gap-2">
          {props.fallbackLabel && props.onSwitchFallback ? (
            <Button
              size="sm"
              onClick={props.onSwitchFallback}
              data-testid="files2-switch-online-computer"
            >
              Switch to {props.fallbackLabel}
            </Button>
          ) : null}
          {props.onRetry ? (
            <Button
              size="sm"
              variant="outline"
              onClick={props.onRetry}
              data-testid="files2-retry-computer"
            >
              Retry
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
