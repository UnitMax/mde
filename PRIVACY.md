# Privacy and Network Behavior

This document describes the privacy and network behavior of the released MDE application. It is an implementation summary, not a legal privacy policy.

## Voice dictation

Dictation is off by default. Import saves the chosen file path in MDE's
database. The `mde.voice` setting records preferences, including the selected input name.
**Find inputs** enumerates audio devices. Recording uses the host microphone. Toggle recordings
continue when MDE is minimized or another app has focus, for up to five minutes. Hold-to-record
stops and transcribes on focus loss. During capture MDE shows a recording icon on supported
system trays and menu bars. Its menu can discard the recording. MDE discards active recordings
on suspend, renderer failure or a detected screen lock. Linux lock detection depends on the
desktop reporting a locked state. The native helpers
and main process handle audio in memory, without a recording history or network transcription.
The transcript becomes ordinary text of the Inbox draft or the side chat it was dictated into, subject to the same storage, history and
provider behavior as typed input. Opening a suggested model link visits Hugging Face in a browser.
Model files are read in place, so a file on a network share uses the operating system's file access.

## Summary

MDE contains no telemetry, analytics, remote crash uploader, automatic update checks, or remote MCP
client. MDE connects to OpenCode's loopback service for chat. If you configure the tool reviewer in
Settings → OpenCode, MDE can also contact that model endpoint directly for permission requests in
"Auto (reviewed)" threads and for draft tests (see the network section). Sandbox threads, when you
start one, add Docker image builds and a proxy that connects to the model endpoints and hosts you allowed (see
**Inbox sandboxes**). This does not guarantee that using MDE produces no external traffic: MDE invokes Git,
shells and OpenCode, and reads paths through the operating system. MDE's Git calls now deny remote transports and
suppress external filters, except the **Fetch** buttons in the Git graph and in the new-thread
branch picker, which you press to fetch a repository's remotes. The MDE browser (the Inbox Browser tab) connects
only to local addresses and to hosts you allowed; the network section explains the remaining boundaries.

## What MDE stores locally

MDE keeps its own data in one file, the SQLite database `mde.db` in its user-data directory:
`~/Library/Application Support/mde` on the Mac, `%LOCALAPPDATA%\mde` on Windows and `~/.config/mde` on Linux. On Windows
that is the part of the profile that stays on the computer. Versions up to 0.2.1 used `%APPDATA%\mde`, which companies can
have copied to a server; the first start of a later version moves the whole folder, and one that finds a file in it in use
goes on there and tries again at the next start. Copies a server made earlier are out of MDE's reach. Mounted, redirected,
synchronized or backed-up locations can still place copies elsewhere. The file is readable only by your account, and is not encrypted by MDE,
except for the API keys and the proxy password you save, as noted below. While MDE runs, the newest changes are in
`mde.db-wal` beside it.

**Settings → Stored data** shows how much there is of each kind, with the size of OpenCode's own data folder, and ways to
delete it. It counts and measures only on this computer, when it is opened, and reads no text. For OpenCode it runs `du` on
that folder, in WSL only in distributions that are already running.

The database holds:

- **Inbox conversations**, one record for each
  OpenCode conversation you started in the Inbox, with its session ID, OpenCode title, optional custom name, folder, target (Mac,
  WSL distro or sandbox), Git branch, model and provider identifiers and the selected model variant (reasoning effort), last status and whether it waits for a permission or an answer, timestamps (including,
  while a conversation is working, when its current run began), read, archived and pinned flags, when a snoozed conversation comes back and whether it came back from a snooze, for a forked conversation the session ID of the one it was forked from, the permission mode you gave a conversation when it is not the default (only its name, such as `read-only`; OpenCode keeps the rules themselves with its session), and for a conversation an agent started through the MDE MCP a mark saying so with the session ID of the conversation that asked. The chief of staff's conversation has a mark too, and holds the full text of its proposals until you decide on them, then your decision, without the text, until its next turn. It also holds which threads it follows and which it told you about, with times, the day of the last morning briefing, and what you turned off. A conversation an automation started holds that automation's ID, and one in a sandbox the sandbox's ID, its stack, its branch and the branch it started from. For a conversation started in a Git worktree it also holds that worktree's root path, the repository's path, and the names of the new branch and the branch it was cut from, and, once you delete that worktree, when you did.
  While the thread list's **Preview line** is on (it is off by default), each
  conversation's record also holds the start of the agent's last reply as plain text, at most 160 characters, which
  the list shows under the title; turning the line off deletes all of them. The chief of staff's record also holds its notes, the texts it proposes until you decide on them, your decisions until it is told, the threads it watches for you and the model that reviewed last. Apart from that a record never holds prompts,
  messages or tool data. MDE keeps at
  most 5,000 conversations; the one with the oldest activity drops out when another is started. Dropping out leaves OpenCode's conversation alone. So does deleting a thread, unless you tick **Also delete the conversation in OpenCode**; MDE then asks OpenCode's service to delete it with those of its subagents, which cannot be undone. Forks are conversations of their own and stay. OpenCode takes a deleted conversation out of its database at once, but its text can stay readable in OpenCode's files (`opencode.db` and `opencode.db-wal`) for a while; in a test it was gone once OpenCode had been started again. What a model provider received, or a share link shows, is not affected.
- **Inbox projects**: the folders you add (path, target, name, the icon you picked for it — the name of a built-in icon and its color, or one emoji — and timestamps; at most 200), the worktrees MDE created for you (the same record and a name made from the folder and branch; at most 100, so that more conversations can be started in them) and the folder, model and agent
  you last chose in the Inbox composer (kept apart for sandbox threads).
- **Unsent messages** and copies of their attachments (see **Inbox attachments and saved drafts**).
- **Side chats**: the answered `/btw` questions of each Inbox thread (the question, the answer, when it arrived, and
  the IDs of the messages it was asked at and about; the newest 20 side chats per thread), so they can be read and
  continued after a restart. They do not expire otherwise. You can delete one from its menu, or all of them in
  Settings → Stored data.
