/**
 * "Share with a link" for a file in the panel (w0138, point 8): a popover
 * under ↗ — the same on the Mac and on a cloud computer: how long the link
 * works, a password, one button, then the link with Copy.
 *
 * Two ways to make the link (fileShare.logic.ts):
 * - "computer-link": the computer that has the file answers the link (a cloud
 *   computer has a public address; asleep, it wakes up for the visitor).
 * - "cloud-copy": the laptop isn't reachable from the internet, so nothing
 *   leaves it until the person presses "Upload copy & create link": a copy
 *   goes to Cloud storage → Shared/, into a folder of its own for each link,
 *   and the link is to that copy. "Update copy" uploads it again to the place
 *   of this very link — the link stays the same.
 *
 * "Only specific people" (18.12) always goes the cloud-copy way: Uno Drive
 * checks who signs in (their email, no Uno account or payment needed); the
 * computer's own link can't.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { fileNameOf, SHARED_COPIES_FOLDER, uploadSharedCopy } from "@t3tools/shared/sharedCopy";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  CheckIcon,
  CloudUploadIcon,
  CopyIcon,
  LinkIcon,
  Loader2Icon,
  RefreshCwIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import { driveQueryKeys } from "../drive/driveApi";
import { filesApi } from "../files/filesApi";
import { PasswordGenerateControls } from "../files/PasswordGenerateControls";
import { canShareForEditing } from "../files/ShareDialog";
import { shareUrl, useShareBaseUrl } from "../files/useShareBaseUrl";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Popover, PopoverPopup } from "../ui/popover";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  SharePeopleField,
  ShareAudienceToggle,
  sharePeopleSummary,
  type ShareAudience,
  useSharePeople,
} from "../share/SharePeopleField";
import { type NewLink, OlderLinks } from "../share/OlderLinks";
import { checkPeopleShare, confirmPeopleShare } from "../share/peopleShareCheck";
import { desktopShareLocalFile } from "./desktopFileShare";
import { cloudCopyReason, type FileShareRoute } from "./fileShare.logic";

const DURATIONS = [
  { id: "1d", label: "1 day", hours: 24 },
  { id: "7d", label: "7 days", hours: 24 * 7 },
  { id: "30d", label: "30 days", hours: 24 * 30 },
] as const;
type DurationId = (typeof DURATIONS)[number]["id"];

/** The link just made, and what "Update copy" and the older links need to know of it. */
interface MadeLink extends Omit<NewLink, "name"> {
  readonly url: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

export function FileSharePopover({
  open,
  onOpenChange,
  anchor,
  environmentId,
  path,
  name,
  route: preferredRoute,
  computerName,
  initialAudience = "link",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The ↗ button the popover hangs from. */
  anchor: Element | null;
  environmentId: EnvironmentId | null;
  path: string;
  name: string;
  route: FileShareRoute;
  /** "uno-product", "this Mac"… — said in the explanation. */
  computerName: string;
  /** Opened from Files' Share for specific people: starts on "Only specific people". */
  initialAudience?: ShareAudience;
}) {
  const base = useShareBaseUrl(environmentId);
  // A computer whose links can't open from the internet shares a copy instead.
  const [routeOverride, setRouteOverride] = useState<FileShareRoute | null>(null);
  const [audience, setAudience] = useState<ShareAudience>("link");
  const people = useSharePeople();
  // Listed people sign in through Uno Drive: a copy goes there.
  const route: FileShareRoute =
    audience === "people"
      ? "cloud-copy"
      : (routeOverride ??
        (preferredRoute === "computer-link" && !base.isPublic ? "cloud-copy" : preferredRoute));
  const [duration, setDuration] = useState<DurationId>("7d");
  const [withPassword, setWithPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [canEdit, setCanEdit] = useState(false);
  const [copied, setCopied] = useState(false);
  const [phase, setPhase] = useState<"idle" | "uploading" | "linking">("idle");
  const editable = route === "computer-link" && canShareForEditing(name);
  const hours = DURATIONS.find((option) => option.id === duration)!.hours;

  useEffect(() => {
    if (!open) return;
    setRouteOverride(null);
    setAudience(initialAudience);
    people.reset();
    setDuration("7d");
    setWithPassword(false);
    setPassword("");
    setCanEdit(false);
    setCopied(false);
    create.reset();
    update.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a fresh popover each time it opens
  }, [open, path]);

  const queryClient = useQueryClient();
  const create = useMutation({
    mutationFn: async ({
      password: linkPassword,
      people: linkPeople,
    }: {
      password: string | null;
      people: { emails: ReadonlyArray<string>; domains: ReadonlyArray<string> } | null;
    }): Promise<MadeLink> => {
      const listed = linkPeople
        ? { emails: [...linkPeople.emails], domains: [...linkPeople.domains] }
        : {};
      if (!environmentId) throw new Error("This computer isn't connected.");
      const api = filesApi(environmentId);
      if (route === "cloud-copy") {
        setPhase("uploading");
        // Desktop, a file of this Mac: the app uploads it with its own sign-in.
        const viaDesktop = desktopShareLocalFile(environmentId);
        if (viaDesktop) {
          const result = await viaDesktop({
            path,
            computer: environmentId,
            expiresInHours: hours,
            ...(linkPassword ? { password: linkPassword } : {}),
            ...listed,
          });
          if (!result.ok) throw new Error(result.error);
          // An app that doesn't answer `access` can't prove the list was kept.
          const people = await confirmPeopleShare(
            checkPeopleShare({ asked: linkPeople, share: result }),
            (id) => api.driveShareRevoke({ id }),
          );
          return {
            url: result.url,
            people,
            id: result.id ?? null,
            key: result.key,
            computerShareId: null,
          };
        }
        const key = await uploadSharedCopy(api, path, { computer: environmentId });
        setPhase("linking");
        const share = await api.driveShareCreate({
          key,
          expiresInHours: hours,
          ...(linkPassword ? { password: linkPassword } : {}),
          ...listed,
        });
        const people = await confirmPeopleShare(
          checkPeopleShare({ asked: linkPeople, share }),
          (id) => api.driveShareRevoke({ id }),
        );
        if (!share.url) throw new Error("Couldn't make a link.");
        return { url: share.url, people, id: share.id, key, computerShareId: null };
      }
      setPhase("linking");
      const share = await api.createShare({
        path,
        expiresInSeconds: hours * 3600,
        password: linkPassword,
        ...(editable ? { access: canEdit ? "edit" : "view" } : {}),
      });
      const url = shareUrl(base, share.urlPath);
      if (!url) throw new Error("This computer's public address isn't known yet.");
      return { url, people: null, id: null, key: null, computerShareId: share.id };
    },
    onSettled: () => {
      setPhase("idle");
      // The Share window around it lists the new link too.
      void queryClient.invalidateQueries({ queryKey: driveQueryKeys.shares(environmentId) });
      void queryClient.invalidateQueries({ queryKey: ["files", "shares"] });
    },
  });

  const update = useMutation({
    mutationFn: async () => {
      if (!environmentId) throw new Error("This computer isn't connected.");
      const key = create.data?.key;
      if (!key) throw new Error("Make a link first.");
      await uploadSharedCopy(filesApi(environmentId), path, { linkKey: key });
    },
  });

  const url = create.data?.url ?? null;
  // The password the link was made with (what create.mutate was given).
  const linkPassword = create.variables?.password ?? null;
  // The people the console confirmed, not what was sent.
  const linkPeople = create.data?.people ?? null;
  const copy = async () => {
    if (!url) return;
    await navigator.clipboard.writeText(url).catch(() => undefined);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  // The desktop's copy can't be replaced in place: updating it makes a new copy and link.
  const copyMadeByDesktop = route === "cloud-copy" && desktopShareLocalFile(environmentId) !== null;
  // Cloud storage links take 4 to 72 bytes (the console's bcrypt limit).
  const passwordInvalid =
    withPassword &&
    (password.length < 4 ||
      (route === "cloud-copy" && new TextEncoder().encode(password).length > 72));

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverPopup
        anchor={anchor}
        side="bottom"
        align="end"
        className="w-80"
        data-testid="file-share-popover"
      >
        <div className="flex flex-col gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <LinkIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate text-sm font-medium">Share “{name}”</span>
          </div>
          {url ? null : <ShareAudienceToggle value={audience} onChange={setAudience} compact />}
          <p className={cn("text-xs leading-snug text-muted-foreground", url && "hidden")}>
            {audience === "people"
              ? `Uno puts a copy in Cloud storage → ${SHARED_COPIES_FOLDER}/; only the people you list can open that copy. Nothing is uploaded until you press the button.`
              : route === "cloud-copy"
                ? `${cloudCopyReason(computerName, base.reachable)} Nothing is uploaded until you press the button.`
                : `The link opens this file on ${computerName}. If it's asleep, it wakes up for the visitor — the first open takes a few seconds.`}
          </p>

          {url ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5">
                <Input
                  readOnly
                  value={url}
                  aria-label="Link"
                  size="sm"
                  onFocus={(event) => event.currentTarget.select()}
                />
                <Button size="sm" onClick={() => void copy()}>
                  {copied ? <CheckIcon /> : <CopyIcon />}
                  {copied ? "Copied" : "Copy"}
                </Button>
              </div>
              {linkPassword ? (
                <PasswordGenerateControls password={linkPassword} link={url} size="sm" />
              ) : null}
              {linkPeople ? (
                <p className="text-xs text-muted-foreground" data-testid="share-people-done">
                  Only {sharePeopleSummary(linkPeople)} can open this link. Send it to them
                  yourself.
                </p>
              ) : null}
              {create.data && (linkPeople || linkPassword) ? (
                <OlderLinks
                  environmentId={environmentId}
                  made={{ ...create.data, name: fileNameOf(path) }}
                  path={path}
                />
              ) : null}
              {route === "cloud-copy" ? (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className={cn("min-w-0 flex-1", update.error && "text-destructive")}>
                    {update.error
                      ? errorText(update.error)
                      : copyMadeByDesktop
                        ? "A copy as of now. Changed the file? Share it again — you get a new link."
                        : "A copy as of now. Changed the file? Update the copy — the link stays the same."}
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={update.isPending}
                    onClick={() =>
                      copyMadeByDesktop && create.variables
                        ? create.mutate(create.variables)
                        : update.mutate()
                    }
                  >
                    {update.isPending ? (
                      <Loader2Icon className="animate-spin" />
                    ) : update.isSuccess ? (
                      <CheckIcon />
                    ) : (
                      <RefreshCwIcon />
                    )}
                    {copyMadeByDesktop
                      ? "Share again"
                      : update.isSuccess
                        ? "Updated"
                        : "Update copy"}
                  </Button>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Turn it off any time in Files → Shared links.
                </p>
              )}
            </div>
          ) : (
            <>
              {audience === "people" ? <SharePeopleField {...people.field} autoFocus /> : null}
              {editable ? (
                <Field label="People with the link">
                  <ToggleGroup
                    variant="outline"
                    size="xs"
                    value={[canEdit ? "edit" : "view"]}
                    onValueChange={(value) => setCanEdit(value[0] === "edit")}
                  >
                    <Toggle value="view" className="px-2.5">
                      Can view
                    </Toggle>
                    <Toggle value="edit" className="px-2.5">
                      Can edit
                    </Toggle>
                  </ToggleGroup>
                </Field>
              ) : null}
              <Field label="Link works for">
                <ToggleGroup
                  variant="outline"
                  size="xs"
                  value={[duration]}
                  onValueChange={(value) => {
                    const next = DURATIONS.find((option) => option.id === value[0]);
                    if (next) setDuration(next.id);
                  }}
                >
                  {DURATIONS.map((option) => (
                    <Toggle key={option.id} value={option.id} className="px-2.5">
                      {option.label}
                    </Toggle>
                  ))}
                </ToggleGroup>
              </Field>
              <div className={cn("flex flex-col gap-1.5", audience === "people" && "hidden")}>
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="file-share-password"
                    checked={withPassword}
                    onCheckedChange={(checked) => setWithPassword(checked === true)}
                  />
                  <Label htmlFor="file-share-password" className="text-xs">
                    Require a password
                  </Label>
                </div>
                {withPassword ? (
                  <PasswordGenerateControls
                    password={password}
                    onPasswordChange={setPassword}
                    link={null}
                    size="sm"
                  />
                ) : null}
              </div>
              {phase === "uploading" ? (
                <div
                  role="status"
                  data-testid="file-share-uploading"
                  className="flex items-center gap-2 text-xs text-muted-foreground"
                >
                  <CloudUploadIcon className="size-3.5 shrink-0 text-sky-500" />
                  <span className="min-w-0 flex-1 truncate">
                    Uploading to Cloud storage → {SHARED_COPIES_FOLDER}/
                  </span>
                  <span className="relative h-1 w-14 shrink-0 overflow-hidden rounded-full bg-muted">
                    <span className="absolute inset-y-0 left-0 w-1/2 animate-pulse rounded-full bg-sky-500" />
                  </span>
                </div>
              ) : null}
              {create.error ? (
                <p className="text-xs text-destructive">{errorText(create.error)}</p>
              ) : null}
              <Button
                size="sm"
                disabled={
                  create.isPending || (audience === "people" ? !people.ready : passwordInvalid)
                }
                onClick={() =>
                  create.mutate(
                    audience === "people"
                      ? { password: null, people: people.final }
                      : { password: withPassword ? password : null, people: null },
                  )
                }
                data-testid="file-share-create"
              >
                {create.isPending ? (
                  <Loader2Icon className="animate-spin" />
                ) : route === "cloud-copy" ? (
                  <CloudUploadIcon />
                ) : (
                  <LinkIcon />
                )}
                {route === "cloud-copy" ? "Upload copy & create link" : "Create link"}
              </Button>
              {preferredRoute === "computer-link" && base.isPublic && audience === "link" ? (
                <button
                  type="button"
                  onClick={() => setRouteOverride(route === "cloud-copy" ? null : "cloud-copy")}
                  className="self-start text-left text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  {route === "cloud-copy"
                    ? "Link to the file on the computer instead"
                    : "Turning the computer off? Share a Cloud storage copy"}
                </button>
              ) : null}
            </>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}
