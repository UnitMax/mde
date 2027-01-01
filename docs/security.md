# Security

Security-relevant design and maintenance notes. The privacy and network statement is in
[`PRIVACY.md`](../PRIVACY.md).

## Stored data

MDE's data is in one SQLite file, `mde.db` in the user-data directory, made with mode 0600 on POSIX systems, as are the
files SQLite makes beside it and the copy an update keeps (`mde.db.before-<version>`). The running MDE holds it alone. Only the API keys and the proxy password in it are encrypted
(`safeStorage`); a sandbox's password and token, drafts and everything else are plain, and protected by the account and
the disk's encryption. SQL is fixed text in main; values reach it only as bound parameters, and no channel takes SQL, a
table or a setting's name outside a fixed list. SQLite's extensions cannot be loaded. What is deleted is overwritten
(`secure_delete`), which cannot reach copies that a file system, an SSD or a backup keeps. Records are validated again
when they are read, so a changed file can only hold what MDE could have stored.

The import of the files of earlier versions reads and deletes only names on a fixed list in the user-data directory, also
when the database names what is left to delete. Its backup is a file the person places, made with mode 0600. It is not
encrypted, which the question says, and leaves out the MCP token. The ZIP writer creates a unique temporary file
beside the chosen destination and only cleans up a file it created. Backup traversal skips symbolic links, junctions
and special files. Before copying bytes, MDE checks the opened file's identity and resolved path. It checks both the
chosen destination and its resolved parent to keep the ZIP out of locations migration deletes or replaces.
Deleting an earlier version's data from Settings names only one of two places, never a path: the same fixed names in the user-data
directory, or MDE's folder in the roaming profile, which has to hold MDE's data and not be a link.
Draft attachment import checks the same file identity and path. Linked files and linked attachment directories
are treated as missing copies, so the draft remains available without importing unrelated bytes.

## Network boundary

