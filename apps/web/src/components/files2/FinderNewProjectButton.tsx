/**
 * "+" at the top of Projects in Files: a new project (in the web with the
 * account's cloud open, it is made in the cloud — `CloudNewProject`).
 *
 * @module components/files2/FinderNewProjectButton
 */
import { PlusIcon } from "lucide-react";

import { openNewProject } from "../../navigation/newProjectStore";
import { Button } from "../ui/button";

export function FinderNewProjectButton() {
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label="New project"
      title="New project"
      onClick={() => openNewProject()}
      data-testid="files2-new-project"
    >
      <PlusIcon />
    </Button>
  );
}
