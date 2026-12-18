/**
 * Files 2.0 — Versions of the open cloud project, one button in the toolbar.
 *
 * @module components/files2/CloudVersionsButton
 */
import { HistoryIcon } from "lucide-react";
import { useState } from "react";

import { CloudProjectVersions } from "../projectSync/CloudProjectVersions";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";

export function CloudVersionsButton(props: {
  readonly cloudRef: string;
  readonly projectName: string;
  readonly compact: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        onClick={() => setOpen(true)}
        data-testid="files2-cloud-versions"
      >
        <HistoryIcon />
        <span className={props.compact ? "sr-only" : undefined}>Versions</span>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Versions of {props.projectName}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            {open ? <CloudProjectVersions cloudRef={props.cloudRef} /> : null}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}