- **Review decisions**: for each tool call in an "Auto (reviewed)" thread, who
  decided about it (the reviewer's rules or model, or you), what (allowed once, always allowed or
  rejected), when, the model's name and how long the review took, and the reviewer's reason, at most 300 characters,
  which can quote parts of a command, file or message. MDE stores the call ID without separate fields for the
  command, file contents or messages. The call itself stays in OpenCode's conversation. The newest 500 decisions per
  thread are kept, so a call's row still says who let it through after a restart. They are history only: nothing reads
  them to approve an action.
- **Automations**. For each, its name if you gave it one, the
  message every run sends, the project folder's ID, the agent and model, the permission mode and
  worktree base branch if chosen, the schedule, whether it is on, when it was made, when it runs next and
  last ran, when a run was last left out, how many runs it has made, the ID of the thread the last run started, and
  the reason the last run failed if it did. Its latest 30 runs are kept too: when each was, and the ID of the thread it
  started, the reason it failed, or how many runs were left out. Deleting the automation deletes them. A run sends its message to OpenCode exactly as
  starting a thread by hand does, on its schedule and without asking again, while MDE is open.
- **To Do**: projects with their task titles and
  descriptions, when each was created, changed and finished, and the ID of the Inbox thread or draft started from it.
- **Terminal directories**: the last reported directory of
  each terminal pane, its terminal ID, and its native/WSL target (including the
  distro name). They reopen fresh shells in the same folders after restarting
  MDE. Removed panes are forgotten. Commands, terminal output and conversation content are not saved.
- **The MDE browser's settings**: whether it is turned on (it is off until you
  enable it in Settings → Browser), whether its pages may use WebRTC (off unless you allow it there) and the host
  names you allowed it to open besides local addresses. Turning it off closes its tabs and keeps the allowed
  hosts and the browsing data.
- **The MDE browser's history**: the addresses of the
  pages opened in it (each once, the newest 500) with their titles and when each was last opened, so the address
  field can offer them again. Clear browsing data
  (Settings → Browser, or the ⋯ menu of the Browser tab) deletes it with the rest of the browsing data; turning the
  browser off keeps it.
- **The tool reviewer's settings**: its endpoint URL, model ID, whether
  medium-risk actions still ask, whether to review routine actions, which built-in approvals you turned off, any
  custom instructions in plain text,
  and its API key, which is stored only encrypted by the operating system (Electron
  `safeStorage`: the Keychain on macOS, DPAPI on Windows) and is never sent to the window; where the system offers no
  encryption, MDE refuses to save a key. Changing the endpoint origin removes
  the old key. Emptying the URL and model turns the reviewer off.
- **Sandboxes**: their settings and one record for each sandbox (see **Inbox sandboxes**).
- **Other choices**: whether quitting MDE asks about OpenCode, keeps it running or quits it too (macOS); whether commands
  in terminals agents open wait for you (`ask` or `run`; "Allow for an hour" is not written down); the path of the speech
  model you imported; and the window's zoom level.
- **MCP bridges to connect again**, from quitting MDE until its next start, when
  the MDE MCP is installed: the project directories (and, on Windows, their WSL distribution) whose MDE MCP
  bridge MDE asked OpenCode to stop, so it can ask OpenCode to start them again. Nothing else.
- **The window's settings**, listed below.

What belongs to an Inbox conversation (its unsent message with the attachments, its side chats and its review
decisions) is deleted together with it, also when it drops out beyond the limit. When MDE saves a deletion or edit,
it normally clears the old content from both `mde.db` and `mde.db-wal` within about a second. Copies that a file system,
an SSD or a backup keeps are out of its reach.

### The window's settings

These are short texts under the following names:

- `mde.terminal-settings`: the theme, the terminal and code fonts, the font size and
  line height, whether panes are cards, whether Escape leaves the fullscreen terminal, whether the WSL meter is shown,
  how much confirmation a terminal program needs to set the clipboard, which browser web links open in, whether
  search reads parked threads, and the command that starts OpenCode for the Inbox (Settings, OpenCode, Executable: a
  program name or path, without arguments).
- `mde.shortcuts`: the keyboard shortcuts you changed.
- `mde.alert-settings`: the Notifications choices: whether and how loudly
  sounds play, the sound for each of Done, Needs input and Failed, whether they play only while MDE is in the
  background, whether the taskbar flashes, whether it is coloured and badged, and whether toasts are shown in the window
  and, on Windows, on the desktop, and whether they show details. Those details (the start of a reply, a command, a
  question) are held in memory while the toast is up and never stored. The sounds are generated on the device; nothing is downloaded or sent.
- `mde.voice`: the voice dictation preferences: whether it is on, whether the key is
  held, the name of the chosen input, the backend, the language and how long the model stays loaded.
- `mde.workspace-navigation`: the selected Inbox thread's
  session ID, or `null` for the new-thread page. MDE opens the saved thread on startup only if it is
  still in the Inbox. Also the ID of the To Do project that was open.
- `mde.model-favorites`: provider and model identifiers for models
  starred in the Inbox model chooser. This does not store prompts or credentials.
- `mde.live-view-scene`: the scene chosen for the live view. What the live view shows of the
  agents' work (file names, commands) is only passed on while it is open and is never stored or sent anywhere.
- `mde.inbox-terminal-layout`: the tabs of the Inbox terminal: the names you gave them and each one's arrangement
  (a tree of pane IDs, split IDs, horizontal or vertical directions, and numeric divider ratios). It holds no terminal
  content or pane titles; the terminal's shells are not restored on the next run.
- `mde.inbox-terminal-place` and `mde.inbox-terminal-distro`: whether the Inbox terminal is in the sidebar, in the
  bottom panel or drops down, how tall the bottom panel is and whether it was hidden; and the WSL distribution chosen for
  it. No entry means the Windows default distribution.
- `mde.inbox-project-filter`: the project the Inbox's thread list is
  narrowed to, as that project's folder ID (`fld_…`), or absent when it shows all projects.
- `mde.inbox-sidebar-width`, `mde.inbox-thread-list-width`, `mde.inbox-beside-file-share`, `mde.inbox-pinned-views`,
  `mde.inbox-thread-list-hidden`, `mde.inbox-drafts-collapsed`, `mde.inbox-snoozed-open` and `mde.inbox-older-open`: how wide the Inbox's two
  sidebars are, the share of the conversation's room a file opened beside it takes, which views are pinned into the
  right-hand sidebar, whether the thread list is hidden, whether its Drafts section is folded and whether its
  Snoozed section and its Older group are open.
