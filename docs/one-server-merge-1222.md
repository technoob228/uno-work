# One server instead of two (22.12)

`apps/server2` is deleted. `apps/server` now serves both interfaces
(`dist/client` for classic, `dist/client2` for Uno Work 2.0); which one a
given launch serves is a runtime choice (`uiVariant: "classic" | "uno2"` in
the bootstrap envelope, `apps/server/src/cli.ts` / `config.ts`), not a
different binary. The desktop switch (`apps/desktop/src/uno2Switch.ts`)
always spawns the same `apps/server/dist/bin.mjs`; `resolveDesktopStaticDirs`
picks `dist/client` or `dist/client2`.

## Decisions: server2 behavior vs. classic

| Area                                                                                          | What server2 had                                               | Decision          | Why                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| File writes (`workspace/Layers/WorkspaceFileSystem.ts`)                                       | Atomic write + conflict detection                              | Kept for everyone | Strict improvement, no behavior classic relied on changes                                                                                                                   |
| macOS file listing (`files/fileManager.ts`)                                                   | TCC-safe directory skip-list + folder cache                    | Kept for everyone | Avoids macOS permission-prompt storms; safe on non-mac too                                                                                                                  |
| Dictation (`unoTranscription.ts`)                                                             | Gateway/OpenRouter STT improvements                            | Kept for everyone | Strict improvement                                                                                                                                                          |
| Antigravity auth (`provider/acp/AntigravityAcpSupport.ts`)                                    | Multi-account keyring probing                                  | Kept for everyone | Additive; doesn't change single-account behavior                                                                                                                            |
| Connectors (`setupTools/connectors.ts`)                                                       | Optional multi-account fields                                  | Kept for everyone | Additive schema fields, backward compatible                                                                                                                                 |
| Command execution, decider (`orchestration/decider.ts`)                                       | Bot-handler invariant refactor                                 | Kept for everyone | Confirmed superset refactor, not a behavior change                                                                                                                          |
| Static UI resolution (`apps/server/src/config.ts`)                                            | `resolveStaticDir` defaulted to `web2/dist`                    | **Fixed**         | Regression from the merge: a dev/unbuilt classic server would have silently served the 2.0 interface. Now takes an explicit `uiVariant`                                     |
| Icon overrides (`apps/server/scripts/cli.ts`, `scripts/build-desktop-artifact.ts`)            | Always required both `dist/client` and `dist/client2` to exist | **Fixed**         | Broke the npm-publishable classic-only server tarball (`pack` CI job), which never builds `apps/web2`. Now skips the `_CLIENT2` overrides when `dist/client2` doesn't exist |
| `scripts/lint-baseline.json`, CI test shards, `build-desktop-artifact.ts`, `release-smoke.ts` | Duplicate `apps/server2/*` entries                             | Removed           | Dead weight once there's one server                                                                                                                                         |
| `scripts/check-no-this-computer.mjs`, `telemetry/noThirdPartyTelemetry.test.ts`               | Scanned `apps/server2/src` as a proxy for "the real server"    | **Fixed**         | Pre-existing bug, not caused by this merge: classic `apps/server/src` was never actually scanned by either guard. Closed now                                                |

## Security: "a stranger came"

Every HTTP/WS route under `apps/server/src` (179 at last count) was audited
by hand and is covered by `apps/server/src/strangerCameRoutes.test.ts`,
which re-derives the live route list from source and fails if a new route
is neither locally gated nor on its reviewed-public list. Summary in the
PR/commit description; the reviewed list in that test file is the source of
truth going forward.

`myComputer/internalExecHttp.ts` (Personal Mac Hands' internal exec bridge):
kept, not deleted. It 404s unless `UNO_WORK_ENABLE_INTERNAL_MY_COMPUTER_EXEC=1`
is set, which the desktop never sets; even enabled, it only accepts loopback
or private-range requests carrying an internal protocol header and zero
proxy/browser headers, and never trusts caller-supplied `approved`/
`allowed_folders`.

## Background cycles

No server2-only background cycle exists in the merged codebase — grepped
the whole `apps/server/src` tree for any `uno2`-conditioned loop
(`setInterval`/`Schedule.*`/`Effect.repeat`/`Effect.forever`): none found.
One loop without such a condition did come from server2: the assistant push
tick looks for chats handed to a bot (`pollBotRepliesForMac`). It read the whole
chat list every second; now it looks once a minute and right after a hand-over.
Collapsing to one process means there's now exactly one set of background
services (prewarm, compactor, telemetry flush, etc.) shared by both
interfaces — there was never a second copy to accidentally run on classic.

## Trial merges (not pushed, branches untouched)

Tried merging the three branches that touch both servers, to see how
conflicts resolve on this branch. All three: trivial once you know the
rule — **`apps/server2/*` is always deleted; wherever the incoming branch's
diff landed cleanly on the `apps/server/*` side (it always did, in all three
cases), drop the `apps/server2/*` side outright.**

- `fix/uno2-row-stale-error-1221` — zero conflicts (frontend-only, `apps/web`).
- `fix/spark-telegram-secret-1221` — clean modify/delete conflicts on
  4 `apps/server2/*` paths only; the real fix (Telegram webhook secret for
  Spark bots) already landed correctly under `apps/server/*`. Resolution:
  delete the 4 `apps/server2/*` paths.
- `feat/agents-auto-update-1221` — same pattern on ~19 existing files, plus
  one wrinkle: this branch adds brand-new files
  (`apps/server2/src/agentCli/*`, `apps/server2/src/agentAutoUpdate.*`).
  Git's rename heuristic treats the deleted `apps/server2` tree as an
  "implicit rename" to `apps/server`, so it tries to auto-place the new
  files there and gets confused (flags `apps/server/src/agentCli/*` as
  already-added-elsewhere conflicts, and separately leaves a duplicate
  `apps/server2/src/agentAutoUpdate.*` add). Resolution: take the new files'
  content, place it under `apps/server/src/agentCli/*` (not `apps/server2`),
  drop every `apps/server2/*` path including the duplicate adds.

None of the three were committed; local trial refs were deleted after
inspection.
