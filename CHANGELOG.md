# Uno Work — Changelog

История релизов Uno Work desktop-приложения. Артефакты — на странице
[Releases](https://github.com/technoob228/uno-work/releases).

> Mac: auto-update на ad-hoc-signed билдах не работает. После апгрейда —
> вручную качать `Uno-Work.dmg` и перетаскивать в `/Applications`.

---

## v0.0.259 — 2027-01-01

- **Big pictures send.** Pictures over 3 MB no longer fail with an error when Uno Work has been running for a long time.
- **Helper chats stop asking for Allow.** When a chat with full access starts another chat, in another project or on another computer, the new chat follows your setting for new chats. If you chose full access, it works without asking for Allow on every command. Update Uno Work on the computer where the new chat runs.
- **Pages in the panel stay fresh.** An HTML page left open in the right panel shows its latest version instead of "Not found".

## v0.0.258 — 2026-12-30

- **Agents can use the apps on your Mac.** Ask in any chat: the agent opens an app, sees its window, clicks and types in the background, without taking your mouse. The first time, macOS asks you to allow Uno Work in Accessibility and Screen Recording. Uno Work's own windows and password apps stay closed to agents. In Ask mode each action waits for your Allow.

## v0.0.232 — 2026-12-23

- **Lighter on your computer.** A very long chat opens with its newest part instead of its whole history: one with 61 000 records sent 126 MB to the window, now about 12 MB. Pages, questions and approvals stay, however old they are; the transcript and assistant reports still read everything.
- **A bot that can't connect no longer keeps the processor busy.** While every Telegram bot was waiting for its next try, Uno Work went round in circles.
- **Two programs on one Telegram bot.** Uno Work says so in plain words and tries again less and less often, at most five minutes apart.
- **Fewer background checks.** Apps, computer load and project sync are asked often only on the screen that shows them. The classic view no longer asks computers that can't be reached.
- **Old technical logs are cleaned up.** Agent logs in `logs/provider` keep to 500 MB and 14 days. Chats and files are not touched.

## v0.0.231 — 2026-12-23

- **A calmer first run (2.0).** One thought and one button per screen. While Uno sets up your space it asks a few questions made from your own projects and chats, and any of them can be skipped. Then you meet your bots one by one, press a bot's key and the key that calls Uno, and the first chat opens with Uno already listening.
- **Files in an unsent message survive a reload.** Files and pictures you attached and didn't send are still there after a reload or a restart: up to 50 MB each, for 14 days, only on this device. Signing out clears them.
- **Reminders and schedules in Tasks (2.0).** Everything a bot does on a schedule is in Tasks and on Home, in your own time, with Open, Run now, Pause and Delete.
- **A request waits for a day.** A card that asks you to allow something stays open for 24 hours instead of 30 minutes.
- **After a restart.** A message from Telegram no longer waits three minutes. A card that asks you to allow something works again, or says that the request expired. An automation whose letter was not sent is marked as failed, with the reason. A cut-off answer is marked under your message, also when others were waiting.
- **Bot memory (2.0).** Old notes that wait for your OK are shown first, with Confirm.
- **Sample data (2.0).** Samples open only on request, say so on every screen and never touch your computer or your settings.
- **Faster long chats.** A chat updates its line in the list without reading its whole history.

## v0.0.230 — 2026-12-23

- **Waiting messages survive a restart.** You write while the agent is busy, and Uno Work restarts or updates: the message is still there and goes once. If nobody can tell whether the agent got it, the chat marks it as not sent, with Send again.
- **An answer cut off halfway says so.** When an agent's program ends in the middle of a message, the message is marked as cut off instead of looking finished.
- **Bots (2.0).** A finished task shows its whole result first; more than three sources fold into one row below. A task open beside the chat asks the same question as the chat. Words you began before a question appeared are not taken as the answer to it.
- **Share.** The window no longer says that a file is gone when its folder just didn't answer.
- **Mail.** When an assistant read someone else's letter in a chat, that chat asks you before it sends mail, publishes or shares a link, also with Full access. An automation that reads mail and then sends waits for your Allow. "Trust this chat" lifts this until the next letter.

## v0.0.229 — 2026-12-23

- **Messages to an agent are never lost.** When an agent's program ends while your next message waits, that message goes to the agent started in its place, once and in order. If no agent starts, the chat says so. Stop works at once, also while an agent is on its way.
- **An answer goes to the question you saw.** If a bot's task has moved on to another question while you were answering, your answer isn't taken for the new one: the window shows the new question and keeps your words. This needs the bot service of 2.0 that numbers its questions.
- **Share.** The Uno Drive copy of a file you renamed is found again and stands apart. Without network the window says links may be missing, and on a computer without an Uno account it lists the links of the computer itself.

## v0.0.228 — 2026-12-23

- **A chat no longer hangs in Working.** When an agent answers a message with an error, or its process ends, the chat stops and says why. Write again and the agent starts anew. Stop always ends as stopped, not as a failure.
- **Share lists every link to a file.** Links from this computer, links to copies of the file in Uno Drive and links to the folder it is in: who can open each, when it was made, how many times it was opened, and Stop sharing. A copy that may be of another file with the same name stands apart. When Uno Drive doesn't answer, the window says some links may be missing.
- **Drafts.** A draft that holds only a file stays in the list after the page reloads, marked "Attach again".

## v0.0.227 — 2026-12-23

- **A file stays with its chat.** A file attached to a message you have not sent no longer leaves with a question asked from Home or from another chat. Each chat keeps its own files and text, on every computer.
- **Unsent messages.** All of them are kept and listed; the sixth used to push out the oldest one. The folded Threads line says how many there are.
- **Shared links.** The list says when each link was made and how many times it was opened, and the Share window of a file shows every link to it that works now.
- **Delete copy** is offered only for the exact copy behind a link. When the list of links can't be read, it says so and deletes nothing.

## v0.0.226 — 2026-12-23

- **Chats no longer wait for each other.** Switching the mode of a chat with a background command running, or a slow agent in one chat, no longer holds up your message in another.
- **Your AI shows at once.** Settings and setup list every plan and account as soon as each one answers. A slow one says it is still checking instead of "Connect". A plan that lives on your Mac says so, and the same account your bots use in the cloud stays visible next to it.
- **Links to files.** Every link has its own copy of the file. Turning a link off closes it and deletes nothing; the copy has its own Delete button. Sites and files can be open to listed people only.
- **An update waits for the agents.** An update started from the page lets running agents finish, and the page does not reload over a message you have not sent.
- **Uno Work 2.0 early access: bots.** A message to a bot goes out once, and one that could not be sent is kept. A finished task is one card in the chat with its result, the bot's steps stay out of the way, and errors are in plain words. Screenshots, files and recordings open right in the chat, also from a computer that is off.
- **Uno Work 2.0 early access: files.** Drag a file from Files to a chat or a bot. Select several to move, download or delete together.
- **Uno Work 2.0 early access: voice and recording.** Words show while you dictate, phrases no longer double, and a slow voice service no longer asks for the microphone again. The recording bar floats above every app, full-screen ones too, and a recording made with the agent goes to it after Done.
- **Uno Work 2.0 early access: first setup.** It says what happens before it does it, keeps the bots you already have, and Close always leaves. On a phone every step fits the screen.

## v0.0.225 — 2026-12-23

- **Your own computer: fewer questions, and the right ones.** A chat with full access downloads to a temporary folder or Downloads, installs into a project's virtual environment and changes a project's everyday git settings at once. A command that steps into another folder first is judged by where it really runs, a script handed to a shell is read, and sending a key file somewhere always asks.
- **The assistant in groups.** When someone you let in writes to your assistant in a Telegram group or a Slack channel, it answers from what it knows. There the assistant has no commands, files, browser or connected services of yours, keeps nothing they say in its memory and sends no files; work on the computer starts only after your OK. In a group tied to a project instead of the assistant, a Claude or Codex agent can read that project's files and asks you before it changes anything. Your own chat with the assistant works as before.

## v0.0.224 — 2026-12-23

- **Agents work without a question at every step.** What you asked for in the chat is the answer: sharing an app or a site, a link, a database, a Telegram group no longer wait for Allow. Only deleting for good still asks, and so does a chat that holds a stranger's text. On your own computer a chat with full access pushes to git and installs packages by name at once; sudo, keys, changes outside the allowed folders and a push that deletes or overwrites still ask. Want to confirm something yourself, such as email or anything that goes on the internet? Turn it on in Settings → AI → Ask me first.
- **Share an app with a whole company.** Say "open it for everyone at acme.com": anyone who signs in with an email there gets in, without a plan or a payment.
- **Uno Work 2.0 early access: the Inbox is back.** The bell beside Search opens a list of what waits for you and what is new, and you answer right there. It replaces the counter with a dot that did nothing when you clicked it. Old requests nobody can answer any more are not counted.
- **Uno Work 2.0 early access: a page opens as a page.** An HTML page, an SVG or a diagram opens alone in the panel; its code comes by the button above it, and your edits stay.
- **Uno Work 2.0 early access: bots.** The setup strip goes away once you start talking to a bot, and a question you answered no longer lands in Later.

## v0.0.223 — 2026-12-22

- **Agents create computers without asking.** Permanent ones too, not only temporary. Your plan is the limit, and every new computer leaves a line in Inbox. If you turned on paid hours beyond the plan, the line says when a computer uses them.
- **The chat list keeps its look.** Filters, folded groups and the order stay as you left them after an update or a restart. Before, the desktop app could forget them.
- **The app opens with all your chats.** Chats from every computer show together from the start. If you prefer only the current computer, change it once and it stays. While a computer is still connecting you see that it is loading, not "No chats yet".
- **No false "Not signed in".** Access to a cloud computer that ran out while the app was closed is renewed by itself.
- **Long chats open faster.** A long chat with many pictures now loads several times less data.
- **ChatGPT chats go on after a pause.** A chat with a big task behind it answers again after half an hour of silence, instead of "The agent didn't start".
- **Uno's setup asks once.** It no longer repeats a question you already answered.
- **Uno Work 2.0 early access: bots.** A new bot starts with no projects: you choose what it can open. With no bots yet, your chats stay in sight and setup is one click away.

## v0.0.222 — 2026-12-22

- **Lighter on the computer.** The classic interface and Uno Work 2.0 now run on one server instead of two copies of it, and the list of chats is no longer read again every second. With thousands of chats this frees a noticeable part of a processor core.
- **Uno Work 2.0 early access: a bot's window shows only its own tasks.** The counter in the header and the list no longer mix in other bots. Home still shows everything.
- **Search on Mac says where it didn't look.** A search from the home folder names the folders it skipped, such as Documents and Downloads. Open one of them to search inside.
- **Voice input uses only your Uno account.** It no longer picks up an OpenRouter key that happens to be set on the computer.
- **Importing Claude chats** works for projects whose folder name contains words like "oauth".

## v0.0.221 — 2026-12-22

- **A chat hears how the chats it started ended.** When an agent hands work to another chat, here or on a cloud computer, the result comes back by itself and the agent goes on. No more asking "so, what happened?". It also works after a restart and when the other chat stops with a question.
- **Uno Work 2.0 early access: messages.** Your message shows at once and goes out once. If it couldn't be sent, it stays in the chat with Send again, even after you leave the chat or reload. What the bot is doing now stands in one quiet line under the message box, so the text you are reading doesn't jump.
- **Tasks open with their result.** Click a task to see what came out of it on the right. Things you said that nobody started are kept in one Later list.
- **Files and chats by mouse.** Drag a chat onto a bot to give it as context, hand a bot any file up to 50 MB, and drag files into folders.
- **Screen recording.** Done and Pause on the bar take clicks on Mac. The video is saved while you record. Discard stops everything and deletes the file.
- **Quick Bar.** A second key talks with your screen and camera. The first key looks at the screen only when you ask about it.
- **Accounts and AI plans** show up right after you sign in.
- **First setup of bots.** Uno suggests bots from your own projects and says why. Running the setup again never changes the bots you already have.

## v0.0.220 — 2026-12-22

- **Chats continue after an update.** When Uno Work on your computer updates or restarts itself while an agent is working, the chat picks the task up by itself. You no longer have to press Try again. Quitting the app still stops the agents.
- **No leftover copy in the background.** After quitting or updating the desktop app, its local server could stay behind, slow the computer down and swallow answers. It now stops together with the app.
- **Less heat on computers with many projects.** Uno Work asked git about every project many times a second; now it remembers the answer.
- **Voice input no longer repeats a phrase** when you speak faster than the text appears.
- **Claude Code and Codex update themselves** on Mac and Linux, so new models show up on their own. Open chats are not interrupted, and a version that fails to start is rolled back.
- **Uno Work 2.0 early access.** The new first-run setup is built in, cloud computers can read your setup too, and an old crash message is no longer shown as a current error.
- **Telegram bots on Spark** accept calls only from Telegram, out of the box.

## v0.0.219 — 2026-12-21

- **Uno Work 2.0 early access fixes.** Screenshots can be dragged or pasted into bot chats. Your Antigravity subscription is recognized again after sign-in (Antigravity 1.6) and its limits show up in Work 2.0. The "Поручения" strip above the chat input is gone. Work 2.0 no longer stops when the Mac wakes from sleep or the network drops; if it ever stops, Uno Work restarts it instead of quietly switching back to the classic version.

## v0.0.218 — 2026-12-21

- **Uno Work 2.0 early access: a new first-run setup.** Uno reads your current setup (global agent rules, skills, connected tools and recent chats) while you answer a few questions about how you work. It then adds what it found to your bots without overwriting anything, with one-click undo. Quick Bar shortcuts are taught by trying them.

## v0.0.217 — 2026-12-21

- **Includes everything planned for 0.0.216** (0.0.216 was not released on its own): for Uno Work 2.0 early access, a main chat for each project, text saved for later on this device, and opt-in Live voice in Quick Bar.
- **The desktop app can now receive interface updates without a reinstall.** Off until rolled out; nothing changes for you yet.

## v0.0.216 — 2026-12-20

- **Uno Work 2.0 early access only.** Choose a main chat for each project. Save text for later on this device and return open items to the draft without sending. Resources defaults to half a row alongside Tasks on wide screens. Existing layout choices are preserved. Quick Bar → More → Live voice lets testers opt in to a single Sonnet call for replies and actions. Uses Uno AI credits. Off by default.

## v0.0.215 — 2026-12-19

- **No changes for regular Uno Work 1.x accounts.** The 1.x desktop and cloud behavior stays unchanged; all Uno Work 2.0 updates remain behind the early-access Labs switch.
  - **Early access (Uno Work 2.0):** One-click handover of ongoing work to bots (read-only inventory of chats and local CLIs, handover screen, and a bot ↔ 1.x chat bridge with instant return of control to you), plus spinning up temporary cloud computers within the paid Compute Pool without an extra Allow prompt.

## v0.0.214 — 2026-12-19

- **Under the hood: groundwork for the next Uno Work.** The next version of Uno Work now ships inside the desktop app, switched off. Nothing changes in how Uno Work looks or works, on the desktop or on cloud computers. The desktop download is larger because of it.
  - For early-access accounts only: a hidden switch in Settings → Developer → Labs. It takes effect after the app restarts, and the app goes back to the regular mode by itself if the new one fails to start.

## v0.0.213 — 2026-12-18

- **Share with specific people.** A site, a report or an Uno Drive link can now be open only to the people you name: a list of email addresses, a company domain (`@acme.com`), or both. They sign in with their email and a one-time code (or Google). No Uno account or payment is needed; signing in creates a free account.
  - **The agent does it for you.** Say who should see the page ("share it with ana@acme.com", "everyone at Acme") and the agent publishes it for those people instead of setting a password. New in the tools: people lists in `site_publish`, `report_publish` and `drive_share_link`, and `site_set_access` to see, add or remove people later. Adding a person to a page that is already restricted, sharing with a whole domain, and opening a page to everyone always ask you first.
  - **In the interface.** "Only specific people" in the share windows for Drive and files; a People badge and a "Who can open" dialog in Sites.
  - A public mail domain (gmail.com and the like) can't be used as a company domain: list the addresses instead. Uno sends no invitations: you send the link yourself.
  - Not yet: editing a document together for a list of people. Edit links for Office files work as before.
- **App icon:** the Uno Work icon in the macOS Dock is now the same size as the icons next to it.

## v0.0.212 — 2026-12-17

- **Projects that live in the cloud** (turning on account by account; everywhere else nothing changes):
  - A version saved on one computer reaches your other computers within seconds: Work listens to the cloud instead of checking every 3 minutes, and saves 5 s after you stop typing instead of 15 s.
  - Projects sync by default (not your home folder, system or hidden folders); a new cloud project up to 200 MB comes to your laptop by itself. A project over 1 GB asks first: keep it on all computers, or only on this one.
  - Each computer tells the cloud which version it is on and whether it has unsent edits.
- **Git repositories keep their own history** (with projects in the cloud): branches, commits, stash, staged and uncommitted changes travel as they are. Uno no longer adds "(Uno sync)" merge commits or branches of its own. Commits on two computers at once show up as a sibling branch for you to merge. Bringing an older version back restores the files as changes, not as a commit.
- **`git push uno`** (with projects in the cloud) also uploads a browsable view of the files (only what changed), so the cloud can show a project's files without unpacking it.
- **Fix:** the SDK installs each module after the ones it imports, so a sync started during an update no longer fails once.

## v0.0.211 — 2026-12-16

- **Live word-by-word voice dictation & Whisper hallucination filter**:
  - Voice input in both the chat composer and Home composer now streams live word-by-word via the Uno Gateway (`elevenlabs/scribe-v3-live`) instead of waiting until Stop to transcribe the entire recording; pressing Stop finalizes in ~0.4s, and `Esc` cleanly rolls back provisional text.
  - Preserves composer ownership (words never land in another chat) and automatically falls back to batch WAV transcription with the Retry chip if live streaming is busy or unavailable, without losing the recording.
  - Strips known Whisper silence hallucinations (such as «Субтитры сделал DimaTorzok» and YouTube caption credits) on batch fallback as well as live committed segments.

## v0.0.210 — 2026-12-14

- **Network: open connections survive Network re-syncs** (hotfix): the local proxy bridge cut every open stream (HTTPS CONNECT) whenever Network re-synced — the console refresh every minute, every read of the Network panel — even when the exit had not changed, and the child's side then hung until its own timeout. Long agent requests, model streams and `git clone` through a chosen exit (Clean IP, own proxy, WireGuard/AmneziaWG, a pinned AI connection) were dropped about once a minute. Streams are now cut only when the exit really changes (keyed by exit), and a cut closes the child's side at once.

## v0.0.209 — 2026-12-14

- **Clean IP / Network proxy leak fixes for CLI installs & update checks**:
  - Read `process.env` dynamically in `HarnessSetupLive` instead of freezing it at daemon startup so `npm install -g` (Claude Code, Codex, Grok) and OAuth sign-ins always pick up Network proxies enabled or switched after startup.
  - Added a fail-closed `createProxiedFetch` helper using `proxyDial.ts` and wired it into `installAntigravityCli`, `installManagedNode`, and `latestNpmVersion` so daemon-side downloads from Google, `nodejs.org`, and `registry.npmjs.org` tunnel through the active Network proxy instead of leaking the server's datacenter IP.
  - Wired per-connection `networkExitId` (`acquireExitEnvironment`) into `installStart` and `/api/self-update/agents`, matching `authStart` and live sessions.

## v0.0.208 — 2026-12-10

- **Cloud harness + local execution across all harnesses**: extended `computerWorkspace` (cloud-hosted AI harness with all shell commands and file edits running locally on the user's computer via `uno-connect` `workspace_*` MCP tools) from Claude Code & Hermes to **Codex** (`read-only` sandbox + `features.shell_tool=false` / `features.unified_exec=false` + local approval blocking), **OpenCode & Uno Code** (local tool permission deny + `uno-work_*` allow), **Antigravity (Google/Gemini)**, and **Gemini CLI** (ACP local-tool blocking + `uno-work` MCP auto-approve).
- **1-click setup & explicit harness/execution separation**: added a 1-click **Cloud AI, local execution** setup dialog (enabled by default for new desktop users; opt-in toggle in `Settings → Computers` or via `COMPUTERS_LIFECYCLE_USERS` for existing users) so users sign in to Gemini/Antigravity, Claude, Codex, or Uno AI once in the cloud without local agent installs or network setup, while keeping **Always this computer** as the default execution environment.
- **Optional auto-offload to cloud on sleep (off by default)**: added a `Settings → Computers` toggle (`Auto-offload chats to the cloud on sleep`, default OFF) wired to Electron `powerMonitor` suspend events and `WaitingForComputer` (30s countdown with Cancel) to hand active local chats over to the cloud computer automatically when the laptop closes.
- **Bots microthread architecture & rename (`Assistants → Bots`)**: renamed Assistants to **Bots** across the UI and moved bot conversations to a built-in 3-layer **Microthread Voice** engine (`botMicrothread.ts` + `botMemoryStore.ts`) with fresh per-turn microthreads (eliminating compaction chains), deterministic background memory distillation merged with legacy `MEMORY.md`, live child-task board injection, and automatic fallback to the user's ready subscription harness (Antigravity, Claude Code, Uno AI, Codex, OpenCode) when Hermes is not installed.
- **Antigravity interactive question cards & media-attachment retry**: added ACP `elicitation/create` support (with string JSON-RPC ID preservation and numeric `q1..qN` ordering) so Antigravity `ask_question` prompts render as interactive choice cards instead of plain-text fallbacks, plus a one-shot text-only retry (keeping saved image paths on disk) if a resumed session rejects media attachments while a question is pending.
- **Antigravity & all signed-in harnesses in AI plan limits + live context window meter**: restored multi-harness AI plan limits (Antigravity via `agy usage --json` with isolated `--gemini-dir` multi-connection support, Cursor, Gemini CLI, Grok, Hermes, and custom harness hooks) in Home's AI plan limits widget, the chat composer `X% left` chip, and `/limits` (filtered by Gemini vs Claude/GPT model bucket for Antigravity), and wired ACP `usage_update` / prompt usage into `thread.token-usage.updated` so the context window meter tracks live token usage in Antigravity and other ACP chats.

## v0.0.207 — 2026-12-10

- Enabled unlimited multi-connections for **Antigravity** in `Settings → AI Providers → Additional connections`: combine multiple Google accounts (each in an isolated `--gemini-dir` profile, with macOS Keychain isolation so separate accounts never collide), Gemini API keys (`ANTIGRAVITY_GEMINI_API_KEY`), and Google Cloud Agent Platform / ADC connections (`GCP Project ID`, `Location`, optional credentials JSON), each with its own label, color dot, and Network exit.
- Redesigned the per-connection **Network exit** picker into clear sections (**Default**, **From your Uno account** with Clean/Datacenter badges and latency, **Imported WireGuard configs**, and **Your proxies**) and added inline **Add your proxy** (HTTP/HTTPS/SOCKS5 with live Check, stored in the daemon secret store) with support for multiple named custom proxies that pin fail-closed to a single connection without changing the computer's global Network switch.
- Fixed Claude chats failing at startup with `This Claude Code ... is too old to read MCP servers over stdin` when the installed Claude Code CLI is older than `2.1.326` (explicitly uses `mcpServersDelivery: "argv"` with env-referenced secrets and pins `@anthropic-ai/claude-agent-sdk` to an exact version so desktop and cloud builds cannot drift).

## v0.0.206 — 2026-12-10

- Overhauled Settings into a clean 8-item sidebar grouped by scope (Uno account, Workspace & AI, This app) with an inline Dev mode toggle in the footer and zero duplicate pages when Dev mode is enabled.
- Dedicated `Account` page now shows who is signed in, Switch account / Sign out on Desktop and Web, real plan & AI balance, and clear links across the account. `Connectors` (Gmail, Google Drive, Notion, GitHub) is always visible without Dev mode and clearly explains where account apps vs per-computer MCP tools run. `Computers` unifies 4 overlapping pages into 4 tabs and exposes Agents' access to your Uno account without Dev mode.
- `AI Providers` now opens directly on the `Providers` tab with unlimited multi-connections across all multi-instance harnesses (Work, Personal, AWS Bedrock, Google Vertex, API key, Custom URL side by side) and per-connection fail-closed Network exits (proxy / VPN / tunnel).
- Added `Suggest next prompt` after Claude and Codex turns (press `Tab` to insert; toggle in `Settings → AI Providers → Models & Chats → New chats`).

## v0.0.205 — 2026-12-09

- "Waiting for you" now clears site-link items automatically once you have read them in view (for ~1.5s while the window is focused, or after scrolling past to the bottom) or replied in the chat — without requiring a click and without moving them into "hidden / Not needed". Replying in plain text after a card also clears the latest open card.
- Removed the duplicate "N agent chats hidden · Show" line and legacy "Only mine" toggle from the sidebar so all agent-managed chats live cleanly in the single "Agents' chats" shelf.

## v0.0.204 — 2026-12-09

- Project icons now load for projects on remote and cloud computers (using bearer authentication instead of an unauthenticated image request that previously got 401), and reset cleanly when switching projects.
- Project icon discovery now supports an explicit `.uno/icon.{svg,png,webp,jpg,ico}` override and searches nested folders (up to depth 3) for `favicon`, `icon`, or `logo` files in monorepos and multi-folder projects.

## v0.0.203 — 2026-12-09

- Queued "Up next" messages no longer get stuck under an open question card or after Stop/error: a queued reply answers the open question card cleanly, stale permissions from an ended turn no longer block the queue, and paused queues show an explicit Resume action.
- Antigravity is now the primary Google provider in Settings → AI, chat model picker, and onboarding; Gemini CLI stays fully supported in the backend and is tucked under "More agents" unless already connected.

## v0.0.202 — 2026-12-08

- Desktop sign-in now opens `console.uno.place`, retries cleanly if a previous sign-in tab was closed or cancelled, refreshes Computer/Security settings right away, and pairs your Mac through your cloud computer instead of failing on the local daemon.
- Settings → AI now follows the computer picked in the dropdown (instead of staying stuck on your Mac), surfaces provider sign-out errors clearly, and explains when Antigravity is signed in via macOS Keychain.
- Dictation retries transient gateway failures once and keeps your recorded audio on error with a Retry action in both the toast and composer so spoken messages are not lost.

## v0.0.201 — 2026-12-04

- A computer with OpenCode no longer loses disk space by itself. The check of OpenCode that runs every 30 minutes left unfinished downloads behind, up to 0.5 GB a day in `~/.npm/_cacache/tmp` and `~/.cache/opencode`. They are now removed within about an hour, including the ones already there.

## v0.0.200 — 2026-11-30

- Mac and Windows app: the Uno Work computers of your account connect by themselves, with no click, about half a minute after they start running, including one an agent has just made. A sleeping computer is never woken for this: it is in the list as asleep and wakes when you open it. A computer you remove or disconnect on this device doesn't come back by itself. On a device that already has computers, only those made in the last 7 days connect this way; the rest are one click away.
- Until you open such a computer, its chats and Inbox are there, but its agents don't drive this device's browser and panels.
- An agent can now check on a chat it started on another of your computers, and call you about it. A chat there starts only on an AI that is signed in on that computer, instead of failing on its first turn. Both computers need this version.

## v0.0.199 — 2026-11-27

- Mac app: no more background loops that kept the Mac busy and the logs growing. A saved computer that was archived or removed is no longer asked for its assistants every 15 seconds, and an assistant folder of an assistant you deleted is no longer re-created several times a minute.
- Network: when your exit computer sleeps (it may after 3 days with no device using it), Uno Work says it is waking up, wakes it and connects by itself as soon as it is up. Errors now name the protocol as WireGuard or AmneziaWG.
- Your own password-protected sites and reports open in the Uno Work panel without asking for the password.

## v0.0.198 — 2026-11-27

- Network: a tunnel for Uno Work. In the shield on top of the sidebar, Add a WireGuard config (from your own server or a VPN provider) and turn it on: agents, terminals, git, downloads, the apps Uno Work starts and the browser panel of the Mac app go through it, over WireGuard or, when that's blocked, AmneziaWG. If the exit stops answering they stay offline instead of using your own address. Apps that ignore proxy settings go direct; a strict mode (everything or offline, Docker included) comes with the macOS extension. Your own Uno cloud computer as the exit is turning on account by account.

## v0.0.197 — 2026-11-27

- Usage data goes only to Uno: a few events about how Uno Work is used (which agents and models start, how many chats; never your prompts, the agents' replies, files, paths or keys). A computer that isn't signed in to Uno sends nothing. To turn it off, set `UNO_WORK_TELEMETRY_ENABLED=false` (or `DO_NOT_TRACK=1`) and restart Uno Work — what is sent and how, in [TELEMETRY.md](https://github.com/technoob228/uno-work/blob/v0.0.197/TELEMETRY.md).
- Network: the browser panel of the Mac app goes through your proxy too, with the same "Skip for" list.

## v0.0.196 — 2026-11-26

- Network: your own proxy for Uno Work. Open the shield on top of the sidebar → Add a proxy → pick HTTP, HTTPS or SOCKS5, enter host, port and an optional login and password, and press Check to see which address and country sites see. Once it's on, agents, terminals, git, downloads and the apps Uno Work starts on this computer go through the proxy; if it stops answering they stay offline instead of using your own address. Uno itself, localhost and private networks stay direct (add your own in "Skip for"). The password stays on the computer and never reaches logs. Apps that already run switch after a restart. The browser panel of the Mac app doesn't use the proxy yet.
- Hand to… works across your computers: hand a chat to a chat or an assistant on another computer of yours. They get the brief, write in the chat and get its results the same way; the chat stays in your list with "Handled by … on <computer>". The handler has to be a cloud computer.

## v0.0.195 — 2026-11-26

- Hand to…: hand a chat to another chat (a coordinator) or an assistant from the chat's menu, the "⋯" menu in its header or the line above the message box, with an optional note on what you expect. The chat moves under them in the sidebar ("↳ … · handled"), they get a short brief and then its results and questions instead of you, and you see only what needs your own click — approvals, secrets, payments and sign-ins — plus their result, a decision they can't make, or that it's stuck. Take back returns it in one click; writing in the chat yourself adds a line and leaves it with them. If they're deleted or archived, the chat comes back to you with a note in Needs you; if they haven't picked up a result in 2 hours, you see it too. Same computer for now.
- Cloud storage links can have a password: set it in the Share dialog of Cloud storage or when sharing a file from the file panel; Shared links show «· password», and agents can make protected links with drive_share_link.
- The model picker's rows no longer overlap (Private GPU models).
- The sidebar doesn't repeat the computer's name when every chat in the list is on the same computer, and a long computer name gives way to the chat title.

## v0.0.194 — 2026-11-25

- Above the message box there is one thing at a time: a card that waits for you (Allow, a question, a secret) or one quiet line of chips: "Waiting for you · N", "Tasks · N working / needs you / done", where the chat came from, and whether other agents may write here ("Keep other agents out"). Details open upward on a click. The separate Tasks, Waiting for you and "Agents are talking here…" strips are gone. When agents of other chats talk in your chat, each round folds into one line "Agents talked · N messages · Show"; your messages, the answer to you and what waits for you stay in view.
- The chat stays calm while the agent writes: scroll up a little and it stops following, so you can read; the bottom, the round "Scroll to end" button or sending a message brings following back. The turn you were reading no longer collapses or disappears when it ends.
- A message in "Up next" goes out as soon as the agent's turn ends, even if a background task or subagent is still running; "Send now" is rarely needed. A chat with work still running in the background stays in Working with a quiet "In background · 40m" instead of turning Ready, and an answer from a card or form goes out at once.
- Antigravity, Google's agent for Gemini, is the recommended way to use Gemini: Uno Work finds it if it's already on the computer and signed in, otherwise Install takes one click (Google's official build, checked) and you sign in with Google (a link and a code) or a Gemini API key. Gemini CLI stays as "Gemini CLI (older)".
- Install for Gemini CLI, Grok, Codex, Claude Code and OpenCode works on a Mac without Node.js: Uno Work finds npm wherever it is (Homebrew, nvm, fnm, Volta, asdf, mise…) or downloads the official Node.js into ~/.uno/node by itself, no admin password. If even that fails, a card shows the one command to run and Check again.
- The model picker works like T3 Code's: reasoning levels always in a column to the right of the models, a check on the chosen one and "Default" on the default, Context window as a row with its own menu, Standard / Fast at the bottom, model names in full on one line. The picker stays open after a choice; arrows and the first letter move around.
- Sidebar: pinned chats sit at the top of the chat list under a full-width "New chat ⌘N" button; Pinned keeps links, folders and files, with "+ Link" always visible next to it. Inbox is always in the icon row and on the collapsed sidebar, with a badge only when something waits. Chats are grouped By status unless you chose otherwise.
- Sign in with Google, Apple or Facebook works in the Uno Work browser: the sign-in window opens as a real popup tied to the site and closes itself when done.
- A request for a production window opens its card right away from the notification, with Allow and Deny.
- If this Mac's helper is linked to another Uno account, Settings → Computer and Cloud agents say so, with "Reconnect to my account". A cloud agent with no computer connected can still check and tells you how to connect one.
- Team: if a session started for a colleague fails on the owner's computer, the colleague's agent hears that it did not finish and why, not "it is done".

## v0.0.193 — 2026-11-24

- Update in the "A new version of Uno Work is ready" notice updates this computer, and the app if it has an update, instead of opening a list of every machine. Update everything (Settings, or "Update other computers…") lists only the computers in use: this one, the ones online and the ones you used in the last 14 days; the rest fold under "Other computers". Only computers that are online are ticked, every step has a time limit, so a computer that doesn't answer no longer stops the others, the window can be closed while it runs, and each row shows the version the computer itself reports.
- The desktop app updates again: 0.0.190–0.0.192 got no desktop build, so the app stayed on 0.0.189.

## v0.0.192 — 2026-11-24

- "Waiting for you": cards an agent is waiting on and links to its sites you haven't opened yet show as a strip above the input, a number on the chat in the sidebar and one "Waiting for you · N" line in Inbox. The computer keeps the list, so Not needed and opened links are remembered on every device.
- The assistant knows your projects. It sees a short passport of each project (recent chats with their results, the rules from AGENTS.md / CLAUDE.md, the project memory) and answers "what did we do there last" by itself instead of starting a separate chat.
- Grok CLI joins Claude Code, Codex and Gemini: Install in Settings → AI, sign in with an xAI account (a link and a code) or an xAI API key, and its models show up in the model picker, onboarding and the model roles. Gemini, Grok and your own ACP agents now show the agent's real error text, show thinking separately, don't repeat the history when a chat continues and stop cleanly on Stop.
- Cloud agents on your Mac work only while the Cloud agents switch in Settings → Computer is on there. Every command they run shows in a log on the Mac, Stop cloud agents turns the switch off and stops what they started, and they can't ssh from the Mac to other machines. A git push or an install from a cloud agent asks you each time, a request can be marked "Don't ask again for this chat", and a cloud chat can start Codex on the Mac in Codex's sandbox without network.

## v0.0.191 — 2026-11-23

- Gemini CLI joins Claude Code and Codex. Settings → AI has a Gemini CLI row with Install and Sign in: a Google account (open the link, paste the code) or a Gemini API key. Once signed in, Gemini models (Auto by default) show up in the model picker, on Home and in the model roles.
- New chat opens a small picker right on the button: computer and folder, with your last choice already selected. Enter or one click opens the chat there, Tab switches the computer, and ⌘N opens the same picker. The chat keeps the worktree mode it would have had before. The "+" next to Pinned shows only on hover, so it no longer looks like a second New chat.
- Telegram groups without your own bot: add @uno_work_bot to a group and Uno answers you there right away, no Add button. Others in the group get through as you choose in Settings → Telegram → Groups, and in groups Uno hears only messages that mention @uno_work_bot or reply to it, unless you turn on "Hear everything in the group" for that group. Where groups aren't on yet, Settings shows a "Connect your own bot" card instead of a grey line.

## v0.0.190 — 2026-11-20

- Models by role in one place. Uno picks models for your subscriptions (hard work goes to a strong model, simple steps to a fast one) and never changes a model you chose yourself. The assistant no longer silently moves to a weaker model.
- "Only mine" keeps the chats that are yours: ones you started and ones you wrote in during the last 24 hours, even if an agent started them. Your coordinator chat is always there.
- "Trust this chat". A chat that got text from a form, a webhook or a pull request shows a grey line above the input with Trust this chat. After you confirm, tools stop asking Allow, and Goal, moving to Hermes and the previous mode come back.
- A cloud chat can ask to start a chat on your Mac. The request shows up in Uno Work on the Mac (Needs you and the sidebar) and in Telegram, and the chat starts only after you press Start. It is off until you turn it on in Settings → Computer on the Mac.
- Pull request automations have "Ask me first". Untick it for your own repositories, and a PR review in a chat runs without an Allow on every step. A PR automation can't be saved on an assistant; the window says so right away and offers a chat instead.
- The text of someone else's pull request no longer gives the agent orders: it counts as outside text, like a form or a webhook. The desktop installer trusts only Uno's own addresses.
- Apps & sites → Apps is one grid of big icons with search on top, like Launchpad. Enter opens the first match, Esc clears the search.
- Settings → Security: who signed in to your computers and what is open to the internet. Until protection is on for your account, the screen says so and offers to write to support.
- The agent can share an app with a teammate: the teammate signs in with their own Uno account, and the agent can take the access back the same way. No public link and no tunnels.
- An app link opens the app on the computer where it runs, whichever computer is picked at the top. An app that crashed starts again by itself; one you stopped stays stopped.
- A red dot means the computer can't be reached again. A cloud computer whose 30-day pass ran out gets a new one by itself instead of staying on "No connection", Remove always removes, and a chat shows the name of its computer.
- A second chat in the same folder waits instead of overwriting the first one's work when a separate copy of the folder can't be made (for example, low disk), and says so.
- The agent can roll a Spark app back to an earlier version in seconds and tells you what a rollback doesn't bring back (variables, timers).
- A new computer opens 0.4–0.75 s faster: one sign-in request instead of four.
- When a Telegram voice message can't be transcribed, the assistant gives the real reason (a problem on Uno's side, or a limit, file or silence on yours), says what to do, and offers to type instead.
- Codex no longer shows "Sign in needed" after you sign in. A newer Codex reported models that take audio, and Uno Work read that as not signed in.
- Slack on the desktop: Add to Slack from the Uno Work app on your laptop, and several computers and Uno accounts in one Slack workspace. The laptop answers while Uno Work is open.

## v0.0.189 — 2026-11-14

- Move my projects here. A new cloud computer's first screen has "Move my projects here" next to "Add a project": sign in to Claude Code or Codex (or use Uno AI), connect your laptop with one command, tick the projects and the keys they need, and open a chat in one of them. Uno Work finds git projects in `~/projects`, `~/code`, `~/Developer`, `~/GitHub`, `~/source/repos` and the other usual places, and reads key names from `.env` and `.env.local`. Only the keys you tick come over, into the project's keys; no `.env` file is copied.
- Setup's Project step can import a project from your computer too: "Import from my computer" next to "New project".
- Long Google Docs no longer fail halfway. The agent now writes a long document on the computer part by part and sends it to Google Drive (or another connected app) in one small step. Before, a big document had to go out in one piece, and the request could stall and break again and again.
- A chat that answered your question keeps "Ready" in the sidebar while agents go on talking in it, the Inbox keeps "Answer to your question" with the start of the answer, and the chat opens on your answer with the agents' messages after it folded.
- A message in "Up next" goes out by itself when the agent is done, even after you left the chat or the agent fell asleep, and only once.
- Agents on your own computer: reading and checks in your project folders run without asking; edits there need one Allow per chat; sudo, installs, git push, deploys, keys and anything outside the project folders always ask; Docker and full test runs are refused. Settings → My computer shows the folders, the journal and "Stop all agents".
- Settings → Phone pairs the phone with each of your computers, cloud ones first, and never offers an address only this computer can open.
- The desktop app saves and deletes automations on a cloud computer again (it said "Could not reach … on this environment").
- Updating Uno Work no longer compiles the terminal module on the computer, so the update goes through on a 2 GB computer with a working assistant. Before, it could stop with "couldn't be installed. Nothing changed".
- Agents know Spark's real limits (requests per second by plan, CPU per call, 30 s / 300 s per request).

## v0.0.188 — 2026-11-11

- An assistant on its own Telegram bot now wakes its computer when you write to it, the same as Uno's bot. Before, a computer in economy mode that had fallen asleep didn't hear the message, and the assistant only answered once something else woke the computer.
- While the computer wakes up, the bot says "Waking up — the answer will come here in a moment." in a chat the assistant already talks to. The answer comes in the same chat.
- Chat messages now always appear in the order you sent them, even after a failed reply, offline, or when your device clock is off.
- Codex: a chat that could not continue its earlier session now starts a fresh one instead of failing with "The agent didn't start".

## v0.0.187 — 2026-11-11

- An assistant you created now starts with its own notes, its profile and your projects in front of it, the same as Uno. Before, only Uno had them: an assistant with a name of its own had to open its notes itself, and could send a client's letter to the wrong computer.
- After this update such an assistant's conversation starts again once, with the recent messages carried over. The same happens when its instructions change, as it already does for Uno.
- Uno Work on a cloud computer restarts itself when it stops responding. Before, it could stay half-working for hours: the computer was online, but the app showed "No connection".
- When a computer is online but Uno Work on it isn't responding, the app says "Not responding" and offers Restart. Only Uno Work restarts, the computer keeps running, and chats reconnect in a few seconds.

## v0.0.186 — 2026-11-10

- Your assistant knows your projects. It sees every project on its computer with its folder, so a task, a client's ticket or a forwarded letter about a project goes to a chat in that project, with the project's own instructions. Before, a new assistant could answer "this isn't for me".
- Work an assistant starts on another computer comes back whole: it gets the answer with its conclusion and the link to the report. Before, it got only the first lines.

## v0.0.185 — 2026-11-10

- An assistant you moved to another computer, or deleted, no longer stays in the sidebar of the computer it left as "Set up".

## v0.0.184 — 2026-11-10

- Move your assistant to another computer. Its page shows where it lives ("Computer: kinship · Move…"); Environment lists your other cloud computers with Move here. Everything that makes it the same assistant goes along: its memory, rules and skills, its settings (role, permission level, model), its own Telegram bot or Slack app, pending reminders and its automations; a text copy of its chats lands in its folder (history/), and the chats stay readable where they ran. Uno moves too — the app now shows Uno from the computer you moved it to, not the first cloud computer in the list. It copies and checks first, then switches: if anything fails, it stays where it was. Uno's shared bot and Slack app belong to a computer, so you connect them again there with one tap. Agents can do it too: the `assistant_move` tool (you always approve).
- Assistant instructions 2026-11-10.2: a result with numbers or findings comes as a report card, not bullets, and numbers that change are never answered from an earlier result.

## v0.0.183 — 2026-11-10

- Cards from your agents and assistant. When an agent asks you to choose, shows a result or checks what you learned, it now sends a card (`show_card`): a choice with a recommended option, a report with numbers, sections and "what next" buttons, or a quiz. In the Work chat the card is a page you answer with a click; your pick goes to the agent as your message.
- Telegram: cards are live widgets. In your private chat with the assistant's bot a card is a small app inside the message (Telegram Bot API 10.4): tap an option, open a section of a report, take a quiz question by question and see the score. Older Telegram apps, groups and reports with pictures get a Rich Message with buttons, or plain text. Agents can also send their own mini app into Telegram (`messenger_send` with `widget`: a game, a calculator, a live board) and update it (`widget_update`).
- A page an agent draws in the chat (`html_render`) can talk back: its buttons put the answer into your message box, you press Enter.
- My Uno: Wake up now brings an archived computer back (the button did nothing).

## v0.0.182 — 2026-11-10

- Telegram groups: choose who your assistant answers in each group — only you, people you pick, or everyone. Settings → Assistant → Groups: a switch per group and the people who wrote to the bot there, picked by name. A group you called the bot in shows up by itself, with an Add button (no chat id to type). People you let in talk in a chat of their own, and anything the assistant does for them waits for your OK. Agents can set it too: the `assistant_groups` tool (changing always asks you first). Needs the assistant's own bot.

## v0.0.181 — 2026-11-09

- Claude models come from your installed Claude Code: a new model (today Claude Fable 5.2) shows up in the picker by itself, no Uno Work update needed. "Fable", "Opus", "Sonnet" mean what your Claude Code means by them. An older Claude Code gets an Update button for the newest models.
- Switching the Uno assistant to your own Claude plan works again: Uno sets up the Claude connection itself, at a version we checked, instead of failing with “Couldn't connect Uno to your Claude plan”.

## v0.0.180 — 2026-11-05

- Computers in one way: Add computer for a cloud computer or your own Mac, Windows or Linux; pick Tool (agents use it) or Full (chats run on its files, the agent stays in your cloud — Claude and Hermes). Bring your work: projects and key names, chosen keys go to the encrypted vault. If it sleeps, the chat waits and goes on, or you continue in the cloud. Remove / Delete from the computer's menu.
- Commands from your cloud computer to your own computer are signed and checked there.

## v0.0.179 — 2026-11-02

- Screen recordings: the agent hears what you said. If a recording couldn't be transcribed, the agent is told so and asks you instead of acting as if you said nothing.

## v0.0.178 — 2026-11-02

- Pull requests in Dev mode now work with GitLab, Bitbucket and Azure DevOps, not only GitHub: list, read, merge, approve and close from the same page.
- A calmer computers chip: a chat shows its own computer and folds the rest into "+N"; Home shows at most five dots, trouble first. Long computer names in Files stay on one line, and projects on other computers fold into one line.
- Work feels lighter: the computers chip checks every 30 seconds instead of every 3, a pinned app's widget preview unloads a minute after you close it, and menus and dialogs no longer blur the background.
- An unsent message moves with you when you switch the project: its text, screenshot and files come along, and no extra draft is left behind.
- Status groups in the sidebar can be dragged into your own order (Working is above Idle by default); "Reset status order" brings the default back.

---

## v0.0.177 — 2026-11-02

- Fewer "Allow this?" cards: in full access an agent makes a link to a file or an Uno Drive download link without asking (in Ask mode it still asks; a link that lets others edit a file always asks). Reports now come as a private link that opens after signing in to Uno, with no question at all.

---

## v0.0.176 — 2026-11-02

- Your assistant in Telegram no longer answers "Done." when it did nothing. If its session got lost after a restart, it starts a new one by itself and answers; a message it really could not answer gets "I couldn't finish this one" instead.

---

## v0.0.175 — 2026-11-02

- An update or a restart no longer loses the task: in the cloud the agent goes on where it stopped, and the Up next queue moves on by itself. Try again repeats the task instead of copying your message.
- Settings → Keyboard: every shortcut in one list, change one by pressing the keys, or reset it. ⌘Z and ⌘B work from the message box, ⌘S saves the file open in the panel.
- Settings → Projects: all your projects on one page, without Dev mode.
- Pick the model and its level in one control.
- Uno Smart waits 30 minutes for your Allow, and Always allow on file edits holds for the whole chat.
- File search understands Russian words. On a phone a permission request is one block with big buttons. Stop no longer shows an error, and permission notes are in plain words.
- Dev mode: a Pull requests page with all your GitHub pull requests, ready to merge and waiting for you on top. Open one in Work to see files, commits and comments, then merge, approve, revert or close it without leaving. An agent can watch its pull request and come back when a check fails, a comment arrives or a conflict appears.

---

## v0.0.174 — 2026-11-01

- A calmer Home: computers are dots, tips are for the first visit only, and reasoning, context and permissions share one short chip on the box.
- Connect your AI or other computers: one line leads to using this computer from your AI over MCP, or to adding another computer.
- Add a computer: connect a computer you own with one command, next to a new cloud computer.
- Files: switch between every connected computer and Cloud storage.
- The sidebar filter lists every computer, under the projects.
- Assistant settings are now Role & instructions, Environment, Connections, and Tasks.
- Plan limits: a limit on one model no longer reads as the whole plan being out.

## v0.0.173 — 2026-11-01

- Groundwork for connecting your own computer to Uno Work. Nothing changes for you yet.

## v0.0.172 — 2026-11-01

- A calmer start: a new chat opens with one field in the middle, where you pick the project and the computer. Home works the same way, with dictation and video right in the field. A chat can start a new project and choose how it syncs.
- Chats read cleaner: no frames, thin tables, time on hover. Agents can answer with HTML pages and diagrams, and files they mention open on the right.
- Messages wait in a queue while the agent works. Send in the background with ⌘Enter, keep a draft with ⌘S, quote part of an answer with a note, and a big paste arrives as a file.
- Move a started chat to another agent with its history. A chat picks up on its own after a usage limit resets, and limits show right in the chat.
- Search everything: messages with ⌘K, inside a chat with ⌘F, files across the computer. Copy any attachment to Cloud storage from the chat.
- The sidebar shows Pinned chats and last activity, can hide working chats, and has a funnel to filter projects while chats are grouped by status.
- Automations run in a chat or by an assistant: on a schedule, on a pull request, on a secret URL or on a form on your site. Work from a URL or a form waits for your Allow. Terminal is back in the chat header, and Automations live in the Panel.
- A project keeps its history and keys on every computer. A file with a key inside stays on this computer.
- Update all brings your agents up to date with one button. Fix Work starts a repair chat or leads you to a person, and /goal keeps an agent going until the goal is met.
- Faster: fewer requests, less log growth, no flicker on load.

---

## v0.0.171 — 2026-10-31

- A new chat survives a reload: it keeps its project, no longer asks to "Sign in to Codex", and your message sends. A draft that was already broken repairs itself.
- Uno no longer says «Не запустил» in Telegram when the chat really started.

---

## v0.0.170 — 2026-10-30

- Files of any size into Cloud storage: big files from the browser go straight to storage, with a progress bar and a clear result. Chat attachments and Files take up to 100 GB and check there is room on the computer first.
- Project materials no longer have a size limit. A zip over 1 GB stays a zip instead of being unpacked.
- An app shown on the internet now displays its https address, and a public address is no longer labelled "Only you get in".

---

## v0.0.169 — 2026-10-30

- Long results from Uno now come as a link: a short message in Telegram or Slack with a clickable report that opens at once on a phone, without a password. Uno no longer names files you can't see, and it can make a fresh link when one expires.
- Files of any size, both ways: a file too big for the messenger arrives as a download link instead of a refusal, and a file too big for Telegram to pass to a bot gets a clear one-line answer. Uno also finds files made by the chats it started. Slack now takes and sends files the way Telegram does.
- A site with a password can be opened by a link, so the password doesn't have to go through a chat.
- No more false "Could not verify Claude" warning on a busy computer.

---

## v0.0.168 — 2026-10-30

- Uno no longer says «запустил» for a chat that didn't start. Every "launched" in Uno's answer now stands for a chat that really exists; if none was started, Uno says so at once — in the app, in Telegram and in Slack.
- When the AI you asked for isn't ready on this computer (for example Claude isn't signed in and Uno credits for it are off), Uno tells you right away in one line and asks: connect it, or run the chat on another AI? It no longer silently switches models or waits two minutes before giving up.

---

## v0.0.167 — 2026-10-30

- The T3 Code app from the App Store and Google Play connects to Uno Work again (it stopped on 02.10, when the app moved to a newer protocol). On the phone you see your projects and chats, read them, write, start a new chat in a project, answer "allow?" and the agent's questions, and stop a reply. To pair: turn on Settings → Developer → Dev mode, open Settings → Phone → "Pair a mobile app (T3 Code)" and scan the code with the camera button inside the T3 Code app. Not on the phone yet: switching the model, attachments, and queueing a message while the agent is still answering.
- Read and unread live on your computer now, not in one browser: a chat you opened or marked Read in Work shows as read on the phone and in other windows, and "Mark unread" on the phone brings the dot back in Work.
- The sidebar no longer redraws itself on every agent update that changes nothing you can see — less work for the browser while agents run.

---

## v0.0.166 — 2026-10-30

- Uno Notetaker sits next to Uno Drive: in the sidebar (Built in), on the Computer page and in the App Store. It isn't installed by itself — press Add once and it's there.
- Notetaker uses the calendars already connected to your Uno account (Google Calendar) — nothing to paste, and no assistant needed. Connect opens from inside Notetaker.

## v0.0.165 — 2026-10-30

- Uno answers faster and stays on point: it hands real work to a separate chat in the right project, keeps its own context small, and starts fresh when its instructions change (instructions 2026-10-29.3).
- Telegram buttons: when a chat needs your approval or asks you to pick an option, Telegram gets one message with buttons (Allow / Deny or the options); press one and the chat continues. Any chat can now send you text and files in Telegram or Slack, and your reply goes back to that chat.
- Uno understands files you send it in Telegram (albums, forwards, replies to a file) and can send files from your projects back to you.

---

## v0.0.164 — 2026-10-29

- Claude Code no longer dies in the middle of a long task: when Claude moves a slow command (over 2 minutes) to the background, Uno Work now counts it as work in progress and keeps Claude running until the command finishes and Claude reports the result.

---

## v0.0.163 — 2026-10-29

- Slow or unstable internet no longer drops you out of Work every few seconds: the connection waits out 30-40 s of silence instead of 5 s, coming back to the window doesn't reconnect a working link, and a saved computer that can't be reached anymore (address gone, key changed) stops retrying and says so until you press Reconnect.
- Reconnecting is much faster on a long chat: Work fetches only what you missed instead of the whole history again. On the first load you see "Loading chat…" instead of an empty pane.
- A message you send while the computer is unreachable is no longer lost: it shows in the chat as "waiting to send" and goes out by itself when the link is back (Retry or Discard if the computer refuses it).
- The agent's "open this page" and browser commands sent during a short disconnect are not lost: they arrive after the reconnect.
- Automations: a turn where the assistant paused for a moment is no longer reported as "stopped before finishing" when it did answer. Opening Automations by a direct link or after a reload no longer jumps to Home.
- Join my calls: a sleeping computer now wakes up a few minutes before the call so the notetaker joins it; "next call" skips a call the notetaker is already done with.

---

## v0.0.162 — 2026-10-29

- Apps you or your agent run on the cloud computer show their real data inside Uno Work: Work's page tools now go only into real pages, not into an app's data answers (a counter showed "Count: …" instead of the number).
- Claude Code sign-in: a wrong code now says "That code didn't work. Open the sign-in page again and paste the new code." with "Get a new link"; technical details are under "Details". The sign-in window opens by itself once per computer, also after Work moves to the computer's own address.
- Uno AI Smart and Fast stay first in the OpenCode model picker, even when OpenCode started before it got the Uno AI model list.

---

## v0.0.161 — 2026-10-29

- Loom Work + Notetaker: a screen recording ("Show the agent") also lands in Notetaker, next to your calls, when Notetaker is installed on the computer — the video, what you said and what was on screen line by line, notes and action items with "Ask Uno to do it". The recording card says "Also in Notetaker". Needs Notetaker 0.6.0 (reinstall it from the App Store to update).

---

## v0.0.160 — 2026-10-29

- Uno (the pinned assistant chat) now runs on GLM-5.3 Flash by default: about a second to the first word instead of 5-10 s on Smart. Smart, Fast and the rest stay in the picker; a model you picked yourself is kept.
- Uno's instructions 2026-10-29.1 (accounts with the assistants update): anything that touches a project goes straight to its own chat, with one short line back, so Uno stays free for the next message.
- Home: "Write to Uno in Telegram" disappears once Uno's Telegram is on for this computer.

---

## v0.0.159 — 2026-10-29

- Assistants D + Automations — only for accounts with the assistants update (console ASSISTANTS_MVP / AUTOMATIONS): icons on top of the sidebar, a gallery of three roles, Permission level (Autonomous / Cautious), "What should it do?" as a multi-select, a computer of its own right in the wizard, Uno as the orchestrator, chats on other computers, Telegram for Uno, Join my calls, Automations.
- Everyone else sees Work as in 0.0.158.

---

## v0.0.158 — 2026-10-28

- **Show the agent: record your screen and the agent does it.** A Record button in the chat box and "Show the agent" on Home: share a screen, window or tab, your camera in a corner and your voice. The recording goes to Uno Drive (up to 60 minutes), the agent gets a second-by-second timeline of what you said and where the cursor was, key frames at your clicks and at "here / this", and can look at any moment frame by frame. Your words go into the message box.
- **A recording link opens a player.** Shared recordings play in the browser with a Download button; Safari and iPhone get an MP4 copy.
- **Add a project, where you can see it.** On a new computer with no projects the sidebar shows a full-width "Add a project" button; it goes away after the first project.
- **Browser fixes.** Developer tools are off by default; the ⋯ menu holds everything, with zoom − 100% +.

## v0.0.157 — 2026-10-28

- **Your computer's apps and widgets open inside Uno Work.** An app the agent builds on your cloud computer opens in the panel and in its own window right inside Work, not in the agent's browser stream; its widget appears on Home by itself. The agent registers the app and opens it for you in one step.
- **Claude by default after you sign in, once.** With a Claude plan, Home and New chat start on Claude, and Home shows the model and reasoning. One sign-in to Claude anywhere is enough: new chats and the Uno assistant switch to your Claude plan.
- **Claude Code asks before it spends Uno credits.** Not signed in to Claude Code? You get "Sign in" or "Use Uno credits" before the first message; Settings → Agents has the switch. Computers where Claude Code already ran on Uno credits keep working as before.
- **Submitting the Claude sign-in code shows progress** ("Checking the code with Claude…") and says when the code didn't work, instead of silence.
- **No more "Runtime warning" noise** from Claude Code's service messages.
- **Panel:** closing the panel ends full screen and brings the chat back; the mini chat at the bottom shows formatted text. Apps & sites shows Uno Drive, Terminal and the App Store first.
- No browser permission windows over the first screen (notifications are offered with a line while Uno works); the secret field no longer offers a saved password; a short first message like "Hi" stays the chat's title.

## v0.0.156 — 2026-10-28

- **Big sites publish without timing out, and a password protects them from the first second.** site_publish sends the password (or an IP allowlist) with the upload and waits while Uno finishes publishing in the background.
- **New chat starts on your agent.** If you picked only OpenCode before Work, New chat opens on OpenCode · Smart, like Home.
- **Reconnect for an expired connector finishes.** Gmail, Notion, Drive or GitHub with expired access: Reconnect now waits for the new sign-in, and the agent's "Connect" card no longer says it's connected.

## v0.0.155 — 2026-10-28

- **A long task tells you when it's done.** If a task you started runs 2+ minutes and Uno Work isn't open, Uno sends you a note in Telegram — or by email if Telegram isn't linked: "Your agent finished … Open Uno Work to see the result".
- **You see the agent thinking.** When the model thinks for a long time, the chat shows one quiet line "Thinking it through — …" with its latest words instead of only "Thinking · 5m". Big tasks start with a short 1–3 line plan.
- **"Answered by Smart: no Premium credit" in OpenCode too.** A premium model picked on Uno AI with no premium credit left now says so in OpenCode, with "Add credit" when there's nothing to continue from.
- **Agent names under the picker icons**; in OpenCode the Uno AI models come first, Smart on top.
- **Home starts on your agent.** If you came to Uno for your own agent, Home's box starts on it (or OpenCode · Smart). Picked OpenCode before Work — Home no longer asks you to sign in to Claude Code.

## v0.0.154 — 2026-10-28

- **A long task keeps going when Uno AI hiccups.** If the model doesn't answer in time or is busy, Uno Work tries the turn again by itself (up to 2 times; after "didn't answer" in 15 s, then 45 s) and continues where it stopped, with a line in the chat. You don't need the tab open; the chat shows "working" while it retries.
- **The panel on a phone.** On a narrow screen the agent no longer opens the panel over your chat: you get a chip "Opened … View", and the panel opens as a full-screen sheet with "Back to chat". A page the agent opened no longer puts the panel into "You're in control".
- The agent no longer offers Plus to someone who is already on Plus when the computer sleeps.

## v0.0.153 — 2026-10-23

- **One project across your computers.** The same repository on your laptop and a cloud computer is now one project in the sidebar, with its chats from both, instead of a row per computer. A project is recognised by its own GitHub `origin` (a fork is no longer named after the repository it was forked from) or by its Uno cloud name once it syncs through Uno. Two folders of one repository stay two projects. Devices that kept the old sidebar's "separate" grouping move to this once.

## v0.0.152 — 2026-10-21

- **Rename a project from the sidebar.** Right-click a project, or its ⋯ button, for Rename project and Copy path; double-click the name to rename it. Only the name in the sidebar changes, the folder keeps its own.
- **Private GitHub repositories in New project.** A private repository asks "Continue with GitHub" (the Uno GitHub App), then clones by itself; on a cloud computer git signs in with a token for that one repository, valid one hour, never written to disk.
- **Skills step:** found skills first, your own by link, file or folder; a checkbox turns each on or off.
- **Folder upload** is about 14× faster, shows progress by bytes, keeps going in the background and resumes (also after a reload); it warns at 20,000 files and says what didn't fit.
- Inbox rows show their actions on hover instead of the chip and status; Files columns fit a narrow panel; a long bot name no longer spills out of the Telegram card.

## v0.0.151 — 2026-10-19

- Security: the assistant's scheduled turn answers only from inside the computer (loopback, no forwarded headers), like the manager MCP. The assistant's `.mcp.json` is owner-only (0600), and Claude chats no longer show the uno-work token or MCP addresses in `ps` (passed via env).
- Agents' brief: deploying to Uno / uno.place goes through the uno-work tools or uno.place/llms.txt; never ask the person to sign in in the browser.
- A new chat in a project no longer opens on "Sign in to Codex" when Codex isn't signed in here; projects' untouched Codex default moves to the computer's working model.

## v0.0.150 — 2026-10-19

- **Files from a chat start in the chat's folder.** New tab → Files, or Files in the sidebar while you're in a chat, opens the chat's project folder (not your home folder), and the tab stays with that chat. Each chat keeps its own place. Outside a chat nothing changes.
- A new chat never starts on an agent you aren't signed in to on this computer (no more "Sign in to Codex" in a fresh chat).

## v0.0.149 — 2026-10-19

- **Comment works on your own sites in the web panel.** Open one of your Uno Sites (or your computer's app address) in the panel of Uno Work on the web, and Comment picks any part of the page for the chat, with Debug showing the page's console and network. Other people's sites stay as they were. Where your account doesn't have it yet, nothing changes.
- **Files from a chat open on the right.** Files in a chat is now a tab of the panel, and its button makes it full screen.
- The chat header never clips: at any width, what doesn't fit folds into ⋯.

## v0.0.148 — 2026-10-18

- **Your site from a cloud computer opens right in your browser.** When the agent starts a site on the computer (localhost:5173 and the like) and shows it to you, the panel loads it in your own browser from your Work address instead of streaming the computer's browser: scrolling and clicks are instant, live reload works, and Comment picks any part of it for the chat. The address bar still says localhost. The agent's own clicks on the page still happen in the computer's browser. Where your account doesn't have it yet, nothing changes.
- **The agent knows Uno Spark.** It can deploy a small serverless app to Spark, list, read logs and delete them; streaming answers work, and an app can call a model without a key (`env.AI.chat`, paid from your AI balance).
- When the computer can't be reached for a moment, the update banner says "Couldn't reach this computer just now" instead of showing a proxy's error page.

## v0.0.147 — 2026-10-18

- **The panel follows you between chats.** A tab kept for the project (or everywhere) that you were looking at stays open when you move to another chat of the project (or any chat), even where the panel was hidden. Close the panel on such a tab and it stays closed in those chats too. A chat's own tabs stay in their chat; and if that chat's agent showed you something while you were away, the panel opens with it.
- **Device sizes fit the panel, like DevTools.** Desktop 1280 × 800 (and Mobile, Tablet) in a narrow panel renders at its real size and the picture shrinks to fit, with the zoom next to the size: "1280 × 800 · 62%". Pick Fit, 100%, 75% or 50%; clicks, scrolling and Comment land where you point.

## v0.0.146 — 2026-10-17

- **Tab groups, quieter.** A group's label is just its icon; its name shows when you hover it. "Everywhere" is a house now, so it no longer looks like a browser tab. Empty groups stay hidden and appear only while you drag a tab, so you can drop it there. Tabs no longer carry a group letter.
- **Two browsers in "+".** "Browser · local" comes first: the page opens right in the panel, on the web too, with Comment and Debug as on the Mac. "Browser · agent's computer" is last. On the web, a site at the computer's own address (localhost) still opens in the computer's browser.

## v0.0.145 — 2026-10-17

- **Apps & sites back in order.** An app from the App Store with a brand logo (Notetaker) blew its icon up into a huge white box that broke the list and the app's top bar. The logo now keeps its size everywhere.
- **On the web, a tab in the panel shows the page right there**, through your computer's browser: click, type, scroll, Comment. Sign-ins you make stay on the computer. "Open in my browser" opens it in a tab of yours; the browser extension is one folded line under Advanced. On the Mac nothing changes.
- **Tab groups you can see.** In a chat every group is always there; an empty one is a small dashed slot to drop a tab on. Each tab carries its group's letter (C / P / E), and hovering it says at once where it stays pinned.
- Apps with "Sign in with Uno" open inside Uno Work, already signed in, where Uno supports it.
- Projects move between your cloud computers: `uno project sync` and `uno project get`, through your Uno cloud.
- Security: the file with this computer's key is readable by you only.

## v0.0.144 — 2026-10-17

- **Comment everywhere, like Codex.** In the agent's browser too, on the Mac and on the web: point at a part of the page, click, write a note. It goes to the chat with the element and a screenshot. On the web, your site at the computer's own address (localhost) opens in the computer's browser in the panel, so you can comment on it there.
- Your browser comes first in the panel; the agent's browser is last and quieter. The web version no longer asks you to install an extension: a site opens in a new tab of your browser.
- Tabs: drag a tab into any group, including an empty one. Each tab shows its group (chat, project, everywhere), and hovering says where it stays pinned.
- Files with the panel open: a click opens the file on the right as a tab, and the empty middle column is gone. In a chat, files and pictures open on the right and the chat stays where it is.
- A new document opens right away as "Untitled 1, 2…": click its name to rename it. "Copy path" in a file's actions.
- Share: "Copy link and password" appears once the link is made.
- Files and previews open faster, and big folders show at once.
- Apps can open by their own private https address with Uno sign-in, where your account has it: instantly and from any device, only you get in.

## v0.0.143 — 2026-10-17

- The agent knows what its computer has: it warns when the disk or memory is nearly full and says what to do, and it can free space by clearing caches (never your files or the trash).
- Documents the agent saves to Cloud storage keep their earlier versions.
- The `uno` command in every agent's terminal: status, cleanup, Cloud storage (put, get, list, link), guide.
- When memory runs out, the heaviest build is stopped instead of the whole computer.

## v0.0.142 — 2026-10-17

- The model picker is T3's again: your harnesses in a column on the left — **Uno Hermes** first, then Uno Code, Claude, Codex and the rest — with search and the models on the right. The button shows the harness's icon and the model.
- Apps look clean: no dots or badges on the icons. Under the name it says Stopped or Didn't start when that's so, and 🌐 when it's on the internet.
- An app you showed on the internet opens in Uno Work again (it used to stay blank). Its settings now say plainly what "Show on the internet" does: anyone with the address can open it, with no sign-in and no encryption — you don't need it to use the app yourself.
- A notification from an app on a cloud computer opens the app.
- Files and the Disk view stay quick on a full disk: measuring folders no longer holds the disk up, and Disk shows the last measurement at once.

## v0.0.141 — 2026-10-17

- A click on an app opens it, like on a computer. An app with a web page opens in its window inside Uno Work — on a cloud computer, apps that answer only inside it open in the computer's own browser. A Telegram bot opens in Telegram.
- A stopped app starts when you click it: its window says "Starting…" and shows the app when it answers.
- Settings are behind ⚙ — on the app (when you point at it), on a right-click, and in the app's window: address, show on the internet, start/stop, remove. An app with nothing to open (a script) opens its settings.
- On for everyone now (each can be switched off in Settings → Labs):
  - Two browsers in the panel: **Your site** (first, the default) and the **Agent's browser**, where you take control to sign in for it; a card in the chat says when the agent needs you there. Apps is always in the launcher; the terminal stays on Ctrl+`.
  - Desktop app: **Comment** on your site — point at parts of the page and leave notes for the agent; the page's console and network show below, and errors go to the chat.
  - A tab on the whole screen keeps the chat as one compact block that folds into a mini window; answers pop up as a hint.
  - Tab groups like in Chrome: This chat → Project → Everywhere. Drag a tab within a group or into another one; click a group's label to fold it. New tabs go to the chat's group.
  - The sidebar's title picks the view (projects, one list, inbox, by computer) and filters by project; a folded project keeps only the chat you're in.
  - ↗ on a file in the panel: open it in your editor, or share it with a link.

## v0.0.140 — 2026-10-16

- Putting your AI agent on a server: arriving from the console with Claude Code or Codex, its own sign-in opens by itself (subscription first, API key below). Once signed in, new chats start on it.
- Next step leads you through the rest: a project (folder, .zip or GitHub), skills, tools, Telegram or Slack, then the first task.
- "Sign in to Claude" instead of a false "You were signed out of Claude" on a computer where you never signed in. In Telegram's in-app browser the sign-in tells you to open the link in Safari or Chrome.
- Settings → Assistants & phone: Slack is there too.

## v0.0.139 — 2026-10-16

- Sharing a file with a password (Files → Share): **Generate** fills in a readable random password, **Copy** copies it, and **Copy link and password** copies both at once.
- Security: a computer started from a memory snapshot gets its own assistant tokens (old ones stop working), and agent-only routes answer only from inside the computer. On the first start of 0.0.139 every computer renews its assistant tokens once.
- Wording: the model picker and the chat header say "Uno AI" instead of "Uno gateway"; clearer permission descriptions when connecting tools; your MCP servers show as "name · your MCP server" with the address shortened.
- For the stage channel only (Misha's stage computer and the "Uno Work Stage" desktop app), behind Labs flags that are off and hidden everywhere else: two browsers in the panel (your site and the agent's browser), Comment and Debug in the desktop browser, a compact chat on a full-screen tab, tab groups like Chrome (This chat → Project → Everywhere, drag to move, click a label to collapse), the sidebar's view menu and a folded project that keeps only the open chat, Uno's chats in the sidebar, and ↗ on a file (open in your editor or share with a link).

## v0.0.138 — 2026-10-16

- A chat you move from Uno AI to your new computer (or with Continue on this computer) now waits for Uno's engine and starts on Uno, instead of opening on Claude Code that is not signed in («Not logged in»). The Continue button waits until Uno is ready.

## v0.0.137 — 2026-10-15

- Attach any file to a chat — documents, spreadsheets, slides, archives, code — by the paperclip, paste or drag & drop, in a chat or on Home. The file goes straight to ~/Uploads/<year-month> on your computer (never made executable), and the model is told where it is. Pictures work as before.
- Download on every file open in the right panel: pictures, PDF, Word/Excel/PowerPoint, Markdown, code, CSV, web pages, attachments. Files on your computer download whole, without the old 25 MB limit.
- New chat is back at the top of the sidebar, next to Add a project.

## v0.0.136 — 2026-10-15

- ⌘J (Ctrl+J on Windows and Linux) opens and closes the panel. The terminal moved to Ctrl+` (as in VS Code), also from inside the terminal. If you never changed these keys, Work moves them for you; keys you set yourself stay as they are.

## v0.0.135 — 2026-10-15

- One "Panel" button in the chat header instead of the folder, globe and panel icons. The dot still says something new is in the panel.
- An empty panel (and "+" in its tab strip) shows big tiles: Browser, Files, Terminal, Changes, Apps, Sites — press the letter to open. Tiles that make no sense here are hidden, not greyed out.
- Browser opens a tab right away. On a cloud computer it is the computer's browser: live picture, Take control / Hand back. If the browser can't start, the tab says why with "Try again" instead of nothing happening.
- In the desktop app, the browser tab's address bar has "Opens in": this app or the computer's browser, with "Use by default".

## v0.0.134 — 2026-10-15

- Files works like an editor: Tree is the default, a file opens on the right and you edit it in place; "Recent" shows files you opened and files agents changed (All / Opened / By agents). In the narrow tree column List / Tree / Recent are icons, so nothing spills over the open file.
- A file opened from a chat opens beside the chat; Download button on a file in the right panel; Tasks / Plan opens as a tab in the right panel.
- Needs you: approvals get Allow / Decline / View, questions get Open chat / Skip for now.
- Chat attachments are saved to ~/Uploads/<year-month> and the model is told where they are; the assistant brief says where your files are, and Drive files can be brought onto the disk.
- The assistant and your chats see each other: the assistant can find and read the chats it started and you started.
- Settings → AI → Assistant: choose what Uno thinks with — Uno AI, your Claude plan, your ChatGPT plan or your own key. The Claude plan sets itself up on first pick; Hermes updates in place (~200 MB) instead of a 2.5 GB installer.
- Sidebar: each group shows five chats, the rest behind "Show N more".
- Fewer stuck chats: OpenCode reconnects its event stream and finishes a turn that ended while it was disconnected; subagent approvals reach the main chat; full access approves OpenCode permission prompts by itself; Hermes no longer hangs on a cancel it ignores.

## v0.0.133 — 2026-10-15

- Settings → AI: "New chats start on" — keep "The last one I picked" or choose one model every new chat starts on (Home, New chat, ⌘N, a new chat in a folder). Picking another model inside a chat changes only that chat.
- Codex signed in with ChatGPT no longer shows "You were signed out of Codex": newer Codex versions answer the sign-in check differently, Work now reads it right.
- "Work in" lists the folders you worked in last, newest chat first (a folder used every day could fall off the list).
- "Your Uno computers" shows only computers you can open, "on" first, three at a time; archived ones stay in the Uno console.
- The sidebar header no longer has a second New chat icon (Home right below does the same); the account name gets the room.
- Read keeps a chat where it is; Read, Snooze and Done on chat rows and in the right-click menu.
- Files: Tree view next to List, back / forward / up arrows.
- A pinned app or document opens beside the chat, with "Open full screen".
- Settings → AI: the assistant's AI moved here; Agents list (Claude, ChatGPT, OpenCode, Cursor) with a sign-in that survives a closed tab, custom harnesses, AI provider keys.

## v0.0.132 — 2026-10-13

- Home hints: instead of "Next step for «title»", a small model reads the end of your last chats and suggests concrete follow-ups (an open item, a failing check, a promised step) in the language of the chat. Needs Uno AI; without it, no hints from chats. Cached for a few hours.
- The chat status "Your turn" is now called "Ready".
- Home no longer flashes the blue next-step card (for example "Connect Telegram") for a step you already put off with "Not now".

## v0.0.131 — 2026-10-13

- Home: pictures can be attached to the first message — paste a screenshot, drop it on the box or use the paperclip. Effort (and the other traits) can be picked next to the model.
- Home: a dropped file is no longer taken for a project; only a folder or a `.zip` is. Pictures are attached.
- Home: a Terminal button next to the computer.
- No more "Image support is unknown" for Claude and Codex.

## v0.0.130 — 2026-10-12

- "I have a project": a GitHub link pasted without `https://` (`github.com/owner/repo`) is taken as it is.
- Markdown editor: the Bold tool no longer lights up just because the caret stands in a heading.

## v0.0.129 — 2026-10-12

- Markdown editor: formatting tools above the document — Text and Heading 1–3, bold, italic, strikethrough, code, link, bulleted, numbered and to-do lists, quote. A press never drops your selection, and the tools light up for what the caret stands in.
- Markdown editor: type markdown and it becomes the block — `# `, `## `, `### `, `- `, `1. `, `> `, `[] ` at the start of a line. Shortcuts: ⌘B, ⌘I, ⌘⇧X, ⌘E, ⌘K, ⌘⌥1–3 and ⌘⌥0, ⌘⇧7/8/9; Tab and Shift+Tab move a list item a level in and out. To-do boxes can be ticked right in the document.
- "I have a project" takes a project any way it comes: a folder, a .zip, a few separate files, a GitHub link — or only a few words about it, with no folder at all. What you write under "Tell Uno about it" becomes the first message of the project's chat.

## v0.0.128 — 2026-10-11

- Home: the hints under the box come from your own work — the chats you had, app notifications, documents and sites — and no longer guess from what merely sits on the computer ("Add a login page to…", "Tidy up…" are gone). With fewer than two projects the row starts with what helps to get on board: "Learn Uno Work" and "Uno cloud services".
- Home: "Customize" is now "Customize widgets" and sits above the widgets it changes.
- Cloud storage and Uno Drive say what the used space is when it isn't files: "3.6 GB of it is backups of your computers". Backups count toward the plan but were invisible next to an empty file list.

## v0.0.127 — 2026-10-11

- Files: a markdown file now edits as the document it reads as — click into the text and type, no markup in sight. "Code" in the editor's toolbar switches to the source with its live preview, "Document" switches back; the editor opens the way you used it last.
- Saving from the document touches only what you changed: every heading, paragraph, list or table you didn't edit is written back exactly as it was in the file, with its own style of markup. Tables, task lists, footnotes and code blocks stay what they were.
- The right panel's "Edit" on a markdown file saves the same careful way (it used to rewrite the whole file and could flatten tables).

## v0.0.126 — 2026-10-11

- Chats: "Read". A chat that finished and waits for you can be marked as read — the Read button next to Done in the chat's header, or "Mark as read" in the chat's menu. It stops asking for "Your turn" and stays in its place in the list; the next finished answer asks again, and "Mark unread" brings it back. The mark is kept in this browser.
- Home: the quiet line under the box now reads "Give this computer to your local agent".

## v0.0.125 — 2026-10-11

- Uno Work in the browser: "Continue on another machine" is gone from the chat header and the chat's menu. It stays in the desktop app, where you have several computers at hand.

## v0.0.124 — 2026-10-11

- The sidebar has two modes. Classic, the default: every project you added is always in the sidebar with its chats, then Recents. Inbox: chats grouped by status — Needs you, Your turn, Failed, Working, Idle, Snoozed.
- Switch in Settings → General → "Inbox sidebar". The grouping menu on the "Chats" line is gone; "Add a project" stays there.
- Snoozed chats have their own place again: a "Snoozed" shelf above Done in classic, a "Snoozed" section in the inbox.

## v0.0.123 — 2026-10-11

- Apps that open in their own tab: the page that says so now tells you what the app is, in the app's own words.
- After the first time, a click on such an app opens its tab right away.

## v0.0.122 — 2026-10-11

- Sidebar: the folder icon on the "Chats" line is now "Add a project". It asks where the project comes from: your laptop, a folder on this computer, Cloud storage, GitHub, or an empty folder.
- New: a project from Cloud storage. Pick a folder in your Uno cloud; a copy goes to ~/projects and opens as a project. The cloud copy stays.
- From GitHub: the card now says you can paste a repository link.

## v0.0.121 — 2026-10-11

- Home: the "Uno Work is updated" notice can be closed. It used to stay on Home for a day with no way to hide it.
- Sidebar: the "Group chats by" menu closes once you pick.

## v0.0.120 — 2026-10-11

- Sidebar: group your chats by project or by status. The new control sits on the "Chats" line. By status, what waits for you comes first: Needs you, Your turn, Failed, Working, Idle.
- Sidebar: "Upload a folder as a project" — one click on the "Chats" line brings a folder or a .zip from your laptop to this computer as a project. While you have no projects yet, the same button is a row in the list.

## v0.0.119 — 2026-10-09

- A new cloud computer works right away: Files, New project, new chats and Update no longer fail with "Environment API not found" until the computer restarts.
- Telegram and Slack: every message gets its own real answer, quoted as a reply to it, however long the work takes. No more "still working, check the app". Long answers arrive in full, in parts. While Uno works you see "typing" (Slack: an hourglass reaction) and a short note at 3 and 15 minutes. If Uno Work restarts mid-task, the task runs again and the answer still comes.

## v0.0.118 — 2026-10-09

- Files of any size go to the Uno cloud: Copy to Cloud, Uno Drive, project materials, Office saves and app storage no longer skip files bigger than 256 MB. Big files upload in parts; the limit is your cloud storage plan.

## v0.0.117 — 2026-10-09

- Switching computers in the browser always shows the interface of the computer you switch to. If it runs another Uno Work version, the page opens it in its own version (Uno remembers your choice: app.uno4.work opens that computer next time too).
- "A new version of Uno Work is ready · Reload" appears on every screen when the computer you use runs a newer Uno Work than the page — not only inside a chat.
- After an update, a tab that still runs the previous version reloads by itself instead of breaking on a missing file.

## v0.0.116 — 2026-10-08

- Home is one click away again: a "Home" row on top of the sidebar (and a house on the folded rail) opens the start screen from any chat, file or app. The web version without a computer has the same "Home" row.
- Home: "In progress" can be hidden — "Hide" next to its title (Undo in the toast). It stays hidden on this device; Customize → Add widget → "In progress" brings it back.
- Sidebar: "Needs you" shows only when an approval or a question really waits for you, with their number — no more "Needs you" with nothing in it.
- New computers start warm: the image keeps OpenCode's plugin files, so the first chat doesn't wait for a download.

## v0.0.115 — 2026-10-08

- Agents can write into any free chat, also one you wrote in — "Hand back to agent" is gone. To keep agents out of a chat: right-click it → "Don't let agents write here" (or the strip above the input); agents then get "The person closed this chat to agents". The same button lets them back.
- New chat: the folder chip ("Home folder ▾") also makes folders — "New folder…", "Upload a folder…", "Clone from GitHub…". The new folder goes to ~/projects and the chat moves into it with what you typed. A folder or a .zip dropped on a new chat does the same as "Upload a folder…"; pictures and videos stay attachments. "Empty project" and "From GitHub" also put the folder in ~/projects now. A fresh computer's empty sidebar says "No chats yet" with New chat and Add a project.
- Update: after Uno Work updates itself, Security gets the line "You updated Uno Work to … (was …)" — the computer now waits for the update to finish before telling the console.
- Computers started from a memory snapshot (the fast start) keep their own sign-in key on disk: restarting or updating Uno Work no longer signs the person out, and every such computer has its own environment id. Saving keys on such a computer works again.

## v0.0.114 — 2026-10-08

- Right panel: when a chat is marked Done or archived (or deleted), everything open in that chat's panel closes — browser tabs, site previews, files, apps. On the desktop app their pages are unloaded too. Tabs pinned to the project or "everywhere" stay. A chat brought back from Done or the archive starts with an empty panel.
- Sidebar (legacy, with projects): Done chats fold into one "Done · N" row under each project, like Snoozed; click to unfold. Archived chats never show in the sidebar (Settings → Archived chats, as before). The standard sidebar already folded them; in Dev mode its shelf now says "Done" instead of "Settled".

## v0.0.113 — 2026-10-08

- Uno Work updates itself on a cloud computer: "A new version of Uno Work is ready · Update" (above the chat, on Home, in My Uno). The owner presses Update, the computer downloads the release from the Uno console over HTTPS, checks it against the console's checksum list, installs it and restarts Uno Work once (about two minutes); if the new version doesn't start, the computer goes back to the previous one by itself. Chats and files are not touched. Only an owner session can start it; agents have no tool for it. The update shows up in Security ("You updated Uno Work to …"). Computers get the button with 0.0.113 — older ones need one last manual update.
- Chat: "AI is busy" and "the model didn't answer" are calm lines with "Try again" (it sends your last message again); "busy" counts down and retries once by itself. Other failed turns get "Try again" too. "AI time is used up" says the date and keeps addresses in the buttons.
- My Uno → Plan & billing matches the console: a cancelled plan says "Ends on …, no more charges" with "Keep my plan" (opens the console in a new tab); the Always on tile shows memory only, so cores read the same as on the computer.
- Home: "Describe your site / bot" opens the chat where you already described it, not a new one. "Connect with SSH" is no longer the first advice unless you picked the server goal or use Dev mode — it sits under the card as "For developers".
- Light chat: when Uno didn't finish in one go the button says "Continue". The agent asks "open to everyone or by password?" before publishing a personal page and gives the link to form entries after publishing a site with a form.
- Files: one line says what "This computer" and "Cloud storage" are (the computer's files go with it; Cloud storage stays and keeps copies of computers); project and app folders carry a small tag.
- Economy: a command your agent left running (a build, a script under nohup, a background shell) keeps the computer awake until it ends; the computer's status names it ("python3 is still running").
- Computer menu: the Economy switch explains itself in one line. Browser panel: "The agent is using this browser" goes away when the agent's turn ends. Phone (390): the chips under Home's input no longer run past its edge.

## v0.0.112 — 2026-10-07

- Smart paused after the AI time (plans with unlimited Fast, console flag `AI_SMART_STOP`): a strip above the composer of Uno Code / Hermes chats says "Smart is paused until you add AI time. Fast keeps working." with "Add AI time — +15 h for $10" (the pack checkout in the console, new tab); Home and My Uno say the same; the premium line steps aside (Fast answers premium then too).
- AI time used up: the billing banner and the light chat's stop card lead with "Add AI time" — straight to the pack checkout.
- Light Uno Work: "Start free — 3 days" only while the console has free trial places; otherwise "Get Plus — $20/mo" and "Free trials are paused right now."
- Sites: "Entries" at every site (chat card, site panel, Apps & sites, My Uno) opens the site's form entries in the console; "Manage in console" from a chat goes to that site's page (a bot chat → Home), not to Uno AI.
- Links in chats: your own sites, apps and previews open in the right panel; the console and other web links open in a new tab (the system browser on desktop).
- Sidebar: grey rows while the computer's chats load, instead of a flash of "No chats yet".

## v0.0.111 — 2026-10-07

- The console sees what is built on a Uno Work computer: the computer reports its apps (name, port, running or not — no commands, paths or env) to the console, where they show up in the computer's Apps tab under "Built on this computer". Sent when the list changes or every 10 minutes; a computer cloned from a memory snapshot sends it at once.
- My Uno → Plan & billing says "AI time" instead of "hours" ("Smart uses your AI time", "after your AI time runs out").

## v0.0.110 — 2026-10-06

- Free Telegram bot in the Uno AI chat: when Uno saves the bot (bot_setup), a card with Open @BotFather and a safe field for the token appears right in the chat; a pasted token never goes into the chat; "Live" tile in the light sidebar with the bot's answers and "Keep it on".
- My Uno → Plan & billing for "Always on + boosts" plans: Always on, boosts and AI time instead of RAM hours; Add computer over the plan explains running on boosts.
- "AI time" is the Uno AI unit everywhere (no more visible "AI hours").
- Assistant quiz in the light Work: on a plan that already has cloud Uno Work, "Set it up" opens Uno Work with the answers right away, without the plan step.

## v0.0.109 — 2026-10-05

- Personal assistant lives in the person's own Telegram bot: a "Create your assistant's bot" card (Open @BotFather, three steps, token check), greeting in the person's language; service notifications from the computer go through Uno's bot under "💻 From your Uno computer".
- Asking for a bot or an assistant: the token is the first step, before any work; a bot token card with Open @BotFather; skipping the token is a grey line, not a bubble.
- Uno suggests the assistant it already has instead of building a new bot; "Changed N files" folded under an answer, paths with `~`; agent rules for saving context (subagents, ranged reads).
- Connection status said quietly in the computer chip and menu, no reconnect toasts.
- Light mode sidebar matches the full app (Uno Work ▾, ✎, chats, account menu).
- Assistant quiz on Home and in light Uno AI; "Skip for now" carries the brief into the chat.
- Client side of a per-account Uno Work address (`<label>.uno4.work`), off until the backend flag.
- Hermes retries 3 times (the Uno AI gateway retries on a fallback model itself).

## v0.0.28 — 2026-05-23

Веб-поиск в Uno-харнессе, инлайн-редактор в preview-панели, синхронизация
fullscreen-состояния окна с фронтом и обновлённый маркетинговый лендинг.

### Feature 1 — Brave-powered web search через bundled MCP-мост

Uno-харнесс получает tool `web_search(query, count?, country?, freshness?)`,
который проксирует запрос на `POST api.getuno.xyz/v1/search` (Brave Search
под капотом, биллинг через `users.llm_balance`). Ключ Brave хранится только
на Gateway — десктоп его не видит.

- `apps/desktop/resources/mcp/uno-search.mjs` — stdio MCP-сервер без
  внешних зависимостей (≈200 строк, line-delimited JSON-RPC 2.0).
- `apps/desktop/src/main.ts` — `backendChildEnv()` пробрасывает
  `UNO_MCP_SEARCH_SCRIPT` + `UNO_MCP_NODE_BIN` (Electron в режиме
  `ELECTRON_RUN_AS_NODE=1` работает как Node-интерпретатор).
- `apps/server/src/provider/Drivers/UnoDriver.ts` — при наличии
  `serverSettings.uno.apiKey` и bundled-скрипта в `OPENCODE_CONFIG_CONTENT`
  добавляется секция `mcp["uno-search"]` типа `local`.
- `apps/web/src/components/settings/SettingsPanels.tsx` — в Uno account
  секции появилась строка **Web search** с бейджем Active/Inactive.

Активируется автоматически когда в Settings привязан Uno API-ключ. Без
ключа индикатор «Inactive», MCP-секция в конфиге uno-code не появляется.

### Feature 2 — инлайн-редактор в preview-панели

Preview-панель умеет редактировать markdown-документы прямо в overlay-
панели: кнопка «карандаш» переключает между ReactMarkdown-выводом и
текстовым редактором, изменения сохраняются через `turndown` обратно в
исходный файл.

- `apps/web/src/components/preview/PreviewPane.tsx` — режим редактора,
  `detectFileKind`-экспорт, EnvironmentId-скоупинг для multi-environment
  set-ups.
- `apps/web/package.json` — добавлены `turndown` + `@types/turndown`.

### Feature 3 — синхронизация fullscreen-состояния окна с рендером

Renderer получает события `desktop:window-fullscreen-state` и проставляет
класс `is-fullscreen` на `<html>`. Используется для корректного отступа
под traffic-light кнопки и для адаптации chrome в полноэкранном режиме.

- `apps/desktop/src/main.ts` + `apps/desktop/src/preload.ts` — IPC-каналы
  `desktop:window-fullscreen-state` и `desktop:window-fullscreen-get-state`.
- `apps/web/src/lib/windowFullscreen.ts` — `syncDocumentFullscreenClass()`
  с теплым стартом и подпиской.
- `apps/web/src/main.tsx`, `apps/web/src/index.css` — подключение в
  bootstrap + базовые стили.
- `packages/contracts/src/ipc.ts` — `getWindowFullscreenState` и
  `onWindowFullscreenChange` в типах `DesktopBridge`.

### Feature 4 — refresh Uno snapshot после установки uno-code

После того как silent-installer допроливает `uno-code`, Uno-провайдер
автоматически перечитывает модели — больше не нужно дёргать ручной
«Re-detect».

- `apps/web/src/lib/desktopUnoCodeReactQuery.ts` — отслеживает переход
  `pending → installed`, инвалидирует Uno-snapshot ровно один раз.

### Feature 5 — рефакторинг ProviderPresentation

`OpenCodeProvider` экспортирует `ProviderPresentation` — общий интерфейс
(displayName, binaryCommand, minimumVersion, showInteractionModeToggle)
для `OpenCodeDriver` и `UnoDriver`. Раньше Uno-driver дублировал константы
руками; теперь обе ветки используют один источник истины.

- `apps/server/src/provider/Layers/OpenCodeProvider.ts` — вытащен
  `ProviderPresentation` и сделан параметром
  `checkOpenCodeProviderStatus`/`makePendingOpenCodeProvider`.
- `apps/server/src/provider/Drivers/UnoDriver.ts` — переключён на новый
  параметр; константа `UNO_PRESENTATION` живёт рядом с драйвером.

### Fix — ClaudeAdapter: providerRefs после завершения turn

После того как turn завершался, `context.turnState` сбрасывался в
`undefined` и `providerRefs.turnId` пропадал — UI терял возможность
сослаться на последний turn. Сохраняем `lastCompletedTurnId` и
возвращаем его в `providerRefs`, пока новый turn не стартовал.

- `apps/server/src/provider/Layers/ClaudeAdapter.ts` — добавлено поле
  `lastCompletedTurnId` в `ClaudeSessionContext`.

### Marketing — обновлённый лендинг и CI

- `apps/marketing/src/pages/index.astro`, `apps/marketing/src/pages/download.astro`,
  `apps/marketing/src/layouts/Layout.astro` — освежены копирайт и блоки.
- `apps/marketing/public/favicon.svg`, `apps/marketing/public/logos/*`,
  `apple-touch-icon.png`, `favicon-*.png`, `favicon.ico`, `icon.png` —
  единый набор бренд-ассетов.
- `.github/workflows/marketing-storage.yml` — workflow публикации
  `apps/marketing` в UNO Storage по push в main.

### Docs — roadmap

`UNO_ROADMAP.md`: добавлен блок **Claude Billing Profiles And Fallback**
(подписка/Agent SDK/API/Bedrock/Vertex/Uno Gateway, безопасный restart +
resume, «Continue with …» recovery action).

---

## v0.0.27 — 2026-05-22

Фикс каскада из 5 багов, ломавших онбординг на чистом маке после v0.0.26.

### Bug A — codex как дефолтный text-gen провайдер

На чистой установке UI первым делом показывал ошибку
_"Codex provider status: Codex CLI not installed"_: schema по умолчанию
устанавливала `textGenerationModelSelection.instanceId = codex`, хотя продукт
называется Uno Work. Пользователь видел «у вас ничего не работает» вместо
«выберите провайдер».

- `packages/contracts/src/settings.ts` — дефолт `textGenerationModelSelection`
  переключён с `codex` на `uno`.

Существующие пользователи с уже сохранённым `codex` остаются на `codex`
(`withDecodingDefault` не перезаписывает значения). Новые ставят `uno`.

### Bug B — установщик встроенного харнесса Uno Code

#### B-i: релизы

В репо `technoob228/uno-code` не было ни одного релиза, инсталлер ловил 404
от `releases/latest` и крашился с `release-fetch-failed`.

Опубликован релиз `uno-v1.14.48-uno.1`: darwin-arm64, linux-x64, linux-arm64,
windows-x64. Intel Mac не публикуется (macos-13 free-tier runners висят в
очереди > 24ч) — фоллбэк через graceful-баннер из B-ii.

- `~/uno-project/uno-code/.github/workflows/uno-release.yml` — убрана
  `macos-13` из матрицы, добавлен комментарий с обоснованием.

#### B-ii: graceful 404

Если для текущей платформы релиза нет — раньше падало с криптическим
`GitHub API returned 404 ...`. Теперь — `release-not-published` /
`asset-missing` с человекочитаемым описанием и ссылкой на Settings → Uno →
custom binary path.

- `apps/desktop/src/unoCodeInstaller.ts` — отдельный код ошибки
  `release-not-published`, расширены сообщения для `asset-missing`.
- `apps/web/src/components/onboarding/steps/HarnessesStep.tsx` —
  non-blocking amber-баннер вместо блокирующей ошибки, варианты строк
  `bundled-installing` / `bundled-failed`, кнопка **Retry** через
  `desktopBridge.retryUnoCodeInstall()`.

### Bug C — UnoSettings schema + driver

В model picker'е Uno-провайдер показывал тултип _"OpenCode CLI (`opencode`)
is not installed"_ потому что:

- В schema под ключом `providers.uno` лежал `OpenCodeSettings` (binaryPath
  по умолчанию = `opencode`).
- После установки Uno Code путь писался в `providers.opencode.binaryPath`,
  а не в `providers.uno`.
- `UnoDriver` хардкодил `~/.unowork/uno-code/bin/uno-code` и игнорировал
  config.binaryPath, так что custom binary path из Settings никуда не
  доходил.

Все три ниточки чиним:

- `packages/contracts/src/settings.ts` — новый
  `UnoProviderSettings` (зеркало `OpenCodeSettings`, но
  `binaryPath` default = `uno-code`). `providers.uno` теперь использует его.
- `apps/desktop/src/main.ts` — `writeOpenCodeBinaryPathToSettings`
  переименован в `writeUnoBinaryPathToSettings`, целевой slot —
  `providers.uno.binaryPath`.
- `apps/server/src/provider/Drivers/UnoDriver.ts` —
  `binaryPath: config.binaryPath?.trim() || UNO_BINARY_PATH`. Status banner
  перестаёт врать, юзер может указать кастомный бинарь через Settings
  (важно для bring-your-own-binary сценария из B-ii).

Миграция не нужна: все поля используют `withDecodingDefault`, on-disk
`{ binaryPath: "opencode" }` валиден и просто перезапишется на следующее
обновление.

### Bug D — Uno API key терялся после рестарта

Пользователь вводил Uno key → Connect → видел Connected → после рестарта
поле пустое.

Корень: `useUpdateSettings` делал fire-and-forget RPC и optimistic UI
update без `await`. Если онбординг закрывался раньше, чем долетал ответ
сервера — запись на диск не успевала.

- `apps/web/src/hooks/useSettings.ts` — `updateSettings` теперь
  `await`-ит RPC, возвращает `Promise<void>`, на ошибку показывает
  toast. Убран guard `if (currentServerConfig)`, который молча скипал
  optimistic apply.
- `apps/web/src/routes/onboarding.tsx` — `beforeLoad` ждёт
  `startServerStateSync()` перед рендером.
- `apps/web/src/components/onboarding/steps/UnoLlmStep.tsx` — `handleConnect`
  стал `async`, кнопка показывает inline loading state, на ошибку
  оставляет draft в поле.

### Bug E — Welcome копирайт

Старое: _"Local-first, with optional remote power when you need it"_ — не
объясняло, что именно делать в приложении.

- `apps/web/src/components/onboarding/steps/WelcomeStep.tsx` — теперь:
  _"work on code, text files, tables, with all context of your data,
  stored locally"_.

---

## v0.0.26 — 2026-05-20

Major feature release. Подробности — в
[memory snapshot v0.0.26](https://github.com/technoob228/uno-work/releases/tag/v0.0.26).

- Full-screen 7-step онбординг-визард (заменил старый API-key диалог).
- Uno LLM Gateway driver (отдельный provider kind).
- Uno Code auto-install при первом запуске (macOS + Windows).
- Marketing landing page редизайн.
- Env-switching фикс (помним последний thread в env).
- Preview pane scoped по проекту.
- Брендинг «OpenCode» → «Uno Code».
- README переписан под Uno Work.
