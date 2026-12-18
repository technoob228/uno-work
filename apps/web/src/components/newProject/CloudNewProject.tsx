/**
 * "New project" → "Empty project" in the web, with the account's cloud open:
 * the project is made in the cloud at once (PROJECT_SYNC_SPEC §3) — no
 * computer is asked, none has to be on. Computers get it by themselves.
 *
 * @module newProject/CloudNewProject
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronLeftIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "../../env";
import { useNewProjectStore } from "../../navigation/newProjectStore";
import { cloudErrorCode, createCloudProject } from "../../uno2/projectStoreClient";
import { cloudOnlyKey, slugName } from "../files2/cloudProjects";
import { cloudProjectsQueryOptions, cloudQueryKeys } from "../files2/useCloudProjects";
import { Button } from "../ui/button";
import { DialogFooter, DialogPanel } from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";

/** The web makes new projects in the cloud once the cloud is open for the account. */
export function useCloudNewProject(): boolean {
  const list = useQuery({ ...cloudProjectsQueryOptions(), enabled: !isElectron });
  return !isElectron && Array.isArray(list.data);
}

/** The name check of a cloud project: Uno Git's name from what the person typed. */
export function cloudNameCheck(
  typed: string,
  taken: ReadonlySet<string>,
): { readonly ok: true; readonly name: string } | { readonly ok: false; readonly error: string } {
  const trimmed = typed.trim();
  if (!trimmed) return { ok: false, error: "Give the project a name." };
  const name = slugName(trimmed);
  if (!name) return { ok: false, error: "Use letters or numbers in the name." };
  if (taken.has(name)) return { ok: false, error: "You already have a project with this name." };
  return { ok: true, name };
}

export function CloudEmptyStep(props: {
  readonly onBack: () => void;
  readonly onDone: () => void;
}) {
  const typed = useNewProjectStore((state) => state.name);
  const setTyped = useNewProjectStore((state) => state.setName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useQuery(cloudProjectsQueryOptions());
  const taken = new Set((list.data ?? []).map((project) => project.name));
  const check = cloudNameCheck(typed, taken);
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const submit = async () => {
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await createCloudProject({
        name: check.name,
        title: typed.trim(),
        author: { kind: "person", name: "Uno Work" },
      });
      await queryClient.invalidateQueries({ queryKey: cloudQueryKeys.all });
      props.onDone();
      void navigate({
        to: "/files",
        search: { place: "projects", project: cloudOnlyKey(created.ref) },
      });
    } catch (cause) {
      const code = cloudErrorCode(cause);
      setError(
        code === "PROJECT_EXISTS"
          ? "You already have a project with this name."
          : code === "PROJECT_NAME_RESERVED"
            ? "This name is taken by Uno. Try another one."
            : "Couldn't create the project. Try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  const shownError = error ?? (typed.trim().length > 0 && !check.ok ? check.error : null);
  return (
    <>
      <DialogPanel className="flex flex-col gap-2">
        <button
          type="button"
          onClick={props.onBack}
          className="mb-2 inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ChevronLeftIcon className="size-3.5" />
          All options
        </button>
        <label className="text-sm font-medium" htmlFor="new-cloud-project-name">
          Name
        </label>
        <Input
          id="new-cloud-project-name"
          autoFocus
          placeholder="My project"
          value={typed}
          onChange={(event) => setTyped(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void submit();
            }
          }}
          data-testid="new-cloud-project-name"
        />
      </DialogPanel>
      {shownError ? (
        <p className="px-6 pb-2 text-xs text-destructive" role="alert">
          {shownError}
        </p>
      ) : null}
      <DialogFooter className="items-center">
        <Button variant="outline" onClick={props.onDone}>
          Cancel
        </Button>
        <Button
          disabled={busy || !check.ok || list.data === undefined}
          onClick={() => void submit()}
          data-testid="new-cloud-project-create"
        >
          {busy ? <Spinner className="size-3.5" /> : <PlusIcon />}
          Create project
        </Button>
      </DialogFooter>
    </>
  );
}