- `mde.inbox-working-group`, `mde.inbox-sidebar-changes`, `mde.inbox-previews`, `mde.inbox-turn-changes`, `mde.inbox-command-names`,
  `mde.inbox-group-steps`, `mde.inbox-expand-file-changes`, `mde.inbox-full-file-paths`, `mde.inbox-tool-turns` and
  `mde.inbox-next-suggestion`: switches (the word `on` or `off`) for what the Inbox shows: the Working section, Git changes and the preview
  line in the thread list, the files each turn changed, the names of commands on a grouped line, grouping steps,
  opening file changes, the folders of files a reply names, grouping the Tools tab, and suggesting your next message. The
  suggestions themselves are not stored.
- `mde.inbox-work-style` and `mde.inbox-step-transition`: which animation stands for running work, and how a line of
  activity goes from one step to the next.
- `mde.inbox.gitGraph.scope`, `mde.gitGraph.columns` and `mde.gitGraph.threads`: whose
  history the Git graph shows, whether it shows its columns and whether it marks the
  threads on their commits.
- `mde.code-viewer-wrap`, `mde.imageBackdrop` and `mde.markdown-preview-width`: whether the file viewer breaks long lines,
  what it shows behind a picture, and whether the Markdown preview is a centered column or fills the page.
- `mde.inbox-delete-conversation`: whether the box that deletes a thread's OpenCode conversation too starts ticked.
- `mde.background-tasks-hide-unavailable`: whether the message about background tasks that cannot be listed is hidden.

### Other files

- `mcp-token` under Electron's user-data directory, once MDE has started on the Mac or Windows: a random
  secret (64 hex characters, readable only by your account) that the MDE MCP bridge must present. It
  identifies nothing. On the Mac, `mcp.sock` beside it is the socket the bridge connects to while MDE runs; when the
  user-data path is too long for a socket it is `mde-mcp-<hash>.sock` in the temporary folder instead.
- `mde.db.before-<version>` beside the database, when an update of MDE changes how it stores data: the database as it was,
  in case the update has to be undone. It holds everything the database held, and the start after the next deletes it.
- `mde.db.damaged-<time>`, only when the database is damaged and you choose **Start Over**: MDE keeps the damaged file under
  this name. MDE never reads it again or deletes it by itself, also not when you remove things later; Settings → Stored
  data lists it and can delete it.
- The MDE browser's own Chromium storage (the `persist:mde-browser` partition under Electron's user-data
  directory): cookies, local storage, IndexedDB, cache, compiled scripts and similar data of the pages opened in the Browser tab,
  kept so that logins to the apps you develop last. It is separate from MDE's own storage. Settings → Browser →
  Clear browsing data deletes it. Which tabs are open is not saved.
- The window's own Chromium storage in Electron's user-data directory: what Chromium keeps by itself, such as caches of
  MDE's own page and a second copy of the zoom level (in the file `Preferences`).
- OpenCode's own global configuration file (`opencode.jsonc`, or `opencode.json`, in OpenCode's
  configuration folder), only when you use the **OpenCode configuration** editor (Settings, OpenCode) and
  press Save, or press Install or Remove for the **MDE MCP**. This is OpenCode's file, not an MDE store; see the paragraph on the editor below for what
  is read and written.

Outside the user-data directory MDE creates:

- The Git worktrees you ask for, in `.mde/worktrees` in your home directory on the Mac or in the WSL distro.
- Docker images, containers and volumes for sandboxes (see **Inbox sandboxes**).
- A temporary folder `mde-zsh.…` for each zsh terminal, with MDE's own startup lines for the shell and nothing
  of yours, and `mde-sandbox-…` while a sandbox is set up. Both are removed when they are done with; an abrupt
  end can leave them behind.
- A temporary folder `mde-bridge-…` for each running MDE MCP bridge, with the caches Chromium makes by itself and nothing
  of yours. The bridge deletes it when it ends; what is left goes when the next bridge or MDE starts.
- On the Mac the system itself keeps a preferences file for MDE (`dev.mde.app.plist` in `~/Library/Preferences`), for
  example with the folder last shown in a file dialog.

### Data of earlier versions

MDE up to 0.2.1 kept its data in separate JSON files and folders, and the window's settings in Chromium's local storage.
The first start of a later version moves all of it into the database and then deletes it there, together with files that
still older versions left (`opencode-tui.json`, `opencode-notifications.json`, `codex-status.json` and
`terminal-references.json`). The old local storage is in use during that start, so the next one deletes it.

Before that, MDE offers to save a backup. It is a ZIP file, where you choose to put it, with those files as they were and
Chromium's `Local Storage` folder and `Preferences`. Both the backup and draft attachment import skip symbolic links, hard links and junctions. MDE asks you to
choose another location if migration would remove the ZIP. It is not encrypted, apart from the API keys, and holds
your unsent messages and their attachments. After verifying the backup, MDE does not keep its location or change it
when you remove things later. Files that were damaged, and that you chose to leave out, stay where they are, as do
`<name>.damaged-<time>` copies that 0.2.1 made.

When you use MDE 0.2.1 or earlier again after that, it writes such files anew: in MDE's data folder, or on Windows in
`%APPDATA%\mde`, with its browser's logins. Later versions do not read them. Settings → Stored data shows them, and the files you left
out, as **Data of an earlier version** and can delete them; on Windows that deletes the whole folder `%APPDATA%\mde`. MDE never deletes them by
itself, since they can hold work you did there. Only the `Local Storage` folder in MDE's data folder is deleted at every start.

Versions before 0.2 may have left status-plugin files and temporary snapshots elsewhere. MDE no longer
reads or writes them; removal is manual (see the upgrade notes in `docs/architecture.md`).

A development build started from the source keeps its data in `mde-dev`, which starts as a copy of the installed MDE's
database or files.

Apart from explicitly added Inbox draft attachments described below, MDE does not copy file contents or terminal output into its database. Terminal scrollback is held
in memory only.

The Files sidebar can list the active terminal directory or Inbox folder before you open it.
Preloading reads only that directory's immediate entries. MDE keeps directory listings and tree
positions for up to 12 recent roots in renderer memory. The sidebar filter uses those loaded names locally.