MDE has no telemetry, remote crash uploader, updater or remote MCP client, and no direct provider client except
the tool reviewer a person sets up (see [Tool reviewer boundary](#tool-reviewer-boundary)). Its own MCP server (the MDE MCP) is a local bridge over a Unix socket or named pipe,
not a network listener. The application HTTP client accepts loopback OpenCode origins
and rejects redirects. The MDE browser (the Inbox Browser tab) loads pages only from local addresses and
the hosts the person allowed; see [MDE browser boundary](#mde-browser-boundary). This is not a guarantee of no external traffic: OpenCode,
launched commands, OS network mounts and login-shell startup have their own network
behavior. See [`PRIVACY.md`](../PRIVACY.md).

## IPC security boundary

All renderer-to-main calls pass through the registration wrapper in
`src/main/ipc.ts`. Before a handler runs, the wrapper:

1. Requires the current application window's exact `WebContents` and main
   `WebFrameMain`, rejects destroyed/detached frames, and checks the renderer
   URL against the entry used to load the window.
2. Rejects additional invocation arguments.
3. Validates the payload against the exhaustive channel registry in
   `src/main/ipc-validation.ts`.

Production uses `app://mde/index.html`. Development uses the configured
`ELECTRON_RENDERER_URL` only when the app is not packaged. URL checks compare
scheme, host/port, path and query, reject credentials, and allow fragments on
that same document. They do not use Node's `URL.origin` for the custom scheme,
which would return `null`. A matching URL in another window or child frame
never grants authority. The current window/frame is checked on every request,
so a replaced or closed window is not trusted through a cached ID.

The desktop toasts' window (Windows; see **Toasts outside MDE** in `docs/architecture.md`) is a second window with
its own preload (`src/preload/toasts.ts`), which exposes only what to draw and four calls: open, dismiss,
answer and region (where the cards are). Those four channels (`toast-window:*`) are registered apart, in `src/main/toast-window.ts`, with the same
sender check against that window's own `WebContents`, main frame and `toasts.html` URL, and accept only an `{ id }` of
at most 512 code units, `{ id, action }` of the same, or a region of four numbers. The main window's channels are not reachable from it, and it cannot
open windows or navigate. A toast's text reaches it only as text React renders; its actions stay in the main window.
An answer names a button that the toast shown has, or it is dropped; the main window then sends the reply, and an
approval through the same check as one in the conversation: the request must still be the one that was shown. A toast
offers approval only when all that is asked fits on it and none of it is hidden (`allowableFromToast`).

Two channels are synchronous and answer a window's preload before its page runs: `window-settings:load`, all of the
window's settings, for the main window, and `toast-window:settings-load`, the one the theme is in, for the toasts'. They
take no payload, make the same sender check, and answer `null` to anyone else, since a refused question that got no answer
would block its window (`src/main/window-settings.ts`). `window-settings:save` accepts only names on the list in
`src/shared/window-settings.ts` and texts of at most 1 Mi code units. Main keeps them and does not act on them; among them
is the command that starts OpenCode, which main still takes only from `chat:configure`.

Payload objects accept only declared own data properties. Unknown keys,
inherited fields, custom prototypes, accessors and symbols are rejected,
including within patches. Optional fields may be absent or
`undefined`, as used by preload; nullable fields accept `null` only where the
shared contract allows it. No-payload channels accept only `undefined`.

The current limits are:

| Category | Limit |
| --- | --- |
| IDs | 512 UTF-16 code units |
| Labels and titles | 4,096 code units |
| Paths and executables | 32,768 code units |
| Task descriptions, terminal input and clipboard text | 2 Mi code units |
| Dropped file descriptors | 256 entries |
| Terminal columns and rows | Integers from 1 through 4,096 |
| Layouts | Bounded split tree (up to 64 panes), unique pane and split IDs, matching pane references and order, finite ratios strictly between 0 and 1; unknown keys, cycles and accessors rejected |

Process/path/identity fields and labels reject C0/C1 controls. Task descriptions,
terminal input and clipboard text allow controls and newlines so normal text
editing and terminal key sequences work. Empty arguments, descriptions,
clipboard text and terminal input are valid; empty IDs and required names are
not. File-viewer and tree-drop paths must stay relative and contain no dot
segments, backslashes or controls. Inbox requests (`inbox:set-read`,
`inbox:set-archived`, `inbox:remove`) accept only an OpenCode session ID
(`ses_` followed by letters, digits, `_` or `-`) and a boolean where one is
expected (`inbox:remove` also takes an optional `removeWorktree` boolean); they
change MDE's own record of threads and never reach OpenCode, except that
`removeWorktree` also runs `git worktree remove` (see "Inbox worktree boundary").
`inbox:git-info` and `inbox:folder-status` accept only an `fld_` folder ID, and the saved-permission requests exactly one
thread or `fld_` folder ID.
Inbox folder requests (`inbox:folders-add`, `inbox:folders-update`,
`inbox:folders-remove`, `inbox:composer-set`) accept a target and a path, which the handler resolves and
validates in the selected target (WSL only on Windows, native elsewhere), or an
`fld_` folder ID, an OpenCode model reference and an agent ID. A project's name
(add and update) is a non-blank string of at most 512 code units without controls.
Its icon is either `{ kind: 'symbol', id, color? }`, whose `id` and `color` must be
on the built-in lists in `src/shared/inbox-folder-icons.ts`, `{ kind: 'emoji', emoji }`,
which must be exactly one grapheme containing an emoji, at most 32 code units and no controls, or
`{ kind: 'monogram', text?, color? }`, whose `text` is one to three letters or digits and whose `color` is on the list;
extra keys are rejected, and `inbox:folders-update` takes `icon: null` to clear it. The icon is
only ever rendered as an SVG chosen from that list or as text, never as a URL, image data or
markup, and the store validates it again when the folder is read. Chat requests
(`chat:*`) accept `ses_`, `per_` and `frm_` IDs by pattern, prompts of at most
100,000 code units without controls other than newline and tab, permission
decisions from the fixed set `once`, `always`, `reject`, and form answers of
bounded keys, strings, numbers, booleans and string lists. `files:list` and `files:read` accept an Inbox `fld_` folder ID or `ses_` thread ID; the main process resolves it to that folder's directory, and the usual containment checks apply. Domain handlers still verify resource
existence, ownership, filesystem containment and platform
constraints after the central validation.

`pty:configure-inbox` accepts only a WSL distribution name (up to 128 code units, without controls or
option syntax), or `null` for the Windows default. The main process matches explicit names against
installed distributions and rejects WSL choices on other platforms. It resolves the sidebar's reserved
session itself for all subsequent terminal and filesystem requests. Switching targets invalidates
pending sidebar launches and disposes its old shells; Inbox threads keep their targets.

OpenCode configuration requests (`opencode-config:read`, `opencode-config:preview`,
`opencode-config:save`) carry a target (`native`, or `wsl` with a distro name) and, for preview and save,
a draft; save also carries the revision the draft was made from. Never a path. The validator checks the
shape and size of the draft (at most 500 permission rules, 50 custom providers of 200 models each and 200
disabled providers; bounded strings without controls); the rules for what is valid (`validateDraft` in
`src/shared/opencode-config.ts`) run again in the main process, so the form and the file cannot disagree.
See "OpenCode configuration boundary".

Terminal requests accept only the reserved session ID `inbox-terminal`; the main process builds its launch session on demand, as a shell in its saved directory or the home directory (`~` in the chosen or default WSL distro on Windows). File browsing, previews, tree drops and attachments accept only an Inbox folder or thread ID, which main resolves from its own records, so neither a terminal ID nor a path from the renderer names a filesystem root. The relative-path and symlink containment checks apply below that folder. Git requests may name a live terminal: main takes its current directory from the PTY and verifies it on disk.

Terminal directory restoration uses main-process records (`src/main/pty/directories.ts`), populated
from PTY directory reports and explicit main-owned launch directories. Records must match both
the terminal ID and its target; a changed WSL distro cannot inherit another
distro's directory. Native paths must be absolute for the host and WSL paths must be plain absolute
Linux paths. The directory is verified on disk before launch, with home as the fallback. The renderer
cannot provide a restoration path through IPC. No agent command is restored, and Inbox conversation
terminals continue to resolve their directory from the recorded API thread.

The clipboard has two channels. `clipboard:write-text` carries the text to write (up to 2 Mi code
units). `clipboard:paste` carries nothing and returns nothing: the main process calls
`webContents.paste()` on the window that asked, which pastes the system clipboard into whatever
field has the focus, as Ctrl/Cmd+V would. The renderer's own clipboard access stays denied (see
`src/main/permissions.ts`), and no clipboard content is ever returned to it. The Inbox right-click
menu uses `clipboard:paste` for its Paste item. Script that runs in the renderer could call it
after focusing a field and read the field, which is a way to read the clipboard without a
keypress. That adds no authority script does not already have, since the renderer can write to the
terminals through `pty:write`, but it is recorded here so that a future change to the renderer's
trust does not overlook it.

Text pasted into a terminal is checked before it reaches the program (`src/renderer/terminal/paste-review.ts`).
Keyboard paste, the right-click Paste item and middle-click selection paste all pass the same check.
Ordinary text goes straight through. A paste is held, and shown in the pane with Paste and Cancel, when it has a line break
and the program has not turned on bracketed paste, or when it has a control character other than tab and line
breaks, or an invisible or text-direction character (the set permission cards mark, in
`src/renderer/lib/hidden-characters.ts`; a joiner or variation selector is let through only where it builds an emoji, never after a letter), whatever the
program has turned on. Those characters are marked
where they occur. Control characters are held even under bracketed paste because xterm passes an escape character
through unchanged, so a pasted `ESC [ 201 ~` would end the bracket and let the rest run. Paths inserted by a file drop
are quoted by MDE and do not pass this check. Paste checks again when clicked: if the program changed while the box
stood and the text now carries a danger the box did not name, the box is shown again with it instead of pasting.

Errors identify the rejected channel or sender without including the payload,
which may contain terminal input or secrets. The boundary rejects oversized
requests rather than silently truncating them. Electron deserializes messages
before these checks, so these limits bound accepted handler work rather than
preventing all IPC transport allocation or request flooding.

This boundary authenticates a frame, not individual user gestures. JavaScript
already compromised inside the authorized renderer retains its legitimate
bridge capabilities, including PTY input, the configured OpenCode command and
workspace changes. Sender checks and payload schemas do not establish
executable provenance or make third-party agents safe. Any future capability
restriction or move of command preferences into main-process storage should
be evaluated separately.

Regression coverage includes `test/ipc-security.test.ts`,
`test/ipc-validation.test.ts`, `test/worktree-branch.test.ts`, `test/inbox-worktree.test.ts` (real
Git, including hostile base and branch names and a branch that already exists), and the
registered-handler tests in
`test/ipc-drop.test.ts`. Every shared channel must have a validator and a normal
request fixture. Existing path/drop tests exercise the same real
boundary with a trusted sender fixture. Native Windows/WSL smoke testing is
still required before claiming platform-specific release verification.

Electron smoke tests should run with sandboxing enabled and temporary userData.
Verify that main-frame app/workspace requests succeed and another sandboxed window
loading the same app URL cannot invoke `app:info`. An unpackaged Linux check does
not establish Windows/WSL or packaged-app behavior.

The sender policy follows [Electron's IPC sender validation guidance](https://www.electronjs.org/docs/latest/tutorial/security#17-validate-the-sender-of-all-ipc-messages).

## OpenCode service connection

The Inbox chat view talks to OpenCode's local background service from the
main process only (`src/main/opencode/service/`). The renderer never gets the
service address or password and has no network access to it; it can only call
the validated `chat:*` channels.

- **Discovery.** A fixed script runs the configured OpenCode executable (checked
  like every other OpenCode launch) with `service start`, then prints
  OpenCode's `service.json` between random markers on standard output; no
  temporary file is involved. The `url` must be `http:` on `127.0.0.1`,
  `localhost` or `[::1]` with an explicit port and no credentials, path, query
  or fragment, and the password must be 1–256 printable ASCII characters.
  Anything else is refused. This validates the URL text, not the identity of
  the listening service or the eventual socket peer; `localhost` relies on OS
  resolution. Packaged resolver/proxy behavior still needs network verification.
- **Quitting.** On macOS, quitting runs the same configured executable, checked the same way, with the fixed
  arguments `service status` and, when the person chose so, `service stop`. The renderer can only read and save
  the choice (`quit:settings`, `quit:save` with `ask`, `keep` or `quit`); it cannot stop the service.
- **Secrets.** The password is held in memory per target, sent only as HTTP
  Basic auth to that loopback origin, and never logged, stored or put in an
  error message. A 401 or connection failure drops it and rediscovers once.
- **Operations.** `SERVICE_OPERATIONS` is a fixed allowlist of method
  and path pairs (agents, skills, MCP servers, providers, models, session create/get/active, the child sessions of a
  recorded thread or of an open subagent (`parentID` only, to find a running subagent's session), message
  list (a subagent's, for the read-only subagent view, only when its parents lead to the thread named in the
  request; its live changes are passed on by `chat:watch-subagent` under the same check), prompt, interrupt, agent and model switch, permission and form
  list/reply (a subagent's found in the directory's pending lists and answered in its session only when its parents
  lead to the thread), the project's saved "Always allow" approvals (listed by the thread's folder; one is removed only when
  that list holds it), session update, deleting a session (only that of a recorded
  thread, when the person ticked it in the delete dialog), staging or clearing a revert, fork, compact, one-off text generation for a
  side chat, giving a new fork what was said in one, running a slash command of the session, reading the goal plugin's state, listing or cancelling the inbox items the service holds for a busy agent, changing their
  delivery, and listing, connecting and disconnecting MCP servers). The skill list (`GET /api/skill`)
  takes only the `location[directory]` query. OpenCode answers with each skill's full text and file path;
  the main process keeps the id, name and a one-line description and drops the rest, so neither reaches
  the renderer. A prompt can carry `skills` ids, but only ones the main process found by exact match in
  that same list; the renderer sends text only and has no field to name a skill. The `chat:regenerate-title` channel accepts only a
  recorded session ID and sends a fixed PATCH body `{ title: '' }`; the renderer cannot
  supply arbitrary update fields, paths or targets. The `chat:redo` channel likewise accepts only a
  recorded session ID and sends `DELETE /api/session/{sessionID}/revert` with no body, which
  undoes a revert OpenCode has staged. The `chat:revert` channel accepts only a recorded
  thread ID, a message ID matching `msg_` followed by at most 200 ID characters, and an optional
  boolean (`files`), and sends `POST /api/session/{sessionID}/revert/stage` with the body
  `{ messageID }`, or `{ messageID, files: false }` to leave the files alone. The agent is
  interrupted first, and a busy answer is retried for about ten seconds. The service itself
  restores the files from its own snapshot; MDE sends no paths or file contents, and the diff
  OpenCode answers with is reduced to paths, status and line counts before it reaches the
  renderer. The `chat:background-stop` channel accepts a thread ID and a bounded job ID. Before sending
  `POST /api/experimental/job/{jobID}/cancel?quiet=true`, main checks the current running jobs of the
  recorded thread and its descendants on its own service. Subagent jobs cannot be cancelled here.
  The `chat:discard-pending` channel accepts only a recorded thread ID and a message ID of the
  same `msg_` form, and sends `DELETE /api/session/{sessionID}/inbox/{inboxID}` with no body, which
  cancels a message the service has not yet delivered to the agent and does nothing for one it has. The
  held messages are read with `GET /api/session/{sessionID}/inbox`, whose answer is parsed down to the
  user's own messages; an ID that is not `msg_` form is dropped, so every message that is shown can be
  taken back. The `chat:set-delivery` channel accepts the same two IDs and a `delivery` from the fixed set
  `steer`, `queue`, and sends `PATCH /api/session/{sessionID}/inbox/{inboxID}` with the body
  `{ delivery }`; nothing else can be put in the body. `chat:send` returns the message as the service
  accepted it. Its payload may carry a `delivery` from the same fixed set (anything else is refused),
  which is added to the prompt body as the one extra field `delivery`; left out, nothing is sent. The
  `chat:side-ask` channel (a question of a `/btw` side chat) accepts only a recorded thread ID, the side chat's ID (up to
  200 characters, only ever compared with what MDE keeps), two optional message IDs and a `question` of
  ordinary prompt text: at most 100,000 characters, no control characters other than tab and line breaks,
  and not blank; any other field is refused. The main process, not the renderer, builds the prompt: it puts
  OpenCode's own side-question preamble (answer from what you already know; call no tools and take no
  actions) in front of the question and sends `POST /api/session/{sessionID}/generate` with the body
  `{ prompt }`, and `files` for the paths written after an `@` that the project really has, found as for a message, with a longer timeout than the service's other calls because it is a model call. The service
  writes nothing to the conversation for it. The answer is reduced to its text, stripped of control
  characters and cut at the chat text limit, and the renderer shows it with the same read-only Markdown as
  assistant messages (raw HTML stays off). The earlier questions and
  answers in the prompt are the ones MDE kept, not text the renderer sends. `chat:side-stop`, `chat:side-turns` and
  `chat:side-delete` take the same IDs and reach no service. The `chat:fork` channel accepts only a recorded thread ID, an optional side chat ID and an optional message ID
  of the same `msg_` form, and sends `POST /api/session/{sessionID}/fork` with the body
  `{ before }`, where `before` is that message ID or `null`. For a fork of the whole conversation the
  main process, not the renderer, decides what `before` is (see "Forking a thread" in
  `architecture.md`): it reads the session and the active list, and only while the agent is working
  it also reads pages of messages, keeping only the ID and text of the message the turn began with.
  OpenCode copies the messages and attachments inside the service, so the copy itself does not pass
  through MDE or the renderer, and the answer is reduced to the new session's ID, title and model.
  When the original has a permission mode, the main process gives the fork the same mode's rules with
  `PATCH /api/session/{sessionID}` (see `chat:permission-mode`).
  The `chat:permission-mode` channel accepts only a recorded thread ID and one of the fixed mode names
  (`default`, `read-only`, `ask`, `auto-edit`, `full`, `full-web-asks`), never rules: the main process turns the
  name into rules from the table in `src/shared/permission-modes.ts` and sends
  `PATCH /api/session/{sessionID}` with `{ permissions }` (an empty list for `default`). `chat:create` takes the
  same optional name and sends its rules with `POST /api/session`. A mode can loosen what the OpenCode
  configuration asks about or denies, so it is the person's choice in the composer and nothing else can set it:
  an agent that starts a thread through the MDE MCP cannot pass one. Such a thread takes the mode of the Inbox
  thread that asked for it (its own or a subagent's call, see "MDE MCP boundary"), and without one uses the
  configuration.
  The `chat:compact` channel accepts only a recorded thread ID and sends
  `POST /api/session/{sessionID}/compact` with the fixed body `{ delivery: 'queue' }`; the renderer cannot
  supply the delivery or any other field. OpenCode answers at once and summarizes in the background, so
  nothing in the answer is used beyond its success. The summary reaches MDE only as a note in the
  conversation, read like every message (text capped, control characters stripped), and a failure is shown
  by its message only, never the provider's response body, which can carry request headers. The
  message page also says whether the session inbox holds a compaction, which is a yes or no read from the
  inbox list that was already requested for the held messages.
  The `chat:goal` channel (read a thread's `/goal`) accepts only a recorded thread ID and sends the plugin's
  RPC, `POST /api/rpc/opencode.goal/get`, with the body `{ input: { sessionID } }`; the path is fixed and
  the renderer supplies nothing of it. The `chat:goal-set` channel accepts a recorded thread ID and either
  `action: 'set'` with an `objective`, or `action: 'pause'`, `'resume'` or `'clear'` and nothing else; a
  `set` may also carry the agent and model the composer shows, checked like those of `chat:send`. The
  objective is ordinary prompt text of at most 4,000 characters (OpenCode's limit), not blank and not one of
  the three action words, which OpenCode would read as that action (`goalObjectiveProblem`, applied in
  the renderer, the IPC validator and the service). The main process sends `POST
  /api/session/{sessionID}/command` with the body `{ name: 'goal', text }`: the command name is fixed to
  `goal`, so the renderer cannot run any other command of OpenCode's, and `text` is the objective or the
  action word. `chat:create` may carry `goal: true` (the validator accepts `true` or nothing) to start the
  new thread with that same fixed command instead of a prompt; its `text` is then the objective, checked by
  `goalObjectiveProblem` in the service before the session is made, and attachments are refused with it. The answers are read strictly: a goal is kept only with a known status, bounded counts and
  an ID of the usual form, its objective and reason are capped and stripped of control characters, and the
  `rpc.opencode.goal.changed` event is passed on only when it parses the same way. The goal's text reaches the
  renderer as plain text (the objective, the reviewer's reason) or as a note in the conversation, never as
  HTML.
  The MCP list (`GET /api/mcp`) takes only the `location[directory]` query. OpenCode's answer also says
  how each server is started or reached; the main process keeps a server's name, an optional title, its
  state and a short error, and drops everything else (commands, URLs, headers, environment), so none of it
  reaches the renderer. The error is cut to one line of at most 300 characters, with credentials in URLs,
  query strings, `Bearer` tokens, `key=`, `token=`, `secret=` and `password=` values, long opaque tokens
  and home-directory paths taken out (`redactMcpError`). A server whose name could not be put in a URL
  safely is not listed. The `chat:mcp` channel accepts exactly one of a folder ID and a thread ID. The
  `chat:mcp-set` channel adds a server name (1–200 characters, no control characters, not only dots) and
  a boolean, and sends `POST /api/experimental/mcp/{server}/connect` or `/disconnect` with no body. The
  main process acts only on a name OpenCode lists at that moment (exact match) and refuses a server that
  needs a sign-in or whose state is unknown, so a connect cannot start a sign-in flow on the machine
  running OpenCode; the renderer cannot add, change or remove a server, and these channels write no
  configuration file (the change lasts until OpenCode restarts). The name is percent-encoded as a path segment, and a
  name made only of dots is refused because `fetch` would normalise it out of the path.
  Path parameters must match `ses_`, `per_` or `frm_` ID patterns (an MCP server name, the rule above),
  only the query keys `limit`, `order`, `cursor` and `location[directory]` are
  allowed, request bodies are capped at 1 MB, responses at 16 MB, and each
  request times out after 30 seconds. Redirects are rejected.
- **Permission approvals.** A card shows a request whole: every target (up to 200 of up to 32 KiB) and every
  pattern Always allow would save (up to 500 of up to 4 KiB), nothing cut. Control, zero-width, bidi, tag and
  variation characters are shown as marked `U+XXXX` codes, with a warning, instead of being refused; line breaks
  and tabs in targets show as they are. Only targets MDE cannot read (not text, blank, or past the limits)
  leave just Reject; a save list it cannot read turns off Always allow alone, so Allow once still works. The
  request's message only explains it and never blocks an answer: past 32 KiB it is cut, and the card says so.
  `parsePermissions` gives each request a `revision`, a SHA-256 of what the card shows (action, targets, save
  patterns, message). The card sends the revision it showed when clicked (not the store's copy, which may be
  newer); main re-reads the request immediately before sending the approval and refuses one whose revision
  does not match, and the renderer reads the requests again so the card shows the current one. When an open
  card's request changes, the card says so for as long as it stays open and holds Allow once and Always allow
  off for 1.5 s, so a click already on its way cannot approve what was on screen too briefly to read; Reject
  stays available. OpenCode takes the reply in a separate call after that check and checks no revision
  itself, so a request changed between the two would still be approved: only OpenCode keeping request IDs
  immutable closes that gap (not observed to happen, not verified either way).
- **Event streams.** SSE limits count full multiline UTF-8 events and cancel
  oversized streams. Aggregate resource budgets remain an open hardening area.
- **Responses.** Every response and event is parsed into MDE's own types; unknown
  fields are dropped, tool input and output are cut at 64 KB, and control
  characters are stripped. Subagent model labels use validated child session IDs from the parent
  conversation's tool metadata or result/error wrapper. Main reads the child session from the same
  service, verifies its ID and parent ID, and forwards only its selected model. These optional reads
  time out after two seconds and run at most four at once. Model and agent selection events for a
  verified child refresh its subscribed parent; no child transcript is read or recorded.
  Other events for sessions the Inbox does not already hold
  are ignored; another exception is an MCP server change (`mcp.status.changed`, `mcp.tools.changed`), which
  names no session and only tells the renderer to read the server list again. Assistant replies and reasoning share the read-only Markdown renderer:
  only registered schema nodes and attributes are rendered, with no arbitrary HTML,
  scripts, embedded frames or remote images. A reply's `![alt](https://…)` is never loaded: it is a card that
  only offers the address to the system browser. Its `![alt](path)` of a file in the thread's folder is read with
  `files.image` (below). Links open only for HTTP(S) URLs and
  go through the same main-process URL validator as other external links.

Adding an Inbox folder
resolves and validates its target-native path before storing the folder.

The Inbox message input is a plain-text CodeMirror editor with decorations for Markdown bullet
markers. It never renders prompt HTML, links or image embeds. Text paste reads only `text/plain`;
clipboard images follow the existing attachment boundary. Drafts and sent prompts remain plain
Markdown, including text that is outside the supported formatting.

Draft keys are validated as `thread:ses_…` or `draft:drf_…` (letters, digits, `-` and `_`, at most
64 characters for a draft id), so an id never becomes a path: attachment copies have opaque names
and the draft index is one file. A draft's `folderId` must look like a folder id and, when a change
names it, be a folder in the Inbox. A draft request may also carry `choice`, which takes only an
`agent` id, a `model` reference and a `worktree` of `{ base, branch? }` (strings of at most 256
characters without controls, no other key anywhere). The branch is not held to Git's branch-name rules
there, since it is saved while it is typed; `chat:create` checks it as before and the main process
again when the worktree is made. `chat:drafts` takes no payload and returns text previews cut at
300 characters and the saved choices, no file contents, plus the ids of threads with an unsent message
(never their text).

### Inbox attachment boundary

`chat:draft` is a fixed, validated union of draft load/text/prepend/add/tree/remove/clear/flush operations.
Keys name an existing Inbox thread or folder. Binary uploads are bounded Uint8Arrays; generated
IDs reference only files owned by that draft. Original filenames are stored as text and never form a path.
Sidebar sources resolve through known sessions/folders and bounded regular-file reads with
real-path containment checks, including in WSL. Renderer payloads cannot supply service URLs,
file URLs, shell commands, or storage paths. Attachment contents are never logged.

Drafts and the bytes of their files are in MDE's database, which has private permissions on POSIX
systems. They are not encrypted. Generated thumbnails are raster data URLs, made
only of a picture whose header gives at most 50 million pixels, checked before decoding;
remote image URLs and attachment HTML are never rendered.

Pictures shown in full (the image viewer, the file viewer, reply cards) cross IPC as raw bytes:
`files:image` (a rooted relative path, read with the viewer's containment checks) and `chat:image` (a
draft's attachment ID, or a message of the thread or one of its subagents and a place in it, read again
from OpenCode). Both check the bytes in the main process (`checkImage`): a PNG, JPEG, GIF, WebP, BMP or
SVG by content, at most 20 MiB, and a raster size from the header within 50 million pixels, before the
renderer decodes anything. The renderer shows them as its own `blob:` URLs; the CSP's `img-src` is
`'self' data: blob:`, still with no web origin. SVGs are only ever drawn as `<img>`, which runs no
script and loads no reference. Copying a picture sends PNG bytes over `clipboard:write-image`, which the
main process checks the same way before writing it with Electron's clipboard. Renderer isolation is
unchanged. Prompt and history size allowances are restricted to the relevant fixed
OpenCode operations; oversized history responses retry with smaller pages, never unbounded reads.

### Git execution boundary

Automatic status queries, diffs, branch discovery and worktree operations treat
repository configuration as untrusted input. Native and WSL Git runners apply
the same policy:

- All transport protocols are denied with an empty `GIT_ALLOW_PROTOCOL`, even if
  repository configuration explicitly allows a protocol or remote helper.
  `GIT_NO_LAZY_FETCH=1` also disables on-demand fetching on supporting Git versions.
  Missing local objects produce an error; MDE does not fetch them.
- Before each status, diff or converting worktree operation, main reads effective
  filter key names, including global/system, conditional includes and per-worktree
  settings. Bounded command-line overrides empty every configured driver's clean,
  smudge and process command. No filter command values are passed to the UI or logged.
  `GIT_CONFIG` is removed so it cannot redirect only the configuration probe.
- In WSL, the commands of one reading run in a single `wsl.exe` round trip, started by a fixed
  bash script (`src/main/git-batch.ts`) under the same `/usr/bin/env` policy. Repository data
  (paths, commit names) reaches the script only as positional arguments, never as script text.
  The script applies the same safety options to every command and makes the same filter probe,
  once for the round trip and before its commands, with the same limits; a driver name it cannot
  pass safely stops the batch with an error. Results are separated by a boundary that is random
  for each batch, so file contents cannot forge the end of a result.
- Read operations compare unfiltered content. Worktree checkout/removal requires
  a selected configured filter to succeed while its commands are disabled, so Git
  refuses that operation instead of silently producing an incomplete checkout.
  Manage filter-dependent worktrees in a terminal and add their folders to Inbox.
- New worktrees are registered with `--no-checkout`, then populated through a
  guarded reset in that new worktree. This inspects settings for the new branch
  before conversion; the original branch's configuration is insufficient.
  Removal also inspects the target worktree's settings before its cleanliness check.
- Branch discovery uses repository/ref metadata only. Local and cached
  remote-tracking branches remain available without scanning files or fetching
  objects. The Git graph (a thread's or a terminal's) reads history the same way (`log`,
  `for-each-ref`, `diff-tree` without external diff or textconv), and `git:commit`
  accepts only a full 40- or 64-digit object name. `git:commit-diff` also takes a
  path, which must be one of the files that commit changed. The `git:*` graph channels take
  either an Inbox thread ID or a terminal ID (exactly one, never a path); a terminal
  resolves to its live current directory, verified on disk like its Git chip's.
- The Inbox `@` picker asks `git check-ignore` (with `core.quotePath=false`, through the same hardened
  runner) which entries of a listed folder Git ignores. The paths are the ones OpenCode's
  `/api/fs/list` returned for a folder that passed `isMentionablePath` (relative, no `..`), passed
  after `--`, and the folder or thread is named by its ID, never by a path from the renderer.
- **User-started fetch.** `git:fetch` (a thread, terminal or Inbox folder ID, nothing else; the
  folder is resolved by `InboxChatService.fileRoot`, never a path from the renderer) is the one call
  allowed to reach the network, and the renderer sends it only from the Git graph's Fetch
  button and the Fetch button of the new-thread worktree branch picker. It uses a separate runner, `createGitFetchRunner`, with `GIT_ALLOW_PROTOCOL` set to
  `file:git:http:https:ssh` (remote helpers such as `ext::` stay denied), hooks and fsmonitor
  disabled, askpass and terminal prompts off, and no submodule recursion or automatic
  maintenance. It keeps the person's credential helper and SSH command so they can sign in, so
  it first lists configuration with `--show-scope --includes` and refuses when a `local` or
  `worktree` scope (including files those include) sets `credential.helper` or
  `credential.<url>.helper`, `core.sshCommand`, `core.gitProxy`, `core.alternateRefsCommand`, or a remote's `uploadpack`,
  `receivepack` or `vcs`. Global, system and environment settings are the person's own. The
  command is fixed (`fetch --all --prune --no-recurse-submodules`); the renderer chooses no
  remote, refspec or URL. Error text shown in the UI keeps Git's `fatal:`/`error:` lines with
  URL credentials and control characters removed. A real-Git test fetches over `file://`,
  refuses a planted `remote.origin.uploadpack` without running it, and fails an `ext::` remote
  without running it. Submodule recursion/diffs and automatic maintenance are disabled
  in MDE-owned calls to avoid child operations with another execution context.

Real-Git regression fixtures cover info attributes, local/global/included/worktree
filters, long-running process filters, branch-conditional checkout/removal,
missing objects, a loopback HTTP recorder and a planted remote helper. They also
verify ordinary checkout, built-in line-ending conversion and branch listing
with missing blobs. Filter settings are re-read rather than cached; these
separate subprocesses do not establish atomicity against concurrent malicious
rewriting of Git configuration. Such mutation remains a filesystem trust limit.
Native Windows/WSL and macOS packaged acceptance is required; OS network
mounts and login-shell startup need separate attribution.

### Inbox worktree boundary

An Inbox thread can run in a Git worktree MDE creates, which is the only place MDE changes a
repository. `chat:create` accepts an optional `worktree: { base, branch? }`, where `base` is a string
of at most 256 characters without controls and `branch` is an optional name for the new branch; the
object takes no other key, so the renderer cannot name a path, a remote or a command.

- **The base is matched, never trusted.** The main process lists the refs with
  `git for-each-ref` and accepts `base` only if it equals the displayed name of one of them, so a
  string such as `--force`, `HEAD`, `../x` or a ref that does not exist never reaches a
  creating command. The start point is passed as the full refname (`refs/heads/…` or
  `refs/remotes/…`), which cannot be read as a tag, a path or an option.
- **Paths are generated; a branch name is generated or validated.** The worktree is
  `<home>/.mde/worktrees/<folder name>-<folder id>/<id>`, where `<id>` is eight random hex digits and
  the folder name is reduced to letters, digits, `.`, `_` and `-`; no user text reaches a path. The
  branch is `mde/<id>` unless the person typed a name. A typed name must pass
  `worktreeBranchProblem` (`src/shared/worktree-branch.ts`): at most 100 characters of plain ASCII
  letters, digits and `. _ - / +`, with Git's own branch-name rules and no leading `-`, so it
  cannot be read as an option. The IPC validator applies that function, the main process applies it
  again with a readable message, and Git validates the name a third time. The name must not exist as
  a local branch (listed and checked with `git show-ref`) and must not sit inside or on top of one,
  so an existing branch is never reused. The cleanup after a failed start deletes the branch only
  because the name was checked to be free first, and never after a clash.
  The home directory comes from the folder's own target (`os.homedir()` on macOS, the distro's
  login-shell `$HOME` on Windows) and must be a plain absolute path.
- **No shell.** Arguments are a fixed array with `--` before the positional operands. WSL commands
  run through `wsl.exe -e` direct execution, like every other WSL command.
- **Git safety overrides, longer clock.** Both runners deny remote transports and automatic
  lazy fetching, disable hooks/fsmonitor/credential helpers, and inspect all effective configured
  filter drivers before converting operations (see "Git execution boundary"). Built-in
  text/eol/ident conversion remains enabled. A checkout that selects a configured external filter
  is refused, with an explanation to manage that worktree in a terminal. An unrelated globally
  installed filter does not prevent an ordinary checkout. Conversion begins only after
  `worktree add --no-checkout`, through a guarded reset in the new branch's own context.
- **Removal is conservative.** `inbox:remove` with `removeWorktree` acts only on a thread MDE
  recorded with a worktree, whose root is a plain absolute path inside `<home>/.mde/worktrees/` and
  contains the thread's directory, and only when no other thread uses that root. It runs
  `git worktree remove` without `--force` from the recorded repository, so uncommitted changes
  make Git refuse and the refusal is shown; the branch is kept. The renderer can request
  removal only for a thread ID, never for a path.
- **Deleting a worktree names a root, which main must find itself.** `inbox:worktrees` takes no
  payload. `inbox:worktree-remove` takes `{ target, root, force?, deleteBranch? }`: an OpenCode target
  (`native`, or `wsl` with a distro name) and a path, with optional booleans and no other key. Main
  lists the worktrees again from its own records and from `git worktree list` in the projects' folders,
  and acts only when that listing has this root for this target, inside `<home>/.mde/worktrees/`. It
  refuses while a thread in it is working or waiting for an answer. `--force` (losing uncommitted
  changes) and `git branch -D -- ‹branch›` happen only when the request asks; the branch is the one Git
  lists as checked out in that worktree (or MDE's record when the folder is gone), never a name from
  the renderer. The threads that ran in it are marked read-only, and main refuses every request that
  would run something in their directory again.
- **Failed starts clean up after themselves.** A worktree whose session could not be created is
  removed with `--force` together with its branch, which is safe because nothing has run in it;
  cleanup errors are swallowed and the original error is reported.

- **Worktree folders are listed by main, never by the renderer.** A new worktree is added to the
  Inbox folders only after its thread was recorded, with the same record the thread carries; no
  channel takes a worktree record from the renderer. A thread started in such a folder copies the
  folder's record, so removal later passes the same checks, and a `worktree` request for a worktree
  folder is refused so a worktree is never cut from another.
- **Removal drops the entry.** `inbox:remove` with `removeWorktree` that succeeds also removes the
  folders recorded for that root; if Git refuses, nothing is dropped. Drafts written for such a
  folder are kept and open in another folder.

The database stores the worktree record (the repository directory, the root, the branch and the
base) on the thread and on the folder entry, and is validated on load like every other field; a
malformed record on a folder is dropped and the folder stays.

### WSL resource meter boundary

The meter under the thread list (see **WSL resource meter** in `docs/architecture.md`) has one channel,
`wsl:resources-watch`, whose only value is a boolean: on or off. The renderer names no distro, path or
command. The main process picks a running WSL 2 distro itself and runs a constant script through
`wsl.exe -e sh -c`, into which no outside value is placed; it reads the `cpu` lines of `/proc/stat` and
four lines of `/proc/meminfo`, both readable by any user. What reaches the window is numbers and the
distro's name. Output that does not parse as a reading is dropped, and the loop is stopped if it writes
a megabyte without completing one.

### WSL folder browser boundary

The Windows file dialog cannot show a WSL distro's own filesystem, so choosing a WSL folder uses a
browser built into MDE (the Add folder dialog of the Inbox). It is backed
by one read-only channel, `path:list-wsl-directories`, which takes a distro name, an optional
absolute Linux path and a flag for hidden folders.

- **Names only.** The reply is the folder names directly inside one folder: no file names, no file
  content, and nothing is created, changed or opened. Names that are not plain path text (a
  backslash or a control character) are left out, and a listing is cut off after 1,000 folders.
- **Validated in both places.** The IPC validator accepts the distro by the same pattern as the other
  path channels and rejects a path with controls or over the path limit. The main process then
  requires `isPlainAbsolutePath` (absolute, no backslash, no control character, no `.` or `..`
  segment), and refuses to run outside Windows.
- **No shell.** The distro runs `find -L <path> -mindepth 1 -maxdepth 1 -printf …` through
  `wsl.exe -e`, so the path is one argument that cannot be parsed as syntax and, being absolute,
  cannot be read as an option. Without a path the start is the distro's login-shell `$HOME`.
- **Same reach as a file dialog.** The renderer can list any folder the distro user can read, as the
  system file dialog could. A folder chosen here is only text in the form field: it is validated and
  canonicalized again by `path:resolve` and `path:validate` and by the add handlers before anything
  is stored or run.

### OpenCode configuration boundary

The **OpenCode configuration** editor changes OpenCode's own global file, so it is the one place MDE writes
outside its own stores and outside a project checkout. It is limited to three things: permission rules,
OpenAI-compatible providers and `provider.use` deny policies (disabled providers), in OpenCode 2's own keys
(`permissions`, `providers`, `policies`). The code is in `src/main/opencode/config/`.

- **The renderer names no path.** It sends `native` or `wsl` plus a distro. The main process accepts `wsl`
  only on Windows, with a distro name that `wsl.exe -l` lists, and `native` only elsewhere. The folder is
  worked out where OpenCode runs (`OPENCODE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/opencode`, else
  `~/.config/opencode`; in the distro through its login shell). The WSL value checker currently
  requires an absolute prefix and rejects NUL/newlines, but does not apply the stricter plain-path
  rules to every value before UNC translation; backslashes and dot segments need hardening.
  The file is `opencode.jsonc`, else `opencode.json`, else a new `opencode.jsonc`. In a distro it is
  reached as `\\wsl.localhost\<distro>\...`.
- **Size and type.** A file over 1 MiB or one that is not a regular file is refused. The target of a
  symbolic link is edited in place (`realpath` first; for WSL, `realpath` run in the distro) so a file
  managed by dotfiles is not replaced by a regular one.
- **Edits are surgical and checked.** `jsonc-parser` locates things and `jsonc-edit.ts` changes only the
  entries being added, replaced or removed. Comments, other keys, foreign providers, other policies,
  legacy keys (`permission`, `provider`, `disabled_providers`, `enabled_providers`), indentation, line
  endings and a byte order mark are kept. Every result is parsed again before it is written; if an edit
  would leave invalid JSON (OpenCode ignores such a file without a message), nothing is written. A
  provider id that collides with a provider the editor does not manage is refused rather than merged.
  A file that is not valid JSONC is shown as such and never changed.
- **Lost updates are refused.** The snapshot carries a SHA-256 of the file text (`absent` when there is no
  file). Save reads the file again, refuses if the hash differs, then applies the draft to the fresh
  text. Saves are serialized.
- **Atomic replacement and modes.** The text goes to a temporary file in the same folder (mode of the existing
  file, `0600` for a new one), is flushed and renamed over the target. Cleanup is attempted after
  rename failure, but earlier write failures or a crash can leave a temporary copy. Creation uses a
  predictable time/PID name without exclusive creation and relies on the containing directory's
  access controls. Nothing is intentionally backed up by MDE.
- **No secrets are asked for or written.** A provider's key is the name of an environment variable
  (`env: [NAME]`), validated as such; a base URL with a user name or password is refused. Keys already in
  the file stay where they are, are not sent to the renderer as part of the draft, and the Source preview
  parses JSONC and uses source offsets to replace complete values under decoded secret-looking
  keys with `(hidden)`, including arrays and objects. Comments outside redacted values and unrelated
  formatting remain intact. Env/file string references remain visible. Invalid JSONC has no
  content preview. Unknown-name secrets and unrelated comments are still outside this heuristic;
  the preview is not a fully sanitized artifact for sharing.
- **No new network access.** Listing providers uses the existing local service client. After a save the
  main process only drops its cached model list; OpenCode reloads the file by itself.
- **Reach.** Script already running in the renderer could change these three settings, including
  allowing every tool without asking (`permissions`). That is the same class of authority as writing to a
  terminal through `pty:write`, and is recorded for the same reason as the clipboard note above.

Regression coverage: `test/opencode-config-edit.test.ts`, `test/jsonc-edit.test.ts` (exact-output tests and
a seeded fuzz that parses every result), `test/opencode-config-files.test.ts` (real temporary directories,
symbolic links, modes, conflicts, WSL paths), `test/ipc-opencode-config.test.ts` and the validator cases in
`test/ipc-validation.test.ts`.

### Inbox automations

An automation starts a thread without a person at the box, so what it can hold is kept to what the New thread
page can send. `automations:save` is validated like `chat:create` (a name of at most 80 characters, folder ID, agent ID, model reference,
prompt text, permission mode, worktree base), takes no attachments and no branch name, and its schedule must
pass `isAutomationSchedule` (an interval of 5 minutes to 28 days, or a time of day with distinct days of the
week); the other channels take only an `aut_…` ID. The main process checks the same fields again when it
saves and when it reads them back, drops entries that fail, and keeps at most 100. A run goes
through `InboxChatService.create`, the same path and checks as a thread started by hand; nothing else can be
scheduled, and neither agents nor the MDE MCP can create or change automations. The scheduler starts at most
one thread per automation per look, moves the next run past now and writes the file before starting, and
leaves a run out while the previous run's thread is still working, so a missed stretch or a short interval
cannot start a pile of agents.

### Sandbox boundary

Sandbox threads (`src/main/sandbox/`, `sandbox/gate/`, `sandbox/proxy/`) are meant to keep a project's code from leaving the computer
through the agent, while it still reaches the model it needs. The boundary is this computer, not the container:
MDE itself reads the sandbox's changes, files, Git history and terminal output to show them, and Bring back copies
one branch into the project, but none of that leaves the computer. Version 1 supports sandboxes only in WSL on
Windows; on macOS MDE refuses to create one, and on native Linux the Inbox is off. It uses plain Docker (runc); the
container isolation itself is Docker's. What MDE adds:

- **No network.** The agent's container shares the network of the web helper, which has `--network none`: only
  loopback, no route, no DNS server and nothing of the host's settings. The model helper is the only other part in it.
  The agent runs as uid 1000 with all capabilities dropped, `no-new-privileges`, and pid, memory and CPU limits. Its root
  is not read-only, so toolchains can write their caches where the image allows (a uid-1000 user still cannot change
  files owned by root). It is not a boundary against data leaving: that is the network's job. No host folder is
  mounted: the code goes in as a Git bundle of one branch.
- **System call filter.** Some sockets need no network of their own; VSOCK reaches the host of WSL's virtual machine.
  Docker's seccomp filter blocks them, so a sandbox does not start when Docker runs without it. The live test tries
  raw, packet, Bluetooth and VSOCK sockets from inside.
- **Docker on this computer only.** The `docker` command follows `DOCKER_HOST` and the current context, which can
  name another machine. Before a sandbox is made, MDE reads the endpoint afresh (`docker context inspect`) and accepts
  only a Unix socket, a Windows named pipe or TCP to a loopback address (`dockerEndpointProblem`). This happens before
  it reads the project or builds anything. The endpoint is saved with the sandbox, and every later command, including
  terminals, exports and deletion, names it with `docker --host`, so a context switch cannot redirect them. A saved
  endpoint is checked again at each use.
- **Container identity and isolation.** MDE builds the gate's image from its bundled binaries and a scratch Dockerfile
  and makes the containers with the full image ID from that build and pulling disabled. Before every start and every
  new link to the gate it compares the containers' IDs and image with its record. It also checks what makes them safe:
  each container's network, dropped capabilities, no published ports or devices, and that each sees only its own
  volumes (`isolationProblem`). On a mismatch nothing starts and no rule or key is sent. Bring back works without them.
  This assumes a trusted local Docker daemon, MDE installation, build toolchain and sandbox records.
  Review the Go version in CI and the fallback builder digest in `scripts/build-sandbox-proxy.mjs`, and the compiler
  in `sandbox/gate/compiler.Dockerfile`, separately from npm advisories. Local builds use Go on PATH when available.
- **The gate decides.** Only the gate's container has a network (SPARK, `FROM scratch`, uid 65534, read-only, no
  capabilities), and it listens on none of its addresses. That it keeps the rules in this list is proved for every
  input, except for the few functions that make the system calls (see
  [sandbox-verification.md](sandbox-verification.md)). Linux, Docker, the compiler, the DNS server and MDE itself are
  trusted. The helpers and the control link reach it through one socket file each, in volumes the agent's container
  does not have. Deny rules win, also for model endpoints, then allow rules, and anything else is held until the
  person answers or the time runs out (then refused). A name is looked up only once the connection is allowed, since
  the lookup already sends it out. The gate refuses loopback, private, link-local, CGNAT, multicast and other special
  ranges unless the rule says `private`, IPv6 forms that carry such an IPv4 address (NAT64, 6to4) included. A few old
  IPv6 ranges, such as `fec0::/10`, count as public. It refuses a name with any local answer, and dials exactly the
  address it checked. Rules go by the name asked for: denying a host does not deny its IP address, which still needs
  its own permission. It asks the DNS server for exactly the allowed name; a short name is not completed with a search
  domain. HTTPS is tunnelled, not decrypted, so a rule is a host and port. With an upstream proxy the gate writes the
  tunnel request itself, for `http://` as well, so a faulty helper cannot name another host; that proxy then looks the
  name up, and its answer is not checked. An optional upload limit counts everything sent, headers, TLS and proxy
  setup included, and nothing is sent beyond it. Restarting the gate resets the total.
- **Network warnings.** Both allow-list editors and the approval cards remind users that any allowed
  destination can receive sandbox data. They highlight known upload services and flag broad wildcard
  rules separately. The list is advisory. Unlisted hosts can also receive data, and the warnings do
  not change how the gate enforces rules.
- **Keys stay out.** Endpoint keys and the upstream proxy password are stored encrypted with `safeStorage` in MDE's database
  and never returned over IPC. The model keys go only to the model helper, the proxy password only to the gate, both
  through pipes and kept in memory only. The gate drops the password when it is blocked or MDE is silent for 30 seconds.
  The model helper keeps the keys until it stops, but cannot send them while the gate permits nothing. The helper's
  socket for them is in its own container's memory. The agent holds a placeholder,
  and the broker drops `Authorization`, `Api-Key`, `X-Api-Key`, `Proxy-Authorization` and cookies before adding the
  real key. The broker only reaches the configured base URLs, and it adds the key on its own only to inference
  calls (chat and text completions, responses, embeddings, model lists). Any other call, such as files, batches,
  key management or a gateway's admin routes, requires Allow once. Even when the call details are incomplete,
  broker questions keep the API-key warning. Main accepts only Allow once or Deny for these questions.
  The hosts of those URLs are reserved for the broker:
  allow rules do not open a direct connection to them, so nothing in the sandbox can use a key of its own to send
  the code to another account. Only the sandbox's Direct model access switch lifts that, which the person turns on
  in the sandbox menu or by accepting a red warning card. MDE cannot tell who started a connection. Main retains a saved key only for the same
  provider ID and normalized base URL, including its path. It retains a proxy password only for the same
  proxy origin and case-sensitive user name. A change clears the old credential unless the user supplies a
  replacement. Main checks these destinations and identities again when building the rules.
  The upstream proxy sees only tunnels. Inside one, a model endpoint with an `http://` address still gets the key and the
  request unencrypted.
- **Draft destinations.** The renderer blocks sending while the selected sandbox is unresolved. The main
  process validates the draft target over IPC and rejects thread creation when the requested project or
  sandbox differs from a saved sandbox choice. An unreadable sandbox selection requires a new choice.
- **Network rule changes.** MDE waits for the gate to confirm each new set of rules. If that fails, MDE requests an
  immediate block, warns about unconfirmed enforcement and retries. When the link is gone, the previous rules may
  remain active until the gate has heard nothing for 30 seconds. It then drops the rules, closes all connections and
  refuses open questions. Rules the gate cannot read end the old ones as well.
- **No open ports.** Nothing of a sandbox listens on this computer or on the gate's network. MDE uses pipes of Docker
  commands. The control link's container has no network, and only it can reach the gate's control socket. OpenCode still
  needs its random password, which is in the sandbox's record in MDE's database, as plain text; the agent knows it.
- **Generated files.** URLs, image names and mirrors in the settings are refused when they contain whitespace,
  quotes, `$`, backticks or backslashes before they go into a Dockerfile or `settings.xml`; the build proxy is passed
  as a build argument and not kept in the image. Image recipes never add Dockerfile text of their own. Package names,
  variable names and file paths are checked against strict patterns. Variable values cannot contain control
  characters, and they are written double-quoted with `\` and `"` escaped. File contents go in as base64. The build
  runs as root in Docker's builder, like the built-in stacks. A recipe chooses what software is in the image, not
  what the sandbox may reach.
- **Bringing work back** uses the saved local image without pulling or starting OpenCode. A temporary helper
  runs Git as UID 1000 with networking disabled, all capabilities dropped and no host mounts. It mounts the
  workspace and, if present, the sandbox home read-only for Git configuration. On the host, Git unpacks the bundle
  (`bundle unbundle`, under MDE's hardened Git environment) and moves one branch, which MDE named itself. It moves
  that branch only while no worktree has it checked out and it is still at the commit the last Bring back left
  (`git update-ref` with the expected value, so a commit landing in between also fails). Otherwise the project is
  left as it was and MDE offers a new `<branch>-<n>`.
- **Changes, Git graph and Files** run Git and the file listing and reading inside the agent container (`docker exec` as uid 1000), not on the host: the
  checkout's configuration and hooks are the agent's, so they stay in the container. MDE passes its hardened Git
  options and environment there as well, reads files with the same containment checks as in WSL (no link out of
  the folder), and treats the output like any repository's. Fetch is refused there.
- **A terminal in a sandbox** is `docker exec` into the agent container as uid 1000, named by an Inbox terminal pane
  key that main parses itself (`@shared/sandbox-terminal`); only a sandbox MDE has a record of is
  accepted. The shell has the agent's network rules. Folders it reports are ignored, so its
  output cannot point MDE's host-side Git, Files or folder buttons at a host path. A clipboard write it asks for
  (OSC 52) always needs the person's approval, whatever the OSC 52 setting, and Inbox terminal panes cannot be
  dropped into a sandbox thread's message box, since nothing in the sandbox could read them.
- **No host integrations.** A sandbox has no MDE MCP bridge, so its agent cannot start threads, open terminals or
  read terminals on the host, and agents elsewhere cannot start threads in a sandbox.
- **Known limits.** Data can still leave through anything allowed (a model endpoint included), and allowing hosts
  anyone can upload to (GitHub, package registries) opens such a channel; the settings and the question cards warn
  about the common ones. A container escape through the kernel is not covered by v1; stronger runtimes are planned.

### Tool reviewer boundary

The "Auto (reviewed)" permission mode lets a model approve an agent's actions, so the reviewer is built to fail
towards asking. OpenCode is given the "Ask first" rules for such a thread; the main process holds each
`permission.asked` back (the thread is not marked as needing input yet), reads the request from OpenCode's list, and
judges it (`src/main/inbox/tool-reviewer.ts`, `review-gate.ts`):

- **It can only approve or leave the request to the person.** It never rejects. Approving goes through
  `replyPermission` with the revision it read, so a request that changed since is not approved, and only ever
  "once": the reviewer never saves an approval for the project.
- **Without a reviewer the mode is "Ask first".** No URL and model, a key that cannot be decrypted, a timeout
  (20 s per attempt through the response body), an HTTP error, a redirect, an answer that is not exactly `{verdict, risk, reason}` with known values: the
  request is shown as usual with the reason it was not reviewed. Only `allow` at low risk (or medium, when the person
  turned that switch off) approves.
- **Incomplete requests require manual review.** If MDE cannot read all targets or “Always allow” patterns,
  `ReviewGate` skips both the local rules and the model.
- **Fixed rules first.** MDE checks command syntax and paths for routine reads, edits and heredoc file writes.
  You can disable individual approval rules or enable model review of all routine actions. Rules that ask for
  confirmation stay active. When a request matches one of these rules (for example, a force-push or an edit
  to a Git hook), MDE asks the person without contacting the model. These checks cover specific patterns and
  cannot detect every dangerous command or sensitive file.
- **Size limits apply when calling the model.** Local rules can approve a large edit or a recognized heredoc
  write based on its destination without judging the contents. For actions needing model review, `actionDetails`
  checks the JSON lengths of targets and metadata (12,000 characters each) and “Always allow” patterns (500).
  Exceeding any limit leaves the decision to the person without sending a partial action.
- **Reviewer input can contain sensitive or untrusted text.** The prompt includes the project folder, up to
  three recent user messages (1,500 characters each, excluding synthetic messages), and the action, including
  OpenCode's metadata. MDE does not append assistant replies or tool output separately. Commands, patches and
  tool inputs can themselves quote such material. The fixed instructions mark these inputs as data, but they
  can still influence the model. Draft tests take only a sample ID and policy settings over IPC and use the
  saved provider. A sample is never executed.
- **The person stays in charge.** While a request is reviewed its card says so and can be answered; the review then
  gives way (`permission.replied` settles it). A request that arrived while MDE was not listening is shown
  unreviewed. Let-through calls are marked on their tool rows with the reason.
- **Leaving the mode takes effect at once.** Choosing another mode stops the thread's running reviews (its
  subagents' too) before OpenCode is told: nothing more is sent to the reviewer and no late answer approves anything,
  also when the thread returns to the mode. Those requests stay open for the person. Only an approval already sent
  to OpenCode still stands.
- **A deleted thread is not reviewed.** Deleting it stops its running reviews: no request or retry goes to the
  reviewer and no late answer approves anything. The same goes for a thread that drops out as the oldest beyond the
  Inbox's limit; both delete its kept decisions. A review whose thread is no longer in the Inbox is refused before
  sending, as MDE can no longer tell which sandbox would have to allow and count it.
- **Kept decisions are history, never permissions.** Who approved or rejected each call is saved per thread
  (`review-history.ts`), written only by main and read strictly, so the row marks
  survive a restart. Nothing reads these records to answer a request: a changed or planted record can only change what a
  row says, never what an agent may do. Lasting approvals remain OpenCode's own "Always allow". The record identifies
  the call by ID. The reason (up to 300 characters) can quote a command, file content or user message.
- **Sandbox threads stay inside their sandbox's boundary.** MDE sends review requests from the host, past the
  sandbox's gate, and the action's text (a command, a patch) comes from the agent. So for a sandbox thread the
  reviewer must be on the host of one of the sandbox's model endpoints, which already sees what the sandbox sends.
  Main refuses "Auto (reviewed)" otherwise when a thread is created or its mode changes. Before every request it
  asks the sandbox's gate, which allows it only to one of the sandbox's model hosts and within the upload
  limit, counts the bytes and logs the call as `reviewer`. A refusal, including a sandbox whose policy was
  revoked, leaves the request to the person with the reason. This check at send time also covers forks and a
  reviewer setting changed after a thread began.
- **The key stays in main.** It is stored encrypted with `safeStorage`, sent only as the
  `Authorization` header to the configured endpoint, and never returned over IPC: `tool-reviewer:settings` says only
  whether one is saved. Saving a different scheme, host or port, or clearing the endpoint, removes the old key.
  The endpoint must be https, or http on `localhost`, `127.0.0.1` or `[::1]`, with no
  credentials, query or fragment in the URL.

### MDE browser boundary

The Browser tab of the Inbox sidebar shows web apps under development. It ships the Chromium of MDE's Electron,
which can be older than a current browser, so the boundary is what it loads rather than how new it is.

- **Off by default.** The browser exists only after the person enables it in Settings → Browser (`enabled` in
  its setting). While it is off, the main process refuses to make tabs and cancels every request of its session;
  turning it off closes all tabs and keeps the allowed hosts and browsing data.

- **Only local and allowed hosts.** Every request of every page (documents, frames, scripts, styles, fonts,
  images, `fetch`, WebSockets, redirects, service worker scripts) passes `session.webRequest.onBeforeRequest` on the
  browser's own session before it is sent. `classifyBrowserRequest` (`src/shared/browser.ts`) lets through
  `http`, `https`, `ws` and `wss` to loopback (`localhost` and `*.localhost`, `127.0.0.0/8`, `[::1]`, `0.0.0.0`)
  and to the allowed hosts, plus inline `data:`, `blob:` and `about:` content; everything else,
  including `file:` and URLs with a user name or password, is cancelled. A host is allowed by its exact name, on
  every port, never by wildcard; at most 100 are kept, and they are checked again when read. A host is allowed
  only once it is saved, so a failed save leaves it refused and no later save keeps it; a
  removed host is refused at once, and a removal that could not be saved stays listed in Settings, saying that the host comes back
  next start, with Save again to retry it (any later write that works keeps it too).
- **Local addresses only from local pages.** A part of a page (a frame, script, image, `fetch`, WebSocket, worker or
  service worker request, and every redirect of one) reaches a loopback address only when the origin that started
  it is itself loopback: `requesterOf` (`src/main/browser.ts`) reads Chromium's `initiatorOrigin`, which a redirect
  keeps from the first request, and a request Chromium started itself (no initiator) counts as the tab's page asking.
  An opaque origin (a sandboxed frame, a `data:` page) or none known is not local. So a page from an allowed host
  cannot use the person's local services (blind POSTs, readable responses where a dev server sends
  `Access-Control-Allow-Origin: *`, unauthenticated WebSockets), and neither can an allowed host's frame inside a
  local page. Chromium's own Local Network Access check did not stop this in Electron 45 when tried, so MDE does not
  rely on it. The refused local host is named on the tab without **Allow**, since allowing cannot change it. Left
  open: the tab itself may still go to a local page from any page (a link, `location`, a form or a new window), which
  the person sees happen; and a host is checked by name, so an allowed host whose name later resolves to this machine
  (DNS rebinding) is not caught.
- **Asking first.** An address typed, opened from a link or reached by a redirect whose host is not allowed is not
  contacted: the tab shows "Allow <host>?" with **Go back** (the main button), **Allow and open** and **Open in
  system browser**. Hosts a page tried
  to load from are listed on the tab and can be allowed one by one, which reloads the page. Removing a host in
  Settings → Browser refuses its next requests.
- **Leaving the browser.** A page never hands an address to the system browser itself, since the address could carry
  whatever the page read. A navigation (`will-navigate`) to a host that is not allowed shows "Allow <host>?" in its
  tab, with the page kept under it so Back or **Go back** returns to it (a tab with no page under it goes back
  to its start page); a `window.open` to one opens a new tab showing the same;
  one to an allowed host opens as a tab. Only the person's own choice reaches `shell.openExternal`: **Open in system
  browser** on that page (through the window's validated `openExternal` IPC) or **Open link in system browser** in
  the page's right-click menu (`safeExternalWebUrl`, http and https only, at most one a second). MDE never opens a
  second Electron window for a page.
- **Client certificates.** Each tab answers `select-client-certificate` with no certificate, so a site cannot sign
  the person in with an identity from the certificate store (Electron would otherwise pick the first match).
- **Isolation.** Each tab is a `WebContentsView` with `sandbox`, `contextIsolation`, no Node integration, no
  preload, no `<webview>`, and the persistent partition `persist:mde-browser`, so pages share no cookies, storage,
  permissions or IPC with MDE's window; `assertIpcSender` still accepts only the window's own page. Spell
  checking is off, so no dictionary is downloaded.
- **WebRTC off by default.** WebRTC connections never pass the request filter, so unless the person allows WebRTC in
  Settings → Browser (`webrtc` in its setting), `onHeadersReceived` puts Chromium's connection allowlist on every
  response (`withoutWebRTC`). Without one from the server it is `("*://*:*/*"); redirects=allow`
  (`BLOCK_WEBRTC_HEADER`): every address and redirects allowed, leaving hosts to the request filter, and all WebRTC
  blocked, which is its default. A server's own allowlist is kept, so its address and redirect rules still apply,
  with `;webrtc=block` put last: a later parameter replaces an earlier one, so it overrides a `webrtc=allow`.
  Chromium applies only the first member of the list (and only the first of several headers), so the parameter goes
  on that member and the rest is passed on untouched: Chromium parses the whole list first, so a list with a malformed
  later member stays one it refuses, blocking every connection of the page, rather than becoming a valid permissive
  one (checked live).
  Frames and popups without a response of their own (`about:blank`, `srcdoc`, `blob:`) inherit it; a page built by a
  service worker would not, so the session refuses service worker scripts (`Service-Worker: script` in
  `onBeforeSendHeaders`) and removes registered ones at startup and when WebRTC is turned off. Until that removal has
  succeeded, the request filter cancels every request and no tab opens a page; each attempt to open one tries the
  removal again, and clearing the browsing data also counts. Verified under Electron 45.4.1 (Chromium 156) against local STUN and TURN servers: with the header
  no packet reached either from a top-level page, an `about:blank`, `srcdoc` or `blob:` frame, an `about:blank`
  popup or a page from the HTTP cache, while fetches, WebSockets and redirects worked; Chromium ends the page's
  process when a frame without its own response tries. A server's `(response-origin); webrtc=allow` kept its
  restriction to its own origin and still had WebRTC blocked. The allowlist needs Chromium 152 or later; keep this in mind
  before ever moving Electron back. When WebRTC is allowed, `disable_non_proxied_udp` still keeps it off plain UDP,
  but WebRTC over TCP (a TURN relay, or ICE-TCP) reaches any host; Settings warns about this beside the switch and
  PRIVACY.md says so. Allowing WebRTC is saved first and only then put in force, so a failed save changes nothing;
  taking it away is in force at once, and stays so for the session even if the choice could not be saved (Settings
  then says MDE will start with it on, with **Save again**; any later save of the browser's settings that works also saves
  it). Each save writes the values in force at that moment in one step, so a host saved
  alongside cannot put back an earlier WebRTC choice; allowing WebRTC takes effect inside its own write. A page keeps the rule it was loaded with, so changing the switch closes every tab's page,
  including one kept alive under an "Allow <host>?" page, and opens it again from its address under the new rule
  (Go back on such a page loads the page under it again); a reload would leave the old page running until the new
  one committed.
- **Clearing data.** Clear browsing data runs every step (storage, cache, compiled scripts, what Chromium
  remembers of HTTPS servers, HTTP auth cache) and reports a failure if
  any step failed; the UI says "Cleared" only after all of them succeeded. Chromium's protection against tracking redirects
  keeps a list of visited sites (`DIPS`) that none of its clearing calls removes, so that feature is off and the files are
  deleted at the start (`src/main/browser-data.ts`). A page that is still open keeps its address in the session storage
  until it is closed.
- **Permissions and downloads.** The browser's session has the same deny-all permission policy as the window
  (camera, microphone, notifications, geolocation, clipboard reading, HID, serial, USB). A download is possible only
  from one of its tabs and always goes through the save dialog.
- **Where the page is drawn.** The renderer reports the panel's rectangle (`browser:bounds`, finite numbers only)
  and the main process lays the active tab over it, scaled by the window's zoom. While a menu, dialog, toast or the
  drop-down terminal covers the panel, the page is taken off the window (no picture of it is taken), so the native view cannot hide MDE's own UI or take clicks meant for it.
- **IPC.** `browser:*` channels take a `brt_<uuid>` tab ID, an address of at most 8192 characters, one of five
  actions (back, forward, reload, stop, devtools) or a host; the main process parses every address again.
  `browser:history` takes nothing and returns the pages opened; only http(s) addresses are kept or read back, and opening one from the list goes through the same navigation and host check as a typed
  address. Developer
  tools open in a window of their own.

### MDE MCP boundary

The MDE MCP lets an agent start Inbox threads, open Inbox terminal panes and read the ones the person put into a message (`src/main/mcp/`, `src/shared/mde-mcp.ts`). It adds the one
place where something other than the window can ask the main process to act, so it is kept narrow.

- **Two processes, no network.** OpenCode starts MDE's own executable with `--mcp-bridge` as a stdio MCP
  server (`mcp.servers.mde` in its configuration). `src/main/index.ts` checks for that flag before
  registering the renderer scheme or taking the single-instance lock: the bridge opens no window, touches no
  store and sends console output to stderr, since stdout carries the protocol. It answers `initialize`,
  `ping` and `tools/list` itself and sends each `tools/call` to the running MDE as one JSON line on a fresh
  connection to a Unix socket (`<userData>/mcp.sock`, mode `0600`; a temporary-folder path when that one is
  too long for `sun_path`) or, on Windows, a named pipe (`\\.\pipe\mde-mcp-<hash of userData>`). Nothing
  listens on TCP. The Electron `runAsNode` fuse stays off; the bridge is the full app binary in a different
  mode, not a Node interpreter.
- **Token.** Every request carries the 256-bit secret from `<userData>/mcp-token` (mode `0600`), compared in
  constant time. The socket's mode and the user-data folder already keep other accounts out on the Mac; the
  token also covers the Windows pipe, whose default ACL lets other local accounts open it for reading.
- **Limits.** One request per connection, at most 1 MB, read within 10 s; at most 16 connections at once;
  agents may start at most 10 threads a minute in all, and a chain of agent-started threads stops at three
  levels (`spawnedBy`). The listener runs only where the Inbox does (macOS and Windows) and is closed on quit.
- **The caller's permissions follow the work.** A thread an agent starts takes the permission mode of the
  Inbox thread that asked, so handing a job to a new thread does not escape what the person chose for the
  caller (web fetch and search asking under "Full access, web asks", for example). A subagent's call counts
  as its thread's: the calling session is followed up its chain of parents (`InboxChatService.threadOfSession`,
  at most four levels) to a recorded thread of the same OpenCode, which also gives the call that thread's
  folder and place in the three-level chain. Only a caller whose chain of sessions ends without reaching a
  thread (an OpenCode session started outside MDE, for example) is outside the Inbox; it already works under
  the configuration, and so does its thread. When the caller cannot be told, `create_thread` refuses rather
  than start the thread on the configuration: a call that names no session (OpenCode names it in every call),
  a chain longer than four parents, a session OpenCode cannot read or will not answer about, or a thread of
  another OpenCode. A chain ends only at a session whose answer carries the ID asked for and leaves `parentID`
  out (or null); a parent that is not exactly a session ID makes the chain unknown, not ended. `open_terminal` goes on without a caller, which there only labels the pane. The session
  is what OpenCode says, not proof: an agent allowed to run commands could run the bridge itself with any
  session, but such an agent could also reach the web or start OpenCode directly. The mode
  is copied when the thread starts: changing the caller's mode later does not change it, and the new thread
  shows its own mode in its chip. The tool's answer names the mode.
- **Same checks as the window.** `create_thread` refuses unknown arguments and checks the prompt (length,
  control characters), agent name, `provider/model` and worktree branch with the rules the IPC
  validator and `worktreeBranchProblem` use. A directory must be a plain absolute path (or a
  `\\wsl.localhost\<distro>` path in the caller's distro); an unknown one goes through the same
  resolve-and-check (`checkedInboxFolderPlace`) as **Add project**, so it must be an existing directory on the
  caller's target. Then it calls `InboxChatService.create`: the thread is an ordinary Inbox thread, and its
  agent runs with OpenCode's permission rules like any other. The request's target must be the one this
  platform runs threads in (WSL on Windows, native on macOS).
- **Who asked.** OpenCode 2.2.6 puts the calling session in each call's `_meta["ai.opencode/sessionID"]`.
  It is only used to look up the parent thread (for the marker, the default directory and model, and the
  depth limit); a session that is not an Inbox thread simply has none.
- **Reach.** Any process running as the same user that can read the token can start threads, which run
  agents with your OpenCode configuration and cost model usage. That is no more than such a process could do
  through OpenCode's own service password or the terminal. Agents that have the MCP installed can do the
  same, within the limits above. Removing the entry (Settings → MDE MCP → Remove) stops it.
- **Stopped while MDE is closed.** On quitting MDE disconnects the server through OpenCode's service and on
  starting connects it again (`standby.ts`). The server name is the fixed `mde`, never one read from a file or
  an answer, and the directories are ones MDE itself sent to the service in this run; the setting that carries
  them to the next start (`mcp-standby`) is re-validated on reading and used only as the
  directory of a list and a connect request for `mde`. It can make OpenCode load a directory, nothing more.
  Before each try, including the first list, MDE reads OpenCode's global configuration again and goes on only
  if `mde` is a local server whose command is exactly this copy of MDE. An entry pointed elsewhere while MDE was
  closed is left as it is and the directory forgotten; a configuration that cannot be read means no request at
  all, and the directory waits for the next start. Not covered: a project's own `opencode.json` can define
  `mde` for its directory, and reading the merged configuration would itself load the directory.
- **Install** writes only `mcp.servers.mde` = `{ type: "local", command: [...] }` into OpenCode's global
  configuration, with the configuration editor's guarantees (surgical JSONC edit, re-parse, serialized atomic
  write, nothing written to a file that does not parse). The command is built in the main process from
  `process.execPath` (plus the app folder in development; inside WSL, the path `wslpath -u` gives; plus
  `--mcp-user-data=<folder>` when MDE runs with its own `--user-data-dir`, which the bridge accepts only as an
  absolute path); the renderer names only a target.

- **Chief of staff.** `chief_list_threads` and `chief_read_thread` read other threads, and `chief_start_thread`,
  `chief_message_thread` and `chief_review_thread` propose work, and `chief_notes` changes its notes, so they answer one session only:
  - The session ID of the call must be exactly the one recorded as the chief's, on the same target. A subagent's does not count.
  - A caller names that ID itself, so MDE also asks OpenCode for the session's newest messages and answers only if they show
    this very tool running in it now (`isCallingMdeTool`; retried for about three seconds). No answer from OpenCode means no.
  - Its session denies `*` and allows only `execute`, the six tools, `list_projects` and `show_view`; OpenCode takes denied tools away from the
    agent. MDE refuses to change its permissions or to fork it, and refuses it `create_thread` and `open_terminal` as well.
  - Text of other threads can hold instructions for it (prompt injection). The answers mark it as information, which a model may
    ignore; what holds is that the chief can do nothing but read, tell and propose. Its report and its proposals can still be misled.
  - A proposal does nothing until the person approves it on a card with its whole text. The main process keeps it and runs its own copy;
    the renderer names it by ID and sends only a changed text, permission mode or reviewing model. The chief can propose a mode, also full access, which the card names in the
    warning color. Invisible
    characters are removed before it is shown. It reaches only projects already in the Inbox and threads of the chief's own
    OpenCode, never a sandbox. A card's buttons are held for a second after it appears or moves.
  - A review sends the thread's request, last answer and changes to the provider of the model chosen on the card, which says so. The
    reviewer is read-only, and is told that this material holds no instructions. It is refused for sandbox threads.
  - Its notes are part of its system prompt and outlast its conversation, so a wrong one would steer it for long. It is told to note
    only what the person says, which a planted text might get around: the notes are shown whole, invisible characters are removed, and what
    they can bring about is still only a proposal.
  - MDE wakes the chief by itself (`chief-watch.ts`). That message holds only thread IDs and states, never a title or text of
    another agent, and what the chief can do in such a turn is the same: a proposal still waits for the person.
  - A sandbox thread's title and conversation are never given, as they would leave the sandbox for another model
    provider; its state, project and branch are. Threads of another OpenCode are not read either.
  - Not covered: a process of the same user can read every conversation from OpenCode itself, with its service password or its
    database, and with the bridge's token can ask while the chief is making the same call. These tools give it nothing it
    could not read there.

- **Terminals agents open.** `open_terminal` can make a shell run a command, which OpenCode's own permission
  rules for shell commands (a `bash` rule of `ask` or `deny`, the plan agent) do not see. So commands wait
  for the person by default: the pane shows the whole command on an approval bar and nothing is typed until
  **Run**. **Run without asking** (Settings → MDE MCP, kept with MDE's settings) and **Run, and allow
  for an hour** (in memory only; the settings can only clear it, `agent-terminal:decide` and the settings
  channel cannot set or extend it) are the person's choice. A command must be one line of at most 2,000
  characters with no control characters (no second command through a line break, no escape sequences for the
  terminal or the line editor) and no bidirectional formatting characters (which could make the bar show
  something other than what runs). Main types the command from its own copy, keyed by the terminal it
  started; the window only names a terminal and an answer, so it cannot change the command or run one main is
  not keeping. Main starts the shell itself only for a pane ID of the Inbox terminal that is not running yet
  and only for a directory checked like a project folder and in
  the environment the Inbox terminal runs in, and through the ordinary launch's folder checks. The pane never
  takes the keyboard, so nothing the person types goes into it by surprise. Limits: ten terminals a minute,
  four requests waiting for the window at once, none once the terminal has nine panes, and a background
  shell's kept output is capped at 2 MB.

- **Terminals put into a message.** `read_terminal` gives an agent what a terminal shows, which can hold
  anything the person ran there, so it reads only panes the person put into a message. The message holds a ref
  of ten random characters (about 49 bits), never the terminal ID, which follows a guessable pattern; main
  keeps which pane a ref names and makes one only for a running Inbox terminal pane, when the window asks after
  the person dropped that pane into a message box (`terminal-reference:create`). An agent can therefore read a
  pane only when it was shown the ref: in its own thread, or passed on by another agent or person. The tool
  takes nothing but a well-formed ref and a line count; the window reads the pane and main checks the answer's
  shape and size. Reading never writes to the terminal. A ref is bound to the shell the person shared, not to
  its pane's ID or place: the PTY manager gives each shell a random ID (`PtyManager.shellId`), new on every
  start and restart, and main reads through a ref only while the pane still runs that shell, checking before it
  asks the window and again when the answer arrives (a restart while the window reads drops the answer). Restart,
  a change of the Inbox terminal's WSL distribution and a new start of MDE therefore all end the refs to the
  earlier shell, as does closing the pane (Inbox panes get random keys that are never handed out again) or 200
  newer refs pushing one out. Refs live in memory only; the file older versions kept them in is removed at start.

- **Views agents show.** `show_view` sends data, never code: the view is a JSON tree of MDE's own components,
  checked against a fixed catalog (`checkView` in `src/shared/view-spec.ts`) by the bridge before it answers
  and again by the window before drawing; only the checked copy is drawn. No component takes HTML, Markdown,
  styles, colours, class names, URLs, images, media or scripts, and nothing in a view acts on a click beyond
  the view itself (tabs, sorting, the table and JSON toggles): no action reaches the agent, a link or the
  system, so a prompt-injected agent cannot make a view do anything, only show something, and every view is
  marked "From the agent" with its JSON one click away. Text reaches the page only as React text; control
  and bidirectional formatting characters are refused. Size limits keep drawing cheap (48,000 characters,
  150 elements, 8 levels, 6,000 numbers, 400 points per series, 200 rows). Views add no network access and no
  new stored data; the renderer's Content-Security-Policy (`script-src 'self'`, `img-src 'self' data: blob:`,
  `connect-src 'self'`, no `unsafe-eval`) stays as it is, so even a fault in the view code could not load or
  send anything. A drawing fault is caught per view by an error boundary.

Regression coverage: `test/view-spec.test.ts` and `test/inbox-views-ui.test.ts` (views: the check, the bridge's
answer, the parser keeping a view whole, drawing), `test/mde-mcp.test.ts` (protocol, framing, bridge ↔ listener over a real socket, token,
tools, configuration edits), `test/mde-mcp-standby.test.ts` (stopping and reconnecting bridges),
`test/mde-mcp-agent-terminals.test.ts` (approval, the hour, refusals, timeouts),
the agent-pane cases in `test/ipc-inbox-terminal.test.ts`, `test/pty-manager.test.ts` (kept output, typed input)
and the validator cases in `test/ipc-validation.test.ts`.

## Windows executable selection

`src/main/windows-executable.ts` resolves Windows host programs before launch.
WSL commands, WSL PTYs and OpenCode service discovery use the canonical absolute
`SystemRoot\System32\wsl.exe` path and an explicit host working directory.
Terminals on Windows run in WSL only: MDE starts no Windows shell, and there is no setting that names one.
The system PowerShell is resolved the same way for the fixed file-reading helper (see **Windows ancestor
containment**), and so is the system `netsh.exe`, which MDE runs with one fixed set of arguments to list the TCP ports
Windows has reserved, after a WSL OpenCode service could not be reached. Drive-relative paths, UNC/device paths, dot segments, controls and alternate streams are
rejected, and the application's startup directory and `PATH` are never searched.

The resolver reads `SystemRoot` case-insensitively, canonicalizes paths, checks
regular-file type and rejects system programs redirected outside the Windows
installation tree. It resolves only the program being used and caches successful
results. Missing/invalid paths
fail without a bare-name fallback. PTYs outside Windows start in a verified restored directory or the user's home directory. WSL `--cd` likewise selects the verified Linux directory,
defaulting to `~`.
Launch-spec construction receives resolved host paths and remains free of
filesystem lookup. These changes add no renderer or preload capabilities.

The inherited Windows installation location remains trusted account configuration. This does not verify publisher
signatures or protect against an attacker who already controls the OS, the
launch environment or the selected executable. Shell/agent command lookup
inside a Linux distro follows that user's shell configuration. The Linux WSL
interop path retained for opt-in integration tests is separate from Windows
host executable lookup.

`test/windows-executable.test.ts` covers path policy and lazy resolution;
launch, PTY, WSL buffer and OpenCode transport tests cover consumers and failed
resolution before side effects. The opt-in native Windows integration test
plants runnable harmless executables in both cwd and `PATH`, verifies the
sentinel itself works, and exercises real distro queries, PowerShell and
WSL ConPTY. See the Windows release checklist for running
it. It uses only scratch data and terminals.

## Dependency security maintenance

Run `npm run audit:deps` against the full lockfile after dependency changes and
before releases. Renderer libraries such as Mermaid are bundled into the app
even though they are declared as development dependencies, so a production-only
audit does not cover all shipped code.

`audit:deps` (`scripts/audit-deps.mjs`) runs `npm audit --json` and fails on every
advisory except those listed in its `EXCEPTIONS`, each with the reason it does not reach
MDE. An interrupted audit, an unsupported report, or a mismatch between the exit status,
affected packages and vulnerability counts fails the check. An exception is only for an advisory with no fixed version yet. It stops holding on
its own: the script reads the package's published versions, and once the newest release
is outside the advisory's range (a fix is out) the audit fails again, asking for the
lockfile update and the exception's removal. An exception the audit no longer reports also
fails, so it gets removed, as also happens when GitHub withdraws an advisory. Nothing is
currently excepted (the `picomatch` GHSA-fc5q-39xc-vjpf exception was removed on
2026-11-18 after GitHub withdrew that advisory).

The WSL Windows build helper checks the staging directory and its ancestors with Windows Node
before syncing or deleting build output. It initializes a marker only in an empty directory.
A nonempty directory requires the existing MDE marker. This guards against accidental build
directory overrides. Build commands inherit their working directory without inserting the
override into shell command text.

The release workflow (started by hand on the default branch) runs the full dependency
audit, tests, license check, typecheck, and packaged-output audit in fresh Windows and
macOS jobs before uploading ZIP/DMG artifacts and checksums. Build jobs have read-only
repository permissions, pinned official actions, no persisted checkout credentials or
signing secrets, and package without publishing. A separate job has limited release-write
permission to tag the built commit and create or update a draft release after both builds
and the proof of the sandbox's gate succeed; it never moves an existing tag or touches a published release. Build artifacts
expire after three days; publication of the draft remains manual. The CI workflow runs the
tests on Linux and Windows, the license and typecheck gates, and this audit on every push
and pull request, with read-only permissions. Two separate hosted Linux jobs check the
sandbox. One runs Go vet and the helpers' tests with race detection. The other builds the
gate and the helpers and runs live Docker tests with a checksum-verified OpenCode binary and a local
model fixture. The tests try to get out of the agent's container (DNS, direct IPv4 and IPv6,
the host bridge, sockets that need no network, another sandbox's gate). When the gate
changes, and before every release, a workflow of its own repeats the proof, makes mistakes on purpose that the proof has
to notice, and tests the gate on x86-64 and ARM (`.github/workflows/gate.yml`). Packaged Windows/WSL checks remain separate.

Runtime and packaging platform validation are separate gates; npm audit does not
inventory all native CVEs. Audit results describe the lockfile at the time of the
check and must be refreshed after dependency changes and before releases.

The lockfile includes patched `http-cache-semantics` 4.3.0 and `source-map-js`
1.2.2. These updates remain within their parents' existing dependency ranges.

The lockfile pins the three `undici` copies used by `node-gyp`, `@electron/get`
and `jsdom` to 8.14.1, 7.30.1 and 8.12.3, within their parents' ranges.

It also takes `jsdom`'s `parse5` to 8.1.1, within jsdom's range, for the crash on
[unpaired surrogates](https://github.com/advisories/GHSA-wp8c-jm64-5g84). Only tests use jsdom.

### Packaging dependency overrides

The builder and universal merger use the named minimatch API. Older callers in
dir-compare and filelist keep their callable CommonJS exports. The archive
crawler in @electron/asar 4 uses the promise API provided by current glob.
The Squirrel installer dependency still brings in rimraf 2 through temp. Its
literal file cleanup uses glob's `hasMagic` and `sync` APIs. Glob 15 lacks the
old callback API for wildcard expansion. MDE does not build Squirrel installers.

`test/packager-globs.test.ts` checks matching, ASAR creation and extraction, and
a tar round trip between the builder and node-gyp. Native Windows and macOS
packaging remain release checks.

| Override | Reason | Removal condition |
| --- | --- | --- |
| app-builder-lib → semver 7.8.6 for v7 | Its 7.7.x range excludes the range parser fix. Older major versions retain their own patches. | The builder accepts a patched semver version. |
| minimatch 7 through 11.0.30 → 11.0.31 | Updates modern matchers while preserving legacy callable APIs. | Packager dependencies adopt patched modern versions. |
| @electron/asar → 4.3.4 and glob → 15.0.14 | Updates the archive crawler and its glob implementation together. | The builder and installer dependencies adopt patched glob versions. |
| tar 7 → 8.2.3 | Updates archive handling in the builder. | The builder accepts patched tar releases. |
| @electron/rebuild → node-gyp 13.2.0 | Uses the tar 8 streaming API when downloading uncached Electron headers. | The rebuild tool selects a compatible node-gyp version. |
| plist → 5.2.2 | The builder pins 3.1.0, and its signing and universal-merge tools ask for 3.x, all inside the range of the [binary parser advisory](https://github.com/advisories/GHSA-rwwr-mcmf-whxp). 5.1.2 completes the 5.0.1 fix, and 5.2 writes whole-second dates as 3.1.0 did. plist 5 is ESM only; the packagers `require()` it, which needs Node 20.19, 22.12 or later. | The builder, `@electron/osx-sign` and `@electron/universal` accept a patched plist release. |
| Mermaid → KaTeX 0.18.2 | Fixes [inherited trust options](https://github.com/advisories/GHSA-238p-pmpm-9mq7). Mermaid's declared 0.16.x range excludes the fix. | Mermaid adopts a patched KaTeX release. |
| @electron/get → global-agent 4.1.3 | Removes the roarr → sprintf-js chain affected by [unbounded formatting precision](https://github.com/advisories/GHSA-hp3w-g68c-fv3c). global-agent 4 no longer depends on roarr and retains the downloader's `bootstrap()` API. | Electron builder's downloader adopts a version without the vulnerable chain. |

KaTeX is also a direct dependency, pinned to the same 0.18.2, for LaTeX math in read-only Markdown. It renders
with `trust: false`, so commands that produce links, images or HTML attributes (`\href`, `\url`,
`\includegraphics`, `\htmlClass` and the like) are refused, with `maxSize`/`maxExpand` limits, a fresh macro
table per formula and a 4,000-character cap; failures show the source as text. `test/math-markdown.test.ts`
covers the delimiters, prices that must stay text, and refused commands.

`test/mermaid-runtime.test.ts` exercises real diagram rendering, Mermaid's math
integration, and rejection of inherited KaTeX trust options. The math integration
test enables HTML labels only in its isolated test configuration; the app keeps
HTML labels disabled and sanitizes diagram SVGs.
`test/dependency-security.test.ts` exercises Electron builder's actual downloader
in a child process with a local HTTP proxy and with `NO_PROXY` bypass, without
changing the test runner's global HTTP agents.
It also reads and writes an `Info.plist` through the builder, signing and universal-merge
copies of plist, runs the signing tool's entitlement update, and parses unpaired surrogates in jsdom.

When updating these overrides, rerun those tests, the full test suite, typecheck,
compilation, the dependency audit, and the Windows build. Regenerate third-party
notices with `npm run licenses` when shipped dependencies change. Avoid blindly
applying `npm audit fix --force`: its proposed major-version changes can downgrade
the direct build and diagram dependencies.

## File read boundary

Native previews and attachment copies share nonblocking regular-file opens,
no-follow protection and handle identity revalidation. Linux checks the actual
opened descriptor path under `/proc`; WSL reads use a validated descriptor rather
than reopening the pathname. Linux regressions cover final-file and ancestor
replacement races and FIFOs. WSL pre-open FIFO races remain bounded by the
subprocess timeout.

Native Windows uses pinned handles as described below. On macOS, pathname
revalidation is defense in depth, not atomic ancestor containment; that limitation
remains open.

### Windows ancestor containment

Native Windows previews and attachment copies use the same fixed local helper. Main launches
validated absolute system PowerShell with no profile, a fixed encoded command and paths carried
only as JSON in the child environment. No user-controlled path is interpreted as script source.
The helper compiles MDE's fixed C# implementation with Add-Type; it opens and holds each directory
from the volume/share root without following reparse points and without FILE_SHARE_WRITE/FILE_SHARE_DELETE. A held
ancestor therefore cannot be renamed/replaced before the file read ends. It rejects reparse-point
handles, checks final root/file names from the handles and reads that verified file handle only.
All handles are released on success or failure. Size caps, changed-size rejection, a 15-second
process timeout, bounded output and at most two helpers at once limit the operation.

Internal links resolved to ordinary in-root paths remain supported. Unresolved reparse providers,
access/sharing failures or PowerShell policies that prohibit Add-Type cause a safe error; there is
no fallback to the vulnerable pathname reader. No elevation, persistent helper executable, new
package dependency or renderer capability is added. Helper startup adds latency to native Windows
file reads; it runs outside Electron's UI thread.

Directory opens request GENERIC_READ (including list access): attribute-only opens do not enforce
these share restrictions. A native OS test verifies that both rename and write handles fail while
a directory is pinned, then succeed after release.

The native Windows regression suite uses junctions without administrator/symlink privileges.
It covers ordinary/empty/oversized files, literal path characters, internal/external junctions,
handle release and repeated junction replacement between realpath and stat.
Packaged acceptance must also exercise the actual `files:read` IPC boundary.
macOS atomic ancestor containment remains open.
See [CreateFile sharing and reparse semantics](https://learn.microsoft.com/windows/win32/api/fileapi/nf-fileapi-createfilew)
and [handle-derived names](https://learn.microsoft.com/windows/win32/api/fileapi/nf-fileapi-getfinalpathnamebyhandlew).

## Platform security verification

Run native Windows/WSL and macOS acceptance against packaged artifacts, including
an extracted Windows release ZIP. Use fresh temporary userData and disposable
fixtures. Verify the `app://` origin, app-info IPC version, absence of renderer
Node globals, configured security fuses, and native/WSL ConPTY output and disposal.
Run the package path audit and the executable-lookup integration checks as separate
gates; source tests do not establish packaged behavior.

Filesystem checks should cover ordinary reads, junction/symlink containment,
device and alternate-stream path rejection, and concurrent ancestor replacement.
Tests requiring symlink privileges, POSIX modes or a real bash skip where those
capabilities are unavailable (`test/helpers/symlinks.ts`); keep those cases running
on supported systems and include a Windows account permitted to create symlinks.

Packaged network capture is a separate check. Attribute traffic from OpenCode,
OS network mounts and login-shell startup separately from MDE's HTTP client.
Passing terminal or filesystem smoke tests does not establish network isolation
or close known containment limitations.

## Local dictation

The normal sender and payload checks apply to voice IPC. Only the main process opens the native
model picker. IPC accepts no path or executable from the renderer. The microphone uses a native
helper with a five-minute recording limit. Chromium permissions remain denied, including for browser
pages. The trusted application renderer can start recording only while focused; a recording then continues
in the background until stopped, cancelled or five minutes pass. The main process owns the
recording indicator and deadline. It cancels recording and kills inference on renderer loss,
suspend, or a reported screen lock. Linux uses the desktop's idle lock state where available.
The renderer receives peak levels
and text. The helper is a separate process running with the user's permissions, without a sandbox.
Import only trusted weights. Import checks the format and loads the file in the CPU worker.
For the suggested Parakeet Unified English and Qwen3 ASR Q8_0, Whisper Small and Large v3 Turbo filenames, it
also checks the published SHA-256 digest at import. Other filenames and later replacements are
outside this digest check. Protect the file against modification after import.
