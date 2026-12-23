/** What Drive shows instead of a list: loading, nothing here, an error. */
import { HardDriveIcon, Loader2Icon } from "lucide-react";
import type { ReactNode } from "react";

export function DriveBusy({ text }: { text: string }) {
  return (
    <div className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground">
      <Loader2Icon className="size-4 animate-spin" />
      {text}
    </div>
  );
}

export function DriveEmpty({
  title,
  detail,
  action,
}: {
  title: string;
  detail?: string | null;
  action?: ReactNode;
}) {
  return (
    <div className="mx-auto flex max-w-sm flex-col items-center gap-2 px-6 py-14 text-center">
      <HardDriveIcon className="size-8 text-muted-foreground/60" />
      <div className="text-sm font-medium">{title}</div>
      {detail ? <p className="text-sm text-muted-foreground">{detail}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