The Inbox chat view talks to OpenCode's local background service directly. To find it, MDE runs
`opencode service start` (which does nothing when the service is already running) and reads
OpenCode's `service.json` state file from the command's standard output, on the Mac or in the
WSL distro. That file holds the service's local address and the password OpenCode generated for
it. MDE keeps the password in the main process's memory, sends it only to that loopback
address as HTTP Basic auth, and never writes it to disk, logs it or passes it to the renderer.
On macOS, quitting MDE runs `opencode service status` to see whether to ask about OpenCode, and
`opencode service stop` if you choose to quit it too. If you keep it running, its agents continue after
MDE closes.
Conversations, the messages the service is holding for a busy agent, tool input and output, permission
requests and questions are fetched from the
service when a thread is opened and are kept in memory only (the renderer keeps the last ten
opened threads); MDE does not write them to disk. Prompts and answers you send go to the service,
which stores them in OpenCode's own data and forwards them to the model provider you chose, as
OpenCode does in a terminal.

The search of the Inbox's thread list is the exception to opening a thread to read it: it also finds what was written in the
conversations, so the main process reads the user and assistant text of the messages of every thread that is not
parked (parked threads too only when Settings → Inbox → Search parked threads is on, or while you search among parked
threads or those of running sandboxes) from the service and keeps that text in memory. For a service MDE is connected to this happens in the background, shortly after
connecting and again after each turn, whether or not you search; it does not start OpenCode for it. Entering the search field
reads the threads of the other services too, which can start OpenCode there but never a stopped sandbox, and that reading stops
about 30 seconds after the last search. The newest threads are read first, up to a fixed total; older ones past it are not
read. Tool calls, reasoning, attached files and command output are not retained, although message pages containing them
reach the main process before it extracts the user and assistant text. The text is never intentionally written to disk
or logged, is sent only to the renderer as short passages around the matches, and is dropped when a thread is removed or
MDE quits.

While the thread list's **Preview line** is on, the main process reads a conversation's newest 20 messages (3 when
those are too large) from the same service after each turn ends, fails, is stopped or asks something, and once per
run of MDE for a conversation of the last week or a pinned one that has no preview yet. It keeps only the start of the last reply (see
**Inbox conversations** above) and drops the rest of what it read. Nothing is read for it while the line is off.

Subagent cards also read the selected model and variant from their child sessions through the same
local service. These details stay in memory; MDE does not read the child conversation's messages
or make a model-provider request to show the label.

The message box's `$` list is filled from the service's list of skills for the folder (their names
and one-line descriptions only; MDE drops each skill's text and file path) and is kept in memory for
about a minute. When you send a message that names a skill, MDE tells the service which skill, and the
service gives the skill's text to the model, as OpenCode does in a terminal. MDE stores nothing more
for skills, and a skill the model loads is shown from the conversation the service returns.

The message box's `@` list is filled by asking the same local service for the files and folders of the
folder that fit what you typed (paths only, never contents; for a word with a `/`, the names in that folder,
with MDE asking the local Git which of them it ignores), and MDE checks the paths a message writes
against it so they can be marked. Nothing of this is stored by MDE. When you send a message that names a
file or folder, MDE gives the service its address and where it was written; the service reads the file
(or lists the folder) itself and sends it to the model provider you chose with the message, as it does for
any attachment, and returns it with the conversation. The draft keeps only the text you typed.

A side chat (`/btw`) sends each question to the same local service, with what was said in that side chat before and the
addresses of the project files its questions name. The service answers from the conversation as it stands and may send
the conversation, the side chat and those files to the model provider you chose, as it does for any message. It adds
nothing to the conversation. MDE keeps each answered question and its answer in its database (see above), unencrypted;
a question that failed or was stopped is not kept. **Continue as thread** gives what was said to the new conversation,
which OpenCode keeps like any other.

The next-message suggestion (off by default; Inbox settings → "Suggest next message") works the same way:
five seconds after a thread's turn ends, MDE asks the same local service to guess your next message from
the conversation, which may send the conversation to the model provider you chose. Nothing is added to the
conversation, and the guess is kept only in memory until the next turn.

Compacting a conversation (the `/compact` command or the context pill's Compact conversation button) asks
the same local service to summarize the conversation, which sends the conversation to the model provider
you chose, as any message does. OpenCode writes the summary into the conversation it stores for the
session, so it is part of that history from then on and is shown in the conversation like any other note.
MDE stores nothing more for it, and shows only the summary, its approximate size and the reason when
it fails, with credentials and the provider's response removed.

A goal (the `/goal` command, or its card above the message box) asks the same local service, through OpenCode's
goal plugin, to keep the agent working on an objective until a reviewer judges it met. The objective, each
check by the reviewer and the work in between go to the model provider you chose, as any message does, and
a long goal can make many such requests. OpenCode stores the goal (its objective, status, round count and
the reviewer's last finding) with the session and writes the goal's messages into the conversation. MDE
reads that state from the service, keeps it in memory only, and stores nothing more for it.

The background-task strip above the Inbox message box asks the same local service for running jobs
owned by the thread and its subagents. Task descriptions, shell commands and start times are kept in
memory while displayed; MDE does not store them separately on disk. Choosing Stop sends the job ID to the same
local service after MDE checks that the task is still running in this thread or a subagent. MDE does not scan the operating
system's process list or infer detached processes from commands. Refreshes use the same loopback
connection, including while the agent is idle, and do not make model requests.
Hiding the unavailable-task message saves a boolean preference
(`mde.background-tasks-hide-unavailable`); it contains no task or conversation data.

The Inbox's MCP list asks the same local service which MCP servers OpenCode has for the folder or
thread and how each stands: name, title, connected, failed or needs a sign-in, and a short error with
credentials and paths removed. MDE drops everything else in the answer (commands, URLs, headers and
environment variables), keeps the list in memory only and stores nothing. Switching a server off or on
there tells the service to disconnect or connect it until OpenCode restarts. MDE does the same by itself for
its own MDE MCP only: it disconnects it on quitting and connects it again on starting, in the project
directories used since MDE started, so that no MDE process keeps running while MDE is closed. Apart from its own MDE MCP
(below), MDE does not start, contact or configure MCP servers itself and leaves the MCP part of OpenCode's
configuration alone; OpenCode starts and contacts them, and may send them what the model passes to their tools, as it does
in a terminal. What a tool is called with and returns is part of the conversation, which is fetched
from the service, kept in memory only and not written to disk by MDE.

The Inbox's **Usage** overview (the chart button in the Inbox toolbar) asks the same local service for OpenCode's own
session statistics, the numbers `opencode stats` shows: sessions, prompts, token counts, the cost OpenCode reports,
model calls per day, and tokens, cost and calls per model (also for each day or week shown) and calls per tool. It covers every session that OpenCode service holds, including
ones started outside MDE. MDE sends the start of the chosen range, the start and end of each day or week in it, and your time zone name, so that days end at your
midnight; it shows the answer while the dialog is open and stores nothing.

The **MDE MCP** (Settings, OpenCode, MDE MCP) lets agents start Inbox threads. **Install** writes one entry,
`mcp.servers.mde`, into the same global OpenCode configuration file as the editor below (and the same way:
only that entry, through a temporary file); **Remove** takes it out again. The entry holds only the path of
the MDE program and the arguments `--mcp-bridge --mcp-target=<native or wsl:distro>`. OpenCode then starts
MDE's program as that MCP server, once per project folder, and it passes each tool call to the running MDE
over a local socket (a Unix socket file `mcp.sock` in MDE's user-data directory on the Mac, or a named pipe
on Windows, reached from WSL through WSL's interop); it is not a network connection and nothing leaves the
computer. Each call carries a random secret that MDE keeps in `mcp-token` in its user-data directory
(readable only by you), the calling OpenCode session's ID and folder, and the tool's arguments, which for a
new thread include its prompt. MDE uses them to start the thread as if you had started it, and keeps only
what it keeps for any thread, plus the ID of the thread that asked. A folder an agent names that is not a
project yet is added as one. Nothing about the calls is logged except a short error when one fails.

The **chief of staff**, once you set it up, reads your other threads through the MDE MCP: their titles, projects, branches and states,
what they ask, and the last messages of those it looks into. What it reads becomes part of its own conversation in
OpenCode and is sent to the provider of the model you chose for it, which can be another than the thread's own. Parked threads are not
listed. Of a sandbox thread it only gets the state, project and branch, never the title or the conversation. It reads while it
answers a message of yours, and when MDE wakes it: when a thread you let it start or message is done, failed or asks, when a thread waits for you
for 15 minutes or failed unseen, and once each morning. Each of these costs a turn of its model, and each can be turned off under its message box. Threads and messages it proposes are sent only when you approve them; it is told what you decided.
It keeps **notes**, a page of what you told it to remember, which you can read and change under its message box. MDE keeps them with its thread and gives them
to OpenCode as part of the chief's instructions, so its model's provider gets them with every message. When its conversation gets long, and in the morning, MDE
has OpenCode summarize it, which is a turn of its model too. A **review** you approve sends the request, last answer and changes of the reviewed thread to the provider of
the model you chose for it. MDE remembers that model. Deleting the chief works as for any thread and deletes its notes in MDE; OpenCode keeps them with the conversation until that is deleted too.

An agent can also open a pane in the Inbox terminal (`open_terminal`): the call carries the directory, an
optional pane title and an optional command line. MDE starts a shell there like any terminal you open, shows
the command for your approval unless you chose otherwise, and stores none of it: the pane's title is kept only while
MDE runs. The shell's output is not sent back to the agent.
When you drag a pane of the Inbox terminal into a message, the message holds a reference to it, and an agent
that has the reference can read what that pane shows (`read_terminal`): up to the last 2,000 lines of its
screen and scrollback, as text, with its title, its current folder and whether its shell still runs. The agent
receives that text as a tool result, so it goes to the model provider like the rest of the conversation and
OpenCode keeps it in the conversation. Only panes you dragged into a message can be read, and only while they
run the shell you shared: when you close a pane, restart its shell, change the Inbox terminal's WSL
distribution or restart MDE, its reference stops working, and a new pane or shell never takes its place (drag
the pane in again to share the new one). MDE keeps these references in memory only, never on disk,
and logs nothing about it.
An agent can also show you a view in the chat (`show_view`): a chart, table or dashboard described as data
in the call's arguments, which OpenCode keeps in the conversation like any tool call. The bridge checks it
and answers without contacting MDE; MDE draws it from the conversation and stores nothing more. A view
cannot load anything: it holds no links, images or other addresses, and drawing it makes no network request.

The **OpenCode configuration** editor (Settings, OpenCode, Edit configuration; on the Mac and, for a WSL
distro, on Windows) reads and writes OpenCode's own global configuration file: `opencode.jsonc` or
`opencode.json` in `~/.config/opencode`, or in the folder named by `OPENCODE_CONFIG_DIR` or
`XDG_CONFIG_HOME` (inside the WSL distro on Windows, reached as `\\wsl.localhost\<distro>\...`). MDE reads
the file when you open the editor and writes it only when you press Save, and then only the permission
rules, the custom OpenAI-compatible providers it manages and the list of disabled providers; the rest of
the file, comments included, is kept as it was; the write goes through a temporary file next to it,
which replaces the file. Cleanup of a failed temporary write is best effort; a crash or failure before
rename can leave a temporary copy. The file can hold credentials that you or OpenCode put
there. Apart from the temporary write, MDE keeps no separate copy or backup and does not log the file.
The main process reads the
whole file and gives the window the parts the editor manages (the rules, the providers it manages, the
ids and names of other providers, and the names of older settings), which stay in memory until you
close the editor. The read-only Source tab also shows the rest of the file as it will be after saving, so
that you can check the change; there, the value of a setting whose name contains `api key`, `token`,
`secret`, `password`, `authorization` or `credential` is replaced by `(hidden)` after parsing JSONC
and decoding the key. Arrays and objects under such keys are hidden in full; `{env:...}` and
`{file:...}` string references remain visible. Malformed JSONC produces no content preview. Secrets
under other names or in unrelated comments can still remain visible, so the Source tab must not be
treated as a fully sanitized copy for sharing. The editor asks for the name of
an environment variable that holds a provider's key, never for the key, and writes no new key. It lists providers by asking the same local service
which ones it has (ids and names only). Saving makes no network request: OpenCode notices the changed
file itself, and only contacts a provider you added when you use one of its models, as it does in a
terminal. MDE does not contact the address of a custom provider.

The Inbox's Changes tab for the open thread, and the changes line under each visible thread
(when you turn that on in the Inbox toolbar's ⋯ menu; it is off by default) with the file list and
diff review they open, run read-only local Git commands for that thread's checkout. They show staged,
unstaged, and untracked changes against HEAD, shared by conversations using that checkout.
The file list loads when the list or tab is opened and file diffs when a file is chosen.
Counts and diff previews stay in memory; MDE does not save them or create a snapshot
store. Viewing changes does not read conversation history, contact OpenCode or a model
provider, or modify files.

The **Git graph** (a button in the Inbox Changes tab, or a terminal's Git chip) reads the
checkout's commit history, branches,
remote-tracking branches and tags with local Git commands when it opens, and a commit's message and
changed files when you choose one. Author names, messages and hashes stay in memory and are not
saved; only the branches you chose to show (All, Local or Current) are kept, in the window's
settings. Its **Fetch** button runs `git fetch --all --prune` in that checkout, which contacts
every remote the repository names, over the network, with your own Git credential helper and SSH
setup. It runs only when you press it. It updates the repository's remote-tracking branches and
removes those deleted on the remote, as a fetch in a terminal would; it does not change your
branches or files. The branch picker of a new thread's worktree has the same **Fetch** button, which
runs the same fetch in the project's folder so newly pushed remote branches can be chosen.

The Inbox's **Regenerate title** button asks that same local service to run OpenCode's
native title agent on the current conversation. OpenCode may send conversation context
to the model provider selected by its title-agent configuration. MDE does not make that
provider request itself, create an additional conversation, or persist the context.
The resulting title replaces the existing title in MDE's record; loading and error
feedback stays in memory.

## Inbox worktrees

When you start an Inbox conversation in a **New worktree**, MDE asks Git to check out a copy of the
branch you chose under `.mde/worktrees/` in your home directory (inside the WSL distro's home on
Windows), on a new branch: the name you typed, or `mde/` followed by eight hex digits when you
left it empty. The folder itself is named from random digits, not from the branch. It holds ordinary
working files and sits outside MDE's user-data directory, so MDE's own cleanup does not cover it.
It stays until you remove it: tick **Also remove the worktree** when you delete the conversation,
delete it in the Projects dialog, on its project's page or under **Tidy up**, or run `git worktree remove` yourself.
The new branch is kept unless you tick the box there that deletes it too. Deleting a worktree
there can throw away its uncommitted changes, after a warning that says how many files have them.
The conversations that ran in it stay in the Inbox to read, marked with the time it was deleted. A worktree you created is also listed in the Inbox's folder menu until you remove it there (which only forgets it) or delete it with a conversation. MDE reads local branch
names to fill the picker and never contacts a remote.

## Inbox sandboxes

Sandbox threads keep their settings in MDE's database: the model endpoints (with their
API keys encrypted by the operating system's key store), the allowed and refused hosts, an upstream proxy (its
password encrypted), extra certificates, image settings, your image recipes (base image, packages, variables and files) and limits. A record of each sandbox holds its
project, branch, stack, the Docker endpoint it was made on, the IDs of its Docker image and containers, the hosts allowed
for it, whether Direct model access is on, the branch and commit of the last Bring back, and, in plain text, the random
password MDE uses for its OpenCode. A recipe's variables and files are plain text too, so keep
secrets out of them. MDE remembers the agent and model you last chose for sandbox threads apart
from the ones for other threads. Sandboxes are supported only in WSL on Windows.

When you save a different provider ID or base URL (including its path), MDE clears the saved API key.
Changing the upstream proxy address or user name clears its saved password. You can enter a replacement
in the same edit.

When you join a sandbox or update its models, MDE uses a temporary folder on the Docker host to transfer
the generated OpenCode configuration. It contains model names and IDs, limits, broker addresses and placeholder
keys. MDE removes the temporary folder after the operation. Updating models replaces the selected sandbox’s
configuration in its settings volume.

MDE shows a sandbox's changes, files, Git history and terminals by running Git, file reads and shells inside its
container; what they show is not saved on your computer. **Bring back** copies one branch of the sandbox into your
project's repository. The model keys and the upstream proxy password are kept only in the memory of the sandbox's
model helper and gate. The gate drops the password when it stops or loses contact with MDE for 30 seconds. The model
helper keeps the keys until the sandbox stops, but cannot use them without the gate.

A sandbox's code, work and OpenCode conversations stay in Docker volumes (`mde-<id>-work`, `-home`, `-etc`;
the `-gate-…` ones hold only empty connection files)
even after you delete its last Inbox thread. When you quit, MDE checks for running sandboxes and offers
to stop them. If you leave them running, processes can continue to change files inside the sandbox after
MDE closes. To stop a sandbox or permanently delete its containers and volumes, open **Sandboxes** in the Inbox toolbar. Deleting the sandbox also removes
its remaining Inbox threads. The images MDE builds (`mde-sandbox-<stack>`, `mde-sandbox-custom-<recipe>`,
`mde-sandbox-proxy`) stay in Docker until you remove them; the stack images contain your OpenCode executable, any
certificates you added and a recipe's files and variables.

Building an image is network traffic MDE starts: Docker pulls the base image from its registry, and the build
installs packages from the distribution's mirrors (or the ones you set), through the build proxy if you set one.
A sandbox has no network of its own. While it runs, its gate connects to the model endpoints you configured, to hosts you allowed, and through the
upstream proxy you set. When MDE starts, it checks Docker for running gates and sends them the current rules and
credentials, even if you have no open sandbox threads. MDE renews the rules through Docker every
10 seconds. If you quit MDE or it loses contact, the gate closes outbound connections 30 seconds after the last
successful update or renewal. Local work can continue. The network log in the thread lists every connection.
MDE keeps the last few hundred in memory only.

## Inbox attachments and saved drafts

The Inbox paperclip, image paste, and file drops save copies in MDE's
database, with the unsent prompt text, filenames, MIME hints,
sizes, revisions and generated attachment IDs.
These local drafts are not encrypted. They survive app restarts and changes to the original
files. Text being typed is held in memory and written to the database when typing pauses for a few
seconds, when a draft is opened, when the window loses focus and when MDE quits, so an abrupt
shutdown can lose the last few seconds of typing. Each thread has its own draft, and any number of unsent new threads are kept as drafts of
their own. Each records the folder, agent, model, permissions and last change time. Worktree drafts
also record the base and new branch name. Sandbox drafts record the existing sandbox ID or the base
branch and stack or recipe ID for a new sandbox. The Inbox lists drafts in its sidebar and marks the
threads that have an unsent message. Removing an attachment, successfully sending its draft, deleting a new-thread
draft from the sidebar, or removing a thread deletes the relevant copies. Removing a folder from the
Inbox leaves its drafts. Startup removes new-thread drafts with nothing in them. Valid drafts do not expire automatically. Saved attachment
contents are capped at 200 MiB total, with 10 files and 20 MiB per draft. Filesystem snapshots and backups can retain copies of what was deleted. These limits
apply to attachment bytes; there is no aggregate count or text quota for saved new-thread drafts.

Only sending a message transfers attachments to the loopback OpenCode service, as native inline
file attachments. OpenCode stores them and may forward their contents to the chosen provider.
Forking a conversation makes OpenCode copy its messages, attachments included, inside its own
data; MDE does not handle that content. MDE does not send unsent drafts automatically. Conversation history retains attachment metadata
and small raster thumbnails in memory; MDE does not persist conversation attachment downloads.

Pictures in a conversation (the ones you sent, the ones tools gave the agent and picture files of the
project a reply shows) are read in full only when you open or look at one, from the local OpenCode
service or the project folder, and kept in memory while MDE runs; nothing is written to disk for them.
A picture a reply shows from a web address is never loaded: MDE shows the address and opens it in your
web browser only when you choose **Open in browser**. Copying a picture from the image viewer puts it on
the system clipboard.

## The clipboard

The Inbox right-click menus write to the system clipboard when you choose Copy, Cut, or one of the
"Copy …" items. The terminal also writes copied selections, and its OSC 52 support can accept a
terminal program's clipboard-write request subject to the configured policy and interaction checks; in a sandbox
terminal pane every such request asks first.
Clipboard history managers and operating-system clipboard synchronization can retain or transmit copies.

Paste asks the operating system to paste into the focused terminal or message box. The renderer's
paste handlers can read that content; pasted Inbox text and images can be saved in the draft store,
and sending transfers them to OpenCode. Terminal paste transfers text to the foreground terminal
program, which may execute it or use the network. A terminal paste that could run as typed commands or contains hidden
characters is first shown in the terminal pane and sent only when you choose Paste; the check runs in the window and
sends nothing anywhere. There is no periodic clipboard polling, but the
paste bridge does not enforce a user gesture independently of the renderer. Send to current thread
and Send to new thread place selected terminal text into a message box or terminal without using the
system clipboard; text placed in an Inbox message box can become a persistent unsent draft.

## Network behavior in the released application

Each terminal header reads Git metadata for that terminal’s checkout. The Inbox Changes tab reads
changes and diffs on demand. Directory reports update the local
per-terminal records described above. File previews and Git results are held in memory and are
not added to the saved workspace. File browsing
uses the selected thread's or project's folder.

MDE reads files and invokes commands to support terminal sessions and file actions: Git for
repository status/diffs and worktree creation/removal, `wsl.exe` on Windows, the configured
OpenCode executable to find the background service, and on Windows `netsh.exe` to list the ports Windows has
reserved when that service cannot be reached (this uses no network). These helpers are relevant to network behavior:

- Git normally can fetch missing objects during apparently local operations and execute configured
  clean/smudge/process filters, including Git LFS downloads. MDE's Git calls deny all transport
  protocols and disable lazy fetching where supported. They also inspect effective filter key names
  before converting operations and disable those driver commands for the invocation. Missing objects
  produce an error rather than a download. Branch listing uses local metadata and includes cached
  remote-tracking branches; it does not refresh them.
- The Git graph's **Fetch** button is the exception: when you press it, Git connects to the
  repository's remotes over `https`, `http`, `ssh`, `git` or `file`, and can use your global or
  system credential helper and SSH command. Remote helpers such as `ext::` stay denied. A
  repository whose own configuration names a credential helper, SSH command, proxy command,
  alternate-refs command or upload-pack program is refused rather than fetched. Hooks, submodules and automatic maintenance
  stay disabled.
- Worktree checkout keeps Git's built-in line-ending conversion, but refuses a checkout that selects
  a configured external filter instead of running that program or silently skipping needed conversion.
  Create such worktrees in a terminal, then add their folders to Inbox. Removal can likewise refuse
  when a configured clean filter is needed. Read-only diffs compare unfiltered contents, which can
  differ from a terminal Git query on filter-managed files. Submodule recursion/diffs and automatic
  maintenance are disabled in MDE-owned calls. These protections apply inside WSL as well as natively.
  Configuration is inspected on each operation, but separate subprocesses cannot guarantee atomicity
  against concurrent malicious changes to Git configuration.
- Network shares, mapped drives and mounted filesystems can cause OS network access and
  authentication when paths are validated, listed, read or polled. MDE does not enforce local-only
  filesystem locations.

The Inbox's application HTTP client makes requests and holds an event stream open to the OpenCode
background service. MDE accepts only a loopback address (`127.0.0.1`, `localhost` or `[::1]`) with an
explicit port in the service state file and refuses redirects. On Windows these reach WSL through
localhost forwarding. These connections support Inbox options, conversations and background thread
activity; service startup can occur during options/configuration reads or
restored thread activity. Provider and MCP connections resulting from these OpenCode operations are
made by OpenCode. The accepted `localhost` name still depends on OS name resolution, and MDE does
not install an application-wide firewall or independently verify the actual socket peer.

The **tool reviewer** is the only feature that calls a model directly from MDE's main process. You configure its
endpoint and model in Settings → OpenCode. In **Auto (reviewed)** threads, built-in rules run first. They can ask
you to decide or approve routine actions locally without contacting the model. For example, a rule can approve a
large edit based on its file path alone, regardless of the size or contents of the patch. Editing the default
instructions turns on model review of routine actions too. You can turn this off before saving.

When an action needs model review, MDE checks that the full action fits before sending anything. The targets and
metadata can each contain up to 12,000 characters and the “Always allow” patterns up to 500, measured as JSON.
If any limit is exceeded, MDE asks you to decide and sends nothing to the reviewer.

For actions that pass these checks, MDE sends the review instructions, project folder, up to three recent user
messages (each cut to 1,500 characters), and the action to `<endpoint>/chat/completions`. The action includes its
kind, targets (such as commands, paths or URLs), “Always allow” patterns and metadata from OpenCode. MDE does
not attach assistant replies or tool results separately, but the action itself can contain sensitive text such as
a patch or an MCP tool's input. If you saved an API key, MDE sends it in the authorization header. It uses HTTPS, allows
HTTP only for `localhost`, `127.0.0.1` or `[::1]`, refuses redirects and times out after 20 seconds per attempt.

**Test draft** uses your draft instructions and a fictional sample, including a sample user message. If the rules
settle it, nothing is sent. Otherwise both go to the saved endpoint. The sample never runs. The provider you
choose determines how it handles and retains this data. Threads in other modes send nothing to the reviewer.
For sandbox threads, the reviewer must run on the host of one of the sandbox's model endpoints. Before each
attempt, the sandbox's gate checks the destination, counts the request body against the upload limit and logs
the attempt in the sandbox's network log.

The MDE browser in the Inbox sidebar loads the pages you open in it. Its pages can connect only to local
addresses (`localhost` and its subdomains, `127.0.0.0/8`, `[::1]`, `0.0.0.0`) and to the hosts you allowed in
Settings → Browser or from its "Allow this host?" page; every other request a page makes, including scripts,
fonts, analytics, WebSockets and redirects, is cancelled before it is sent and named on the tab. Only a local page
can reach local addresses from within the page: a page from an allowed host cannot send requests to the services on
your machine, though a link on it can still open a local page in the tab. A host is allowed only once it is saved;
a host you remove is refused at once, and if the removal cannot be saved Settings keeps listing it as allowed again next
time, with a button to save the removal again. Allowed hosts
receive whatever the page sends them, as in any browser. A link, redirect or new window to another host is not
contacted: the tab asks whether to allow the host, and the address reaches your system browser only if you choose
**Open in system browser** there (or **Open link in system browser** when right-clicking a link); a page cannot hand
an address to the system browser by itself. Pages are never offered a client certificate from your certificate
store. Name resolution of allowed hosts uses the operating system and its proxy settings.

WebRTC connections do not pass the request filter, so the MDE browser blocks WebRTC unless you allow it in Settings →
Browser: no page can open a WebRTC connection to any host, local or not, and pages cannot register service workers
(which could otherwise serve a page without that block). Service workers registered earlier are removed first, and no
page opens until that has succeeded. If you allow WebRTC, it becomes the exception to the host
list: MDE still stops it from using UDP directly (`disable_non_proxied_udp`), but a page can use WebRTC over TCP, for
example through a TURN relay, to reach a host that is not allowed. Allow it only for pages you trust with what they
can read in the MDE browser.

MDE disables Chromium's automatic DNS-over-HTTPS upgrade at startup with
`app.configureHostResolver({ secureDnsMode: 'off' })`. This does not disable ordinary DNS, Node's
resolver, OS network filesystems, proxies, child-program networking or all Chromium request paths.
It is not evidence that no DNS or internet traffic can occur. Packaged network behavior must be
verified on each supported platform and network configuration.

On Mac, agent commands and service discovery run through the user's login shell. Shell startup configuration
can execute user-configured commands, as it does in normal terminal sessions.

On Windows, native file previews and attachment copies use a fixed local PowerShell/.NET helper
with profiles disabled. Main supplies the selected paths through child environment data; the helper
holds native directory/file handles while reading and returns bounded bytes over standard output.
It makes no HTTP requests and stores no copy of the file. PowerShell may create temporary compilation
artifacts for MDE's fixed helper code; these contain no file contents or request-specific paths in the
compiled source. The helper is limited to two concurrent reads and fails closed if local policy blocks
native compilation. Network-backed paths still involve the operating system as described above.

## User-initiated external actions

MDE may open a web link in the system browser when the user activates it in a terminal, Markdown
preview or chat view. The browser makes any resulting network connection and receives the full URL,
which may include query data. With Settings → Browser → "Clicking a web link opens it in" set to the MDE
browser, a link to a local address or an allowed host opens in the MDE browser instead; right-clicking a link
offers either browser. Opening a folder in a file manager or VS Code can likewise trigger the
receiving application's filesystem, extension or network behavior.

Commands entered by the user in a terminal, including commands run through third-party terminal applications, may access the network. Those are user-directed child-process activities rather than automatic connections made by MDE.

## Scope of this statement

This statement describes the supported release configuration. Development, dependency audits,
downloads, builds and release publication deliberately use external services. OpenCode, terminal
programs, OS filesystem services and browser/editor handoffs have separate behavior and retention.
Automatic helpers started by MDE must still be considered when assessing network behavior.

## Retention, access and reset

MDE relies on the account's filesystem permissions, OS access controls and device encryption;
apart from saved API keys and the proxy password it provides no application encryption. It overwrites what it deletes from
its database, but gives no guarantee that nothing of it can be recovered from the disk.
Conversation caches and terminal scrollback are not intentionally persisted, but operating-system
swap, diagnostics and crash dumps can contain process memory. Some console errors include paths or
command diagnostics; no remote MDE log uploader is configured.

Parking a thread does not delete it. Removing a thread removes MDE's record, its draft, its side chats and its review decisions, not
OpenCode's conversation history, provider data, shell history or backups. A thread that drops out beyond the 5,000-thread limit
loses all of these at once. Removing a project leaves
its drafts. Worktrees and their branches have the separate lifecycle described above.

To reset MDE's own storage, quit the app and its terminals, identify its actual Electron user-data
directory for the account, back up anything needed, then remove `mde.db` with any files whose names start like it,
`mcp-token` and Chromium storage. A backup you saved when MDE moved its data is where you put it. Separately manage worktrees, OpenCode history/configuration,
legacy plugins/status files, clipboard history, OS backups and third-party data. Do not delete
shared directories merely because their name resembles an MDE artifact.

## Audit conclusion

The source review found no hidden MDE telemetry. The optional tool reviewer contacts the model endpoint you
configure for eligible permission requests and draft tests. OpenCode handles ordinary chat requests. Network
behavior also depends on operating-system services, launched programs and the packaged application on each platform.
