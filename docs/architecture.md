# Architecture and behavior

How MDE is put together and what its main features do. For setup and build commands,
see the [README](../README.md).

## Local speech

`src/renderer/voice` binds a recording to the message box it was started in: the Inbox composer, the
answer to a quote in it, or a side chat's box, which share `useDictation` (`voice/use-dictation.ts`). Unmounting
the box invalidates pending results. During capture the main process owns a tray icon, with actions to reveal MDE or
discard audio. The renderer normally stops just before five minutes. Independently, the main
process discards unfinished capture at five minutes, on renderer loss, suspend or detected lock.
It sends `voice:interrupted` to clear the live preview when it interrupts a running renderer.
While it records into the Inbox message box, the microphone button becomes a stop
button with the last few levels and the time (`VoiceStopPill` in `voice/VoiceUi.tsx`). A model that
streams puts its words in the box as a CodeMirror widget at the caret, where the text will be
inserted (`DictationWidget` in `ChatInput.tsx`, drawn by `voice/live-words.ts`). The widget is muted, the tentative end fainter, and
new settled words are appended so they fade in. The box glows meanwhile (`data-dictating`). A model
that does not stream gets a capsule centred above the box with a waveform of the last four seconds of
peaks, the time and a discard button (`VoiceCapsule`). The send button (or Enter, Ctrl+Enter on the
new-thread page) stays available while recording: it stops the recording, waits for the words to be
inserted, and then sends the message with them in one step (`send` in `useDictation`). A side chat's box puts
its buttons below the text while it records, so that the words have its whole width, and the capsule shows
only as many of the newest bars as fit.
If nothing was heard, nothing is sent. Both indicators scale bar heights to the
90th percentile of the last three seconds of peaks, with a noise floor, capped gain and gradual
decay. This happens in the renderer and leaves the audio unchanged. `voice/dictation.ts` polls the
main process every 100 ms for the peak, the words and whether the loaded model streams (null until it
has loaded, so only the stop button shows before then). The main process starts a short-lived miniaudio recorder on the desktop host,
including for WSL sessions. A transcribe.cpp worker loads the model while the person speaks. The
renderer polls a peak meter and the live preview. Audio travels as mono 16 kHz float samples over
private pipes. Each request starts with two little-endian 32-bit words, a kind and a sample count:
`R` transcribes one utterance, `F` feeds the stream, `E` finishes it and `X` abandons it. After the
backend name and `stream` or `offline`, every request but `X` gets one line of UTF-8: `T` and the
final text, `P` and the committed and tentative preview split by a tab, or `!` when the stream failed.
Only models that support streaming, and only on Metal or Vulkan, get `F` requests. They are sent
about every quarter second during recording. Parakeet's buffered streaming runs with 0.56 s chunks
and lookahead in place of its 1.04 s default. Stopping sends the remaining audio with `E`. If the
stream failed or is more than three seconds behind, it is abandoned and the whole recording is sent
with `R`, as for every other model. Automatic mode retries on the independent CPU executable when Metal
or Vulkan fails. A successful session stays loaded for the chosen idle period. Cancel kills both
processes.

`native/voice` pins the engine and miniaudio. Update the corresponding texts under
`scripts/license-overrides/voice` and regenerate notices when changing those pins.
`scripts/build-voice.cjs` builds the helpers into ignored resources before packaging.

## Process boundaries

```
src/
  main/      owns every node-pty instance, all filesystem access, all wsl.exe invocation
  preload/   contextBridge only — contextIsolation on, nodeIntegration off, sandbox on
  renderer/  React UI with no Node access whatsoever
  shared/    IPC channel names + payload types, imported by both sides so they cannot drift
```

Every renderer-to-main call is authenticated and validated centrally; see
[`security.md`](security.md).

## Terminals

MDE has one terminal, with tabs (see **Terminal tab** under the Inbox). Every tab owns an
independent layout built by splitting individual panes; new tabs start with one fresh terminal.
Hold Ctrl to reveal + controls on the left, right, top and bottom of each pane. Clicking an edge
splits that pane in half and focuses a fresh shell on the chosen side. Each split has its own
ratio and draggable divider; focused dividers also accept arrow keys. Closing or exiting a pane
collapses only its parent split, so the rest of the arrangement keeps its proportions. The
terminal has at most 64 panes, as a resource bound independent of their arrangement. The
renderer keeps one `xterm` instance per runtime terminal identity in a plain Map outside React.
Switching tabs, or moving the terminal, re-parents terminal containers rather than disposing them, so each
process, its scrollback and its cursor position survive. Unvisited stored tabs create their PTYs
lazily; the PTYs themselves do not survive application restart.

On Windows every shell runs in WSL; MDE starts no Windows shell. New shells start in the user's home
directory: the native home directory or `~` in the chosen WSL distro. Each terminal pane remembers
its own last reported directory across MDE restarts. The main process stores these records
(`terminal_directory`, see **Stored data**), keyed by terminal identity
and native/WSL target. Layout edits cannot overwrite them. A restored directory is checked
before launch; missing, invalid or unavailable folders fall back to home. The reopened process is
a fresh shell; running commands and scrollback are not restored. Directory reports are saved during
use and flushed before MDE quits; removing a pane clears its record. Shells must emit OSC 7 for
directory changes to be remembered. Bash, Zsh and Fish have built-in reporting hooks.

Each pane has a header (`TerminalPaneHeader`) that puts its name first. The title is the pane's
custom name, else the last folder of the terminal's current
directory (so four shells in four folders read differently), else `terminal`; hovering it shows the
full path. Double-clicking the title, or Rename in the menu, edits it, and keeping the derived name
stores nothing so it goes on following the folder. The header also carries the Git chip described
below. The actions stay out of the way: fullscreen, the ⋯ menu and Close
appear over the right edge of a hovered or focused pane (and always in fullscreen) without moving the
title. The menu holds Rename, Split right and Split down,
Open in VS Code and Show in File Explorer (WSL on Windows),
and Restart, which still asks for confirmation. When a tab has several panes, the focused one gets an
accent line under its header. The tab strip is in the terminal's header (`TerminalTabStrip`). A tab is a quiet pill, and the one being shown is lifted off the
bar. A tab's close button appears when the pointer or
focus is on it (always on the tab being shown) in a slot the tab keeps for it, so tabs never change width
under the pointer; the only tab has none. Double-click or F2 renames a tab. When there are
more tabs than fit, they scroll sideways (the mouse wheel included) under a fade at the ends that have
more, and the tab being shown is brought into view, so a new tab is never added out of sight.

**Development data.** A build started from the source (`npm run dev`, `npm start`) keeps its data in `mde-dev` beside
the installed app's `mde`, so it can run at the same time and cannot change what the installed version reads
(`src/main/dev-data.ts`). Its first start copies the installed app's data, for which that app must be closed, with the
automations paused, since both would start the same threads. Deleting `mde-dev` makes a new copy at the next start.
OpenCode, Git worktrees and sandboxes are not copied: both apps show the same conversations, and deleting a worktree or
a sandbox in one deletes it for the other. `--user-data-dir=<folder>` uses that folder instead, without a copy.

**Data folder.** The user-data directory is Electron's, except on Windows: `%LOCALAPPDATA%\mde` instead of `%APPDATA%\mde`,
which is the roaming part of the profile (`src/main/data-folder.ts`). MDE up to 0.2.1 was there, so before Electron opens the
folder the first start moves it whole, with the key of the saved API keys (`Local State`) and the MDE browser's storage. It
is a rename. From another drive or a network share it is a copy, after which the old folder is deleted. Before retrying
an interrupted deletion, MDE verifies the destination has a valid MDE database or matching copies of the old files.
If verification fails it retires the cleanup marker and preserves the source. While an earlier MDE is
open or a file is in use, MDE goes on in the old folder and tries again at the next start. The MCP bridge, a process of its
own, works out the same folder at each call without moving it, and has none of its files open (see "MDE MCP"). A folder with data in the new place always wins, so what an earlier version
writes when it is used again is only shown in Settings → Stored data. `--user-data-dir` switches all of this off.

**Stored data.** What MDE keeps is in one SQLite file, `mde.db` in the user-data directory, through the SQLite that comes
with Electron (`node:sqlite`). `src/main/store/database.ts` is the only module that opens it, and only the running MDE has
it open: `locking_mode = EXCLUSIVE` needs no shared memory, which a network drive could not give, and a second program is
told that the file is locked. Calls are synchronous; a row takes a few hundredths of a millisecond.

- **Files.** While MDE runs, `mde.db-wal` beside it holds the newest changes; closing puts them into `mde.db`. A crash
  leaves it, and the next start takes the changes from it. Copy both or neither: a copy of `mde.db` alone, made while MDE
  runs, lacks what is in the other. A power cut can cost the last moments but does not damage the file
  (`synchronous = NORMAL`). SQLite overwrites deleted content (`secure_delete`) and gives back space on closing.
  To clear old copies of deleted or edited text, the first write that changes rows schedules a checkpoint that
  truncates `mde.db-wal` a second later (`Database.run`, `TIDY_MS`). Further writes share that deadline.
- **Tables.** `thread` is the center: a thread's `draft` with its `attachment` rows, its `side_turn` and its `review` rows
  refer to it and are deleted with it, in the same step. For that reason a thread is always updated in place and never
  written with `REPLACE`, which deletes the old row first. A new thread's draft refers to none. `folder`, `automation`,
  `todo_project`, `todo_task`, `sandbox`, `terminal_directory` and `browser_page` are each a list of their own.
  Most rows are an ID and the record as JSON, so an optional field needs no change to the tables, and every record is
  checked again when it is read: one that does not pass is left out, and its row stays, also when the others are saved. `StoredList` writes only the rows
  of a list that differ. When several saves share a transaction, each sees the rows written so far. If a later
  write or the commit fails, `StoredList` restores its record of the rows so the next save retries every change.
- **Settings.** `setting` has one JSON value for each group of settings main uses: `browser`, `inbox.composer`,
  `mcp-standby`, `mde-mcp`, `quit`, `sandbox`, `tool-reviewer`, `voice-model` and `zoom`. API keys in them are encrypted with
  `safeStorage`; nothing else in the database is encrypted.
- **The window's settings.** `window_setting` has what the window reads and changes by itself, as texts under the names in
  `src/shared/window-settings.ts`; no other name is accepted. The preload asks for all of them synchronously before the
  page runs, so the first drawing already has the theme, and the page reads and writes them like `localStorage` through
  `windowSettings` (`src/renderer/lib/window-settings.ts`). Below, "the window's settings" means these. To add one, add its
  name to the list and to PRIVACY.md; a test compares the two. The desktop toasts' window gets only the theme's setting.
- **When a write fails.** Main's stores go on from memory, log it once without anything that is stored, and write it with
  the next change (`Database.attempt`). Choices that must not be in force unsaved, such as an allowed host, are refused
  instead. Adding a file or explicitly deleting a thread, draft or attachment also waits for a successful write.
- **When the file cannot be used.** Each start checks the whole file (`quick_check`, a few milliseconds). MDE never starts
  empty in its place: before the window opens it asks (`openStore`). A file that cannot be read offers Try Again and Quit;
  a damaged one also Start Over, which renames it to `mde.db.damaged-<time>`; one that a newer MDE saved only Quit.
- **Changing what is stored.** `STEPS` in `database.ts` leads from each version of the tables to the next, and
  `user_version` in the file says which it has. A step that was released is never changed; a change is a new one. They run
  in one transaction, so an update is whole or did not happen. The file as it was stays as `mde.db.before-<version>` until
  MDE has started once more. When an update fails, MDE says so, deletes that copy and offers Try Again and Quit; the version from
  before can still open the file. `test/released-databases.test.ts` updates a sample database of every release since 0.3.0
  and fails when a released step was changed.
- **Settings → Stored data** (`StoredDataSettings.tsx`, `src/main/stored-data.ts`) counts and measures each kind with
  `octet_length`, adds what pages left in the MDE browser's storage (`browserDataBytes`, without the empty databases and
  graphics caches Chromium makes for every profile, so cleared data is none), and lists copies that were set aside as damaged and what an earlier version left. The sizes of
  OpenCode's data folders come from `du`, run where OpenCode runs (`src/main/opencode/data-folder.ts`), and never start a
  WSL distribution. Something new that says anything about the person or their work belongs on that page too. Its list of
  unsent messages deletes through the drafts' own calls, so an open message box empties as well.
- **Not in it.** `mcp-token` and `mcp.sock`, which the MCP bridge uses as a process of its own, and Chromium's storage.

**Moving from the files of earlier versions.** MDE up to 0.2.1 kept a JSON file or folder for each store, and the window's
settings in `localStorage`. The first start without a database that finds any of them moves all of it
(`src/main/store/import/`), before there is a window:

1. It offers a backup: a ZIP file of the old files, Chromium's `Local Storage` folder and its `Preferences`, written where
   the person chooses and read back. It skips symbolic links and junctions and asks for another location if migration
   would remove the ZIP. Its `READ ME.txt` explains how to restore the files for 0.2.1. On
   Windows that includes renaming `%LOCALAPPDATA%\mde`: MDE never moves data into a folder that has something in it, so
   with that one left there a later update would stay in the roaming profile.
2. It reads every file as strictly as the store that wrote it, and the window's settings through a hidden, empty page on
   the window's origin (`old-settings.html`). A file that cannot be read stops it; a damaged one can be left out, and then
   stays in the folder with all that depends on it.
3. It builds `mde.db.new`, counts what was written, and gives it the name `mde.db` once it is whole and on the disk. Until
   then nothing is changed, and a failure leaves only the old files.
4. Once the database is open it deletes the old files it took over (`finishImport`), which the database notes until it is
   done. An interrupted start goes on from there. Chromium's `Local Storage` folder goes at the next start, before
   Chromium opens it: MDE has no use for it any more, and Chromium keeps the text of single entries after they are deleted.
   What changed since the import goes too, since nothing would ever read or show it. Chromium itself changes that folder
   after the import, so a comparison would keep it for good.

Files an earlier version writes afterwards, when it is started again, are not read. They can be real work, so MDE does not
delete them by itself, but nobody should have to know of them either: Settings → Stored data shows them and deletes them when asked
(`src/main/earlier-data.ts`), with the files that were left out of the import. On Windows that version has a folder of its
own in the roaming profile, which goes whole, unless it is open. Only an installed MDE without `--user-data-dir` looks
there. `Local Storage` is not on that page, since Chromium has it open while MDE runs: it goes at every start. The import can go once
nobody updates from 0.2 any more.

To Do is in `todo_project` and `todo_task`, in the order it shows them.

The terminal's tabs and layouts are kept in the window's settings (`mde.inbox-terminal-layout`). A layout is a binary tree of
pane identities and splits (stable split ID, axis, ratio and two children), checked strictly when it is read
back (`isTerminalLayoutTree`: unique IDs, valid ratios and a bounded node count). The renderer positions panes in
flat slots derived from the tree, keeping existing terminal components mounted as splits are inserted, removed or
reordered. Terminal preferences are there too (`mde.terminal-settings`).

The selected Inbox thread's ID is saved in the window's settings (`mde.workspace-navigation`) whenever it
changes after startup. Initialization restores the thread only when it exists in the loaded Inbox (including newer
thread events received during startup). A missing thread opens the Inbox's new-thread page; that page's empty selection
is also remembered. Missing, malformed or unavailable storage opens the new-thread page. The open To Do project's ID is
kept with it; one that is gone gives way to the first.

**What lies over the window.** The Inbox is the only view. The drop-down terminal lies over it, drawn by
`components/WindowOverlay.tsx`: dropped down over two thirds of the height with a veil beside it, where a click puts it
away, or filling the window with the button in its header. Neither is kept between runs, and the keyboard goes back to
where it was. Opening something beneath puts it away (`uncover` in `store/terminal-place.ts`).

F7 shows To Do in the sidebar with the keyboard in the field for a new to-do; pressed there it hides the sidebar and gives
the keyboard back, and pressed elsewhere while To Do is on screen it goes to the field (`toggleTodo` in
`store/todo-panel.ts`). Like F9 to F11 it is caught in the main process
(`src/main/todo-key.ts`, `before-input-event` of the window and of MDE browser pages), so terminals and browser pages
never see it, while the renderer says it is ready (`todo-key:active`), and sent to it as `todo-key:toggle`. A held key is
swallowed. An open dialog ignores the key. F2 stays the rename key and F5 the MDE browser's reload.

#### Keyboard shortcuts

Every shortcut is an entry of `src/shared/shortcuts.ts`: its name, group, the places it answers in, and its keys on
Windows/Linux and on a Mac. The renderer, the main process and Settings → Keyboard shortcuts all read that list, and
nothing else spells a changeable key out: `test/shortcuts.test.ts` fails on a key typed into any other source file.
(This document names the keys MDE comes with.)

- **Matching.** `chordOf` turns a key press into a text such as `Ctrl+Shift+F`: the letter the layout gives, or the
  US letter of the key's place where that is no Latin letter; digits by their place; Shift is part of Plus and Minus.
  In the page, `isShortcut(event, id)` (`store/shortcuts.ts`) compares it with the keys in force. What each handler
  does with the key, and when it stands back (in a terminal, under a dialog), stays with the handler.
- **Showing.** `useShortcutLabel(id)` gives the key for a tooltip, a keycap and `aria-keyshortcuts`, and follows every
  change; it is empty for a command without a key, so the mention goes away.
- **Storing.** Only differences from the defaults are kept, in the window's settings (`mde.shortcuts`), checked
  on reading. An empty list is a command without a key. A chosen key wins over another command's default, so a new
  default in a later version never takes a key away.
- **The main process** (`src/main/shortcut-keys.ts`) catches the commands marked `main`, which must work in a terminal or
  a browser page. It starts with the defaults; the renderer sends the changes when it starts and after each
  one (`shortcuts:set`, validated: known commands, at most three well-formed chords each). The window menu has keys of its own (Ctrl+R reloads, Ctrl+W
  closes); for a key a page command has, it is told to stand back (`setIgnoreMenuShortcuts`).
- **Setting keys.** A row (`components/settings/ShortcutRow.tsx`, also Voice's Dictation shortcut) records through
  `lib/use-key-capture.ts`: while it waits, `shortcuts:recording` and the store's `recording` flag turn every shortcut
  off, in both processes, until the keys are let go. Esc cancels, Backspace removes the key. `refuseChord` says no to
  keys of the system, of text editing, of plain typing, and to the fixed ones (`fixedShortcuts`: Ctrl+1–9, copy and
  paste in a terminal and the like, listed folded at the end of the page).
- **Clashes.** Two commands may share a key when they have no place in common (Ctrl+Enter in the message box and in a
  terminal). Otherwise the row asks (`store/shortcut-editor.ts`): Swap gives the other command the key being given up,
  Replace takes it away from it. Resetting a command asks the same when its default was given to another. Swaps, removals and
  Reset all can be undone for a few seconds. A row also says when its key takes something from terminal programs.

### Settings

The Settings dialog's Terminal section controls terminal behavior, including whether Escape exits
the temporary fullscreen view; it is enabled by default. Ctrl+Shift+Enter toggles fullscreen for the
focused terminal pane. The Sidebar section controls whether terminal pane entries appear
beneath each session; this preference is global and stored with the local terminal settings. The
OpenCode section (shown on macOS and Windows only) sets the command that starts OpenCode for the
Inbox, which is its background service, and opens the OpenCode configuration
editor (see **OpenCode configuration editor** below). A command that is empty or contains a control
character is explained under the field and not used: the Inbox keeps the previous one. The Browser section chooses
where a left-clicked web link opens and lists the hosts the MDE browser may open (see **MDE browser** below). The application theme and zoom are also adjustable
(see **Themes** below). The Appearance section sets the terminal
font family, size and line height, and separately the font family of the file viewer's source code
preview; both families are chosen from the same list of installed monospace fonts and default to
its first entry. The code preview font family also applies to Inbox tool input, output and error
blocks, edit/write diffs (including line numbers and change markers), and their file paths and
change counts. Changes take effect immediately in the open conversation, including content
expanded or streamed afterward; code preview font selection is independent of the terminal font.

The interface text is set in Inter, bundled with the app (`@fontsource-variable/inter`, imported by
`main.tsx`; SIL Open Font License, listed in `THIRD_PARTY_NOTICES.md`), so every system draws the same
letters; `--font-sans` falls back to Segoe UI and the system font. In Inbox chat replies (`.chat-markdown`)
the text is 14px with a line height of 1.65 (the user's own messages match) and the width of the column is
unchanged. A reply has two levels of text: its words use `--chat-text`, the theme's text color mixed a little
toward the background, and its headings and bold use `--chat-strong`, a little brighter than the
text color on a dark theme and the text color itself on a light one. Inline code keeps the color of the text it is
in, on a soft chip (6% of the text color). Tables are drawn with hairlines only: no frame and no lines between
columns, a muted head over one stronger rule, faint lines between rows, and digits of one width so a column the
reply aligns right (`---:`) lines its numbers up. The words start at 95% of the text
color, but never drop below 10:1 against the ground: `getChatTextMix`
(`theme/themes.ts`) gives a theme whose text is already soft more of it (up to the full color), and
`applyApplicationTheme` hands the shares to the page as `--chat-text-mix` and the other `--chat-*-mix` variables.
The quieter levels have floors of their own: `--chat-step` 5:1, `--chat-aside` 4.5:1 and `--chat-aside-faint` 4:1.
The high-contrast themes keep the words at full contrast. Paragraphs and lists sit 0.65rem apart, bold is 700, and
links are told by their color alone (a dotted underline on hover). Headings are sized in `rem` (1.25, 1.125, 1 and
0.875rem), with more space above them than below, so each sits with the section it opens. Reasoning keeps its own
muted color. Inline code uses the code preview font at 0.88em in regular weight on a faint tint (it does not take
on the bold of the text around it), and list items sit close together.

The person's own messages sit on `--chat-bubble`: `active` on a dark theme and the lighter `hover` on a light one, where
a darker bubble draws the eye off the reply.

What a step of the agent's work was about (the command, the file of a row) uses `--chat-step`, a level below
the words (full contrast in the high-contrast themes), and brightens when the row is hovered. The rest of an
activity line (the verb, its icon, the summary of a run of steps) sits back too: a `.chat-aside-line` swaps the
theme's muted and faint text colors for `--chat-aside` and `--chat-aside-faint`, the same colors mixed further
toward the background, so the lines stand out less against the replies. The conversation
is spaced by what meets what, not by OpenCode's messages, which break at every round of tool calls: the
transcript and each agent message are a `.chat-flow`, and each piece carries `data-flow-start` and
`data-flow-end` (`user`, `text`, `step` or `header`, from `flowAttrs` in `chat-ui.tsx`). Rows stack with
no gap, so a run of steps reads as one list. The agent's words keep 0.5rem from the rows around them and 0.75rem
from each other, the line that opens a turn sits 1.25rem under the person's message and the work or answer
0.875rem under its hairline, and the person's message has 1.75rem on either side of anything else.
Rows (`data-flow-row`) reach 0.375rem out to the left, so their icons line up with the words and the padding of the
hover background sits outside the column.

A shell command's row, in the chat and in the sidebar's Tools tab, shows the steps it chains rather than its
first line (`commandView` in `src/renderer/lib/shell-command.ts`, drawn by `ShellSteps.tsx`). It splits on `&&`,
`||`, `;`, `&` and line breaks outside quotes, `$(…)`, backticks, subshells and braces; a pipe stays within its
step. A heredoc, an `if`/`for`/`case` or quotes that do not close leave the command whole, shown by its first
line. The tool's `workdir` and any leading `cd` (also `pushd`, `Set-Location`) fold into an `in <folder>` chip:
none for the thread's own folder, a quiet one inside it, a `warn` one outside it or for a target MDE cannot
follow (`$DIR`, `-`). A `cd` later in the chain stays a step, marked the same way. A thread on a Windows path
reads backslashes as separators and compares paths without case. The whole command is always in the opened row
and the row's tooltip.

The Appearance section also has a **Card terminals** switch (`terminalCards` in the local terminal
settings, off by default). Off, panes tile edge to edge, divided by a 1px line. On, `TerminalView` draws
every pane as a rounded card on the panel background with a 6px margin around and between the cards
(`TERMINAL_CARD_GAP_PX`; `terminalLayoutGeometry` takes the gap, and the dividers sit in the middle of it,
showing as a thin rounded bar on hover). With more than one pane, the pane that last took focus gets an accent
border and glow, and the titles of the others are muted; a lone pane is not singled out. The switch applies
at once.

The Settings dialog is a single dialog mounted by `App` (`src/renderer/components/SettingsDialog.tsx`)
and opened through the workspace store's `openSettings(section)`, so any view can open it at a
given section. The Settings button at the foot of the left sidebar opens it at Appearance and is there in every view.

It is a large window (up to 72 × 46 rem, inside the MDE window): a sidebar with a search field and the sections in
three groups (General: Appearance, Notifications, Keyboard shortcuts; Workspace: Inbox, Terminal, Browser; Agents:
OpenCode, MDE MCP, Sandboxes), About MDE at its foot. OpenCode and MDE MCP are only offered where the Inbox's
OpenCode runs (macOS, and Windows through WSL). Each section is a page of titled cards of rows, built from
`components/settings/settings-ui.tsx`: `SettingsGroup` (a card), `SettingRow` (name, one line on what it does,
control on the right), `SwitchRow` (a row that is a switch) and `SettingsBlock` (a larger panel that keeps its own
layout, such as the sandbox settings). The theme is chosen from preview tiles on Light and Dark tabs
(`settings/ThemePicker.tsx`). The Inbox section holds the switches of the Inbox toolbar's ⋯ menu (which stays as a
shortcut) and Search parked threads; the terminal's font, size and line height are under Terminal, the code font
under Appearance.

**Search.** Typing in the field (Ctrl+F from anywhere in Settings) shows the matching settings of every page at once
under their section, still editable in place, with the words marked; every word must match. Rows match their name,
description and keywords. Every page is built of such rows, including the larger panels (Notifications, Browser,
Tool reviewer, MDE MCP, Sandboxes, whose form fields and cards are search-aware themselves, the Inbox
sidebar terminal); what belongs to a row but is drawn outside it (such as WebRTC's warning) follows its
row through `useSettingVisible`. Keyboard shortcuts follow the Settings search too, which then replaces their own
field. A `SettingsBlock` matches as a whole by its title and keywords and is then shown entire; only the theme tiles
and About use one. A new setting must be searchable (see `AGENTS.md`).
Cards and pages with no match are hidden with CSS (`:has([data-setting-match])`), so the search needs no separate
index. Escape clears the search before it closes Settings, and choosing a section clears it too.

### OpenCode configuration editor

Settings → OpenCode → **Edit configuration…** closes Settings and opens a second dialog
(`OpenCodeConfigDialog`, mounted by `App`; its open flag is `opencodeConfigDialog` in the workspace
store). It edits the parts of OpenCode's **global** configuration file that matter most, and is not a
full configuration UI. It is offered only on macOS and Windows, where the Inbox and OpenCode run (on
Windows, inside a WSL distro chosen at the top of the dialog; changing distro is disabled while there
are unsaved edits). Per-project configuration files are not edited.

It speaks OpenCode 2's own keys only, and never converts anything:

- **Permissions** (`permissions`): an ordered list of `{ action, resource, effect }` rules, effect
  `allow`, `ask` or `deny`. OpenCode checks them in order and the **last** match decides; with no match
  it asks. The tab edits the list in place (action with a datalist of the known actions, resource,
  Allow/Ask/Deny, move up/down, delete) and offers three quick rules. A rule whose action is the V1 name
  `bash` or `task` gets a hint, since OpenCode 2 matches `shell` and `subagent`.
- **Providers** (`providers`): custom providers whose `package` is
  `@opencode/ai/providers/openai-compatible`, with a base URL (`settings.baseURL`), the *name* of an
  environment variable for the key (`env`), and models (id, name, context and output limits, tools,
  image input). A provider with any other package is listed read-only and left byte for byte as it is.
  A provider's id cannot be changed once it exists.
- **Disabled providers** (`policies`): a switch per provider turns the entry
  `{ action: "provider.use", resource: <id>, effect: "deny" }` on or off; a resource may be a glob such as
  `ac*`. The rows come from the running service's provider list (which no longer shows a disabled
  provider), the custom providers in the draft and the ids already denied in the file, and an id can be
  typed in.
- **Left alone.** Older keys (`permission`, `provider`, `disabled_providers`, `enabled_providers`) are
  reported ("OpenCode still applies them, and MDE leaves them as they are") but never read into the
  forms or rewritten. A provider disabled through `disabled_providers` shows a locked switch.
  An `enabled_providers` list is reported because it limits which providers are offered whatever the
  switches say. Everything else in the file (the `mcp` section, agents, theme, comments) is kept.

The forms edit a **draft** held in a Zustand store (`store/opencode-config.ts`). **Save** is enabled when
the draft differs from the file and passes `validateDraft`. A **Source** tab shows the file as it would
be after saving, read-only (`CodeViewer`), with the values of secret-looking settings hidden; the text
comes from the main process (`opencode-config:preview`). **Revert** puts the draft back, and closing
with unsaved edits asks first. If the file is not valid JSON, the dialog shows why and refuses to edit
it, since OpenCode silently ignores such a file; if the file changed on disk after it was loaded, Save
fails with a message and a Reload button, which discards the draft.

In the main process (`src/main/opencode/config/`), `files.ts` finds the file (native, or inside the
distro through its login shell and the `\\wsl.localhost\<distro>` share), `edit.ts` reads a draft out of
the text and applies a draft back to it, `jsonc-edit.ts` makes the text edits (keeping comments, indentation,
line endings, trailing-comma style and the layout of neighbouring entries), and `service.ts` ties them
together with a revision check and serialized, atomic writes. The security properties are in
`docs/security.md` under "OpenCode configuration boundary". OpenCode reloads the file by itself within a
few seconds (verified against OpenCode 2.2.6), so there is no restart step; after a save MDE only drops
the model list it cached for the Inbox, and reads it again when OpenCode says that its models changed.

### MDE MCP

Agents can start Inbox threads through MDE's own MCP server, `mde`. Settings → **MDE MCP**
(`MdeMcpSettings`; on Windows for the WSL distro chosen there) shows whether OpenCode's global configuration
has it and offers **Install**, **Update** (the entry starts another copy of MDE, or was edited) and
**Remove**. The MCP chip's menu links there when no `mde` server is listed. OpenCode picks the change up
within a few seconds (verified with 2.2.6), so there is no restart.

The entry is `mcp.servers.mde = { type: "local", command: [<MDE>, --mcp-bridge, --mcp-target=<target>] }`.
An MDE started with its own data folder (`--user-data-dir`, as a second, development copy is) adds
`--mcp-user-data=<that folder>`, since its socket and token live there; Electron does not apply
`--user-data-dir` to the bridge, which never becomes ready. OpenCode starts that command once per project folder (in that folder) when it first needs the folder's MCP
servers. In WSL `<MDE>` is the Windows executable's `/mnt/...` path, run through WSL's interop; in
development it is Electron followed by the app folder; both then use the development data folder (see **Development
data**), so no folder is named. MDE in bridge mode (`src/main/mcp/bridge-main.ts`) does
nothing but serve MCP on stdio (`protocol.ts`, JSON-RPC 2.0, newline-framed): it answers `initialize`,
`ping` and `tools/list` from the fixed list in `src/shared/mde-mcp.ts`, and passes each `tools/call` to the
running MDE over a local socket or named pipe (`bridge.ts`, `endpoint.ts`), one connection per call, so the
bridge outlives MDE being closed and opened again. A bridge is still a whole Electron, whose Chromium keeps cache files open,
and on Windows an open file would stop MDE from moving its data folder. So each bridge gives Chromium a temporary folder,
`mde-bridge-<process ID>-<random>` (`bridge-folder.ts`), and only reads the token from MDE's. It deletes the folder when it
exits; what is left, after a kill or while Chromium's helpers still have it open, goes when the next bridge or MDE starts. On Windows the bridge reads OpenCode's requests from file
descriptor 0 directly: Electron gives a GUI program's main process a `process.stdin` that ends at once, even
when the parent (OpenCode in WSL, through interop) passed a pipe, and the bridge then quit before reading
anything. The Windows build also writes a stray CRLF to stdout before any of MDE's code runs; OpenCode 2.2.6
skips that blank line. With MDE closed a call returns "MDE is not running" as a
tool error. The listener (`listener.ts`) checks the token and the request's shape and hands it to
`MdeMcpTools` (`tools.ts`), which `src/main/mcp/index.ts` wires to the Inbox store and chat service.

Tools:

- `list_projects`: the Inbox projects of the caller's OpenCode (name, directory, and the worktree's branch
  and base for a worktree project).
- `create_thread({ prompt, directory?, agent?, model?, worktree? })`: starts a thread and returns its
  ID, title, project and directory at once. OpenCode sends the calling session in each call's `_meta`, so the
  thread whose agent asked (the parent) is known when it is an Inbox thread or one of its subagents (followed
  up the session's parents with `InboxChatService.threadOfSession`). The new thread takes the parent's
  permission mode; agents cannot choose one, and for a caller whose sessions lead to no thread the
  configuration decides. A call whose caller cannot be told (no session, a chain past four parents, an
  unreadable session) is refused, since its thread's permissions cannot be. The answer names the mode. Defaults: the parent's directory
  (else the bridge's working directory), preferring the parent's project when several match; the parent's
  model (else the new-thread page's); the page's agent (else `build`). A directory that is not a
  project yet is checked like **Add project** and added without becoming the page's choice. `worktree: {}`
  cuts a worktree from the directory's current branch (`base` and `branch` can be given), never from a
  worktree project. The new-thread page's saved agent and model are not changed. If the first message
  cannot be sent, the thread stays idle with the prompt as its draft, and the tool reports an error.

A thread started this way carries `spawnedBy: { threadId? }` in its record. The header's capsule shows a bot
mark on the project icon, its inspector "Started by <parent>" (a link to it) or "Started by an agent", and the
sidebar row a small bot icon. It appears like any
other new thread, under Working, without taking focus; projects an agent adds reach the window through the
`inbox:folders-changed` event. Limits: 10 threads a minute across all agents, and chains stop at three levels
of agent-started threads. Security details are in `docs/security.md` under "MDE MCP boundary".

**Bridges stop while MDE is closed** (`src/main/mcp/standby.ts`). OpenCode keeps a bridge running for as long
as its service runs, also after MDE quit, and on Windows a running `mde.exe` cannot be replaced, so an update
or a rebuild would fail until the service restarted. A bridge cannot simply exit: OpenCode 2.2.6 then lists the
server as failed and does not start it again, not when idle and not for a new session, until someone connects
it. So MDE uses OpenCode's own switch:

- **On quitting** MDE asks OpenCode for the MCP list of each directory it named in a request during this run
  (the service client reports them), and where `mde` is `connected` it calls the disconnect route. OpenCode
  closes the bridge's stdin and the bridge exits. The directories are saved (`mcp-standby`) before
  anything is stopped. Quitting waits at most two seconds for all of it.
- **On starting** MDE reads that file and, for each directory, first reads OpenCode's global configuration
  again: unless `mde` there still starts this copy of MDE, the directory is not asked about at all (listing
  loads it) and is dropped from the file, or kept for the next start when the configuration cannot be read.
  This is checked before every try. It then calls the connect route for each directory where `mde` is
  `disabled` or `failed`, then asks again until OpenCode says `connected`. It tries four times, 2, 5 and 10
  seconds apart, because the first start of a fresh build can be slow (Windows scans the new `mde.exe`,
  Electron starts cold through WSL) and OpenCode may still be loading the directory (an empty list). After an
  OpenCode restart `mde` is connected already (OpenCode keeps no disabled state) and nothing is done. A
  directory that still is not connected, or that OpenCode could not be asked about, stays in the file for the
  next start. Quitting during these tries ends them and keeps those directories in the file. Each connect
  sends the renderer an `mcp` chat event, so the composer's server list reads again.
- **A failed bridge is connected again** when MDE lists a directory's MCP servers (`revive`, through the
  chat service's `onMcpServers`) and finds its own `mde` server `failed`, once per directory and run. That
  covers a bridge ended without MDE asking: MDE crashed or was killed, the Windows build script stopped a
  leftover, or the directory was not used in the run that quit, so quitting never stopped its bridge. A server
  switched off by hand is `disabled`, never `failed`, and stays off.

Only directories from this run are asked about, because asking about another one would make OpenCode load it
and start its MCP servers. And only where the configured entry starts this copy of MDE (`installed`, not
`outdated`), so a second MDE with its own data folder does not switch off the bridges of the first. A server
someone switched off by hand is not `connected` on quitting, so it is not written down and stays off. What
quitting does not stop: the bridges of a crashed or killed MDE, and a bridge in a directory only a terminal
`opencode` session used. Restarting the OpenCode service ends those; if one is killed instead, it is revived
as above the next time MDE lists that directory. While MDE is closed, agents elsewhere do not see the `mde`
tools at all, where before a call answered "MDE is not running".

**Terminals agents open.** `open_terminal({ command?, directory?, title? })` adds a pane to the Inbox terminal
(the one in the sidebar's Terminal tab, or floating) whose shell starts in the directory (default: the
parent thread's, else the bridge's working directory), and returns once the shell has started, saying whether
the command runs, waits for approval, or there is none. The agent never sees the terminal's output; the tool
is for things the person should see or keep running. `MdeMcpTools` checks the arguments; the directory is
resolved and checked like a project folder (but not added as one); then `AgentTerminals`
(`src/main/mcp/agent-terminals.ts`) sends `agent-terminal:open` to the window. The window's
`useInboxTerminal.openForAgent` (configuring the WSL distro first if the terminal was never shown) picks the
pane: split off the last pane, to the right where the terminal is wide, below in the sidebar; refused once there are nine
panes. It answers `agent-terminal:claim` with the new pane's terminal ID, and main starts that pane's shell
itself (`start` in `ipc.ts`): only a new pane of the Inbox terminal (not one
already running), only when the directory is in the environment the Inbox terminal runs in, and
through the saved-directory record so the ordinary launch checks the folder again. The PTY starts with
`background: true`: `PtyManager` keeps its output (the last 2 MB) until a view attaches (the renderer's next
`pty:ensure` for it), so the shell runs while nothing shows it, for instance while the terminal is
hidden with F11. While its output is kept, main answers the shell's terminal queries itself
(`src/main/pty/held-queries.ts`: device attributes and status reports as xterm.js would, other reports left
unanswered) and takes them out of the kept output; otherwise xterm.js answered them only when the pane
appeared, and a reply such as `ESC[?1;2c` landed at the prompt as typed text (`1;2c`) in front of the command. Only then does the window add the pane to the layout, with the title, without taking the
keyboard and without showing a hidden terminal; if the layout changed meanwhile so that the pane would get
another place (the pane it was to go beside closed), the shell is ended instead. The pane keeps the random key
it was claimed with, so a pane the person split meanwhile does not take it. A window that cannot add the pane answers `agent-terminal:refuse` with
the reason; one that does not answer within 20 s fails the call; panes still being opened for other requests count
toward the pane limit, so requests at once cannot pass it; at most four requests wait at once, and
agents may open ten terminals a minute.

The command is typed by main from its own copy (`writeWhenStarted`: on the shell's first output, or after
3 s, followed by Enter). Settings → MDE MCP → **Commands in terminals agents open** chooses **Ask
me first** (the default) or **Run without asking**, kept with MDE's settings (`mde-mcp`). When
asking, the pane shows an approval bar (`AgentCommandBar`, through `TerminalView`'s `paneNotice`) with the
whole command, the thread that asked, and **Run**, **Run, and allow for an hour**, **Don't run**
(`agent-terminal:decide`). The hour is kept in memory only, shown under the setting with **Ask again now**,
and a change to the setting made while a pane is being added still applies to it. Closing the pane or its
shell ending drops a waiting command.

While the terminal cannot be seen, an agent opening one puts a dot on
the activity bar's Terminal icon until it is shown. While commands wait, the dots stay, and the button's accessible
name says so ("a command waits for approval"), until they are answered.

**Terminals put into a message.** With Ctrl+Shift held, a pane of the Inbox terminal is picked up as it is for
swapping panes (`beginReorder` in `TerminalView`); carried out of the terminal it shows a small chip with its
title beside the pointer, and a message box under the pointer gets an accent outline
(`src/renderer/terminal/reference-drag.ts`: a box takes part with `data-terminal-drop` and the
`mde:terminal-drop` event). Let go there, the box asks main for the pane's reference (`terminal-reference:create`)
and writes it where it was dropped as `[terminal:<ref> "<title>"]` (`src/shared/terminal-references.ts`).
The text is what is kept and sent: the agent reads it as it is, and the box (a CodeMirror widget, one atomic
piece) and the conversation (`TerminalReferenceChip`, which brings the pane into view on a click) show it as a
chip. The ref is ten random letters and digits that main maps to the pane's terminal ID and to the shell it
runs (`src/main/mcp/terminal-references.ts`, in memory only, the newest 200). A ref names one shell, not just
its pane: the PTY manager gives every shell it starts a random ID (`PtyManager.shellId`), kept after the shell
exits and replaced when it is restarted or disposed, and main reads a pane only while it still runs the shell
the ref was made for, checking again when the window's answer arrives. Restart, a change of the Inbox
terminal's WSL distribution and a new start of MDE all start a fresh shell under the same terminal ID, so each
ends every ref to the earlier one; dragging the pane in again makes a new ref. Refs are not kept between runs (no
shell outlives MDE).
A new pane of the Inbox terminal also gets a random key (`randomPaneId` in `src/renderer/terminal/tabs.ts`),
never one a closed pane had, and the window tells main when a pane closes
(`terminal-reference:forget`). An agent given a pane therefore never reads a shell the person did not share.
Only Inbox terminal panes that are running can get one. After a drop the box asks whether OpenCode's configuration
for the thread's target has the MDE MCP (`mde-mcp:status`); when it is missing, or starts another copy of MDE,
a line under the box says the agent cannot read the terminal and links to Settings → MDE MCP. It goes once no
terminal is left in the message.

`read_terminal({ terminal, lines? })` reads such a pane: main sends `terminal-read:request` to the window, which
answers `terminal-read:answer` from the pane's xterm.js buffer (`terminalBufferText` in
`src/renderer/terminal/read-output.ts`: scrollback and screen, lines xterm wrapped joined again, the empty rows
under the prompt left out, no colours since xterm keeps them as attributes) with the title, the shell's
directory and whether it still runs. 200 lines unless asked, at most 2,000 lines and 60,000 characters (the
newest end), 5 s for the window to answer, eight readings waiting at once. A pane that was closed, or whose
shell restarted since it was shared, is a tool error saying so and asking for the pane to be dragged in again.

**Views agents show.** `show_view({ title?, root, elements })` shows the person a dashboard, chart or table in
the chat, where the agent called it. The format follows the idea of Vercel's json-render (a `root` and a flat map
of `elements`, each `{ type, props, children }`), with MDE's own small set of components and its own code:
layout (`Stack`, `Grid`, `Card`, `Tabs`), content (`Heading`, `Text`, `Callout`, `Badge`, `Divider`, `Stat`,
`Progress`, `KeyValue`, `Table`) and charts (`BarChart`, `LineChart`, `AreaChart`, `DonutChart`, `Sparkline`).
`src/shared/view-spec.ts` holds the catalog, which also becomes the tool's description, and `checkView`, which
turns the flat elements into a checked tree or lists what is wrong by JSON path: unknown components or props,
an element without a place or with two, nesting deeper than 8, and the limits (150 elements, 6 series of 400
points, 200 table rows, 6,000 numbers, 48,000 characters in all). The bridge answers the tool itself
(`src/main/mcp/views.ts`) with that check, so it works while MDE is closed and the agent reads exactly what to
fix. MDE does not store views: they live in the transcript as the call's arguments, which OpenCode keeps whole
in Code Mode (`state.metadata.toolCalls[].input`, checked with OpenCode 2.2.6 for a 14,000-character view)
and the parser keeps whole up to 64 KB (other calls' arguments are cut at 4 KB). The window checks them again
(`viewEntries` in `src/renderer/lib/chat-views.ts`) and draws the checked tree, never the raw JSON
(`ChatViewCall`, `components/views/`). A call still arriving shows "Preparing a view"; one that failed, was
cut or does not pass shows "Could not show a view" with the reasons and the JSON. A view part breaks a run of
grouped activity, and is drawn as itself, as a question is.
Each view has a **JSON** toggle for what the agent sent, each bar or line chart a table of its numbers. Charts
are SVG drawn by MDE (`ViewCharts.tsx`): one value axis, bars at most 24 px with a rounded end, 2 px lines, a
legend from two series on, values on hover. Series take a fixed palette (`--view-series-1..6` in `index.css`,
a dark and a light step), checked for colour-vision-deficiency and normal-vision separation, rather than the
theme's colours; status colours keep their meaning. A grid drops columns as the chat narrows (a container
query on `.view-frame`).

### Inbox

The Inbox lists OpenCode conversations
("threads") like a mail inbox: pinned threads first, then by the last action, the newest first (`visibleInboxThreads` in
`lib/inbox.ts`). The last action (`inboxLastAction`) is when the agent finished, failed or asked something, or when a run
began. Nothing else moves a row: not reading a thread or marking it unread, and of the states only being at work
(see **Working** below). The rows do not change their height with it either.

The list is in groups (`inboxThreadGroups`): **Pinned**, **Working**, **Recent** (the last seven days) and **Older**; empty
groups are left out. All but Older have roomy rows, one for each thread; under Older each thread is one quiet line.
There are no headings for days: each row has its time.

**Working** has the threads whose run is going on, the run that began last first. One that stopped to ask something stays
there, since its run goes on with the answer, so it does not go back and forth with each question; a pinned thread stays
under Pinned. Working is right above Recent, and a run that ends is the last action, so its thread comes out at the top of
the list below. A switch in the toolbar's menu and in Settings → Inbox (**Working section**, `mde.inbox-working-group`, on
by default) turns the group off, which leaves its threads in Recent. While there is a Working group, it and Recent have a
heading; otherwise only Older has one. (Every group is named for screen readers.) A heading counts its threads from two on.

**Older** is folded up to its heading until it is opened (`mde.inbox-older-open`). Folded, it still shows the open
thread, the selected ones, and those that are unread or need you. It does not fold under the Unread and Parked filters,
while the list is narrowed to running sandboxes, or when it is the only group. The groups also apply under the filters; a
search shows its results instead (see **Searching threads** below).

A roomy row (`InboxThreadRow` in `InboxPanel.tsx`, `roomy`) has the project's picture and name and the time
on its first line, so that its right edge is one straight column, and under it the title with the marks after it. While only one project is in view among the
listed threads and drafts (or with a project filter) its name would say the same thing on every row, so the first line
is left out and the marks and the time follow the title. A row under Older is one line: the project's picture (under
the same condition), which is gray and faint until the row is pointed at, the title, the marks and the time. The time is
short ("now", "5m", "3h", "7d"; the exact date as a tooltip), and what is going on takes its place (see below).
The marks are a few small glyphs for what a row must not
hide: a pin, a calendar with a clock for a thread an automation started (`AutomationThreadMark`, named in its tooltip), a box for a sandbox thread (`SandboxThreadMark`: a green tile while the sandbox runs, a faint outline while it
does not, amber with a count while connections wait for an answer, which
hold the agent up; its tooltip has the sandbox, its stack and its state), a branch for a thread in a worktree (named
in its tooltip), a crossed folder for one whose worktree was deleted, and a pen for an unsent message in its box.
Everything else (the branch, the model, the permission mode, a fork, the agent that started it) is in the
hover card, which says each in words.

The titles of read threads with nothing going on are softer (`--title-rest`, held to a readable contrast in every theme by `getRestingTitleMix`), so only the open thread and those with news
are in the full text color. Unread is a heavier title, and "Done" where the time is, or a dot before the time when
there is no state to name; there is no tint on the row. The open thread is a flat card
(`.selected-row`: the raised color and a hairline, no shadow), as is an open draft or the chief of staff; every row has a clear border of the same width, so opening
one moves nothing.

Rows and panel are memoized: the list can hold hundreds of rows, and drawing them all again on every change in the window
made opening a thread, F10 and dragging a sidebar slow. A row therefore gets handlers that keep their identity
(`rowHandlers`), and what only its menu needs (the Snooze times, whose dates are slow to format) belongs in a component
the menu draws once it is open.

**Preview line.** A switch in the toolbar's menu and in Settings → Inbox (`mde.inbox-previews`, off by default;
`store/inbox-view.ts`) adds a line with the start of the thread's last reply to the roomy rows. The main process keeps it in the thread's record as its
`preview`: after a turn ends, fails, is stopped or stops to ask, `InboxRecorder` reads the newest 20 messages from the
thread's OpenCode service (3 when those are more than the client accepts) and keeps the text of the last assistant
message that has any, as plain words on one line (`plainPreview` in `src/main/inbox/preview.ts`: no code blocks,
images, emphasis or list marks, table rules or control characters; links keep their text; cut at a word to at most
160 characters). A reply with no text, or a failed read, leaves the old preview. A fork starts with its source's.
Threads in roomy rows with no preview yet are asked for through `inbox:load-previews` (at most 200 IDs, validated) while
the switch is on, a few at a time and each once per run of MDE (a read that failed may be asked again); nothing is
read while it is off. A thread with nothing said yet keeps an empty line, so that its row does not grow later. A sandbox thread's conversation is in its container, so while the sandbox is not running a thread with no
preview says "Start the sandbox to see its last reply", and its preview is read as soon as the sandbox runs.

**Hover card.** Resting the pointer on a row for 325 ms (or reaching it by keyboard) opens a card beside it
(`ThreadHoverCard`) that says in words what the row draws or leaves out, each fact once and without explanations. At
the top are the project, the status (Done included; a working thread with how long it has been going), the full title,
when it was last active and an error from its first message. A tinted panel then shows the workspace: a sandbox by its
stack, state and ID, a worktree by the name of its own folder (what tells two worktrees apart, as their branches may
not), or the project folder; the WSL distro when it runs in one; and the branch as a point on a line, under the one it
was started from when that is known, with the lines added and removed. Below are the model by its full ID (the provider
faint, wrapping before the model's name when it is too long), the permission mode, and a line for each mark: sandbox
connections waiting for an answer, forked from which thread, started by which agent or automation (and its schedule),
read only, pinned, an unsent message, parked, snoozed until when, tasks in the background. It repeats what the row has on purpose, so it reads on its own. It is only a look:
it takes no pointer or focus, is hidden from screen readers (each icon in the row has its own label), and closes when
the pointer leaves the row, on any press, key, scroll or menu, and when the changes chip's own list opens. A roomy row says Done only while the thread is unread, as finished is what a thread normally is (the thread's header never does), so a status shows
only where something is new, going on or wanted, and then in the time's place (the time is in its
tooltip, and comes back once the thread is read); a finished thread back from a snooze still says "Woke up". A
snoozed thread shows when it comes back there instead. A working thread shows only the spinner and how long it has
been going ("1m 30s"; with background tasks, those are in its tooltip), as the row has room for no more. A status
mark is one of: Needs input or Needs permission, Done, Failed, or Working. The mark (`StatusMark`, `.status-mark` in `index.css`, also used in the thread header) is a small tile in the state's color with a sign of 7×7 pixels cut into it, in the shape of the project pictures beside it, and a label. The sign tells the states apart without the color: a question mark for Needs input, a lock for Needs permission (both tiles beat, but not under reduced motion), a check for Done, a cross for Failed and a sun for Woke up. "Needs" has the heavier type. Working is the neutral one, an accent spinner with no tile. The label is the state's color mixed toward the text color, so it reads on dark and light themes; `test/status-mark.test.ts` holds every theme to a readable label and a visible sign. The tab
shows how many threads have activity you have not opened. The
list can be searched (see **Searching threads** below), and filtered to All, Unread or Parked (see **Toolbar** below).
Unread includes threads waiting for an answer or permission even after they have been opened, until
they no longer need input. Parked threads stay under Parked. Hovering or focusing a row shows its button where the state or time was: Park, with a parking sign, or
To Inbox, with a tray, for a parked thread. It is drawn as a state's mark is (`RowActionMark`, `.row-action`), but gray so that it is not taken for one; pointed at, the parking sign turns blue. The context menu pins or unpins a thread, marks it read or unread, snoozes it (see **Snooze** below), parks
it, forks it, or deletes it. Pinned threads are at the top, the most recent action first. Pins respect the
status filter, so parked pinned threads stay under Parked. The optional `pinned` flag is saved in
the thread's record through `inbox:set-pinned`; older records without it are unpinned.

The button just left of the thread's title (`ThreadListToggle`; in the top-left corner of the new-thread page, which has
no header) hides the left-hand sidebar with the thread list so the conversation gets the full width, and shows it
again. The sidebar is only hidden with CSS, not unmounted, because the Inbox panel also handles Ctrl+N and reads the
drafts. The choice is kept in the window's settings (`mde.inbox-thread-list-hidden`), off by default, and only applies in the
Inbox. Ctrl+O still goes to any thread while the list is hidden.

Dragging the thread list's right edge makes it wider or narrower (`components/inbox/ThreadListResize.tsx`): never under
220 px, never over 640 px or 40% of the window, and never so wide that the conversation beside it gets narrower than
480 px. The edge is the same keyboard-operable separator as the right-hand sidebar's (`components/ui/resize-handle.tsx`:
arrows by 16 px, 64 with Shift, Home and End for the limits, double-click back to 260 px). The width is kept in
the window's settings (`mde.inbox-thread-list-width`). While the
list is hidden it has no handle, and peeks out at the width it was given. On screen, both sidebars are laid out by
CSS alone: the conversation has a 480 px `min-width` and the sidebars shrink, down to their minimums, when the
window is too narrow for the widths they were given. Each sidebar measures the room it has only to stop a drag.
When those measurements also capped the sidebars' widths, the two took turns growing into the room the other had
just given up, and at some window widths the layout flipped between two states on every frame. A window too
narrow for both sidebars at their minimums beside a 480 px conversation puts the right sidebar's panel away and
keeps its icon column (the saved state is untouched); choosing a sidebar view, clicking Show or pressing F10 opens it anyway until the window has room
again, and only then, or when even the thread list at its minimum leaves less than 480 px, does the conversation get
narrower, so nothing is cut off at the window's edge (`store/inbox-room.ts`, measured in `App.tsx` from the row's
width less its fixed icon columns, never from the sidebars' drawn widths).

While hidden, the list can be shown for a moment from the window's left edge, like a hidden Dock
(`components/inbox/thread-list-peek.ts`): a 6 px strip along the window's left edge shows it after
the pointer rests there for 100 ms (not while a mouse button is held, so a drag past the edge does not), and it slides
in over the conversation and the terminal without taking room. It slides out 300 ms after the pointer leaves
it, unless a text field in it, such as the search box, has the keyboard (then it goes once the keyboard moves
elsewhere), and at once when a thread, a draft or a new thread is opened. Menus opened from it count as inside it.
Nothing is saved: the list stays hidden until the button shows it.

F9 puts the keyboard in the message box from anywhere in the
Inbox, with the caret where it was left. Like F11 it is caught in the main process (`src/main/composer-key.ts`,
`before-input-event` of the window and of MDE browser pages), so terminals and browser pages never see it, and only
while the renderer says the Inbox is on screen (`inbox-composer-key:active`); elsewhere F9 reaches the page as usual.
Before the box gets the keyboard, a file, diff, Git graph or terminal lying over the conversation is closed; an open dialog keeps
the keyboard. Pressed in the message box, F9 goes to the terminal instead while it is on screen (the sidebar's open
Terminal tab, the bottom panel or over the window), to the pane last used (`useInboxTerminal.focusShown`,
which checks that a pane's screen is on the page and not hidden); with no terminal to be seen it stays in the box. So
F9 switches between the box and a visible terminal. The box on screen listens through `lib/inbox-composer-focus.ts`. A box that
is still off, as while its draft loads, takes the keyboard once it is on, unless it has moved elsewhere by then.

F10 shows or hides the right-hand sidebar (`toggleInboxSidebar`, shared with the activity bar button), caught the same
way and under the same `inbox-composer-key:active` flag (sent to the renderer as `inbox-sidebar:toggle`), so a
terminal never sees it and on Windows it never opens the window menu. An open dialog ignores the key.

Ctrl-click (or Command-click on macOS) selects threads across the list's groups and the Snoozed section without opening them.
The open thread joins the selection when visible. The context menu of a selected thread applies its pin,
read, snooze and park actions to all selected threads, using the clicked thread's current state to choose the action.
A regular click opens a thread and clears the selection; changing the
search, filter, or project also clears it. If an operation fails, only the threads that failed remain selected.

**Snooze.** The context menu's **Snooze** submenu takes a thread out of the list for 1 hour, 5 hours, or until
tomorrow morning (the next calendar day at 8:00 on this computer's clock); each choice shows when that is, and the
time is worked out on the click. A snoozed thread carries `snoozedUntil` in its record (through
`inbox:set-snoozed`, whose validator takes only a whole number of milliseconds or null; the recorder refuses a time
not in the future or more than a year away). It leaves the list (Working included), the Parked filter, the unread
counts and the taskbar badge, and sits in a **Snoozed** section at the foot of the sidebar, the first to come back
first, with its wake time in place of its age ("2:30 PM", "Tomorrow 8:00 AM"). The section is there only while something
in the project is snoozed, starts folded up (`mde.inbox-snoozed-open`, folded by default) and, like Working, ignores the
status filter; a snoozed thread is in it even when pinned or working. During a search it gives way to the results, which have
snoozed threads too. On a snoozed thread the menu
offers **Unsnooze**, which brings it back as it was. Parking a snoozed thread ends the snooze; snoozing a parked one
moves it out of Parked. A multi-selection snoozes or unsnoozes every selected thread.

The main process wakes threads (`InboxRecorder.wakeSnoozed`): once the threads are loaded, so a snooze that ran out
while MDE was closed wakes at start; on a timer for the next one, which looks again at least every minute, since
timers do not count time the computer slept and the clock can change; and on Electron's `powerMonitor` `resume`. Waking
removes `snoozedUntil`, sets `woke`, and moves the thread to the top as new activity does, unread (`lastActivityAt` is
kept past `readAt` even when the clock was turned back). Its status mark then says **Woke up** with a sun, in
the accent color, instead of Done, Failed or nothing; it stays after the thread is read and goes once its status
changes. A wake plays no alert sound, since the agent did nothing. New
activity (done, failed, a question or permission) brings a snoozed thread back early without the Woke up mark, as a
reply unsnoozes a mail; starting work does not.

**Toolbar.** The top of the Inbox tab is one row (`InboxToolbar`): the **search field**, which is always there,
then **Filter**, **New thread** and **⋯**. A clear button appears inside the field while it has text; the first Escape
empties the field and the next leaves it. New thread (also Ctrl+N) opens the blank page (and shows as pressed while
it is the page showing). Filter opens a menu with **Show** (All, Unread, Parked) and, from two projects on,
**Project**. A narrowed list is never left unexplained: the filter button turns accent-colored with a dot, and a chip
for each filter that is on (Unread, Parked, the project) sits under the row with an X to take it off. **⋯**
(`InboxMoreMenu`) holds the display switches **Working section**, **Preview line** and **Git changes**, and **Suggest next message** for
the message box. Settings → Inbox has the same switches.

**Sidebar foot.** Under the thread list, on one row, are the tools used now and then (`InboxSidebarTools`):
**Projects** (the project manager), **Sandboxes**, **Automations** (a dot while any are on), **Usage** and **Live view**,
and at the right end MDE's **Settings** (`SettingsButton`), which the left sidebar has at its foot in every view.

**Project filter.** With two or more projects, the Filter menu's **Project** section ("All projects", with a layers
icon) narrows the Inbox to one of them. It lists every project by name with its picture, the number of
threads it has in the Inbox (parked ones left out) and, in the tab badge's accent pill, how many of those are
unread; "All projects" shows the totals. Picking one shows that project's picture and name as a chip under the
toolbar, tinted with the accent, with an X to go back to all of them. The filter applies to the thread list
and to the Drafts section, together with the status tabs and the search; a thread started in a worktree
belongs to the project the worktree was cut from, and a thread whose project was removed from the Inbox only shows
with no project picked. The empty messages name the project ("No unread threads in app."). The Inbox tab's unread
badge keeps counting every project. The choice is kept in the window's settings (`mde.inbox-project-filter`, a project's
folder ID; `store/inbox-view.ts`) and is forgotten once the projects have been read and it names none of them, so a
removed project cannot leave the list narrowed to nothing. The Project section stays in the menu, and the chip stays, while a project is picked, even
with only one project left, so there is always a way back.

**Drafts.** A new thread that was started and not sent is a draft, listed in a **Drafts** section
directly above Working. The section is not there at all while there are no drafts. A draft joins it
when its page is left with something in it, whether by choosing New thread, opening a thread or
leaving the Inbox, and it stays until it is sent or deleted, so there can be any number of them, each
for the folder it was written for. Rows look like thread rows: the first line of the text (or the
first file's name), the folder, a paperclip with the file count, and how long ago it changed, newest
first. Hovering a row says **Delete draft** where a thread says Park, with a bin that turns red when pointed at; a draft has nothing to park, so
the button asks first ("Delete this draft?") and then deletes the text and the files saved with it.
Opening a draft puts it on the new-thread page in its own folder to carry on with, and the row stays
in the list, marked as the open one, while New thread is not; choosing New thread then sets the
open draft aside and shows a blank page. Choosing New thread on a blank page, or one nothing was
typed on, does nothing. A thread started from a draft removes it. The section takes at most 35% of the
sidebar's height and folds up like Working (`mde.inbox-drafts-collapsed`); the status filter do not
apply to it, the search does (text, file name and folder), and with no draft that matches the section is not there. A draft whose folder was removed from the
Inbox is kept, labelled "Removed folder", and opens in whichever folder the page shows. A sandbox
draft stays blocked until the user chooses a destination for the new project. Unsent
text in an existing thread is not listed here: it stays in that thread's box, as before, but the
thread's row in the sidebar carries a **Draft** chip while that box holds a message or a file and the
thread is not the open one (the open thread shows the text itself). A draft also remembers how it
would start: the agent, the model and, when **New worktree** is chosen, the branch it is cut from and
the branch name typed so far. Opening the draft brings them back, whatever was chosen last elsewhere;
a draft written before this, or one whose agent or model OpenCode no longer offers, falls back to the
last choice made (or the default). A row with a worktree shows a branch icon ("Starts in a new worktree cut from ‹branch›").
**Save as draft** (a button before Send in the new-thread composer, or Cmd+S / Ctrl+S in its
box) sets what was typed aside and shows a blank page, without leaving it; a note under the composer
says where the draft went and fades after four seconds. The button is there only on the new-thread page and
only once there is text or a file.

Opening a thread counts it as read (clicking its row, even when it is already the open one, or
"Mark as read" in its context menu). Something new happening in the thread you are looking at does
not: it stays unread, with its dot, bold title and taskbar count, until you act in the thread, by
clicking anywhere in it or pressing a key there such as typing a reply (`onPointerDownCapture` and
`onKeyDownCapture` on the thread view call `markOpenInboxThreadSeen`). Coming back to the window and
scrolling do not count, so a reply that lands while you look elsewhere is not lost. While the window
is in front, new activity in the open thread also makes its row glow and its status chip, in the
list and in the thread's header, pop for about two seconds (`inboxCues` in the workspace store,
`.inbox-cue` in `index.css`; with reduced motion only the glow remains). A thread marked unread by
hand stays unread the same way.

The Inbox talks to OpenCode's background service directly (see Inbox chat). It is locked, with an explanation, anywhere MDE
cannot reach that service: everywhere except macOS and Windows with WSL. The main area shows the
selected thread's conversation, or the new-thread page when nothing is selected.

A new thread creates an OpenCode API session with the selected folder or worktree, agent, model and
variant, then submits the first message, attachments and skill mentions through the API, and is shown
as a chat. Background creation starts the agent through the API immediately. A failed first message
can be retried without creating another session. The shared shell in the right sidebar is independent
of the threads.

A thread is always a chat. Earlier versions could also show a thread as OpenCode's own terminal
interface ("Terminal chat"); that is gone. A thread an earlier version left with `mode: "terminal"` is
dropped when the file is read (the OpenCode conversation itself is not touched), and a draft or an
automation that remembered that interface simply loses it.

Threads are only the ones started in the Inbox; conversations run in terminals, and OpenCode's
history, are never imported. In the main process `src/main/inbox/recorder.ts` records each new
thread and applies the OpenCode service events of the threads it holds:

- Finishing, failing, or asking for input or permission moves the thread to the top, marks it
  unread, and brings it back from Parked, as a reply does in mail. Starting work changes only
  the status chip, so a busy thread does not keep moving. A run that is stopped sets the thread's time as well, and one MDE
  was closed during counts from its start; neither marks the thread unread.
- A finish waits for the thread's background work (`src/main/inbox/background-hold.ts`). OpenCode
  ends a turn while subagents or shells it started in the background still run, and starts a new
  turn when one reports back, so taken as they come a thread would go done and unread, working,
  done and unread again. When a working thread's turn succeeds, the main process first reads its
  running jobs (the list the background tasks chip shows, subagents' jobs included, which the chip leaves out). Shells marked `persistent: true` stay visible as Persistent but do not count toward this wait. Any other shell is waited for
  30 seconds at most, once: a server never ends, and agents forget to mark it. The thread is then done, with its running task still
  on the chip, and works again when a longer command reports back. With no remaining work the
  thread finishes at once; with some it stays working, and its status reads "Working · N in
  background" (`backgroundTasks`, never kept across a restart). The list is read again on each
  `experimental.job.updated` event for the thread and every 5 seconds. Once it is empty, the thread
  waits 3 seconds for the turn with the results (a subagent's report starts it at once); if none
  starts, the held finish is applied. A new turn, a failure or a stop replaces what was held; a
  question or permission request is shown as usual and the hold goes on. When the jobs cannot be
  read (an OpenCode without the list, a failed request) the finish is applied as it came.
- While a thread is working or waiting for an answer it carries `workingSince`, the time its run
  began on this computer's clock. Asking and being answered does not restart it; stopping, however
  it stops, removes it. It is not trusted across a restart: a thread that was working is shown
  idle on load and the stored value is dropped.
- The branch is read with the same background Git query as the terminal header, for the thread's
  folder, when the thread is first recorded and after each activity. A failed read keeps the
  previous branch.
- Deleting a thread removes MDE's record; later events for it are ignored. The dialog (`DeleteThreadsDialog`, for one
  thread or all selected ones) can also delete the conversation from OpenCode (`session.remove`), which takes its subagents'
  along, stops it when it runs, and leaves its forks. That box starts unticked, or as Settings → Stored data says
  (`mde.inbox-delete-conversation`); the button says which of the two it does. For a single thread that runs in a worktree MDE
  made, the dialog can also remove the worktree (see "Git worktrees for threads"). Main does the worktree first, since Git may
  refuse, then OpenCode, then its own record (`inbox:remove`), and stops at what fails: the thread then stays, to try again.
  Only a 404 with `SessionNotFoundError` counts as an already deleted conversation. Other errors leave the thread
  available for retry. Deleting a sandbox conversation is only offered while its containers run.

`src/main/inbox/store.ts` keeps the threads, the Inbox folders and the last composer choices in
memory, and writes each change to its row in the database as it is made. Loading validates
every record, leaves out malformed ones, shows threads that were working when MDE closed as idle, and
keeps the 5,000 most recent threads and 200 most recently used folders. A thread started in a
worktree also stores `worktree` (the folder's directory, the worktree's root, the new branch and
the branch it was cut from); like `forkedFrom` it is optional, and a malformed one is dropped
without losing the thread. A thread evicted by the 5,000-thread limit leaves its worktree on disk,
for the user to remove with `git worktree remove`. `put` tells the chat service of each thread it evicts
(`onEvicted`), which stops its reviews; its draft, side chats and review decisions went with its row. The renderer loads the list once at startup (`inbox:list`) and then follows `inbox:changed` pushes,
so opening the Inbox never waits for OpenCode or Git.

**Usage.** The **Usage** button at the foot of the Inbox's thread list opens `InboxUsageDialog`, an overview of OpenCode's
own statistics (what `opencode stats` prints): token, cost, model-call, session and active-day totals, a graph over time
split by model (`UsageChart`: a column per day; for All time per week, from Monday, or per month beyond 53 weeks), the
token mix (input, cache read and write, output, reasoning), every model used and, behind a tab, the tools
(`UsageLists`). The Tokens, Cost and Model calls figures choose what the graph and the list measure. The six leading
models get a colour each (`assignColors` in `lib/usage.ts` keeps a model's colour across ranges), the rest share a gray.
Choosing a model shows it alone: its own graph, figures and token mix. `chat:usage` names a folder; main asks that folder's OpenCode service for
`GET /api/experimental/session/stats` with `tools=detail`, the range's start (local midnight, `from`, epoch ms) and
the renderer's IANA time zone, which OpenCode uses to cut days. `parseUsageStats` keeps the numbers, merges a model's
variants into one row and orders models by tokens and tools by calls. Each OpenCode service counts only its own
sessions, so with folders in more than one place (several WSL distros) the dialog offers one tab per service, the
filtered project's first. An OpenCode without the route answers 404 and the dialog asks for an update. Nothing is
cached: opening the dialog, changing the range and Refresh read again. OpenCode has no cache either: every request
reads every message in the range from its SQLite database (in 31-day windows, one after another, with `json_extract`
over each message), so All time on a long history can take many seconds. The request therefore waits up to
`USAGE_TIMEOUT_MS` (3 minutes) instead of the usual 30 s, and while it runs the dialog shows a "Reading OpenCode's
statistics…" pill (over the previous figures, dimmed, if any) with the seconds counted from 2 s and, after 5 s, a line
saying why it takes a while.

The statistics give days only a count of model calls. For the split, `chat:usage-history` takes up to 12 spans of time
(`USAGE_HISTORY_SPANS`) and main counts each with a request of its own (`from`, `to`, `tools=none`), one after another.
The dialog sends the columns that have activity in groups of that size, so closing it or choosing another range stops a
long history after the group under way, and last the same length of time before the range, for the arrows beside the
figures. Until the split is there, and if it fails or OpenCode ignores `to` (its answer's range then ends later than
asked), the columns are plain model calls in gray.

### Live view

The **Live view** button at the foot of the thread list, or F8 (not in a terminal, where the key is the program's), shows
the agents at work as a scene over the whole window (`components/live/LiveView.tsx`, `store/live-view.ts`). Escape, F8 or
X closes it; a click on a thread's name opens the thread. On stage are the threads that work or wait for the person when it
opens, those that start later, and those that finish while it is open. When there are more than the scene has room for,
waiting threads come first, then working, failed and done ones, and a line says how many busy ones are not shown.

**The parts.** They are apart so that another scene (a Matrix, a road, an office) needs nothing but itself:

- `src/main/inbox/live-activity.ts` follows `session.tool.*` in the service events of every thread and its subagents, also
  of threads that are not open, and sends `live:activity`: a call began (its kind and a label of at most 60 characters, such
  as a file's name or the command) or ended, well or not. A command that exits with anything but 0 has failed. It only
  listens between `live:watch` with `active: true` and `false`, keeps nothing, and leaves out questions and to-do lists.
  Each call says which subagent made it, and a subagent is told of by itself: it begins when the progress of the call that
  starts it names its session, and ends with that call or, in the background, where OpenCode answers the call at once,
  with its session. One that was at work before the view opened appears with its first call, named by its session's title.
  Calls already running when the view opens are not known.
- `live/cast.ts` turns the Inbox's threads and that activity into actors and events.
- `live/scene.ts` is the contract. A scene gets an element, the cast and the events, and draws. For each frame it says where
  the names and captions go; it never draws words and knows nothing of React, the Inbox or OpenCode.
- `live/player.ts` runs a scene: loading, size, the frame loop (which rests while the window is hidden), placing the words,
  asking for less detail when frames take longer than 24 ms on average, and starting a scene again that lost the graphics
  card (twice, then the view says so and still lists the threads).
- `live/scenes.ts` lists the scenes.
- For scenes to use: `live/shader.ts` (a canvas filled by one fragment shader), `live/canvas.ts` and `live/layout.ts` (shares
  the width among the threads).

**Adding a scene.** Make a folder beside `live/storm/` that exports a function from `LiveStage` to `LivePerformance`, and add
an entry to `LIVE_SCENES`. Its code is loaded when it is first shown. The clapperboard button in the view's corner chooses
the scene; the choice is kept in `mde.live-view-scene`. Two rules hold for every scene: with `calm` (the system asks for
less motion) nothing moves or flashes, and nothing ever flashes more than three times a second. A scene that uses WebGL
gives its context back in `dispose` (`WEBGL_lose_context`), because the terminals need theirs and Chromium drops the oldest
past a limit.

**The storm** (`live/storm/`). Every thread is a cloud over a night sea, and every tool call a bolt from it: a spark for
reading a file, a crack for a command, violet for edits. The place it hits glows, with the call's label, for
as long as the call runs (at least 2.4 seconds), and rings run out over the water. A failed call is hit again in red. A
thread that needs the person has an amber bolt that hangs half way until it is answered. A finished thread's cloud clears
into a star, a failed one smoulders red. 
A subagent is a small cloud with its name in it, under the thread's (`Weather.helpers`), and its calls strike from there. A
thin line of light ties it to the cloud of whoever started it, the thread or another subagent, beside which it hangs. An arc
runs down the line as it begins and back up when it is done, in red when it failed. Threads with subagents get more of the
sky; what does not fit (at most 12 in all) is only counted under the thread's title, and its calls come from the thread's
cloud. The rain follows how many calls there were in the last 12 seconds, and with nothing
at work the night is clear. `weather.ts` is all of that without drawing, and tested; it lets two bolts a second light the
sky and dims the others. `sky.ts` is one shader for the sky, clouds, moon, sea and rain, drawn at no more than 1.3 million
pixels; `paint.ts` draws the bolts with a 2D canvas, sharp on top, and soft into two small pictures the shader uses as light
and as reflection.

**Night City** (`live/city/`). Every thread is a tower with its name on the roof and a neon color of its own. A call lights a
floor for as long as it runs, with its label on a sign under it: someone with a lamp for reading and searching, welding
sparks for an edit, racks of machines for a command, a beam from the roof into the clouds for the web. Every call that is
done builds a floor, at the same scale for all towers, so their heights compare how much the agents did since the view was
opened; after 26 calls a tower grows ever more slowly, and the exact count stands over its door. A failed call trips its
floor and builds none. A subagent has a lower tower beside its thread's, with its name on the roof, a crane while it works
and a sky bridge to whoever started it; it stays on its side, and its calls count for its own tower and its thread's. A
thread that needs the person sweeps the sky with searchlights, a finished one turns gold floor by floor under fireworks, a
failed one goes dark. Traffic and rain follow how much is done.

- `skyline.ts` is all of that without drawing, in the city's own units (the stage is 100 high). Towers get narrower at fixed
  floors and rooms take whole floors in one part of a tower, so signs, towers and names cannot overlap; tests hold it to that
  in several window sizes, also while towers grow.
- `camera.ts`: the fronts of all towers are in one plane, which the projection keeps still on the stage while the camera
  drifts. So the page's words stay exactly on their signs, and everything before and behind moves with true depth.
- `build.ts` turns the skyline and the time into two lists: boxes (everything solid) and streaks (everything that is light:
  sparks, headlights, beams, fireworks). The city around the towers is one such list that never changes.
- `renderer.ts` and `shaders.ts` draw them with WebGL 2, each list in one call: the city upside down at half size for the wet
  street to show, then as it is with a depth buffer, four samples a pixel and light in true amounts, then the glow around
  bright things and the look of film. Windows, signs, rain and mist are worked out in the shaders. At most 2.4 million pixels
  are drawn; `setDetail` lowers that and the samples. Without WebGL 2 the view says so and lists the threads.

### Inbox sidebar activity bar

The right-hand sidebar is laid out like VS Code's: a column of icons along the window's right edge (the
activity bar, `components/inbox/InboxActivityBar.tsx`, 44 to 48 px, as wide as the Close button above it) chooses the view shown in the resizable panel beside it.
The sidebar holds what is worked in: Files, Terminal, Browser, To Do and **Needs you** (offered as described for each), and the
side chats of an open thread. Changes, Tools and
Subagents, which are checked on, open as **peeks** from the thread header's counts (see **Header peeks** below) and join the
sidebar only when pinned there: after a line, in the order pinned. Being a column, it
takes no more width however many views are added, so nothing in it scrolls or shortens names. Each icon's name, and
its count (changed files, tool calls, subagents), is in its tooltip and accessible name; the count is also a small mark on the
icon's corner. Choosing the view already shown hides the sidebar, leaving only the bar, and choosing any view opens it
again on that view. The views form a vertical `tablist` where Up, Down, Home and End switch views.
The Show/Hide button sits outside the tab list: at the bottom of the activity bar on Windows and Linux, and in the
window's top right corner on a Mac, which has no window buttons there (see **Window chrome**). It follows the panel's actual
visibility and reopens the last available view, defaulting to Files.

**Frame and sheet.** The activity bar, the row beside the window's buttons and the view's name in it are one panel-colored
frame, and the view is a sheet laid into it, rounded where the two arms of the frame meet (`SidebarSheet` in
`components/ui/sidebar-sheet.tsx`, `.sidebar-sheet` in `index.css`). Every view is built from the same two rows, so switching
views moves nothing:

1. The name row, as tall as the window's buttons, with only the view's name.
2. The row of tools (`SidebarTools`, 36 px with a line under it), always the first thing on the sheet: at the left what is
   open there (the folder, the terminal's tab, the project, the side chat, the address), at the right its actions as icons
   of one size (`SidebarTool`), with the rarer ones in a `…` menu. A view with nothing to choose says there what it shows.

Searching happens in that row (`SidebarSearch`): the field takes the tools' place, so the list below stays where it was, and
leaving it with Escape gives the keyboard back to its button. A pinned view has **Unpin** in the row, which sends it back to
being a peek and opens that peek, so it is plain where it went. Only Changes has a footer (`SidebarFooter`, 36 px), with Git
graph and Refresh. A new view uses these parts rather than a header of its own.

The browser's tabs are behind their number in the row, as on a phone, since what counts in a narrow sidebar is the address;
a local one is shown without `http://` until it is edited.

### Needs you

**Needs you** in the sidebar (`components/inbox/InboxNeedsYou.tsx`) lists what waits for the person over all projects. MDE
works it out from the threads' states (`lib/needs-you.ts`), without a model, and stores nothing for it:

- **Waiting for you**: threads that asked a question or need a permission, the longest waiting first, until they are answered.
- **Failed** and **Ready to look at** (finished, or back from a snooze): unread threads, the newest first. Opening one or
  **Mark as read** takes it off the list; the tools row marks all of them read.

Parked and snoozed threads are left out. Eight results are drawn at first, the rest behind a button, since the text of each
card is read from OpenCode. A card says what the thread's toast says (`readThreadNews` and `answerDetails` in
`lib/toast-details.ts`, `ToastDetailsBody`) and answers the same way: **Allow once** only for a request that is all in sight,
sent with the revision shown and checked again in the main process, and off for a second after the card came or moved.
Whatever does not fit is answered in the thread. The **Details in toasts** setting does not apply here.

What the chief of staff proposed is a group of its own, with the cards of its thread (see **Chief of staff**).

The icon's count is of all groups, in the accent color while something waits, is proposed or failed.

### Chief of staff

One thread can keep an overview of all the others: the **chief of staff**, in a row of its own above the thread list
(`components/inbox/InboxChief.tsx`), with the count of **Needs you** beside it. It is asked in plain words ("What needs
me?"), and **Brief me** (the row's menu, or Go anywhere) asks for a briefing. It reads, reports and proposes; nothing
starts or is sent until the person approves it. It also writes by itself when there is something to tell.

- **Setup.** Until there is one, the row says **Set up** and opens a dialog with its model and, where the MDE MCP is missing or
  points at another copy of MDE, a button to install it. `chief:start` (`InboxChatService.startChief`) waits up to about
  15 seconds for OpenCode to connect the MDE MCP, creates the session, gives it its instructions and sends the first briefing. It runs in the OpenCode of the project used last,
  in the home directory: a project's `AGENTS.md` and MCP servers are not meant for it. There is one at a time.
  Deleting its thread makes room for another.
- **The thread** is an Inbox thread with `chief: true` in its record, and is opened, stopped, compacted and answered like any
  other. It counts in no list, project, unread count or **Needs you**, and has no fork, permission mode, pin, snooze or park.
- **Its tools** are six on the MDE MCP (`src/main/mcp/chief-tools.ts`). `chief_list_threads` gives title, project, state and
  age of the threads that are not parked, what needs the person first, with what the waiting ones ask (read for at most 12).
  `chief_read_thread` gives up to 20 of a thread's last messages that say something, without tool calls, and why a run
  failed or that it was stopped, at most 3,000 characters each and about 24,000 in all. `chief_start_thread` and
  `chief_message_thread` propose, and so does `chief_review_thread`; `chief_notes` changes its notes. Every other agent sees all six in the server's list and is refused.
- **Proposals** (`src/main/inbox/chief-proposals.ts`) are a new thread in a project of the Inbox, in a new worktree of its
  current branch if asked, or a message to a thread of the same OpenCode. The tool only writes the proposal into the chief's record
  (`proposals`, at most 8 of up to 8,000 characters) and returns at once. Each is a card at the end of the chief's
  conversation and in **Needs you** (`ChiefProposals.tsx`): the whole text, which can be changed, the project, the model and
  agent (those of the new-thread page), and the permission mode, which starts as the one the person asked the chief for and can be changed there. The same text
  proposed again with other choices replaces the card. The buttons work a second after the card
  came or moved. `chief:decide` carries out the main process's own copy, once; what fails stays, with the reason. A
  message to a busy agent is queued until it is done. The decision stays as a line (`outcomes`) until the
  chief's next message, before which it is told of it with a synthetic message.
- **A second model** (`src/main/inbox/chief-review.ts`) can check a finished thread's work: a third kind of proposal, whose card has a
  model picker and starts nothing until a model is chosen (the last reviewer is offered next time, `chiefReviewer`) and says when it is the
  thread's own model. The review is a new read-only thread in the folder the thread worked in. As it cannot run Git, its first message
  holds what was asked, the agent's last answer and the changes OpenCode recorded for the messages in sight (`session.diff`, at most 60,000 characters;
  files beyond that are named). The chief follows it like any thread it started and reports the verdict.
- **Notes** (`src/main/inbox/chief-notes.ts`, `chiefNotes` in its record, up to 6,000 characters) are its memory: a page the person reads
  and changes under its message box, in the row's menu or from Go anywhere (`ChiefNotes.tsx`). The chief changes it a line at a time, so that a weak model cannot lose the
  rest by rewriting it. A page saved over a change the chief made meanwhile is refused; the dialog shows that change first.
- **Its conversation is shortened** by OpenCode's compaction, at moments MDE picks: before the morning briefing when it fills more than 15% of
  the model's context, and after 10 quiet minutes when it fills more than half, at most every 6 hours. The latter is no news: the row's state and age
  stay (`setTidying` in `recorder.ts`). The person sees one conversation throughout.
- **It writes by itself** (`src/main/inbox/chief-watch.ts`). MDE looks at its records 3 seconds after a thread changed and every minute,
  without a model, and wakes the chief with a synthetic message (`[MDE] …`, threads by ID only) when:
  - a thread started or messaged through an approved proposal finished, failed or asks. Those that finish while others of
    them still work are told together, after 2 minutes at the latest;
  - any other thread has waited for an answer for 15 minutes, or failed and was not looked at for 5. Once per state, and not within 10
    minutes of its last message by itself;
  - it is between 8 and 12 and there was no briefing that day, if a thread did something in the last 24 hours.

  Such a message starts a turn of its own in the conversation (`startsTurn` in `lib/chat.ts`), so the answer before it does not fold away.
  What it follows and told is in its record (`chiefWatch`), so a restart neither loses nor repeats it. It waits while the chief is at
  work, and for 5 minutes after OpenCode did not answer. These turns make no toast or sound (`chiefQuiet`), except for a
  thread that waits long; the thread's own news had one. Each of the three can be turned off under its message box (`ChiefWritesMenu.tsx`).
- **Links to threads.** Its tools give each thread as a link (`mde-thread:<id>`), which it copies into its reply. A click opens that thread
  if it is in the Inbox; the address leads nowhere else.
- **Instructions.** Its role (`CHIEF_NOTE` in `src/shared/chief.ts`) and its notes are entries of OpenCode's instructions for the session
  (`session.instructions.put`), which are part of the system prompt: a compaction does not touch them, and OpenCode tells the model when one
  changed. MDE sets both, and the session's rules, before each message, so a chief set up by an earlier version needs no new start. An OpenCode
  without this route is refused with a request to update.
- **Limits.** The session's rules deny every tool, then allow Code Mode, these six, `list_projects` and `show_view`. Each answer repeats
  the rules it works by, so they outlast a compaction. Of a sandbox thread it gets the state, project and branch only; of a
  thread in another WSL distro also the title. See "Chief of staff" in `docs/security.md`.
- **Brief me** sends without touching what waits unsent in the thread's box (`keepDraft`).

### Header peeks

The counts in the thread header's tool cluster (the changes' `+a −d`, the wrench with the number of tool calls, the
branch mark with the number of subagents, the image mark with the number of pictures) open a peek card under it (`components/inbox/HeaderPeek.tsx`) instead of
changing the layout: the changes (the files, each opening its diff over the conversation, which closes the peek; the
branch with Refresh and **Graph**), the tool calls (the same list as the Tools view, `InboxToolCalls`) or the
subagents (the same list as the Subagents view, `InboxSubagents`).

The subagents count shows only in a thread that started one. While one works its mark is a spinner, so work going on
out of sight shows from anywhere in the thread; a red dot says one failed. The list (`lib/subagent-list.ts`, which
folds background reports in as the conversation does) puts those at work first under **Working**, then the rest,
newest first, under **Finished**. A row says what the subagent was asked (its title, else the task's first words), how
long it has worked or worked, the kind of subagent, the provider's mark and the model, a state word when it did not end
as usual (Starting, Failed, Stopped, No answer), and two lines of plain text: the answer, the task while it works
(without the words of its title again), or what went wrong. A click opens the subagent's conversation as its row in the
conversation does (from the thread, whatever subagent is open), closes the peek, and marks that row while it is open.
Up, Down, Home and End move between the rows. A subagent OpenCode has not started yet cannot be opened. A background
subagent the conversation found ended without an answer (see the subagent rows) says No answer here too: the thread
view publishes those per thread (`store/subagent-unreported.ts`) for the list and the header count. Its caret points at the count it came from; another count
swaps it, the same count closes it, and so do Escape (from the card, its count or nothing focused, so the message
box and the terminal keep their Escape) and a press anywhere else but a menu opened from it. Opened, it takes the
keyboard, and Escape gives it back to the count. It takes the height its list needs, up to 560 px and
ending 16 px above the window's bottom, and the list scrolls within past that. A thread opened in its place closes it (`peek` in `useInboxView`, not kept between runs).

**Pin** in the card moves the view into the sidebar for good (`pinned` in `useInboxView`, kept in the window's settings as
`mde.inbox-pinned-views`, none by default) and shows it there; its count in the header then opens the sidebar on it,
or hides the sidebar when it already shows it. The peek and the sidebar can be open at once, so the terminal can stay
in view while the changes are checked.

The Git changes count stays current while a thread is open (`watch` from the header and the sidebar). Saved
approvals and the fork lineage, which only some threads have, are rows of the thread's inspector (see **Thread
header**).

### MDE browser

The MDE browser is off until it is enabled in Settings → Browser (`enabled` in the `browser` setting); until then its tab,
the sidebar's Browser icon and "Open in MDE browser" are not shown. The Browser tab of the Inbox sidebar
(`InboxBrowser.tsx`) opens the web apps being developed next to the conversation. It is one browser for the whole
Inbox, like the terminal, and is offered on the new-thread page too.
Its tabs are owned by the main process (`src/main/browser.ts`, `MdeBrowser`): each is a `WebContentsView` in the
`persist:mde-browser` session, made when the tab first loads something, and the renderer mirrors their state
(`store/inbox-browser.ts`, pushed as a whole on `browser:changed`, at most once per 16 ms). Up to 12 tabs are open;
they are not restored after a restart.

The page is a native view over the window, so the renderer only holds its place: `BrowserViewport` reports the
panel's rectangle in CSS pixels (`browser:bounds`), and the main process scales it by the window's zoom and lays the
active tab there. It reports `null` when the panel is not on screen (another tab, the sidebar collapsed or floating,
the view switched, the window hidden). A native view is drawn above every element of the page, so the viewport also
watches for anything over it: children of `<body>` other than the app (Radix menus, dialogs and popovers), toasts,
the drop-down terminal, and, by sampling `elementFromPoint` on a 6 × 8 grid, overlays inside the app such as the file
viewer. While covered the page is taken off the window and the panel stays empty. No picture of the page stands in:
one goes stale, a resize under it stretches it, and Electron 45's `capturePage` on a scaled Windows display returned
only part of the page, enlarged. It
measures once per animation frame after a mutation, a resize, a scroll or a visibility change, and every 400 ms for
animations that change nothing it observes.

What a page may load is in [Security → MDE browser boundary](security.md#mde-browser-boundary). A tab whose host
is not allowed shows "Allow <host>?" instead of the page, with Go back (to the page under it, or the start page),
Allow and open, and Open in system browser; WebRTC is off unless Settings → Browser → Allow WebRTC is on
(`webrtc` in the `browser` setting; see the security notes for how), and turning it on or off closes every tab's page and opens it again under the new rule. Hosts
a page was refused are listed under the toolbar, each
allowable from there (which reloads the page). A host is allowed only once it is saved; a
removal is in force at once and reports when it could not be saved. Local addresses are reached from within a page only when the page (the
origin that started the request) is local too, so a local host refused to a page from an allowed host is listed
without Allow; the tab itself may still open a local page from anywhere. A page that does not load (a dev server that is not running) or
crashes shows the error with **Try again**. The toolbar has Back, Forward, Reload (Stop while loading) and the
address field, which takes `localhost:3000` without a scheme; the ⋯ menu has Developer tools (a separate window),
Open in system browser, Allowed hosts… (Settings → Browser) and Clear browsing data. Right-clicking a page gives
Back, Forward, Reload, copy and paste, Inspect element, and for a link Open link in system browser and Copy link
address. F5 or Ctrl+R reloads, Alt+Left and Alt+Right go back and forward, Ctrl+Shift+I toggles the developer tools,
and F11 keeps working while a page has the keyboard.

**History.** The browser keeps the pages its tabs opened (`src/main/browser-history.ts`, `BrowserHistory`): each
http(s) address once, newest first, with its last title and time, up to 500, in `browser_page`.
A page load (`did-navigate`) and a main-frame in-page navigation (a single-page app's route) move the address to
the top; `page-title-updated` updates its title (Chromium's stand-in title, the address itself, is not kept). The renderer reads it over `browser:history` when an address field
(the toolbar's or the start page's) offers it: a click in the field or Arrow Down shows the newest 8, typing narrows
them to the pages whose address or title contains every typed word (`matchBrowserHistory` in `src/shared/browser.ts`),
Arrow Up/Down pick one (Arrow Down that opens the list picks the first), Enter or a click opens it, and Escape closes
the list before it resets the address. The list is marked `data-browser-history`, one of the layers the viewport
checks, so the page steps aside while the list is over it. Clear browsing data clears the history too.

Web links elsewhere in MDE (chat replies, tool rows, the transcript's right-click menu, the Markdown file viewer) go
through `lib/web-links.ts`. A left click follows Settings → Browser → "Clicking a web link opens it in"
(`linkClick` in the app settings, `system` by default): with **MDE browser** chosen, a link to a local address or an
allowed host opens there (in the tab already showing it, or a new one) and brings the Inbox and its Browser tab into
view, docking a floating sidebar; every other link still opens in the system browser, so a click never asks to allow a
host. Right-clicking a link offers **Open in MDE browser** and **Open in system browser**; the first opens even a host
that is not allowed, which then asks. Where the Inbox is not available there is no MDE browser and links open in the
system browser. Settings → Browser also lists the allowed hosts (add, remove) and clears the browsing data (with the
history).

### Fork lineage

The thread inspector's **Lineage** row (only for a thread that has forks or was forked from another, with how many
threads are in its fork tree) opens a dialog drawing that tree (`lib/fork-lineage.ts`,
`components/inbox/ForkLineageDialog.tsx`), built from the recorded `forkedFrom` alone: from the thread it all began
with (or, when that one was removed, a placeholder for it, so its other forks are still found) down through every fork
of a fork, oldest first, each with its state, Archived when it is, and when it was made. The open thread is marked and
has the keyboard first; the arrows move, and choosing a thread opens it.

A chat's scrollbar shows only while the pointer is over the conversation (`.hover-scrollbar` in `index.css`), so
it does not run as a bar down the side of a calm conversation. Chromium does not repaint a scrollbar thumb on a
plain `:hover` rule, so the pointer sets a `data-scrollbar-shown` attribute on enter and leave instead
(`lib/hover-scrollbar.ts`, also used by the Usage dialog).

### Inbox sandboxes

A thread can run in a **Sandbox** instead of the folder or a worktree (the third choice of the new-thread page's
place picker, for Git projects on a host where Docker answers). The sandbox is a Docker container with a copy of one
branch and its own OpenCode. It has no network; another container, the **gate**, is its only way out. Code:
`src/main/sandbox/` (manager, images, settings, host runner, the pipes into a sandbox), `sandbox/gate/` (the gate,
SPARK), `sandbox/proxy/` (its helpers, Go), `src/shared/sandbox.ts`, and in the
renderer `SandboxChip.tsx` (the Sandbox chip in a sandbox thread's toolbar, and its waiting connections as cards
beside OpenCode's permission requests), `SandboxOverview.tsx` (every sandbox in one dialog, from **Sandboxes** at the foot of the Inbox's
thread list or the chip's menu) and `SandboxSettings.tsx` (Settings → Sandboxes).

- **Platforms.** Sandboxes run only in WSL on Windows for now. `sandboxHostProblem` makes a macOS project's
  availability answer "Sandboxes run only in WSL on Windows for now." (the place picker greys Sandbox out with it),
  and `create` refuses before Docker or Git is touched. Two things are missing on macOS: a Linux OpenCode for the
  container (the host's is a Mac build), and a check of Docker Desktop's network (`host.docker.internal`, its VM's
  port forwarding) against the sandbox's rules. Native Linux runs no Inbox.
- **Docker endpoint.** Docker commands go through `SandboxManager.docker`, which adds `--host <endpoint>`. For a host,
  the endpoint is read from `docker context inspect` and checked by `dockerEndpointProblem` (Unix socket, named
  pipe or loopback TCP only), and reused for 30 s. `create` reads it afresh before anything else and saves it as
  `SandboxRecord.docker`. Image builds, the checkout copy, ports, `exec`, the terminal argv, the overview's `docker ps`
  (one per host and daemon) and removal then use the saved endpoint. Records made before this field existed fall
  back to the checked endpoint of their host. A remote endpoint makes Sandbox unavailable with the reason.
- **Sharing a sandbox.** The new-thread page offers New sandbox or one of the project's sandboxes
  (`sandbox: { existing }` in `chat:create`; `SandboxManager.join` refuses another project's). The thread shares the
  checkout and branch; a failed start leaves the joined sandbox alone. Overview **New thread here** and the chip's
  **New thread in this sandbox** open the page with it chosen (`useInboxDrafts.openInSandbox`).
- **Sandbox drafts.** The sidebar rereads the saved draft before opening it. `ChatDraftChoice.sandbox`
  keeps the existing sandbox ID or the base branch and stack, including a custom recipe ID. The composer
  saves this choice even while model and Git information is loading. Send, background send and `/goal`
  wait for a valid destination. If a sandbox, branch, recipe or project disappears, the user must select
  a destination. Switching to **This folder** is an explicit choice. Earlier drafts that never
  recorded a sandbox have no destination information to recover.
- **Running sandboxes.** While any sandbox runs (`sandboxRunning`: any of its containers is up, whether MDE watches
  it or not), a line under the search says how many (`RunningSandboxes.tsx`; only the project's with a project
  filter), and the Sandboxes button at the foot of the list shows the count of all. The line narrows the list to the
  threads of those sandboxes, parked and snoozed ones included, and offers those with no thread in Sandboxes; it is
  not kept between runs and ends when another filter is chosen or the last sandbox stops. A thread's context menu
  has **Stop sandbox** while its sandbox runs, with the number of threads that share it from two on.
- **Thread list.** A sandbox thread's row has a box glyph, green while the sandbox runs, amber with a count while connections wait for an answer,
  and its stack, the sandbox's ID and its state in the tooltip (`SandboxThreadMark.tsx`). `store/sandbox-status.ts` shares one `sandbox:list` poll across the rows, sandbox
  chips and overview. It runs every ten seconds, or every five while the overview is open, and stops when the
  last view unmounts. Focus, sandbox reconnects and status changes trigger fresh reads. Live `sandbox:changed`
  events update questions and MDE status immediately. Only Docker readings determine container state.
- **Quitting.** Closing the main window and quitting the app share a check before any teardown. MDE asks
  Docker about every recorded sandbox, including those without threads. If any are active or their status
  is unknown, the user can stop all and quit (default), leave them alone and quit, or cancel. Stop all
  blocks new launches, checks again and waits for all stops. If a stop fails, MDE asks before quitting
  anyway. Cancelling at that point leaves successfully stopped sandboxes stopped.
- **Overview.** `SandboxManager.list()` reads the records and asks Docker once per host (`docker ps -a`) about the
  containers, because they can keep running when MDE quits: a sandbox MDE is not watching can still run ("Running, not
  watched"; Connect starts watching it again). The list groups the sandboxes by state (`sandboxGroup`). The dialog
  starts, stops, brings back and deletes a sandbox, opens a terminal in it, answers its questions and edits its own
  rules. The middle column has what goes on (questions, branch, threads, network log), the right one its limits and
  facts (`SandboxHosts.tsx`, `SandboxDisk.tsx`, models, details); in a narrow window the right one goes below.
  **Allow…** on a refused connection only puts the host in the Allowed hosts field, where the person confirms it. It
  is offered when a rule would help (`sandboxConnectionAllowable`: the gate's reason is `not allowed`). Its IPC names a sandbox by ID; the thread chip names it through a thread
  (`SandboxRef`, exactly one of the two). The foot of the Inbox's thread list always offers **Sandboxes**, even with no threads.
  The overview lists sandbox records independently of the Inbox, so a sandbox with zero threads can still be
  managed, exported or joined from its project.

- **Target.** A sandbox thread's `target` is `{ kind: 'sandbox', sandbox: <id> }`, and `thread.sandbox` keeps its
  stack, branch and base. `OpenCodeServiceClient` asks the manager instead of service discovery for such a target,
  so every OpenCode request and event stream goes to the sandbox's OpenCode with no other change. Changes, the Git
  graph, Files and terminals work, but run inside the agent container (see **Changes and Git graph** and
  **Terminal in a sandbox** below). What needs the project on the host refuses or hides itself: the MDE MCP
  bridge, Open in VS Code / File Explorer, Fetch, worktrees and threads started by agents (`hostTarget()` throws
  for such a target).
- **Making one** (`SandboxManager.create`). The gate and the helpers share one image: `FROM scratch` plus the
  two binaries MDE ships (`resources/sandbox-proxy/<arch>`, built by `scripts/build-sandbox-proxy.mjs`):
  `mde-sandbox-gate`, and `mde-sandbox-proxy`, whose first argument names the helper. The manager runs the build even if a matching tag exists, creates the containers by the returned image
  ID and saves all IDs in the sandbox's record (`parts`). The stack image starts from the configured base image, adds Git and a few
  tools, the extra certificates and package mirrors, a uid-1000 user, the start script, and the host's own Linux
  OpenCode binary (found through the login shell, like service discovery). Every base image must be Debian or
  Ubuntu (the build stops with that message when it has no `apt-get`); a JDK in it also gets the extra certificates
  in Java's store. apt trusts the extra certificates for its own downloads before `update-ca-certificates` runs:
  the build points `Acquire::https::CAInfo` at the image's list plus them and removes that setting afterwards.
  Settings take the certificates as multi-line PEM text (line breaks pass IPC validation, other control characters
  do not); main saves them with Unix line endings and reads each one with `X509Certificate`, naming the one it
  cannot read. Then `git bundle create` of the chosen
  branch, three volumes (workspace, home, read-only settings with the bundle and `opencode.json`), and the containers
  below with the gate's network and three volumes for its socket files. The thread's
  directory is `/workspace` plus the project's folder inside the repository.
- **Image recipes.** Besides the built-in stacks (`base`, `python`, `node`, `rust`, `java`), Settings → Sandboxes
  keeps the person's own recipes (`SandboxRecipe`, at most 20), chosen as stack `custom:<id>`. A recipe is data, not
  a Dockerfile: a base image reference, extra APT packages, environment variables and files.
  `sandboxImageSpec` turns a built-in stack or a recipe into the same spec, and `agentDockerfile` writes it. The
  packages are added to MDE's own `apt-get install` (names checked, an optional `=version`). The variables are a
  second `ENV` step after MDE's, double-quoted (`$NAME` still expands, so `PATH=/x:$PATH` works). The variables MDE
  sets at start (proxies, `HOME`, `OPENCODE_*`, `MDE_*`, Git identity) are refused. File contents reach the build
  only as base64. Paths are plain absolute paths outside `/workspace`, `/etc/mde`, `/tmp`, the kernel's folders
  and MDE's two programs. `/home/agent` is handed to the agent afterwards, so its tools can write beside the
  files. The volume mounted there starts as a copy of the image's folder. The image tag is
  `mde-sandbox-custom-<id>:<hash>`. A deleted recipe's sandboxes keep running, but no new one can be made from it.
  Presets (Go, Java with Gradle) only fill the form (`sandbox-recipe-presets.ts`). The renderer shows recipe names
  through `store/sandbox-recipes.ts`.
- **Writable image.** The agent's container has no `--read-only` root. A toolchain writes where its image left
  room (Go's `/go`, Rust's `/usr/local/cargo`), so no recipe needs to know each tool's cache folder. It runs as uid
  1000 with every capability dropped and `no-new-privileges`, so files owned by root stay out of reach. What it
  writes there lives as long as the container. `/tmp` is a 2 GB tmpfs that may run programs, as `go run` and
  `go test` need. The gate's and the helpers' containers are read-only.
- **The parts.** Only the arrows out of the gate reach a network:

  ```mermaid
  flowchart LR
    MDE["MDE"]
    subgraph BOX["One empty network (only 127.0.0.1)"]
      AGENT["agent<br/>OpenCode"]
      WEB["web helper<br/>mde-proxy:3128"]
      MODEL["model helper<br/>mde-proxy:18032"]
    end
    LINK["control link<br/>no network"]
    GATE["gate"]
    OUT["DNS, allowed hosts,<br/>model endpoints"]
    AGENT --> WEB & MODEL
    WEB & MODEL -->|"own socket file each"| GATE
    MDE <-->|"docker exec: chat"| WEB
    MDE -->|"docker exec: keys"| MODEL
    MDE <-->|"docker start -ai: rules,<br/>questions, log"| LINK
    LINK <--> GATE
    GATE ==> OUT
  ```

  The web helper's container has `--network none`; the model helper and the agent join its network
  (`--network container:<id>`), along with its hosts and DNS files. `mde-proxy` is `127.0.0.1` there. A helper opens one
  connection to its socket file per outgoing connection, sends one message (host, port, and for the model helper
  whether to ask first) and gets "opened" or a reason. After that the socket carries the connection's bytes. The gate
  knows who asks by the socket file, which is mounted only into that helper's container. The messages are short and
  binary (`sandbox/proxy/wire.go`, `src/main/sandbox/gate-wire.ts`; `sandbox/proxy/testdata/wire.json` has examples),
  so that the gate has little to read.
- **The proof.** The gate (`sandbox/gate/src/`) is written in SPARK, a part of Ada whose tools prove statements about
  the code for every input. `gate-rules.ads` says what the rules mean and `gate-state.ads` when the network may be used.
  `gate-promises.ads` has the promises: nothing without permission, deny wins, local addresses stay closed, and so on.
  All network calls are in `gate-net.adb` and `gate_net.c`. They are not proved; `gate-net.ads` says what is assumed
  about them, and what the rest of the gate has to prove before each call. `gate-service.adb` is the one loop: it waits,
  looks at the clock, handles MDE's messages and then the connections, one thing at a time. It has no threads, takes no
  memory while it runs and has room for 272 connections. `npm run gate` repeats the proof, breaks the code on
  purpose in ways the proof has to notice, and tests the gate from outside. CI does the same when the gate changes and
  before a release (`.github/workflows/gate.yml`), and runs the tests on ARM too.
  [sandbox-verification.md](sandbox-verification.md) lists every promise and what is only tested or trusted.
- **What the proof cannot say** is whether a definition means the right thing, such as which addresses are local. For
  that `sandbox/proxy/rules_test.go` has the rules a second time, in Go and written differently, and random questions
  have to get the same answer from both. The other `gate_*_test.go` files start the gate and use it the way MDE and the
  helpers do, with real connections, a DNS server and an upstream proxy of the test's own. The helpers' own tests use a
  stand-in for the gate, so they need neither Docker nor the compiler.
- **Pipes instead of ports.** Nothing of a sandbox listens on this computer. `SandboxHost.open` keeps a Docker command
  running (through `wsl.exe` on Windows) and uses its input and output. `GateLink` speaks the gate's messages over
  the control link, whose container is made with the others and runs only while MDE is connected. `ChatPipe` is a
  `fetch` over HTTP/2 through `docker exec` into the web helper's container, where `mde-sandbox-proxy chat` passes requests
  to OpenCode. `OpenCodeServiceEndpoint.fetch` carries it to the service client. A cut response is an error, never a
  shorter answer. The model helper's endpoints and keys go in through the standard input of `docker exec`.
- **Starting** (`endpoint()`): the manager checks the containers (`isolation.ts`) and that Docker filters system calls.
  It starts the gate and both helpers, puts the rules in force and hands over the keys. `/.mde/ready` on the chat pipe
  then confirms that the network has no device but loopback and that both helpers hold their ports, and only then the
  agent starts. If the web helper stopped alone, its network is gone, so the agent restarts with it. OpenCode runs
  `serve` with a random password (Basic auth), its config from `OPENCODE_CONFIG_DIR`, and the models, free models and
  auto-update turned off.
- **Sandboxes from before the gate** have no `parts` in their record. They cannot be started and get no rules, so an old
  proxy still running closes its network after 30 seconds. Bring back and deletion work.
- **Rule delivery.** The manager serializes global edits, sandbox rules and permanent approvals. Before saving, it
  checks the combined allow list against the gate's 500-rule limit. At startup and after edits it finds running gates
  with Docker, including those without threads, and never starts a container for it. The complete rules go to the gate
  as one update with a random revision, which the gate confirms; the pipe keeps updates and answers in order. Then
  the model helper gets its endpoints and keys, if they changed since it last did. The settings hold the desired rules.
  Delivery status and revisions stay in memory. On failure, MDE requests a block, shows the reason at each affected
  sandbox and retries the latest rules after five seconds.
- **Revocation.** The manager gives a sign of life for the revision every 10 seconds. After 30 seconds without one, a
  block, or a change that takes any permission away, the gate closes every connection hard (unsent data is dropped),
  refuses the open questions and lets no earlier attempt use a late connection. It also checks this before each
  write. Pure additions to the allow list leave connections alone when private access is unaffected. The chat pipe
  stays open for recovery.
- **Models.** The sandbox's OpenCode has one provider per configured endpoint, pointing at the model helper
  (the broker, `http://mde-proxy:18032/<id>`) with a placeholder key; the broker swaps in the real key. OpenCode's own provider is
  denied by policy. The image points `OPENCODE_MODELS_PATH` at an empty model catalogue: OpenCode merges a
  configured provider into its built-in catalogue when the ID matches (an endpoint called `openrouter` would offer
  every OpenRouter model), so the empty one leaves only the models from the settings. New sandboxes use the current
  model settings. When joining an existing sandbox,
  `sandbox:models` reads its generated OpenCode configuration with `docker cp`, even when stopped. The picker
  omits providers removed from the broker and blocks sending if the configuration cannot be read. The agent and
  model picked for a sandbox thread are remembered in their own slot (`sandbox` in the `inbox.composer` setting), so they
  never replace the host's choice: the next host thread starts with the model last used on the host.
- **Update models from Settings** (**Update and restart** while it runs). The overview sends the selected ID and restart choice to `sandbox:update-models`.
  Main reads the saved settings and serializes the operation with starts, stops and deletion. A temporary helper
  with no network renames a staged file in the settings volume. The agent still mounts that volume read-only.
  Docker initializes the volume from the image’s config directory, owned by the helper UID. Setup copies
  the bundle and settings as individual files so the host directory owner cannot replace that ownership.
  A running agent restarts with a warning about interrupted work. Its threads reload their model choices.
  A stopped agent stays stopped. The gate keeps its upload count. Network rules and credentials continue to
  update separately when Settings are saved.
- **Upload accounting.** One limit covers everything a gate sends while it runs. It counts the bytes
  written to outbound TCP sockets, including HTTP headers, TLS records and upstream proxy negotiation.
  Incoming bytes, TCP/IP headers and retransmissions do not count. Each model call uses its own connections
  so its log includes the setup cost and no other call's traffic. Concurrent writes reserve capacity before
  sending and return any unused bytes. The host-side tool reviewer's full JSON body is approved and counted in one
  step before each attempt. A gate restart clears the total. Zero disables the limit while keeping the counter active.
- **The broker passes inference only.** Without asking, it forwards `POST` to `chat/completions`, `completions`,
  `responses` and `embeddings`, and `GET` to `models` and `models/<id>`: everything an OpenAI-compatible client
  sends for model work. The live test checks that a real OpenCode turn (prompt and title) sends nothing else. Any
  other method or path would use the person's key for another purpose: files, batches, key management, a gateway's
  admin routes. It is held as an API-call question (`method` and `path` on the event, `api` on the question) before
  the key is added. Main identifies these questions by their broker origin. If any call details are missing or
  unreadable, the card still shows the destination and API-key warning and asks for Allow once or Deny. Neither
  answer can save a host rule. When `askSeconds` is 0
  it is refused as "not an inference request". Dot segments, empty segments, backslashes and control characters in
  the path are refused without a question. The network log names
  such calls by method and path.
- **Model hosts belong to the broker.** The host of a configured endpoint (on any port) is reached only through the
  broker, which always sends the person's key. A direct connection could carry another key and send the code to a
  different account, so the gate ignores allow rules for that host while the sandbox's **Direct model access**
  switch (`directModel` on the record, `direct` in the rules) is off. Such a
  connection is held as a model-host question (`model: true` on the event and the question): a red card that only
  `deny` or `model` answers, where `model` turns the switch on and then allows it (the gate opens a model
  host for a yes only while the switch is on). When `askSeconds` is 0 it is refused
  as "model host: only through the broker". With the switch on, ordinary rules and questions decide. The switch is
  in the sandbox menu and the overview, and the chip shows "Direct model" while it is on. Turning it on only
  adds permission, so the gate keeps open connections; turning it off is a restriction and closes them all,
  the agent's model stream included. The reservation follows the rules, so editing an endpoint moves it.
- **Refused hosts stop the model too.** A deny rule wins over everything, for both helpers. Settings warns while a
  refused host covers a model endpoint (`sandboxRefusedEndpoints`).
- **Sandbox storage.** Record changes and policy delivery share a queue, and a change counts only once it is saved. A
  record that cannot be understood stops the sandboxes from being listed instead of being passed over, since the
  containers are found by these records.
- **Network questions.** The gate sends its log and questions over the control link as they come, and the manager
  passes them to the renderer (`sandbox:changed`). A connection nothing allows is held as an `ask`; the thread shows a
  card with the time left, and the answer (`once`, `sandbox`, `always`, `deny`, `deny-always`, `model` for a model host,
  `once` or `deny` for an API call) goes to the gate. The gate looks up no name before a connection is allowed, and
  writes the connection to its log before it sends anything for it. An allowed connection that could not be made ends
  with a reason. The gate keeps the last 2,048 events in memory and repeats them, with the questions still open, on
  every new link; the sequence number and the gate's run ID tell what is new. While MDE is more than 1,024 events
  behind, nothing new is opened. The gate checks the deadline and that the client still waits when an answer comes, and
  the manager saves a rule only if the gate took the answer. Times travel as ages, since WSL's clock can differ. The renderer joins a connection's `allow` and `end` (same ID) into one row
  (`lib/sandbox-network.ts`): the chip's menu sums them per host, refused hosts first; the overview lists them. "Allow in this sandbox" is kept
  in the sandbox's record, "always" and "always deny" in the settings; both push the policy again.
- **Changes and Git graph.** A sandbox thread's checkout is in its container, so its Changes view, diffs and Git
  graph run Git there: `SandboxManager.gitRunner` is `docker exec -u 1000 -w /workspace[/<folder>] <agent> git …`
  with the same safety options and environment as any checkout (`createExecGitRunner`), and `changes.ts` takes a
  `GitPlace` that is either a folder or such a sandbox. It does not start a stopped sandbox (the view says to start
  it), and Fetch is refused there. The Files tree and viewer read the same folder through `SandboxManager.files`
  (`listCommandFolder`, `readCommandFolderFile` in `files/tree.ts`): the WSL `find` listing and contained read
  script, run in the container, with the content as base64. Their right-click menu offers only Open and Open beside
  the chat there.
- **Terminal in a sandbox.** The sandbox menu's **Open terminal in sandbox** adds a pane to the Inbox terminal (beside
  the pane last used, then shown where the terminal is with the keyboard in it), starting
  a stopped sandbox first (`useInboxTerminal.openSandbox`). The pane's key is `sandbox-<sandbox id>-<random>`
  (`@shared/sandbox-terminal`), so it stays a sandbox pane after a restart. For such a key in an Inbox terminal pane,
  `pty:ensure` and `pty:restart` start `SandboxManager.terminal` instead of a shell on the host: `docker exec -it -u
  1000 -w /workspace[/<folder>] <agent> bash -l`, run through `env PATH=…` here or `wsl.exe -d <distro> -e` on
  Windows (`sandbox/terminal.ts`, `PtyLaunchOptions.spec`). Restart starts the sandbox first; a stopped one otherwise
  makes the pane end with Docker's message. The shell has the container's network rules. Its folders are not the
  host's, so the PTY keeps no directory for it and ignores the folder it reports (no Git chip, no folder buttons).
  The pane is framed in the warning colour and its title is a "Sandbox <name>" label with a box. An OSC 52
  clipboard write from such a pane is always asked about, whatever the policy short of Never, and the prompt has no
  grant for the whole terminal (`osc52ClipboardDecision`, `sandboxed`): a command placed on the clipboard would reach
  the host when pasted. Copying a selection by hand is unchanged. Terminal panes cannot be dropped into a sandbox
  thread's message box (or the new-thread box with a sandbox chosen): the sandbox has no MDE MCP to read them through.
- **Lifecycle.** Each sandbox has its own operation queue. Creation, joining, starts, exports, stops and
  deletion run in order. Session creation and forks keep their place through Inbox registration. A failed
  session leaves the checkout available to other threads. Deletion collects thread IDs after removal so
  it includes sessions registered while waiting. Each export uses its own index, Git ref and bundle path.
- **Stop stays stopped.** Service discovery (`SandboxManager.endpoint`) attaches to running containers, also ones
  that kept running while MDE was closed, but never starts stopped ones: it answers `SandboxStoppedError`, and an
  event stream that gets it ends instead of retrying. Only the person's actions start a sandbox: Start, sending,
  /btw, compacting, goals, revert and redo (`InboxChatService.wake`), new threads and forks. Stop closes
  the sandbox's event streams and forgets its cached address; once it runs again, open threads reconnect and reload.
  A `docker stop` that fails is reported and leaves the state as it was; containers already gone count as stopped.
  Opening a thread whose sandbox is stopped (or failed, or starting) shows why its conversation is empty in place of
  the conversation (`SandboxStoppedState`, `SandboxStopped.tsx`): **Start sandbox**, which starts it and then reloads
  the conversation and the models (`useSandboxGate`), and **Sandbox details**, which opens the Sandboxes overview on
  it. A failed start shows Docker's reason and turns the button into **Try again**. Meanwhile the message box is
  disabled and says "Sandbox stopped" (or "Starting the sandbox…") quietly instead of the models' error and Retry.
- **Bringing work back.** **Bring back** uses a temporary container with no network, the saved local image
  and the existing workspace volume. It works when OpenCode cannot start or the original containers are gone.
  A stopped sandbox stays stopped. The helper also mounts the home volume read-only when present so Git
  can apply user-level ignore rules. It snapshots uncommitted changes using a temporary index, leaving the
  checkout unchanged. MDE bundles the commits since the starting commit, copies the bundle
  out, and in the project runs `git bundle unbundle` and `git update-ref refs/heads/<branch> <commit> <expected>`.
  The project's working files and current branch are not touched. The record keeps where the last Bring back went
  (`SandboxRecord.exported`: branch and commit), and the branch moves only while no worktree of the project has it
  checked out (`git worktree list --porcelain`) and it is still at that commit, or does not exist yet (all zeros as
  the expected value, so a move that races a commit fails in Git). Otherwise the answer is a conflict
  (`checked-out` or `changed`) and nothing changes: moving it would leave a worktree's files behind, or drop the
  person's own commits. `SandboxBringBackDialog` then offers the next free `<branch>-<n>`; bringing back there
  (`newBranch`) makes it the branch later Bring backs follow.
- **Creation recovery.** MDE saves the sandbox record before creating its networks, volumes or containers.
  Failed setup removes the record only after cleanup succeeds. A failed first launch leaves the checkout
  in the overview for retry, export or explicit deletion, even when no thread exists.
- **Disk usage.** Opening a sandbox in the overview or choosing Refresh requests `sandbox:disk-usage`.
  Main runs `docker system df --verbose` on the saved daemon and matches the selected sandbox's volume
  and container names. The estimate sums the workspace, agent home, settings and seed volume, and both
  writable container layers. Docker rounds these sizes. Shared images, build cache and Docker logs are
  excluded. Missing measurements leave the total unavailable. Measuring a stopped sandbox leaves it stopped.
  Stop keeps this storage. MDE imposes no persistent storage quota and never clears caches automatically.
- **Removing.** Deleting an Inbox thread clears its entry, draft and side chats. Even the last thread leaves
  the sandbox, its files and OpenCode conversations intact. Containers can keep running after thread removal
  or when MDE quits. **Delete sandbox** in the overview warns about permanent loss. **Bring back changes and
  keep sandbox** dismisses the warning on success or before offering another branch. Cancelling that choice
  keeps the sandbox. An export failure in the original dialog leaves it open with the error. Deletion requires
  a fresh confirmation after the branch choice. `sandbox:remove` removes the containers, networks and volumes before clearing remaining threads,
  including forks. If Docker reports a removal failure, MDE retains the sandbox record and threads for retry.


An automation is a message that starts a new Inbox thread on a schedule. It is made on the New thread page:
the line under the message box has a chip (`AutomationPicker` in `AutomationSchedule.tsx`), only a calendar icon
while the message runs once, that offers **Run once** and the schedules in `AUTOMATION_PRESETS` (every 30 minutes, every hour, every 4 hours, every day
at 9:00, weekdays at 9:00, every Monday at 9:00) and **Custom…**, a dialog with the two kinds of schedule
there are (`AutomationSchedule` in `src/shared/automations.ts`): at a time of day on chosen days of the week,
or every so often (5 minutes to 28 days). With a schedule chosen the chip names it, the
heading asks what should run, a note under the line says what sending will do and when it first runs, and the
send button is a **Schedule** pill: sending saves the automation (`automations:save`) with the page's folder,
agent, model, permission mode and worktree base, starts no thread, removes the page's draft and
leaves a blank page that says when the automation first runs. The choice is per page: the
next page runs once again. An automation carries text only (files named with `@` are part of the text;
attached files are refused), and a worktree automation keeps only the base branch, since every run needs a
branch of its own (`mde/<id>`).

The main process owns them (`InboxAutomations` in `src/main/inbox/automations.ts`, stored in
`automation`, at most 100) and runs them only
while MDE is open. A timer looks at most every minute (`AUTOMATION_CHECK_MS`; timers do not count sleep, and
the clock can change), first 5 seconds after the start, and again when the computer wakes (`powerMonitor`
`resume`). Each automation holds `nextRunAt`. When that has passed, `followingAutomationRun` moves it to the
first time after now, that is saved, and only then is one thread started through
`InboxChatService.create` with `{ automationId }`. So however many runs were missed while MDE was closed or
the computer slept, one is made up, and a crash in the middle of a run does not repeat it. An interval keeps
its rhythm (every hour from 9:10 stays at ten past); a time of day is worked out in the computer's time zone.
A run is left out, and noted (`skippedAt`), while the thread of the run before it is still working or waiting
for an answer. A run that cannot start keeps the reason (`lastError`) and tries again at the next time; one
whose project was removed pauses the automation. Turning a paused automation on, or changing its schedule,
counts from now and makes nothing up. A clock set back pulls `nextRunAt` back to what the schedule gives
from now.

A thread an automation started is an ordinary thread: working and read at first, unread when it finishes,
fails or needs input. It carries `automationId`, shown as a calendar-clock mark on the header's project icon and on its row in the list, in words in the hover card, and as **Started by an automation** in the thread's inspector (a button to the automation while it exists), and a toast says that it started.
Like an agent-started thread it does not change the remembered folder, agent and model, and a first message
that could not be sent becomes the thread's draft.

The **Automations** dialog (`InboxAutomationsDialog`, mounted in `InboxThreadView`, state in
`store/inbox-automations.ts`) opens from **Automations** at the foot of the Inbox's thread list (a dot when any are
on), from the chip's menu, from the saved line, from a project's page, from Go anywhere and from a thread's header.
It is laid out like the Projects dialog, with its pages in a list on the left (`DialogNav.tsx`): **Coming up**, the
automations that are on, the paused ones, and **New automation**. A dot in the list marks one that is working, needs
the person or failed.

- **Coming up** (`AutomationOverview`) lists the runs that want a look (`runToLookAt`: the latest run waits for the
  person, or failed and was not seen yet) and draws the runs of the next 24 hours or 7 days on a line per automation
  (`upcomingAutomationRuns`): dots, ticks when there are many, a band when there are more than 60.
- **An automation's page** (`AutomationPage`) has its switch and name, and its settings as a sentence of chips
  (`AutomationSentence`): the schedule, the project, the agent, the model, the permission mode, and the project's
  folder or a new worktree from a branch. Changes are saved as they are made, one after another and each on what the
  one before left (`change` in the store); the message when its field is left, never while it is typed, since a run
  could then start with half of it. Run now waits for them, and does not run when the last one could not be saved.
  Another project brings its own branch, or the project folder when it has none. Without a name (`name`) an automation
  goes by the first line of its message. Below are its runs.
- **New automation** (`NewAutomation`) has the same sentence, and ideas that fill in the form. What is written there
  is kept while the dialog is closed, in memory only.

**Runs.** Each automation keeps its latest 30 runs (`history`, newest first): when, and the thread it started, the reason
it failed, or how many runs in a row were left out (`withAutomationRun` counts those in one entry, so they cannot push out the
rest). `automationRunViews` joins that with the threads as they are now, so a run's title and state are its thread's
and are not stored again. Threads from before there was a history are found by their `automationId`. The history goes
with the automation, and the ID of a thread that left the Inbox is not sent to the window.

The main process sends the whole list on `automations:changed` whenever one is saved, removed, paused or run.

### Inbox tool calls

The **Tools** tab in the right-hand sidebar (between Changes and Terminal) lists every tool call of the open
thread, for review after the fact; its label carries the number of calls. By default the calls run one
after another; the **Show messages** button beside the search box (kept in the window's settings as
`mde.inbox-tool-turns`, off by default) groups them under the message of the person's they answered (`#1`, `#2`,
…, with calls before the first loaded message under "Earlier calls"), and each such header folds. A row shows the icon of
its kind of call and, all in code type, what it did (a command's first line, a path relative to the thread, a
pattern, the tools a Code Mode script called), with the kind's name (Shell, Read, Code Mode) in its tooltip and
opened detail. A direct MCP call and a tool MDE does not know give their name (`github.search_issues`) and then
their arguments in fainter type; a call with nothing else to show gives a Code Mode script's first line or the
tool's OpenCode name (`rowText` in `lib/tool-review.ts`). No row has a chip or a heading in plain type, so every
row reads alike. Each row ends with how long the call took; a failed call, including a command with a non-zero
exit, is red. In the header's peek, which is narrower than a wide sidebar, the search box gives way to the toolbar's
buttons. Opening a row shows the tool's OpenCode name, the exit code, its input as key/value pairs, the output
(an MCP result laid out as JSON or Markdown), the error and, for a Code Mode script, each call it made and the
script itself, each with a copy button.

By default the tab shows **Actions**: shell commands, MCP calls, Code Mode scripts, and tools MDE does not know
(often MCP tools whose server list has not loaded), the calls that reach beyond reading and editing files.
**All** adds reads, edits, searches, fetches, questions and the rest; **MCP** and **Failed** narrow further, and
an empty view offers to show all calls. The choice goes back to Actions when another thread is opened. The search box matches names, subjects, MCP servers and namespaces,
the input and the error, every word having to match. A call counts as MCP when it went to a known server of the
thread's place (`useInboxMcp`), the same rule the chat uses, so nothing counts as MCP until the server list has
loaded. The tab reads only the messages already in `useInboxChat` (reverted ones are left out); when older
messages are not loaded, a button loads the next page through the chat's own `loadOlder`. It asks nothing of
the main process.

### Inbox changes

The Git changes in a thread's checkout show up in three places, all as one view (`ChangesView`), built of the Git
graph's own parts (`components/inbox/git-ui.tsx`, shared with the graph): the branch with the number of files and the
lines added and removed; the files as the graph's panel lists them (status, name, folder, counts and a small bar of
added and removed lines; Up and Down choose one, Enter or Right, or a click, reviews its diff); and a foot that says
what they are compared with (*Uncommitted, against HEAD*, the full note in its tooltip), Refresh and **Git graph**,
which opens the graph on these same uncommitted changes (the dashed row chosen, with its panel).

- **The Changes peek** under the thread header's count, and **the Changes view pinned** into the right-hand sidebar
  (see **Header peeks**). A new thread, which has no changes yet, does not offer it.
- **The thread list**, under each thread: a line with the number of files and the lines added
  and removed. Resting the pointer on it (or pressing Enter, or clicking, which keeps it open)
  lists the changed files in a popover beside the sidebar. A checkout with no changes, or
  without Git, leaves no line. This is off by default; the ⋯ menu at the end of the Inbox
  toolbar has a **Git changes** switch, kept in the window's settings
  (`mde.inbox-sidebar-changes`). Off, the list itself reads no Git status.

These are uncommitted changes against HEAD: staged and unstaged tracked changes plus untracked
files, across the whole checkout even when the thread starts in a subfolder. Threads and forks
using the same checkout show the same changes. Commits clear the corresponding changes, and
switching branches updates the line and the branch shown on the thread.
The thread heading uses this same live checkout result as both sidebars, falling back to the
recorded branch until Git status is available. A detached HEAD leaves out the branch name.

The main process reads Git directly through the existing hardened native/Windows/WSL
runner and shared spawn limiter. It does not read conversation history, snapshots, turn
boundaries, or fork metadata. `inbox:changes` accepts a recorded thread ID and an optional
`details` flag (the file list); the main process resolves its directory. `inbox:change-diff`
accepts that ID and a file path, which must still be present in current Git status.
Paths are interpreted literally from the checkout root. Renames, deleted files,
binary files, detached HEAD, unborn branches, and folders without Git are supported.
Untracked files are absent from `git diff`, so each one costs a process to count; only the
first 50 are counted, and the popover says how many were left out of the totals.

Visible rows (when shown), the open thread, and an open popover or Changes tab refresh every
ten seconds and on window focus, and not while the window is hidden. Threads sharing a checkout location use one poller, coalesced
requests, and the same in-memory results. The renderer limits concurrent loads to two and
prioritizes the open popover or tab. Routine refreshes keep the last successful counts, file list,
and open diff visible; a failed refresh marks cached results stale and shows the error.
Git errors never alter read flags or activity order. The popover lists at most 200 files.

Choosing a file opens the **review** over the conversation, laid out as the Git graph is (`InboxChangeViewer`): the
app's floating header with **← Conversation** (Esc), a capsule with the branch and how many files are uncommitted with
their lines, and Refresh and **Git graph** (which opens the graph on the same file's diff); the changed files on the
left; and the chosen file's current diff in the graph's diff panel beside them, with the file's place (`2 / 9`) and
buttons to the previous and next. Up and Down in the files, or Ctrl+Up and Ctrl+Down in the diff (where the keys go
when the review opens), go from file to file; Escape closes it, as does opening a file from the tree or leaving the
thread. One list is enough on screen: while the Changes view is pinned and showing in the sidebar, the review leaves
out its own list and the diff takes the width, and the sidebar's list steps through the review instead (moving in it
shows that file's diff, and the keys stay in the list). Patch previews are capped at 64 KiB and marked when shortened.
Binary files have no text preview. The only thing persisted is the thread-list switch above.
The file tree keeps its open folders while Changes is showing.

**Git graph.** The Changes view's foot has a **Git graph** button, and **Ctrl+Shift+G** (Cmd+Shift+G on a Mac; not
in a terminal) shows and hides it too. It lays the history of the thread's checkout over the conversation
(`GitGraphView`), in the place of a diff review: a file opened for review, or from the tree, closes it, and opening it
closes them. Leaving the thread closes it.

It is a page with the app's floating header (`.thread-header`, 52 px, the list scrolling under it): **← Conversation**
on the left (Esc), a **capsule** in the middle with the checked-out branch, the checkout's folder name, how the branch
stands against its upstream as of the last fetch (in sync, or ↑ ahead ↓ behind) and when this view last fetched, and a
tool cluster on the right: **Find** (Ctrl+F), **Show**, **Threads** (when the repository has any), **Go to HEAD** and
**Fetch**. The capsule opens the repository's details: what is checked out, the upstream, the remotes, when it was
fetched, the checkout's folder (Copy) and **Fetch all remotes**. Labels give way as the page narrows (container
queries on `gitpage`).

Each commit is a 30 px row: its lane in the graph, its branches and tags, its message, the threads at it, and on the
right its author (initials in a colour of their own), its time (`9m`, `5h`, `Yesterday`, `18 Dec`,
`compactCommitTime`) and short hash. An author or a time the row above already has is left out, so the columns show
where they change; **Show** can switch the author and hash columns off (`mde.gitGraph.columns`). Lanes are laid out
in the renderer (`src/renderer/lib/git-graph.ts`), newest commit first: a lane waits for the parent of the commit
above it, a merge opens a lane for its other parent, and lanes meet where they reach the same commit. Their colors
come from the theme. A branch is its name on a faint wash of its lane's colour; the checked-out one is stronger,
with a check mark, and a remote branch of the same name at the same commit folds into it as a cloud. A tag, or a
branch only on a remote, is plain text, and a detached HEAD has its own chip. Merges are drawn quieter. A row shows as
many chips as it has room for beside the thread marker and a readable part of the message (counted from the list's
width and the names' lengths, `fitRefChips`); the rest go behind a `+N` chip that lists them. HEAD is a ring. When
the checkout has uncommitted changes, a dashed row above HEAD says how many files and lines.

**Show** chooses the history read: all branches (local, remote-tracking and tags), local branches and tags, or the
current branch (what HEAD reaches); kept in the window's settings (`mde.inbox.gitGraph.scope`). It also switches the threads
on their commits and the author and hash columns. Rows are drawn only near the visible part of the list. The first
400 commits are read, and 400 more when the list scrolls near its end, up to 5,000. **Find** (Ctrl+F) is a bar under
the header like the conversation's: commits whose message, author, ref or hash prefix does not match are dimmed, Enter
(Shift+Enter) goes to the next (previous) match, and its filter button shows only the matches (without lanes).

**Levels.** The page is one stack: the list; a commit's details in a panel beside it; one file's diff in the place of
that panel. Escape, or Left, always goes back exactly one level (diff → commit → list → the conversation), and each
level keeps its place (the chosen commit, the file looked at last). Up and Down (Page Up/Down, Home, End) choose a
commit; Enter or Right, or a click, opens it, with the keys on its files; there Up and Down choose a file and Enter or
Right opens its diff. Nothing covers the graph: the diff takes the panel's place, wide, and the list narrows to the
graph and the messages beside it, so moving through the commits there (Up and Down in the list) keeps the diff on the
same file when the next commit changes it too, and goes back to that commit's details when it does not. In a diff,
Ctrl+Up and Ctrl+Down go to the previous and next file of the commit. The keys are in the shortcut list. A commit's
panel (`CommitPanel`) shows its subject, author and time, its branches and threads, its message (cut to four lines,
**Show full message**; the wrapped lines of a plain paragraph joined), its parents with their subjects (choosing one
goes there), a copy button for the full hash, newer/older buttons, and the files it changed with their line counts
and a small bar of added and removed lines, against the first parent for a merge, at most 500. The dashed row's panel
(`WorkingPanel`) lists the uncommitted files (`git:changes`); their diffs are read with `git:change-diff`, a commit's
with `git:commit-diff`, both into the same diff body as the Changes review (`ChangeDiffBody`). The graph is read again
after a Changes refresh with a different summary (a commit in the thread clears its changes) and after a fetch.

**Threads in the graph.** The graph also shows where the Inbox threads of the repository are: a
thread runs in a checkout (the repository's main working tree or one of its worktrees), and that
checkout's HEAD is the thread's place. The commit carries a small marker after its branch chips:
one thread is a button with its state (the same glyphs as the thread list: working, needs input or
permission, done, failed, woke up) and its title, which opens the thread; several at one commit are
collected into one button (their glyphs and a count) that lists them, most pressing first, each
opening its thread. The toolbar's Threads button (shown when the repository has any) lists every
thread by checkout, the graph's own first; a checkout's line goes to its commit, or says *not
shown* when that commit is not among those read (the Current scope, or further down than the
commits loaded). The Show menu's switch **Threads on their commits** takes the markers off or puts them back
and is kept in the window's settings (`mde.gitGraph.threads`, on by default). Opening a thread closes the
graph. The graph is read again when a listed thread changes state or the number of threads
changes, since an agent that stopped may have committed. `git:graph` takes an optional `threads`
flag (sent by a thread's and a terminal's graph alike); the main process then also runs
`git worktree list --porcelain` and returns, for each thread that is not archived, whose worktree
was not deleted, and that is on the same machine as the checkout (native, or the same WSL
distribution), the checkout its recorded directory is in (the innermost, comparing Windows paths
without regard to slashes and case) with that checkout's commit and branch. The renderer joins
these with the threads it already has; no thread content is read. The pieces are
`parseGitCheckoutHeads`/`threadsInCheckouts` in `src/main/git-graph.ts`,
`readInboxGitGraphWithThreads` in `src/main/inbox/changes.ts` and
`components/inbox/GitGraphThreads.tsx`.

The same graph opens from a terminal's Git chip (see Git below). `git:graph` takes a
root (a thread ID or a terminal ID, never both and never a path), a commit limit (1 to 5,000) and the
scope; the main process resolves the thread's recorded directory, or the terminal's current
directory verified on disk as for the terminal's Git chip, and reads the checkout from its root with `rev-parse`, `symbolic-ref`,
`for-each-ref` (at most 2,000 refs, an annotated tag peeled to its commit) and one
`git log --date-order` with a fixed format, plus `rev-list --left-right --count` for the upstream.
No file is read. Only refs pointing at a commit in the list are returned. `git:commit` takes
the root and a full object name (40 or 64 hex digits, so never an option, a range or a ref
name) and runs `log -1` and `diff-tree --name-status`/`--numstat` without external diff or
textconv. `git:commit-diff` takes the root, a full object name and a path, which must be one the
commit changed (listed again with `diff-tree --name-status`, so the renderer cannot name another
file or a pathspec), and returns `diff-tree -p` for that file (and its old path for a rename)
against the first parent, capped at 64 KiB like an uncommitted file's. **Fetch** is the one Git command in MDE that reaches the network; see Git below.

### Inbox chat

Right-click a thread and choose **Rename** to set a custom Inbox name, or
**Clear custom name** (there only while it has one) to restore its current OpenCode title. The optional `customTitle`
is saved in the thread's record through `inbox:set-custom-title`. It overrides the title in the
Inbox list and header; search matches both names. OpenCode title updates
continue independently, including title regeneration. Setting or clearing the custom
name preserves activity, unread status, pinning and parking and sends nothing to OpenCode.

The open thread's inspector has a **Regenerate title** button (the sparkle in its name field), and the right-click menu of the header's capsule has the same item (see **Thread header** below). A spinner beside the title shows while it runs, and the button is disabled until it is done. It asks OpenCode's native title
agent to regenerate the current title (`PATCH /api/session/{sessionID}` with `title: ""`),
including while the conversation is running or parked. OpenCode chooses the title model
and conversation context using its own configuration. It may keep the same title when
generation is disabled, fails internally, or produces the existing title. MDE never sends
a chat prompt or creates another session for this action. OpenCode answers the request only after
its title agent has run, a model call, so it waits up to two minutes instead of the usual 30 s. A
rename that arrives while it waits counts as success even if the request then times out. A failure
is shown in an error toast (see **Toasts**), which a new title arriving after all takes away. Pending
state is kept per thread in memory. The main process coalesces concurrent requests, follows
`session.renamed`, and reads the title back after completion in case an event was missed.
Newer rename events take precedence over an in-flight readback; deleted threads stay deleted.
Updating a title preserves the thread's status, activity time, read state and parked flag (`archived`).

The Inbox keeps its list
of folders (`folder`). An Inbox folder is a directory and a
target: the Mac, or a WSL distro on Windows, where only WSL paths are accepted because OpenCode
runs there. The Inbox calls these folders projects. In the Add a project form the path can be typed or chosen with Browse. On the Mac that
opens the system folder dialog. On Windows it opens MDE's own folder browser, which lists only the
folders inside the chosen distro (the Windows file dialog cannot show a distro's filesystem). The
browser opens in the folder already typed when it exists, otherwise in the distro's home. It has
home and parent buttons, a breadcrumb, and a "Show hidden folders" switch, and it hands back a plain
Linux path.

**Projects.** The project manager is a dialog, opened from **Projects** at the foot of the Inbox's thread list, or
from "Manage projects…" in the new-thread
page's project menu (`InboxProjectsDialog`). On the left are the projects by name, with how many worktrees each
has and a dot while an agent works in it; a search finds projects by name or folder and worktrees by branch. The
dialog opens on the project being worked in: the open thread's, else the one the thread list is narrowed to, else
the new-thread page's. Worktrees MDE made for threads are folders too (`InboxFolder.worktree`) but are not
projects; they are shown on the page of the project they were cut from (see "Worktrees in the Projects dialog").

A project's page (`ProjectPage`) starts a thread in it, starts one in a new worktree cut from the branch its folder
is on (`newThreadInWorktree`), and opens the folder, a terminal in it or its Git graph. Below come its folder and
worktrees, then its automations, the approvals OpenCode saved for it ("Always allowed", the same list as in a
thread, asked for by folder ID) and its sandbox threads. `inbox:folder-status` reads the folder's branch and number
of changed files with one `git status --porcelain=v2 --branch`. Whatever leads out of the dialog closes it first.
Escape closes what is open on the page, then clears the search, then closes the dialog.
Adding uses the same form as the new-thread page's "Add project…", with an optional name and icon.
The name and the icon are changed where they stand on the page and saved at once: the name when its field is left
or on Enter (Escape puts it back), the icon with each choice. The folder, its target and when it was last used stay
as they are, so a project keeps its place in the new-thread menu (which is ordered by use) and its
threads are untouched. Another folder is another project. Removing asks first; the project's threads
stay in the Inbox (their rows then fall back to the folder's own name and the plain folder picture)
and the folder on disk is not touched.

A project's icon is either one of MDE's own 30 pictures (`INBOX_FOLDER_SYMBOLS` in
`src/shared/inbox-folder-icons.ts`) with an optional ground in one of nine colors, a single emoji (typed, pasted or chosen from a short list; the system's own picker
works too), or a monogram: a small lettered badge like the model providers' marks. A monogram's letters
default to the project name's initials (`inboxFolderInitials`: the first letters of its first two words,
the humps of a camel-cased name such as "OpenCode" → "OC", or else the first two letters) and its hue to
one picked from the name (`inboxFolderHue`), so both follow a rename; one to three letters or digits and
one of the nine tints can be set instead. It is stored on the folder as `icon` (`{ kind: 'symbol', id, color? }`,
`{ kind: 'emoji', emoji }` or `{ kind: 'monogram', text?, color? }`) and shown in place of the plain folder picture on each thread row in the
Inbox sidebar (with the project's name, so a rename is seen there), on draft rows, and
in the new-thread page's heading and project menu. A worktree thread or draft
takes the picture of the project it was cut from. There are no image files: nothing is read from disk
or fetched, an emoji or monogram is only ever drawn as text, and a stored icon that does not validate is dropped
when the folder is read, leaving the plain folder. That is also what became of the pictures from the Lucide library, which these replaced, unless
one of the new ones has the same ID.

The pictures are pixel art, written out as twelve rows of twelve letters from one shared palette in
`src/renderer/lib/pixel-icons.ts`, and drawn as SVG paths (`PixelIcon` in `ProjectIcon.tsx`). Each stands on a tile that
is dark at the top and lit from below, like the app's icon (`.project-tile`), in a hue of its own; the plain folder takes
its hue from the project's name, so that projects without a picture still tell apart. A cell is a whole number of screen
pixels (`--device-pixel`) wherever that leaves the drawing at least 78% as wide as the tile. To add a picture, add its ID to `InboxFolderSymbol`
and `INBOX_FOLDER_SYMBOLS` and its rows to `PIXEL_ICONS`; the types and `test/pixel-icons.test.ts` catch a missing or
crooked one. Taking an ID away sends the projects that used it back to the plain folder.

The Inbox also shows a right-hand sidebar whose views are chosen in its activity bar (see **Inbox sidebar activity bar**); a new thread, which has no changes yet, offers Files, Terminal, Browser and To Do. The Files tab shows the open thread's folder, or the folder a new thread starts in. The renderer passes the thread's or folder's own ID to `files:list` and `files:read`; the main process looks it up in the Inbox store.

**Opening a folder.** The Files tree's right-click menu opens a folder in File Explorer. A thread's header has one **Open** button in its tool cluster: it opens the folder in the file manager, and where VS Code is offered a chevron beside it adds that choice. The thread's inspector ends with the same two as buttons. VS Code is offered for a WSL folder on Windows with WSL installed; the file manager works for a folder on the Mac as well, and opens a WSL folder through its `\\wsl.localhost` path. The renderer sends only the thread or project ID (`path:reveal-inbox`, `path:open-inbox-in-vscode`); the main process resolves it in the Inbox store and checks the folder like a terminal's directory (a plain absolute path that is still a directory in the distro, with symlinks resolved) before handing it to the desktop, and does nothing for an ID that is no longer in the Inbox.

**Right-click in the Files tree.** Right-clicking a folder in the Files tree offers **Open folder in File Explorer** for that folder, right-clicking a file offers its containing folder, and right-clicking empty space in the tree opens the folder the tree shows. The renderer sends the tree's root (the thread's or project's ID, as for a listing) and the folder's path relative to it (`path:reveal-tree-folder`, `''` for the root); the main process checks the relative path like a listing's, verifies root and folder as directories, resolves both to their real paths (`realpath` inside the distro for WSL) and refuses a folder that is not the root or below it, so a link out of the tree opens nothing.

The same menu has **Open in Terminal** (on a file, **Open containing folder in Terminal**): it adds a pane to the terminal's open tab (below the last-used pane in the sidebar, beside it where the terminal is wide) and brings the terminal into view. Before the new terminal mounts, the renderer sends its terminal ID, its session and the tree folder (`pty:start-in-folder`). Main accepts only a terminal ID of that session that is not running yet (never a thread's own terminal), resolves the folder exactly as for File Explorer, refuses a folder in another environment than the terminal's (a Windows folder for a WSL terminal, or another distro), and records it as the terminal's saved directory, so the ordinary launch checks it once more and starts the shell there. The pane is added only after main has accepted the folder; if main refuses it, no pane is added and the reason is shown under the tree. If the layout changed meanwhile so that the new pane would get another ID than the one main was told about, nothing is added.

**Resizing.** Dragging the sidebar's left edge makes it wider (up to 70% of the window, and never so wide that the conversation beside it gets narrower than 480 px) or narrower (never under 260 px). A width set on a bigger window is kept and shows only as wide as the current window allows. The edge is a keyboard-operable separator: Left and Right arrows change the width by 16 px (64 with Shift), Home and End go to the limits, and a double-click restores 260 px. One width serves every view and is kept in the window's settings (`mde.inbox-sidebar-width`).

**Terminal tab.** The Inbox has one terminal, shared by every thread: it is the same whichever thread (or the new-thread page) is open, and it keeps running while the sidebar shows another tab. `TerminalView` draws the open tab's panes; its Ctrl split controls, Ctrl+Shift+Enter and the pane-switch shortcuts act only while the keyboard is inside it, so typing in the composer is never intercepted. Each pane reopens in its last reported directory, falling back to home: `~` in the chosen WSL distro on Windows, the home directory on the Mac. The layout and its dividers are kept in the window's settings (`mde.inbox-terminal-layout`) and come back as fresh shells on the next run; the shell processes themselves are not restored. Directories are saved separately in the main-process terminal records. The layout edits live in `src/renderer/terminal/layout-edits.ts`, and the state in `src/renderer/store/inbox-terminal.ts`.

**Tabs.** The terminal has tabs of its own, up to 20 (`tabs` and `activeTabId` in `store/inbox-terminal.ts`; `layout` is always the open tab's). A tab is only a tab: the panes are what is split, inside it. The header holds them (`TerminalTabs`): a strip where it is wide, and in a narrow sidebar the open tab's name, which opens a list of them. **+** opens a tab at home; the menu beside it offers the folder of the open thread (or of the project a new thread starts in) and Home, and is not there for a sandbox thread, a deleted worktree or where the Inbox cannot be used. A tab is named after its folder, or its only pane's title, until it is given a name (double-click or F2; clearing it goes back). Opening a tab gives the keyboard to the pane last used in it. The shells of the other tabs keep running. Closing a tab ends its shells; a tab also goes when its last shell ends, except the only one, whose pane stays to be restarted. A pane an agent opens goes into the tab that was open when it asked, its limit counts the panes of all tabs, and a tab holding a command that waits for approval carries a dot while another is shown. The tabs' names and arrangements are kept in `mde.inbox-terminal-layout`; what was saved before there were tabs is not read.

**Where the terminal is.** In the Inbox the terminal has three places: the sidebar's Terminal view, a panel below the conversation, and dropping down over the window (`placement` in `store/terminal-place.ts`: `sidebar`, `bottom` or `drop-down`). Wherever it is, it has its tabs in its header, the choice of the three places, **Fill the window** and **Hide**. Where it is wide, those are a switch of three icons (a `radiogroup`, the current place pressed) and two buttons (`TerminalHeader` in `components/inbox/TerminalHeader.tsx`). In the sidebar the header is the Terminal view's row of tools and they are in its `…` menu (`TerminalSidebarHeader`), and Hide hides the sidebar. A pane that is alone in its tab there has no bar of its own, which would only repeat the tab's name: its Git state and its actions go into that row and menu (`TerminalSoloHeaderContext`), and Rename renames the tab. Split panes have their bars, and so does a sandbox's, whose color says where the shell runs. An Inbox that cannot be used (Linux) has neither a sidebar nor a conversation, so there the terminal always drops down, whatever place it has in the Inbox, and the switch is not offered.

The activity bar's **Terminal** icon, while the terminal is not in the sidebar, and F11 show and hide the terminal where it is (`toggleTerminal`); shown, it takes the keyboard, and hidden, it gives it back. The icon carries a dot when an agent opened a terminal or waits for a command's approval while it was hidden (`useHiddenTerminalNews`). F11 is caught in the main process (`before-input-event`, `src/main/terminal-key.ts`), so it works whichever pane or browser page has the keyboard and the shell never receives it, and a held key is swallowed. The window tells the main process through `terminal-key:active` when it is ready for the key (and the main process forgets it when the page reloads); until then F11 puts the window in full screen. The press comes back as the `terminal-key:toggle` event, which an open dialog ignores.

While the terminal is not in the sidebar, the activity bar keeps its Terminal icon, with a small mark of where it is on its corner; clicking it shows or hides the terminal there, and the sidebar never shows a placeholder for it (the stored Terminal tab falls back to Files). It carries the same dot.

**Drop-down and full window.** `TerminalOverlay` draws the terminal over everything. Dropped down, it hangs from the top of the window over two thirds of the height, with a veil beside it: a click on the veil puts it away. Filling the window (`full`) works from every place and ends with the same button, a place chosen, or the terminal hidden; the terminal then is where it was. Neither is kept between runs, so a restart never covers the conversation. Whatever opens beneath it goes in front by putting it away (`uncover`): a pane's or the thread's Git graph, a diff under review, a file from the tree, F9 to the message box, text or a pane sent to a message. A pane can be dropped into the message box through the veil. MDE browser pages, which are native views above the window, step aside while it is there.

**Bottom panel.** The terminal can also sit in a panel along the bottom of the conversation, like an editor's bottom panel: the header's switch puts it there from any place. Only the terminal can go there; the other sidebar tabs stay in the sidebar. The panel sits inside the conversation's `<main>` column, below the conversation area (`components/inbox/BottomTerminal.tsx`, mounted in `App.tsx`), so the thread list and the right-hand sidebar keep their full height, and what opens over the conversation (a Git graph, a diff, a file) covers only the area above it. Its top edge drags it taller or shorter (arrow keys, Home and End work on it, a double-click resets it to 300 px); it is never shorter than 120 px and never so tall that the conversation above gets under 200 px, and a height set in a taller window is kept but shown only as tall as this one allows. The placement, the height and whether the panel was hidden are kept in the window's settings (`mde.inbox-terminal-place`). The panel covers nothing, so it opens as it was left, without taking the keyboard. While the terminal is there or over the window, new panes from the Files tree or an agent split to the right.

On Windows, Settings → Terminal → Inbox sidebar terminal chooses an installed WSL distribution or follows the
Windows default. The choice is kept in the window's settings (`mde.inbox-terminal-distro`, absent for default)
and sent through `pty:configure-inbox` before any sidebar shell is launched. The main process checks the
installed distributions and owns the resulting session, which also supplies the target for Git, file
access, drops and external editor actions. Applying a different distribution stops all sidebar terminal
panes, cancels pending launches, clears their screens and remembered directories, and restarts them at
home with the split layout intact. Reapplying the same effective distribution keeps the shells. A saved
distribution that is no longer installed shows an error and can be replaced in Settings → Terminal; it never
silently falls back to another distribution. Project and OpenCode thread targets are independent.

The main process does not store the terminal. Terminal requests name it with the reserved session ID `inbox-terminal` (`src/shared/inbox-terminal.ts`), which the main process resolves on demand (`src/main/inbox/terminal.ts`) for terminal requests. Git requests can also name a live terminal ID; file requests name an Inbox thread or project only, so `inbox-terminal` gives access to no folder.

**New thread.** "New thread" at the top of the Inbox, or selecting nothing, shows "What should we
build in ‹project›?". The project name, with its icon, opens a menu of the Inbox projects with
remove buttons, then Add project… and Manage projects…. Changing the folder keeps what was typed; the draft moves to the new folder. Below it is the composer: a prompt box, a model picker (searchable, grouped by
provider, enabled and non-deprecated models only), an agent switch (Build and Plan as two segments, any other
primary agent that is not hidden in a menu at its end; Shift+Tab steps through them), and a send button. Enter sends; Shift+Enter and Ctrl+J add a newline.
On the new-thread page, Ctrl+Enter (also Cmd+Enter on macOS) starts the thread in the background
and leaves a blank, focused composer for the next thread. The folder, agent, model and worktree
mode and base stay selected; a custom worktree branch name is cleared for the next thread.
The send button's hover hint shows the shortcut. Enter and clicking Send open the created thread.
If the first message cannot be sent after creation, the thread opens with its saved draft and an error for retry.
Both the new-thread and follow-up inputs show Markdown bullet markers (`-`, `*`, or `+` followed
by a space) as formatted bullets while typing. A newline continues the current bullet list;
on an empty item it leaves the list.
`ChatInput` uses the existing CodeMirror Markdown parser and text editor. It decorates bullet
markers rather than rendering HTML, so pasted HTML, links and images remain literal text.
Code fences stay literal, and drafts, skill positions and sent messages keep plain Markdown
without converting it through HTML. Clipboard images still go through the attachment controls.
Pasted and dropped text, and quoted selections, are cleaned first (`cleanPromptText` in
`src/shared/prompt-text.ts`): terminal escape sequences such as the colour codes in CI logs are
taken out whole, a vertical tab or form feed becomes a line break, and any other control character
except tab and line breaks is dropped. The main process refuses prompt text holding them, so a
pasted GitLab log would otherwise fail as an invalid `chat:draft` payload. A typed, pasted or dropped
edit that would take the message (with its quotes) past 100,000 characters is refused whole, and the
box says how much a message can hold.

In the composer and side chats, a paste of 12 lines or 1,500 characters and more becomes a chip where it was
pasted, named after its first line that says something, with its length (`paste-chips.ts`). The message itself holds
the text between two tags, `<pasted-text>` and `</pasted-text>` (`src/shared/pasted-text.ts`), or a numbered pair
when the text contains the closing tag. So the chip survives drafts, undo, recall, revert and forks with nothing
stored beside the text, and the agent can tell the person's words from what they pasted. The tags count toward the
message limit and show in OpenCode's own terminal interface. A click on the chip (or Tab to it, then Enter) opens its
text in an editor over the box, in a fixed-width font when it looks like code or a log. The editor stays open while
the message is written and closes with Escape or a press outside the box. **Keep as text** puts the text into the
message itself; the bin, or Backspace behind the chip, removes it. Text that already brings tags, as a message copied
from a box does, is not wrapped again. A sent message shows the same chip, whose text opens beside it, read-only.
What reads a message for skills, `@` files, terminals and quotes skips pasted text (`maskPastedTexts`); titles, draft
rows and the timeline show a paste's name in brackets; search, find and copying a message use the text without the
tags. Find lights up the chip a match is in.

In an existing thread, Up in an empty message box recalls the user's earlier nonempty messages,
newest first; Down moves forward and returns to the empty box after the newest recalled message.
Editing a recalled message ends history navigation. Recall uses this thread's visible conversation
and pending messages, loads older pages when needed, and restores only text, leaving attachments
as they are. Recalled text uses the normal draft saving path; there is no separate stored history.
The model picker shows the selected model behind its provider's lettered badge (see **Composer toolbar**);
the menu's provider groups carry the same badge.
Each model row has a star control. Starred models appear once in a Favorites section above the
provider groups, sorted by model name and labeled with their provider. Favorites follow the search
and show only models available in the current project; unavailable favorites are remembered for
when they return. Starring keeps the menu open and does not change the selected model or effort.
Hovering choices previews them without taking focus from search, so typing can continue.
Typing, Space, Backspace, Delete and paste always edit search, even when a model, star, effort
choice or the menu itself has focus; the menu's letter-based type-ahead is bypassed. Enter in
search selects the previewed model. Enter still selects a focused model or effort or toggles a star.
Up and Down move directly between models, skipping the star controls and wrapping from either
end to the other; Home and End jump to the first and last visible model. Opening keeps the
selected model as the starting point. From search, arrows continue from the last-browsed model
or the selection; if neither is visible, Down enters the first result and Up the last.
Tab or Shift+Tab moves between a model and its star, where Enter toggles the favorite.
Right moves from a model to its reasoning effort choices; Left returns to the model.
Favorites apply to the provider/model pair, independently of effort, and are kept across restarts in
the window's settings (`mde.model-favorites`).
Its menu includes a reasoning-effort pane when OpenCode offers model variants. Browsing a model
shows that model's choices; choosing an effort selects both the model and the variant. Selecting
a model uses its defaults, or retains the effort when reselecting the current model. The menu stays
open for models with variants so an effort can be chosen immediately. Default removes the variant
override; it is distinct from a variant named None. Choices, including custom IDs and their order,
come from OpenCode's model catalogue rather than a fixed list. Models without variants have no
effort choices. After a selection closes the menu, focus returns to the message input for typing.
The chosen effort appears beside the model in the composer and is remembered for
new threads and drafts; a remembered variant no longer offered by the model falls back to its defaults.
Effort-only changes are applied through OpenCode's model-switch operation before sending a message
or starting a goal, including when returning to defaults.
The folder, model and agent last used are remembered (`inbox.composer`); otherwise the composer
starts with OpenCode's default model and the Build agent. The agents and models are read in that order
(cached for a minute per place): a folder OpenCode has not loaded yet lists no agents and no models, the
next model list can still miss some providers, and a default asked for meanwhile is one of OpenCode's own
rather than the configured one. So the models are read again until a non-empty list keeps its size (eight
tries, 0.25 seconds apart), and only then the default. A first list with models is believed at once only for a
place that was read complete before and whose agents were there without waiting. OpenCode sends `provider.updated`
and `model.updated`, naming the folder, once it has finished loading one and whenever what it offers changes:
MDE then forgets its cached answer and sends a `models` chat event (also when the event stream reconnects). The
window reads the choices of what is open again, keeping the old ones on screen until the new ones are there, and
those of other threads when they are opened. Sending creates the OpenCode session in
the folder (or in a new worktree, below), records it as a chat thread, selects it, and sends the
prompt.

**Code blocks.** A code block in a reply (`ChatCodeBlock.tsx`) is a frameless sheet in the soft gray of
inline code. Long lines wrap, and what does not fit goes on two characters further in than the line's
own indent, so it does not read as a new line of code. For that each line is a box of its own: a
ProseMirror mark (`lib/chat-code-lines.ts`) on the text, set when the Markdown is parsed, which changes
neither the text nor any place in it. On hover or keyboard focus (always, on devices without hover) the
upper right shows the language (for more than one line), a switch between wrapping and scrolling sideways
(only where a line is too long; per block, not kept), and **Copy code**. Code that takes more than about
25 rows when it is first drawn is folded to its first 18 with **Show all N lines** under it; code that
grows while a reply streams stays open. Find and going to a quote's source open a folded block first
(`revealFolded`). The language and the fold button's words are drawn by CSS from attributes, because as
text they would be found, quoted and selected as part of the reply.

**Copy code** copies only the code, preserving whitespace, through the existing main-process clipboard
channel, and briefly shows a checkmark after a successful copy. Each block copies its current contents,
including while a reply streams. Clipboard failures show an error toast. All of this also applies to
expanded reasoning; Mermaid blocks keep their diagram preview.

Tiptap's ordered-list parser leaves one space too many before each line of code inside a numbered item;
`alignItemFences` (`lib/markdown-extensions.ts`) moves such code to where the parser expects it.
It also drops a fence that is left with a space before it (code under a bullet in a numbered item), so
`FencedCodeBlock` (`lib/fenced-code-block.ts`, used by the To Do description editor too, where saving would
have lost the code) takes that space off before the block is parsed.

Fenced code blocks use their language label for syntax highlighting, reusing the installed CodeMirror
language packs and the file viewer/diff preview's theme colors (`lib/syntax-style.ts`). Supported
labels include C/C++ (`c`, `cpp`, `c++`), JavaScript/TypeScript (including JSX/TSX), Python, Rust,
Go, Java, JSON, CSS, HTML, XML, Markdown, YAML, SQL, shell, PowerShell, TOML and Dockerfile.
Parsers load lazily and are shared across blocks and diffs. ProseMirror inline decorations color
the original text, including partial streamed code, without changing selection, search or copying.
Unlabelled, unsupported and oversized blocks (over 200,000 characters), or a failed parser load,
stay plain text. Theme changes update the colors through CSS variables without parsing again.

**Right-click menus.** Right-clicking the conversation opens a menu that depends on what is under
the cursor. **Copy** copies the selected text, but only when the click lands on the selection;
right-clicking elsewhere does not copy text the pointer has left. **Quote**, next to it, adds the
selection to the message box (see Quoting, below). **Copy code** appears over a
code block or the input and output of an opened tool call. **Copy link address** and **Open link**
appear over a link; Open link is offered only for `http:` and `https:` links and uses the same
`noopener,noreferrer` window as clicking one, and the main process still decides what may be
opened. **Copy message as Markdown** appears over a message that has text. For a reply it copies
the text parts as Markdown source, so code fences and lists survive, and leaves out reasoning and
tool calls. **Select all** selects the conversation, and **Copy conversation as Markdown** copies it
as `## You` and `## Assistant` sections (notes, reasoning and tool calls are left out); while
earlier messages have not been loaded the item reads "Copy loaded messages as Markdown". One menu
serves the whole transcript, so a selection that runs across several messages can be copied. What
was clicked is recorded when the menu opens, so a reply that is still streaming cannot change what
is copied. A copy that fails (the clipboard channel accepts 2 Mi code units) shows a message under
the conversation until the next copy works.

Right-clicking the message box offers **Cut**, **Copy**, **Paste** and **Select all**. Cut removes
the text only after it is on the clipboard. Paste asks the main process (`clipboard:paste`) to paste
into the focused field, exactly as Ctrl/Cmd+V does, so pasted images take the usual attachment path.
The menu closes first and the box gets the focus back before the paste is requested. The page never
reads the clipboard. Cut and Paste are unavailable while the box is disabled. The menus add no
shortcut of their own, so the shortcut list has no entry for them.

**Quoting.** Text selected in a conversation can be quoted into the message box, from a **Quote**
button that shows beside the selection or from **Quote** in the right-click menu (which, like Copy, is
offered only when the click lands on the selection, and not for a selection of blank space). The button
(`ChatQuoteButton`, with **Ask on the side** in the same frame) waits until the pointer is let go instead of chasing a selection that is still being
made. It sits below the end of the selection, centered on where the pointer was let go; for a selection
made upward, or when there is no room below, it sits above (`quoteButtonPlace`, kept inside the
visible conversation). It follows the selection as the conversation scrolls, goes when the selection
collapses or scrolls out of view, and steps aside while a right-click menu is open. Pressing it does not
take the selection or the focus, and it clears the selection once the quote is asked for. The menu's item
attaches the quote after the menu has closed, so that the box is free to take the focus.

A quote is attached to the message like a file, not typed into it, and each quote has its own answer: it
shows as a card above the box (`ChatQuotePairs`), the quote (`ChatQuoteCard`) with a line for the answer to
it under it, and the box stays free for what goes to the whole message (its placeholder becomes "Anything else
to add…"). Quoting puts the caret on the new quote's answer line, so selecting, quoting and answering is one
motion; **Q** with text selected in the conversation quotes it as the button does (not while typing, and only
for a selection in this conversation). An answer may stay empty: the quote is then sent as a plain quote.
Each quote has a number and a colour by its place (`QUOTE_COLORS` in `lib/chat-quote-marks.ts`, five, then
again), and the card says where it came from ("Reply · 14:32", "Your message", "Terminal", "Side chat") when that is
known. A quote card is the number beside the quoted text, cut to two lines (with an ellipsis), with a
chevron to open all of a long quote (up to a height, then it scrolls), and, on hover or while its answer has
the focus, a handle to drag it elsewhere in the list, an arrow that shows where it came from and an X to take
it off. A quote from outside the conversation (the terminal, a side chat) has no arrow and no mark there
(`quotedFromOutside`). A kept draft does not say where its quotes are from; the arrow of such a quote is offered
only when its text is found in the conversation. A click on the text of a long quote opens or shuts it too, unless the click ends a selection. Shut, a
long quote's lines run on (`white-space: normal`) so that the preview is full lines rather than ending at the
first line break; the text itself is unchanged. Whether a quote is long is measured, since it depends on the
width. With two quotes or more a line above them counts them ("3 quotes · 2 answered") and offers **Fold**
and **Clear all**; with more than three, or after **Fold**, the cards fold to one line each (quote → answer,
or "No answer"), except the one whose answer is being written, which folds too once the caret goes to the
box; a click on a folded card opens it with the caret in its answer. The cards scroll inside a height
when there are many, and the one being answered is brought into view.

A quote that is Markdown, mostly an answer added from a side chat, is shown without its marks, in the message box, in a
sent message and in a side chat alike. Shut, a card shows its first words as one run of text with bold, italics and
code styled (`quotePreview` in `lib/quote-markdown.ts`): plain React text, so nothing in it is HTML, a link or a
picture. Opened, it is drawn by `ChatMarkdown`, with the link, file and picture checks of a reply; only then is an
editor made for it. A quote does not say whether it is Markdown, so `isMarkdownQuote` tells by marks that plain text
hardly ever has (bold, fences, links, table rules, `##`, code in backticks unless lines are set in by hand, as in
compiler messages); anything else, such as terminal output or `__init__`, is shown as it was written. What is sent and
kept is always the text itself.

Each answer is dictated into with a microphone of its own at the end of its line, shown while the card is pointed at
or answered. Dictation goes where the caret is: the shortcut and the message box's microphone also dictate into the
answer the caret is in (`boxAt`). The words are drawn in the answer as they come (`DictatedNote`, over which the field
lies unseen), a card stays open while it is dictated into, and Enter or the send button puts the words in and sends
the message, as from the box. The waveform of a model without live words floats above the whole box.

The answer lines are plain text fields that grow with what is written. **Tab** and **Shift+Tab** go to the
next and the previous answer (Tab from the last goes on to the box), **Up** at the start and **Down** at the
end of an answer do the same, **Up** at the very start of the box goes back to the last answer, **Backspace**
in an empty answer goes back to the one before, **Alt+Up** and **Alt+Down** move the quote, **Escape** goes to
the box, and **Enter** sends the message as from the box (Shift+Enter for a new line). Taking a card off
gives the focus to the answer before it when the caret was in its answer, else to the box. The same quote is
not attached twice; quoting it again puts the caret in its answer. The text of the selection is its plain
text, tidied (`lib/chat-quote.ts`): no space at the ends of lines, no blank lines around it, and no run of
more than one blank line. While the draft is still loading or a send is under way, a quote waits for the
box, since a send empties it; one that would take the message past the 100,000 characters the main process
accepts is refused with a message under the box. A message may be sent with quotes alone.

While quotes are attached, the conversation marks where each came from (`ChatQuoteMarks`): the text in the
quote's colour (the Custom Highlight API, `::highlight(chat-quote-N)` in `chat-find.css`) with its number
at the end of it, like a footnote mark. The place is found by the characters of the quote alone, spaces
and line breaks left out, since the selection and the drawn text differ in those (`findQuoteRange`), in
the message it was selected in when that is known (at the same place in it: which of the places of those
words the selection was, `quoteOccurrence`, is kept with the quote, since a reply can say the same thing
twice) and else the newest place; the cards that show quotes are
looked in only when the text is nowhere else. The places are looked for again (at most every 150 ms) when
the conversation is drawn again, and the numbers follow it as it scrolls. The arrow on a card scrolls the
conversation to the place and flashes it (`chat-quote-flash`); a quote of a message that is not drawn yet
draws that message first.

Written down, a quote is a Markdown block quote: `> ` before each line and a bare `>` for a blank line.
The draft is kept, and the message is sent, as each quote written that way with its answer after it, a
blank line between each, and then, after a rule (`---`), what was written to the whole message
(`joinPairs`), so the agent reads ordinary Markdown and no main-process or IPC change is involved. When the
draft is read again (the box opening, a revert or a fork adding text to it, Up recalling the last message)
the quotes at its start become cards again, each with the text after it up to the next quote as its
answer, and what follows the rule is the text (`leadingPairs`); text after the last quote with no rule is
that quote's answer. A place in the draft, such as where the caret goes, is moved by the length of what was
taken. A quote that is not at the start of the text, or a `>` typed by hand, stays in the text, and the box
draws lines that start with `>` (up to three spaces in, not in a code fence) with a bar and muted text; a
line without the mark is not part of the quote, so a new line (Shift+Enter) ends it. One scanner in
`lib/chat-quote.ts` decides what is a quote for all of this. Commands that take the quotes (`/btw`) take
them with their answers, written the same way.

In the conversation, a sent message that starts with quotes shows each quote as a numbered card with its
answer under it, then a line and what was written to the whole message (`QuotePairsText` in
`ChatMessageView`); a quote's arrow, on hover, scrolls to where its text is in the conversation before
that message and flashes it. Quotes elsewhere in a message are shown as quote cards among the text. Sent
quote cards are on a darker ground and without the border (so they are not a box in the bubble's box), cut
to three lines, with the same chevron and click on the text to open a long one. **Copy message as Markdown**
still copies the message as written, marks included, and the prompt timeline names a message by what was
written, not by what it quoted. Q, and the keys of the answers, are in the shortcut list.

**Git worktrees for threads.** The line under the new-thread composer (`ComposerBar`) says at its left where the
thread will work, in one chip (`WorktreeBar`), when the folder is a Git repository; without Git the left is empty.
By default the chip is only the folder's current branch (or "Detached HEAD"). Otherwise it says what will be made:
"New worktree from main", "login-fix from main", "New sandbox from main", or the sandbox the thread joins. It opens
one menu with the three places, and the settings of the chosen one right below it, so nothing else stands on the
page. **This folder**, the default, runs the thread in the folder as it is and closes the menu; MDE never
switches a branch. **New worktree** has **From**, a submenu with a
searchable list of local branches and then remote-tracking branches that already exist (for example
`origin/main`), starting from the current branch, else `main`, `master` or the first local branch,
and **Name**, a text field for the new branch. **Sandbox** has **Use** (a new one or one of the project's), and for a
new one **From** and **Tools**. While a name is typed, a pointer that moves over the menu does not take the focus.
Left empty, which is the default, MDE names the branch
`mde/‹id›`; typed in, the name is used as it is. The page checks the name as you type (plain ASCII
letters, digits and `. _ - / +`, Git's other branch-name rules, at most 100 characters, and not a
local branch that exists or one that would sit inside or on top of another, since `feature` and
`feature/login` cannot both exist) and disables sending while it is invalid; the chip then says "Check the branch name" in red. The remote branches are the
remote-tracking refs Git already has, as current as the last fetch; MDE does not fetch by itself. The branch
picker has a **Fetch** button beside its search field (`git:fetch` with the folder's ID, the same
`git fetch --all --prune` as the Git graph's), after which the branches are read again; a failure is shown in the
picker. Opening the picker reaches no network. Every visit and
every folder change starts in **This folder**, so a worktree is always a deliberate choice;
the choice is not remembered between visits, only with a draft, which opens with it again (but not in
another folder, whose branches differ). The chip is absent when the folder is not a repository or Git cannot
be run, and **New worktree** is disabled in a repository with no branches yet. The renderer asks
for the branches with `inbox:git-info` (a folder ID) and starts the thread with
`chat:create { …, worktree: { base, branch? } }`; it never names a path.

`src/main/inbox/worktree.ts` does the work in the main process. It re-lists the refs and accepts
`base` only if it is one of them, passes the full refname (`refs/remotes/origin/main`, never the
bare name) so it cannot be taken for a tag or a path, and runs
`git worktree add --no-track -b ‹branch› -- ‹path› ‹refname›` from the folder, where `‹branch›` is
the chosen name or `mde/‹id›`, and `‹id›` is eight random hex digits. A chosen name is validated
again here (`src/shared/worktree-branch.ts` holds the rules both sides use) and checked against the
local branches and with `git show-ref`, so an existing branch is refused with a message instead of
reused. `--no-track` keeps the new branch from tracking its base, so a push does not
target it. The worktree goes to `~/.mde/worktrees/‹folder name›-‹folder id›/‹id›`, in the home
directory of the folder's own target (a WSL distro's `$HOME` on Windows), so the repository itself
stays clean and nothing needs ignoring. A folder inside a repository (`packages/app`) gets the
thread running in the same subfolder of the worktree when the base branch has it, and in the
worktree root otherwise. The session is then created in that directory, so the thread, its file tree,
its branch label and any fork of it all follow the worktree. If the session cannot be created, the
new worktree and its branch are removed again; if only the first message fails, they are kept with
the thread and its draft, like any new thread. A clash with an existing generated branch or folder
retries with a new id up to three times; a chosen name is never retried, and a branch that appears
under that name in the meantime is left alone, not cleaned up. The folder under `.mde/worktrees`
is always named from the random id, never from the branch name.

**Worktrees in the folder chooser.** When a thread is started in a new worktree, MDE also adds the
worktree to the Inbox folders (`InboxFolder.worktree` holds the same record the thread carries, and
`directory` is the thread's directory, so a monorepo subfolder is kept). The folder menu then lists
real folders first and a **Worktrees** group below them. A worktree shows its branch with a
WORKTREE tag and "Based on ‹base branch› in ‹original folder›", which is the Inbox folder with the
repository's directory, or that directory's last segment once the folder has been removed. The
heading reads `‹folder› · ‹branch›` and its tooltip names the same. Choosing one starts threads in
it: the chip shows the branch behind a worktree icon and opens nothing, no worktree request is sent, and the thread runs in that directory with the folder's
worktree record, so the header marker, the delete dialog and forks behave as for the thread that made
it. A worktree cannot be cut from a worktree: the main process refuses a `worktree` request for such
a folder. Worktree folders have their own limit of 100, apart from the 200 real folders, so a run of
worktrees cannot push the folders out, and without a remembered choice the page starts on a real
folder. The menu's remove button forgets the entry only, and the worktree stays on disk. Removing a
worktree through the delete dialog also drops its entry and its draft, and a worktree deleted by hand
stays listed until it is removed from the menu. Threads started in a worktree before this existed are
not listed.

The sidebar and the thread's inspector name the folder the thread was started in rather than the worktree's
random directory, and the inspector shows the worktree's branch with a worktree icon and its base branch, whose tooltip has the worktree's path, with **Manage** leading to it in the Projects dialog. A fork of a worktree thread shares the worktree, as it shares the directory.

**Removing a worktree.** The delete dialog for a thread whose worktree no other thread uses has an
unticked "Also remove the worktree" box. Ticking it runs `git worktree remove` (never `--force`)
before the thread is forgotten, so Git refusing because of uncommitted changes leaves the thread in
place with Git's reason shown, and unticking the box deletes the thread alone. The branch is always
kept. The main process checks again that no other thread shares the worktree and that its root is
inside `~/.mde/worktrees`, and a worktree already deleted by hand counts as removed.

**Worktrees in the Projects dialog.** A project's page draws its folder and the worktrees cut from it as branches
off one line (`ProjectCheckouts`): a dot for each commit only that worktree has (four at most), a dashed ring for
uncommitted files, a curve back into the line when nothing in it would be lost, and a cross when its folder is gone.
The words beside it say the same. The worktree marker in a thread's header, or "Manage worktrees…" in its menu,
opens the dialog with that worktree open and in view. `inbox:worktrees` builds the
list in main (`InboxWorktrees.list`) from what MDE recorded (the worktree folder entries, and the threads
that run in one) and from `git worktree list --porcelain` in every project's own folder, keeping only
the roots inside `~/.mde/worktrees`. That way a worktree whose threads were all deleted is still found,
and one recorded but gone from disk shows as "Folder is gone". For each one Git is asked what is in it:
`git status --porcelain` gives the uncommitted files, untracked ones included. `git rev-list --count
refs/heads/‹branch› --not --exclude=‹branch› --branches --remotes` gives the commits no other branch has,
which is what deleting the branch would lose. At most four Git commands run at once. Each row shows the
branch, its age, that state, and the threads that run in it (forks too); opened, it lists them with its base and
path. Pointing at a row, or reaching it with the keyboard, offers a new thread there, the Git graph, the folder and
deleting.

**Tidy up** (`WorktreeTidy`) has the worktrees of every project, by whether they can go (`worktreeStanding`):
*nothing to lose* (no uncommitted files and no commit only it has, or its folder is gone), *look first* (anything
else, also when Git could not tell) and *in use* (a thread in it is working or waits for an answer). Those with
nothing to lose are ticked from the start, and nothing is deleted before the button is pressed. It asks once more
only when changes, or commits with their branch, would be lost. A tick set by hand counts for the standing the
worktree had then, so one that got work in it since is not deleted by an old tick. Files Git ignores are not
counted; the page says that they go with the folder.

Deleting one worktree asks in its row. The question says that its threads are kept to read but cannot continue. A
thread still working or waiting for an answer blocks it until it is stopped, and main checks that again. Uncommitted
changes are shown as a warning, and only then is the removal forced (`git worktree remove --force`); a
worktree shown as clean is removed without force, so Git still refuses what appeared since. The
branch is kept unless "Delete the branch too" is ticked, which says how many commits only it has, and
then runs `git branch -D`; a refusal there is reported but the worktree stays deleted.
`inbox:worktree-remove { target, root, force?, deleteBranch? }` acts only on a root that the same
listing finds in `~/.mde/worktrees`. Afterwards its folder entry goes, the threads' unsent drafts go,
and each thread is kept to be read: `worktreeRemovedAt` is set on it, and it is archived, unpinned and
unsnoozed. Such a thread shows its conversation with a notice in place of the composer (a terminal
thread is shown as a chat). Its sidebar's Files and Changes tabs say that the folder is gone instead of
trying to list it, and nothing asks Git about it any more. Its header marker is struck through, its sidebar row has a folder-with-a-cross
mark, and Open and Fork are gone. Main refuses to send, fork, undo, redo, compact, set a goal for or
start a terminal in it.

**Conversation.** The thread view shows the newest 50 messages and loads older ones when you
scroll up. User messages are bubbles; hovering or focusing one shows, under it, when it was sent
(OpenCode's `time.created`, as "today at 20:09", "yesterday at 20:09" or "Mon 16 Nov at 9:00", the full
date on hover, read again each time it shows) and a button that copies its text as written. The line hangs
in the gap below the bubble, so it moves nothing, and sits outside the message's element, so it is not part
of what is quoted or found. Assistant text and reasoning are Markdown rendered read-only
with the preview's extensions (raw HTML off, links opened through the external-link validator).
Reasoning is a "Thought" row that updates as it streams, using the same Markdown renderer as
replies; each tool call is a row too (see **Activity rows** below), whose input and output are each
cut at 64 KB. Subagent calls (OpenCode's `subagent` tool) are shown as activity rows instead, without a frame: a branch icon, the agent type and that it is a subagent ("General subagent", "Explore subagent"), the title (or the task's first line when there is none), and at the right the provider's lettered mark (as in the model picker, its name in the tooltip), the selected model and variant, and how long it ran. A running subagent spins and shimmers, and its time counts up from the call's start (`time.ran`, passed as `startedAt`); a stopped or failed one says so, and a finished one needs no word. A subagent started in the background returns at once (the call is `completed` with `metadata.status` "running"); MDE marks it `background`, keeps no duration for the call itself, and treats it as running until OpenCode's report arrives: a synthetic message with `metadata.source` "subagent", the child session in `childID` and its final `state`. The renderer (`attachSubagentReports`) folds the latest report into its call, so the row counts up until then and afterwards shows the time from start to report and opens onto the report's answer; the report itself is no longer drawn as a note. A report whose call is on an unloaded older page stays a note. A subagent row with a session leads to the subagent's own conversation (`SubagentView`), drawn in place of the thread and read-only: no message box, revert, fork or title controls. Its header is laid out as a thread's (see **Thread header**), floating over the conversation at the same height: the thread list's button with Back and Forward on the left; a capsule in the middle with the subagent mark (the accent while it works), the way back up (the thread, then each subagent opened on the way, every level but the last a link), *Working* while it works and a lock with *Read only*; and on the right the same cluster of tools with only what applies (Find, which searches the thread, disabled; the view options; Open). In the message box's place a card of the same look says it can only be read, with a link back. Back (the button, Escape, Alt+Left, the mouse's back button) goes up one level, and Forward (Alt+Right, the mouse's forward button) opens again the subagent last gone back from, before either walks to another thread; opening another subagent or thread forgets that. A subagent's own subagents open deeper down the same trail (`store/subagent-nav.ts`, per thread, in memory only). The thread stays drawn underneath, hidden, so going back finds its scroll place and draft as they were. A hidden view has no size, which `ChatThreadView`'s resize observers would read as being at the end (and the browser forgets a hidden element's scroll offset), so while its height is 0 the view keeps the place it was last scrolled to and whether it was following the end, ignores the observers, and puts the place back when it shows again. A subagent's view is drawn anew for each subagent, so opening a subagent from one keeps that view's place (by thread and session, while MDE runs) and going back opens it there rather than at its end. The renderer reads a subagent through its thread (`chat:messages` with `sessionId`): the main process accepts the session only when its chain of parents leads to that thread, the same check that answers a subagent's permission requests, and reads it without the thread's extras (held messages, totals, revert). `chat:watch-subagent`, under the same check, passes on the open subagent's message, run and model events as a `subagent` event, and the view reads its newest page again. A row whose subagent has no session yet still opens onto its task and answer in place. A subagent that never reports, for example because OpenCode was closed while it worked, would otherwise count up for ever: the thread view reads the same running jobs as the background tasks chip (one `useBackgroundTasks` for both; a subagent job names its child session in `childSessionID`), and a waiting subagent missing from them for 15 seconds (the report and the job's end are read separately) is shown as ended with "No answer", the row explaining that OpenCode no longer runs it. While the jobs are unknown (not read yet, unsupported, a failed read, or an OpenCode whose subagent jobs do not name their session) nothing is judged; a job that comes back, or a report that arrives later, wins. The model uses the same display name as the composer; hovering reveals the full provider/model ID. MDE reads the child session named by the tool's metadata (or its result/error wrapper), checks that it belongs to the recorded parent, and returns only its model. OpenCode saves the child session with the call only once the subagent has finished; while it runs, it says so only in a passing `session.tool.progress` event (`metadata.sessionID`, keyed by the call ID), which MDE keeps per subscribed thread until the call carries the session itself. For a thread opened while a subagent is already running, MDE lists the thread's child sessions (`GET /api/session?parentID=…`, which carries each child's model) and takes the one titled with the call's description, only when exactly one child not already claimed by another call is; otherwise the row shows no model until the subagent finishes. So the model is shown from the moment the subagent starts. Reads are deduplicated per page, limited to four at once, and time out after two seconds; unavailable models do not prevent the conversation from loading. Model and agent selection events in these child sessions refresh the open parent. Subagents started together are rows like any other, flat among the steps (no line over them), and a row opens onto the answer rendered as Markdown, then the task it was given. The subagent's own steps are not shown. Agent and model switches, failures and stops appear as small notes. Text streams in as OpenCode
produces it. Permission requests (Allow once, Always allow, Reject) and questions are answered inline as cards; a
question with field types MDE cannot show asks you to answer it in a terminal. A question card
(`ChatQuestionCard.tsx`) stacks the questions of one form top to bottom with a progress bar: the open one shows its
choices as numbered rows (label, description, a radio or checkbox; an option labelled "(Recommended)" gets a tag) and
a "Something else" line when it takes free text; answered ones fold to one line with the answer and Change; the rest
wait as one-liners. Picking one choice folds the question and opens the next unanswered one; a multi-select or typed
answer moves on with Next or Enter. Ctrl+1–9 (Cmd on a Mac) pick, and
Ctrl+Enter moves on, or sends once every question is answered; these are the card's only keys, the same wherever the
keyboard is, the message box included, and they do not move the keyboard (a window listener in the capture phase;
terminals, dialogs and menus keep the keys, a card hidden under a subagent's view does not answer, and with several
cards the first on screen does). The number after the options goes to the typed line. Plain Enter in a typed answer
does nothing, so it cannot send the form. Ctrl+Enter is listed with the new-thread page's background start, which
never shows a question card. A typed answer lives apart from the options, so typed words
that read like an option stay a typed answer. Send answers works at any time; a question with options that is still
unanswered is opened with a message instead. A lone question stays open and sends with Send answer. A subagent's requests and questions are shown the same way, marked with the
subagent that asks: OpenCode files them under the subagent's own session, so MDE also reads the directory's pending
lists (`GET /api/permission/request` and `GET /api/form` with `location[directory]`) and keeps those whose session
leads up to the thread through its parents (`session.get`'s `parentID`, followed at most four deep, the answer kept
per session). The answer goes to the subagent's session, and main refuses a session that does not lead to the thread.
Their events (`permission.asked` and the rest) are passed on to the thread, so it needs input and notifies as if its
own agent had asked. A permission card says what Always allow would save: the request's patterns for the whole
project, in every thread, and, in the warning colour, when that is `*`, every call of the kind (a file edit saves `*`).
Every pattern is shown, spaces kept as they are (more than five get a scrolling list of their own; under the `*`
warning the full list still follows), and invisible characters in targets
and patterns show as marked `U+XXXX` codes (`visibleSegments` in `lib/saved-permissions.ts`). An approval carries
the `revision` the card showed; main refuses it if the request changed since, and the card is read again. A card
whose request changes while open says so until it closes and holds its approve buttons off for 1.5 s (see
**Permission approvals** in `docs/security.md`).
While the thread works and the box is empty, the send button becomes Stop. A
follow-up switches the session's agent or model first only when you changed them. The renderer
keeps the last ten opened threads in memory so going back to one is instant; MDE never writes
messages to disk.

**Timing.** Opening a thread writes one `[chat open]` line to the developer tools' console (Ctrl+Shift+I; Cmd+Option+I
on a Mac): when the messages arrived after the click, with the main process's share split into its reads from
OpenCode, and how long drawing them took (`lib/chat-open-timing.ts`). It holds times and counts only and is not kept.

**Long conversations.** Drawing a message costs a few milliseconds (each reply is a Markdown editor
of its own), so a thread does not draw all it has loaded. `ChatThreadView` draws the conversation from
one message on, at first the 40th from the end (`DRAWN_MESSAGES`, `drawnStart` in `lib/chat.ts`); the
start is a message and not a count, so new messages at the end take nothing away at the top. Earlier
messages are drawn 40 at a time when they are asked for: scrolling to the top, **Load earlier
messages**, a prompt chosen in the timeline, or the search, which works on what is drawn and so
draws the rest as it goes. What is loaded and not drawn comes first; only then is an older page read
from OpenCode. The message that was topmost stays where it was on screen, and a conversation whose
drawn part does not fill the pane twice over (grouped steps fold many messages into a line)
draws more by itself. A thread that stays open gathers every message of a long run, so when it is
left the store keeps only its newest 50 (`CHAT_KEPT_MESSAGES`) to show at once the next time, marked
`cut`; the next read replaces them with the newest page and its cursor instead of adding to them.

**Kept chats.** The two chats left last stay drawn but hidden (`KeptChats` in `InboxThreadView.tsx`, `KEPT_CHATS`), also
while the new-thread page is open, because drawing the messages is most of the work of opening a chat. Going back to one
shows it at once and then reads it again like any other. A hidden chat is as good as gone: `active` is false in
`ChatThreadView`, which then draws only the messages and leaves out the message box, the timeline and the cards, and does
not subscribe, poll, or listen to keys. An effect or element added there has to ask for `active` too. A chat that is
opened again starts at its newest message, with the find bar shut and the agent and model it last used, whether it was
kept or not; only steps and turns unfolded in a kept chat are still open. It costs a few MB for each. What looks for an
element of the conversation in the whole document has to skip the hidden ones (`.hidden`).

**Table selection.** Read-only Markdown previews, including Inbox replies and reasoning, omit ProseMirror’s
table editing plugin so a drag starting in a header or body cell selects ordinary text across rows.
The To Do description editor retains cell selection.

**One drawing per reply.** A chat reply is shown with `ChatEditorContent`, not Tiptap's `EditorContent`, which draws a
reply's HTML once when the editor is made, again when it mounts and a third time when it unmounts. This **relies on
Tiptap internals**: the note at the top of `components/inbox/ChatEditorContent.tsx` lists them and says how to go back,
and `test/chat-editor-content-ui.test.ts` fails when one changes. Read both when upgrading Tiptap.

**Long replies and reasoning.** Every Markdown editor gets its own `marked` parser
(`markdownPreviewExtensions()` and `markdownExtensions()` in `lib/markdown-extensions.ts` build a fresh list
each call). Tiptap otherwise adds each editor's tokenizers to the global `marked` and never takes them off, so
every parse ran the tokenizers of all editors ever made and grew slower the longer the app ran. Tiptap's
ordered-list, task-list and table tokenizers, and the math block's start, are wrapped so they look only at the
lines they need instead of all the rest of the text at every block, which made parsing quadratic in length
(hundreds of KB of reasoning took seconds; now tens of milliseconds). While a reply streams, `ChatMarkdown`
redraws it every 120 ms or four times as long as its last redraw took, whichever is longer, and the thinking
row's preview reads lines from the end instead of splitting the whole text on every token. One reply or
stretch of reasoning is kept to 1,048,576 characters (`CHAT_TEXT_LIMIT`, `shared/chat-limits.ts`), both when
a message is read from OpenCode (`parse.ts`) and while it streams (`appendLive` stops adding to a part at
the limit), so an agent that writes without end cannot fill memory or make each redraw slower than the
last. The start is kept, the part is marked `truncated`, and a note under it gives the exact limit and says
that a reply that long usually means the agent went wrong, such as getting stuck repeating itself.

**Timeline and scrolling.** From the second prompt on, a slim rail at the left edge of the
conversation (the left, because the floating sidebar card takes the top right corner and would cover it) has one short mark for each of the user's prompts (`ChatTimeline`, with the pure
logic in `lib/chat-timeline.ts`). The marks follow the reading position: the turn being read, the
last prompt to reach about a third of the way down the view (the last one once scrolled to the
end), is brightest, other prompts on screen are lit, and the rest are dim. A long conversation draws
the 18 marks around the turn being read and fades the ends. Each mark is a 2px line laid on whole screen pixels (`useCrispMarks`
moves it by the fraction of a pixel its top is off and rounds its thickness): at a display scale like 175% the rows
are 24.5 screen pixels apart, and marks of one kind were otherwise drawn 3 or 4 pixels thick by turns. Hovering the rail grows it into a card
listing the prompts (their first line, or the attachment or skill names when there is no text), opened
on the turn being read. Each prompt shows when it was sent on the right ("now" and "N min" within the
last hour, then the clock; the full day and time in its tooltip), and when the prompts span more than one
day a divider heads each day: Today, Yesterday, the weekday within the last week, then the date (with
the year when it is not this one); clicking one scrolls the conversation to it, smoothly unless the system asks
for reduced motion, and a prompt near the end stops at the end. From the keyboard the rail is one tab
stop (Shift+Tab from the message box reaches it): Up, Down or Enter opens the card and focuses the
current prompt, Up, Down, Home and End move, Enter jumps, Escape closes it. Only the loaded
messages are listed, and held (steered or queued) messages are not prompts yet. While the view is
scrolled up (more than 80 px from the newest message), a **Scroll to bottom** button floats above the
message box; it takes the reader to the newest message and following new output again. Any scroll up, however small, stops the
following, and only coming back down to the end (within 24 px) starts it again (`lib/chat-follow.ts`): a trackpad moves a few pixels at a
time, and a view that still followed the end that near to it was pulled back by every word of a reply. A trackpad gesture that starts
a little sideways over a wide table, diff or diagram still scrolls the conversation (`lib/sideways-scroll.ts`): Chromium would give
the whole gesture to the table. For the same reason a conversation has `overscroll-behavior: none` (`[data-chat-scroller]` in `index.css`):
a gesture whose first step it could not use, such as one further down at the end, was otherwise lost whole. While the view follows the end it goes with
every change of the conversation's height, not only with new messages (a reply's text is drawn a moment after it
arrives, and file chips, math and the changed-files panel later still); a change within a second of a click or a
key press in the conversation is taken to be a step the reader opened or closed, and leaves the view where it is. In a pane narrower than 54 rem, where the centred column would come within reach of the
rail, the conversation and the message box keep a left margin wider than the rail while it is there, so that it does not touch the text.

**Find in a thread.** Ctrl+F (Cmd+F on a Mac) opens a search bar over the top right of a
thread (`ChatFindBar`, with the pure logic in `lib/chat-find.ts`), from the message box or anywhere
else in the thread's pane but not from inside a dialog. It searches the text of the user's messages
and the agent's replies, ignoring case; reasoning, tool calls and command output are not searched.
The search reads what is drawn: the elements marked `data-chat-searchable` are walked for their text
nodes, so a match can run across Markdown formatting, and text that is hidden (a shut turn, a
collapsed step) is not found. Mermaid diagrams are searched too: their SVG sits in a shadow root of its
own, which the search enters to read each label (`<text>`) separately, adding a space between a label's
wrapped lines (the drawing has none), and leaving out the diagram's styles. Matches are painted with the
CSS Custom Highlight API (`::highlight` in `chat-find.css`, repeated in each diagram's shadow root because
page styles do not reach it), the current one apart from the rest, so the message DOM is not touched. A
match in something that scrolls sideways (a wide diagram) is also scrolled into view sideways. A new query
starts at the match nearest the top of the view (the newest one when the view is at the end);
Enter and Shift+Enter, or the arrow buttons, step through the matches around the ends and scroll
the current one into view; Escape closes the bar and gives the focus back to the message box. While
there is a query the earlier messages that are not loaded yet are loaded, so that the whole thread
is searched, and the matches are found again as messages stream in. Text selected in the
conversation when the bar is opened becomes the query. Nothing is stored.

**Go anywhere.** Ctrl+O (Cmd+O on a Mac) opens one box for threads, actions, settings, themes, files and what was
written in the conversations (`GoAnywhere`; the matching in `lib/go-anywhere.ts`, the actions in
`lib/go-anywhere-actions.ts`). It works from a terminal too, but not over an open dialog.

- **Before anything is typed** it lists up to five recent threads: those that were open last (`recent` in
  `store/inbox-history.ts`, memory only), filled up with the newest. The open thread is left out and the first row is
  highlighted, so Ctrl+O Enter goes back to the thread opened before. Below are threads that wait for the person and
  are not among them, what can be done to the open thread, and what can be done from everywhere, each with its key.
- **Typed words** must all be in a title; words an entry only has as keywords count from their beginning. Threads (as
  the thread list's title search finds them, parked and snoozed ones last), actions, settings and themes are found
  in the window with the key press, the kind with the best match first. An action comes before a setting that
  matches as well, and the theme in use after the others. Files (the picker's search below) and
  conversations (the thread list's search, below) are asked for, and their rows only ever come under the others, so the
  highlighted row does not move. Enter does not take a row that still answers an earlier query. When there is more than
  the box lists, its last row shows the search in the thread list.
- **Choosing** closes the box, gives the keyboard back to where it was and then does the thing, which may move it on: a
  thread and the new-thread page put it in the message box. A dropped-down or full terminal is put away for what opens
  under it. An action that fails says so in a toast.
- **Settings** are found through a list of their titles (`lib/settings-index.ts`), as the dialog is not drawn while it
  is closed; `test/settings-index.test.ts` compares the list with the dialog. A chosen setting is scrolled to and marked
  for a moment (`setting` of `openSettings`).

A new command worth finding by name gets an entry in `lib/go-anywhere-actions.ts`. Nothing is stored. Where the Inbox
cannot be used, the box has the terminal, To Do, settings and themes.

**Go to file.** Ctrl+P (Cmd+P on a Mac) in the Inbox opens a picker over the files of what the file tree shows: the
open thread's project, or on the new-thread page the folder the thread starts in (`InboxFilePicker`,
`lib/inbox-file-picker.ts`). Typed text goes to OpenCode's file search (`chat:files` with `search`, OpenCode's
`fs/find`, up to 80 answers), the one the `@` picker uses: it ranks fuzzily and leaves out what Git ignores, and
hidden files; in a folder that is no Git repository nothing is ignored, so `node_modules` is searched too. The picker
leaves folders out, puts files whose name holds every typed word first and marks the matched letters; Enter opens the
file in the file viewer, as a click in the tree does. A thread whose worktree was deleted has no picker, and a
terminal keeps its Ctrl+P (the shell's previous command). Nothing is stored.

**Clearing the message box.** Ctrl+C in the message box with no text selected clears it: the text, the quote
cards and the attached files (each removed from the draft as the remove button would). With a selection Ctrl+C
copies as usual; Cmd+C on a Mac only ever copies.

**Searching threads.** What is typed in the thread list's search field (`InboxSearchField`, its text in
`store/inbox-search.ts`) shows results in place of the list (`InboxSearchResults`), in two tiers. The second never
moves the first:

- **Titles**, found in the window with the key press itself (`titleMatches` in `lib/inbox-search.ts`): threads whose
  title has every word, then those that have them with the help of the project's name, the branch, the model or OpenCode's own
  title, which the row then shows. Eight are listed, the rest behind "Show N more", so that the second tier is in sight.
- **In conversations**, answered by the main process from memory (`chat:search`, `main/inbox/search.ts`): the threads
  with a message that has every word, each with a passage around the match, whose it is ("You:") and how many messages
  match. At most 50 are listed, with the count of all.

Words are matched as they are typed, ignoring case, anywhere in a text (`shared/text-search.ts`, whose case folding the find
bars share). In both tiers the phrase comes before its words apart, a whole word before the start of one and that before
the inside of one, and of equals the newest activity. What is matched is the written text, Markdown marks included; the
passages leave the marks out. The search keeps to the project and status filters and to the running sandboxes when the list
is narrowed (`only`, the threads' IDs); otherwise it finds snoozed threads too, and parked ones with Settings → Inbox →
Search parked threads. Drafts that match stay in their section.

The keyboard stays in the field: Up and Down go through both tiers, Enter opens, Escape clears. Ctrl+F (Cmd+F) goes to
the field from the thread list and from the new-thread page. The results' rows are the list's own (`InboxThreadRow`),
with their menu, Park and Ctrl-click. Beside the highlighted row, moved to with the keys or the pointer, is a card
(`InboxSearchCard`) with the best three passages in full, which came with the answer; a click on one opens the thread
there. A thread found only by its title has the hover card's facts instead. Opening a conversation hands
`store/inbox-find.ts` a request that the thread's `ChatThreadView` takes: it opens its own find bar with the query (or
the word that matched, when the words stand apart), loads earlier messages as needed and makes the first match inside
that message the current one (`target` of `ChatFindBar`), or the nearest match when that message's text is drawn
differently.

It is built to keep up with typing:

- There is no delay before asking. Each key press asks at once; `InboxSearch.search` gives way to the rest of the main
  process every 4 ms and drops a search that a newer one replaces. When a query was only typed on, just the messages
  that matched before are looked through. The case of each message is folded once, when it is read.
- The field is drawn first and the rows follow (`useDeferredValue`); a row's work is given up when the next letter comes
  sooner. Only a screenful of conversations is drawn, more as the end of the list comes near.
- The thread list stays laid out under the results without being drawn (`content-visibility: hidden`), so clearing the
  search brings it back at once, scrolled as it was.
- The card's place is written to the element, not kept in state.

The conversations live in OpenCode, so they are read from it into memory, newest thread first: the user's text and the agent's
text parts, not tool calls, reasoning or files. Once MDE is connected to a service (its event stream is open), that service's
threads are read in the background after 1.5 s, two at a time, and again after each turn and each revert. A thread that was
read before is asked for its newest 10 messages and then further back only until a known one turns up. Threads of a
service MDE is not connected to (a stopped sandbox, another distro) are read only while someone searches: from entering
the field until 30 s after the last question, six at a time. While reading goes on, the results ask again every 0.2 s, and a
line under the field and "Reading conversations 121 of 263" at the foot say how far it is; "Nothing for …" is only said
once it is done. A thread that cannot be read is tried again after 30 s of searching or when its service connects again, and
the foot says how many could not be read. A thread holds at most 2,000,000 characters, its newest, and all together at most
24,000,000 (`SEARCH_MAX_TOTAL_CHARS`), each held twice (as written and with its case folded): the threads with the most recent
activity have the room first, and older ones past it are not searched, which the foot says too. Text of parked threads is
dropped once they are left out again. Nothing is written to disk.

**Steering or queueing a message.** With the agent working and something typed, the round send
button grows into a pill (`ChatSendButton`): an arrow and **Steer**, and a chevron that opens a menu
with **Steer** (the agent reads it at its next step) and **Queue** (sent when the agent is done).
Choosing in the menu does not send; it changes what the button says and what Enter does, so the box is
given the focus back. The choice holds for the rest of that run and starts as Steer again with the next.
Send with the agent idle is the plain round button and sends no choice, since an idle agent takes the
message up at once either way. The choice goes with the message as `delivery` on `chat:send`, which puts
it in the prompt body (`POST /api/session/{id}/prompt`); the first message of a thread has none. In a box
narrower than 30rem the word is left to screen readers and the tooltip, so the pickers keep their room.
(There is no keyboard shortcut for the other way; a held message can be switched afterwards, below.)

**Messages held for the agent.** A message sent while the agent is working is not added to the
conversation at once. OpenCode accepts it into the session's *inbox* and hands it to the agent later:
a `steer` message at the agent's next step, a `queue` message when the agent would otherwise stop. The
send button chooses which (below); a message queued from OpenCode's own interface is shown as queued
too. Until it is delivered the message is not in the message list, so the thread shows it
apart, after the conversation and above the "Working for" line, which is where the delivered message
lands (`ChatPendingView`). It is drawn like the user's message it will become (text, files, skills) with a
dashed outline and a line saying what happens to it (Steering, Queued), and **Remove** takes it back
(`chat:discard-pending`, `DELETE /api/session/{id}/inbox/{id}`; one already delivered stays, and the next
read shows it in the conversation). While the agent runs, a second button switches the message between
the two ways, **Queue instead** on a steered one and **Steer now** on a queued one (`chat:set-delivery`,
`PATCH /api/session/{id}/inbox/{id}` with `{ delivery }`). The switch shows at once, a refusal puts the old
way back and says why, and a second click on the same message waits until the first is answered. The
service answers 409 for a message it no longer holds (the agent took it up), one that already has that
delivery, and one it never had, so a refusal is told as "the agent may already have taken it up"; the next
refetch shows where the message went. The button is not offered when nothing is running, because then both
ways wait for the next run. (Steering a message held after a Stop would start the agent and deliver
everything held, which MDE does not offer.) A message keeps its ID when it is delivered, so the delivered
one replaces the pending one in the same place. After a Stop nothing is running, but OpenCode keeps the held
messages until the next message starts the agent again and then delivers them all; the line then says
"Not sent yet" and Remove is the way to drop them.

The held messages come with the newest page of messages as `pending` (`GET /api/session/{id}/inbox`,
`parsePendingMessages`, user messages only, at most 50, read *before* the message list so that a message
delivered between the two reads is in both rather than in neither). A page without `pending` means the
service did not say and the thread keeps what it had; `pending: []` means none. The
`session.inbox.enqueued`, `.delivery.changed`, `.cancelled` and `.delivered` events make the thread
refetch. A message sent to a busy thread is shown at once from the prompt's own answer (`chat:send` returns
the held message, `parsePromptAnswer`), not after the next refetch; one sent to an idle thread is not set
aside, since it goes straight into the conversation. Each local change to held messages replaces the thread's
`pendingRevision` marker. A refetch can update them only if its marker is still current, so a message
neither blinks out when a read from just before the send comes back, nor returns after being removed, nor
switches back after being switched.

**Skills.** A skill is a folder of instructions (a `SKILL.md`) that OpenCode finds in the project
(for example `.claude/skills/<name>/SKILL.md` in the folder) and in the user's own configuration, plus a
few it ships with; where OpenCode looks is up to OpenCode, and MDE shows whatever it lists. A word that starts with `$` in either composer
opens a list of the skills that fit it, above the box (`SkillPicker` in `ChatComposer.tsx`; the
rules for what counts as a `$word` are in `src/shared/skills.ts`, shared with the sender). Up and Down
move, Tab or Enter write `$name ` over the word, Escape closes the list until that word is gone, and a click
does the same as Enter without moving the caret out of the box. The list only opens when something
matches, so `$HOME` or `cost$5` never takes over Enter. The skills come with the composer's options
(`ChatOptions.skills`, from `GET /api/skill`, cached for a minute with the agents and models): only the
id, name and one line of description reach the renderer, never a skill's text or path. OpenCode answers
the first request for a folder it has not loaded with an empty list, and its built-in skills are always
present, so an empty answer is asked for again a few times; a failure leaves the list empty and the
pickers working.

When a message is sent (a new thread's first message or a follow-up), the main process looks for `$name`
in the text where the name is a skill's id, exactly, at the start of a word, and sends each skill once as
`skills: [{ id, mention: { start, end, text } }]` next to the unchanged text; OpenCode then gives the
model the skill's instructions with the message. The skills are listed for the directory the session
runs in (the worktree, for a thread started in one), because OpenCode refuses a skill its session cannot
see. `$text` that is not a skill is plain text, a message without a `$` costs no extra request, and if
the listing fails the message goes without the skill rather than not at all. The offsets are UTF-16
indices; OpenCode stores them as given and does not check them. In the box, each `$id` that will go as a
skill is marked like a mentioned file (a CodeMirror mark in `ChatInput`, `skillMentions` over the box's
skill list, so the first mention of each only, and none after a slash command, which is not sent as a
message); `$HOME` and other `$text` stay plain. In the conversation, the user's message
shows a chip for each skill it used. When the model loads a skill itself (OpenCode's `skill` tool) the
call is a "Loaded the demo skill" row that expands to the skill's instructions and the files that
come with it, without OpenCode's wrapper and its note about the skill's directory; a skill that cannot be
found says so on that row. A skill activated by other means appears as a note whose details are the
skill's text, and the `session.skill.activated` event refreshes the conversation.

**Files and folders (`@`).** A word that starts with `@` in either composer opens a list of the files and
folders of the project that fit it, above the box (`CompletionPicker` again, with the name first and the
folders it is in after it). It is for the folder the page is about: a new thread's folder, or the thread's
own directory (the worktree, for a thread started in one). The search is OpenCode's own (`GET /api/fs/find`,
`chat.files`): it ranks the paths, leaves out what Git ignores, lists the most recently changed ones for a
bare `@`, and runs in the distro for a WSL folder, so MDE walks no directory itself. Typing waits 60 ms for
a pause, and the list stays as it was until the answer for the longer word arrives. Up and Down move, Tab
or Enter write `@path ` over the word (the whole word, with the caret in the middle of it), Escape closes
the list until that word is gone, and a click does the same as Enter without moving the caret.

Folders are walked like a shell's Tab completion. Tab on a folder writes it with its `/` and no space, and
the list goes on with what that folder holds (`enterFolder`); Enter on a folder finishes it with a space. A
word with a `/` in it is read as a path: what comes before the last `/` is the folder, listed with
OpenCode's `GET /api/fs/list` (direct children only), and what comes after narrows it, names that start
with it first, then names that hold it, folders before files. With nothing after the `/`, the folder itself
leads the list marked "this folder", so a second Tab finishes it; Tab again before that list has arrived
finishes the folder just stepped into too. The listing is not filtered by OpenCode, so MDE leaves out `.git`
and asks Git which of the entries it ignores (`git check-ignore`, one call per listing, `readGitIgnoredPaths`
in `src/main/inbox/changes.ts`; outside a repository nothing is left out). When the folder is not there,
is not a path inside the project (`..`), or holds nothing that fits, the word goes to the search as before.
A folder is written with its closing `/`, and a path with a space or other punctuation in quotes, `@"my notes.txt"`;
the rules for what counts as an `@word` and as a mention are in `src/shared/file-mentions.ts`, shared by
the composer, the sender and the transcript. An `@` inside a word (`me@example.com`) is not one.

A mention is marked in the text of the box (a CodeMirror mark in `ChatInput`, the accent color on a faint
background) only once the project is known to have the path: the paths a message writes are checked in
one request (`chat.checkFiles`) after typing pauses for 300 ms, a path the caret is still in is not
asked about, a pick is known at once, and a path that was not there is asked about again after five
seconds because an agent may have created it. So what is marked is what will be attached, and `@alice`
or `@gone.ts` stays plain text. Drafts are kept as plain text, so a reloaded draft is checked again.

When a message is sent, the main process reads the same `@path` tokens and asks OpenCode for each (once
per path, at most 20) whether the directory the session runs in has it. Each one that does is sent as
a file of the prompt, `files: [{ uri: 'file:///…', name, mention: { start, end, text } }]`, next to the
unchanged text and the draft's own attachments, and OpenCode reads the file or folder itself and gives
the model its content (verified live: a text file arrives as `text/plain`, a folder as
`application/x-directory`, and an encoded address such as `my%20notes%20%231.txt` is read correctly).
Each part of the path is encoded and the path must stay inside the project (no `..`, no leading `/`,
no backslash). A path that is not there, a failed search and a message without an `@` all cost the
message nothing: it goes out as plain text. In the conversation OpenCode returns those files with the
message; a file with a `mention` that is read from a `file:` address is shown as a mention (the same
marks in the bubble, titled with the path), not as an attachment beside the text.

**Slash commands.** In a conversation's message box, a message that starts with `/` and the name of a
command is that command, not a message for the agent. The new-thread page offers only the commands that
make sense before there is a conversation, which is `/goal` alone (`newThreadCommands()`): `/btw`, `/fork`
and `/compact` act on a conversation, so there they are plain text. Typing a `/` as the first character opens a
list of the commands that fit (`CompletionPicker`, the same list the `$` skills use; the rules are in
`lib/slash-commands.ts`): Up and Down move, Tab writes `/name ` over the word (without the space for a
command that takes nothing), Enter does the same, or runs a command that takes nothing more, Escape closes
the list until that word is gone, and a click does what Enter does without moving the caret. Names match
by prefix, then by containing the text, then by a word of the description, and an alias counts as the
name. Once the message is a command its name is marked in the text (a CodeMirror mark in `ChatInput`),
and the send button becomes the command's own round button ("Run /btw") instead of Send, or Steer /
Queue while the agent works: a command is not delivered to the agent. Enter runs it with what follows
the name (trimmed, over several lines if need be): the box empties at once and the command works on its
own, so the person can go on typing; a command that fails gives the text back with the reason under
the box, and one whose required argument is missing says what to add and runs nothing. So does text
after a command that takes none (`/fork and fix it`), which would otherwise be dropped unread. The name
is read in any case, as a whole word at the very start. Everything else that starts with a slash, such
as `/etc/hosts is wrong` or `/btwx`, is an ordinary message and is sent as written. The commands are MDE's
own and are defined in one place, `slashCommands()` in `lib/slash-commands.ts`: a name, aliases, a
description, an optional argument (a hint and whether it is required) and `run`. A new command is one
more entry there, with whatever it needs from the thread added to `SlashActions`; a command whose action is
left out of `SlashActions` is not offered. The entry points
(typing `/`, the list keys, Escape) are in the keyboard shortcut list.

**Side chats (`/btw`).** `/btw <question>` (or `/side`) asks something about the conversation without becoming
part of it, and the answer can be asked about further. No message is added to the thread, and the agent is neither
interrupted nor told, so it also works while the agent is busy, which is what it is for. Each question goes
through OpenCode's `POST /api/session/{sessionID}/generate` (`InboxChatService.askSideChat`, `chat:side-ask`),
which generates text from the session's context without writing to its history. OpenCode knows nothing of a side
chat: MDE keeps it, and sends what was said in it before along with each question (`sidePrompt` in
`src/main/inbox/side-chats.ts`, behind OpenCode's own `/btw` preamble: answer concisely from what you already know,
call no tools, take no actions). Of a long side chat the newest 60,000 characters go along (`recentTurns`). So no
session is made and nothing is left behind in OpenCode, every answer is about the thread as it stands at that moment,
and the provider's cache of the conversation is used. The price is that an answer arrives whole and that the model
cannot look anything up. It can read files: the project files that a question of the side chat names with `@path` are
attached, for the later questions too. A hidden fork would stream and could use tools, but it is a session of its own
in OpenCode, knows the thread only as it was when forked, and copies a request the agent is still working on.

The model that answers is the one set on the session. A question waits up to three minutes instead of thirty seconds,
and **Stop** (`chat:side-stop`) closes the request, which ends the model's work, and puts the question back in the box.
One side chat has one question at a time; several can be answered at once. A service without the route says to update
OpenCode, and an empty answer says that OpenCode gave none.

*Where it shows.* A thread has a **Side chats** view in the right-hand sidebar (`InboxSideChat`, tab `side`). Opening
one (`/btw`, the activity bar, the count in the thread's header, a mark in the conversation) brings the sidebar up;
its icon there, the count, or Escape in it hides the sidebar again (`showSidebar` and `hideSideChats` in
`store/side-chats.ts`). `/btw` with a question always starts a new side chat and gives its box the keyboard
(`movesFocus` on the command), so the next line typed is a follow-up; alone it opens the last one. Once there is a side
chat, the view's row of tools names the one shown. It is a
menu of the thread's side chats, each named after its first question (`sideChatTitle`). An answer can be copied, or
added to the message box as a quote (**Add to message**, over `sendTextToThread`). When the thread went on between two
questions, a dashed line says by how many steps (`movedOn`, from the newest message at each question). An answer that
comes while its side chat is not on screen colours the count on the activity bar. A failure says why, with a Retry.

*About a passage.* Selected text can be asked about with **Ask on the side** beside the Quote button, in the right-click
menu, or with the `ask-side` key (S). The passage goes before the question as a block quote, as in a message; `/btw`
takes the quotes attached to the message box the same way (`takesQuotes`). `SideChatMarks` draws a small mark beside
the conversation where each side chat was asked: at the passage, or else at the message that was the newest then (or the
last one still showing before it, when that is folded away). It opens the side chat, and the passage of the open one is
painted.

*Continue as thread* forks the whole conversation (`chat:fork` with `sideChatId`) and gives the new session what was said
as a `synthetic` message that starts nothing (`POST /api/session/{sessionID}/synthetic`, `resume: false`), which the
agent reads with the first message. Until then OpenCode holds it in the session inbox and the new thread says so
(`sideChatHeld`). As with any fork, a turn the agent is still working on is left out; the note names its request and says
that it goes on in the original. The thread is named after the side chat. When the note cannot be given, the fork is
deleted again.

*What is kept.* `SideChats` (the `side_turn` table) keeps each answered question with its answer, when it arrived, the
newest message then and the message a passage is from; the rows with the same `chat_id` are one side chat. The newest
20 side chats of a thread are kept (an answer is cut at 100,000 characters), and they go with their thread. A write that
fails does not fail the question (one warning in the log). Questions that failed or were stopped, and what is typed but
not asked, are not kept. The side questions of 0.3.0 and earlier became side chats of one question each. A thread whose
worktree was deleted shows its side chats, to be read only.

**Compaction.** Compacting summarizes the conversation so far to free up context: OpenCode replaces
the older messages, from the model's point of view, with a summary and keeps the latest ones as they
were. It is asked for in two places: the `/compact` command (alias `/summarize`, no argument) and a
**Compact conversation** button under the breakdown in the context pill's menu. Both end in
`compactThread` in the Inbox store and the `chat:compact` channel (`InboxChatService.compact`), which
sends OpenCode's `POST /api/session/{sessionID}/compact` with `{ delivery: 'queue' }`. OpenCode answers
at once and does the work in the background (about ten seconds for a small conversation, as a model call
over the whole of it), so the request only says whether it was taken; the work shows up in the
conversation. `queue` means that a request made while the agent is working waits for the turn to end
(OpenCode holds it in the session inbox, where it is not one of the user's messages), so a turn is not cut
in the middle; an idle thread starts at once. A route the service lacks says to update OpenCode.

OpenCode writes the compaction into the conversation as a message that goes from *running* to
*completed* (with the summary, which is Markdown, the model, and the tokens the summarizing call used)
or *failed* (with the reason: nothing to compact yet, a provider error). `parseMessage` maps these to
notes that carry a `compaction` status, and the service events `session.compaction.started`, `ended` and
`failed` refetch the conversation so the note changes as it goes. A running note shows the working mark
("Compacting the conversation…"); a completed one is a row that opens to the summary rendered as
Markdown, with the size of the summary beside it (the tokens the call wrote, which is about what the
summary takes); a failed one is an error row with the reason, without the provider's response body.
A compaction OpenCode starts itself when the window is full is told the same way ("automatically").

A compaction asked for while the agent works is held by the service, and the newest page of messages says
so (`compactionHeld`, read from the same inbox list as the held messages), which shows as a line under
the conversation: "Compaction is waiting for the agent. It starts when the agent finishes." The renderer
refuses to ask for one that would only fail: while one is running (the newest compaction note says
running and the thread is working; a note left running by a service that stopped does not count), while
one is held, while no step has finished yet, and straight after one completed with nothing new since
(`compactAll` in `ChatThreadView`; OpenCode would write a failed note for each of these, such as "Nothing to
compact yet", and also for a second request made while the first runs). The refusal is a reason: under the
box for `/compact`, which gets its text back like any failed command, and under the conversation for the
menu button. The menu button says what it will do (waiting for the agent, compacting, just compacted) and
is switched off in those states.

What the context holds after a compaction is not known until the next reply reports its tokens, and the
old count would be wrong, so `contextUsage` marks it `compacted`: the pill reads "Compacted" with the gauge
dark and calm, and the breakdown shows the size before and the summary's size instead of the old
composition. The first finished reply after the compaction measures it again.

**Next-message suggestion.** Once a thread's turn has ended and stood still for five seconds
(`SUGGESTION_DELAY_MS`) with the message box empty (nothing typed, quoted or attached), the thread's own model
guesses the message the person would most likely send next, and the empty box shows it as ghost text with a
Tab key cap. Tab (or the right arrow), or a click on the key cap, takes it into the box, where it can be changed or sent; Enter in the
empty box never sends it untaken. Typing hides it and clearing the box shows it again; Escape in the empty
box puts it away for the rest of the turn. The guess goes through the
same `generate` route as a side chat (`InboxChatService.suggest`, `chat:suggest`), so it adds nothing to
the conversation, emits no session events (verified live with OpenCode 2.2.6: the thread does not flip to
working, so no done sound or toast) and uses the thread's current model; `SUGGEST_PREAMBLE` in
`src/main/inbox/suggestion.ts` asks for one line in the person's voice, or `NONE`, and `cleanSuggestion` strips
labels, quotes and list markers and cuts it at 240 characters. When the next step requires the user to select
another agent or mode in the app, the model is asked to return `NONE`. The cleaner also discards common
English requests to switch Plan or Build mode. A turn is suggested after only when the
conversation ends with a finished step without an error and nothing is pending: no permission or question
card, no held message, no staged revert (`suggestionTurn` in `lib/next-suggestion.ts`). Each turn is asked
about at most once, including after a failure, which shows nothing; the guess is kept in memory per thread
(`store/inbox-suggestion.ts`) and becomes stale with the next turn. Opening a thread whose last turn has no
guess yet asks after the same five seconds. The Inbox settings menu turns it on ("Suggest next message", off
by default, `mde.inbox-next-suggestion`); each guess is one extra model call.

**Goals (`/goal`).** A goal keeps the agent working on an objective until a reviewer decides it is met.
It is OpenCode's own `opencode.goal` plugin; MDE only starts, controls and shows it, and keeps no goal
state of its own. `/goal <objective>` sets one, and `/goal pause`, `/goal resume` and `/goal clear` (in any
case, with or without quotes, which is how OpenCode reads them) act on it, so those three words cannot be
an objective on their own. The objective is checked in the renderer before it is sent
(`goalObjectiveProblem` in `shared/goal.ts`, which the main process and the IPC validator use too): it must
not be blank, one of those words, or longer than OpenCode's 4,000 characters, and the reason is shown
under the box like any failed command. The command is defined in `slashCommands()` and ends in
`setGoal` in the Inbox store and the `chat:goal-set` channel (`InboxChatService.setGoal`), which runs
OpenCode's command with `POST /api/session/{sessionID}/command` and `{ name: 'goal', text }`. Setting a goal
also applies the agent and model the box shows to the session, as a message would (`applyChoice`, shared
with `send`), so the goal does not run on a model the person did not choose. A service without the
command says to update OpenCode; OpenCode's own refusals (pausing a goal that is not active, for one) are
passed on in its words.

On the new-thread page `/goal <objective>` starts the thread with the goal instead of a first message: the
page calls `createThread` with `goal: true` and the objective as `text`, in the folder, worktree, agent,
model and permission mode it shows, and `InboxChatService.create` runs the `goal` command where it would
send `session.prompt`. Pause, resume and clear are refused there (there is no goal yet), and so is a page
set to save an automation, which starts its threads with a message. The page's draft moves into the
thread as usual; files and quotes the goal did not take stay in the new thread's box for the next
message. When the command fails the thread exists already, so it opens with the reason and `/goal
<objective>` in its box, to be run again from there.

The state is read with the plugin's RPC, `POST /api/rpc/opencode.goal/get` (`chat:goal`,
`InboxChatService.goal`), when a thread is opened and when the event stream reconnects, and is pushed by
the plugin's `rpc.opencode.goal.changed` event, which `onEvent` forwards as a `goal` chat event. A service
without the plugin answers 404 or an RPC error, which means "no goal". A goal is `{ id, objective, status
(active, paused or complete), reason?, rounds, maxRounds (50), stalls?, updatedAt }`; `reason` is the
reviewer's last finding while it runs, the evidence when it is met, and why it stopped when paused. A read
keeps the thread's `goalRevision` marker and drops its answer if an event replaced that marker during
the read. This preserves event order even when two changes happen in the same millisecond.

While a goal exists the thread shows **`ChatGoalCard`** above the message box. It has a target mark and the word GOAL, a status line, the round, the
objective, the reviewer's reason under its own heading (Last check, Evidence or Why), and the
actions that fit: Pause while it is active (Resume while paused, Dismiss once it is met) and a clear
button. The objective and the reason each show three lines; when the text is cut off there (measured,
again on resize, not guessed from its length), a "Show all" under it opens the whole text, the reason up to
twelve lines before it scrolls, so the card never pushes the conversation out of sight. The status line says what an active goal is doing (`goalPhase` in `lib/chat.ts`, from the
messages and whether the agent runs): "Working toward the goal"; "Checking whether the goal is met…" when
the agent is idle after a finished reply, which is the reviewer's turn (it runs inside the agent's
execution, so the thread stays *working*); "Waiting for background work" when nothing runs and no reviewer
is expected; and, in the warning color, "Waiting for your answer" when a question or permission is open.
The reviewer and waiting phases are shown only once they have lasted a moment (900 ms and 2.5 s,
`useSettledPhase`), so the card does not flicker through states that last a blink and does not claim
"waiting" on a thread that has just been opened. A paused goal says "Paused by you" when the person paused
it (OpenCode's reason for that, "Paused by the user", is not repeated) or "Paused" with the reason when the
reviewer stopped it, and its Resume starts the agent again. If the agent is still finishing the step it
was on when paused, the card says so. When the last round changed nothing (`stalls`), or five rounds or
fewer are left of the 50, a warning line says that OpenCode will pause the goal. Actions are asked for, not
assumed: a button is busy until the service answers, a refusal is shown on the card, and the new state is
the one the service reports. Another goal (a new ID) is a new card, so nothing of the last carries over.
The card settles in with a short animation, and while the agent works or the reviewer checks, a light runs
along its top edge and the status dot pulses; under reduced motion the animations stop and the light stays as
a dim line.

OpenCode writes a message into the conversation when a goal starts, resumes, and each time the reviewer
sends the agent back to work (a synthetic message marked `source: goal`, told by the `session.synthetic`
event). `parseMessage` turns these into notes with a target icon instead of a "System note": "Goal set" and
"Goal resumed" open to the objective, and "Goal not met yet, working on it" opens to what the reviewer
found missing, as prose. The instructions that OpenCode wraps around them are not shown.

**Activity rows.** Everything the agent does in a conversation is drawn from one set of pieces
(`chat-ui.tsx`) so that it reads as one family. A step is a row (`ActivityRow`): a mark for its kind
of work, a verb in muted text ("Read", "Ran", "Searched"), what it was about in the code font with a
folder dimmed and the file bright, and small print at the right (a count, an exit code, the time).
Quiet when it went well; while it runs the mark gives way to a small moving one in the accent color
(`WorkMark`) and the verb shimmers (a still mark and a plain brighter verb with reduced motion). It
moves by the kind of work (`WorkPattern`, from the step's category by `categoryWork`: think, run, read or
write), in the look chosen under **Working animation** (Settings → Inbox → Replies, `mde.inbox-work-style`):

- `stroke`, the default: an M of thirteen pixels that stays put. A glow spreads from its middle to its feet
  while the model thinks, a bright point runs along the letter for a command, a scan goes down it for reading,
  and the letter draws itself for writing.
- `morph`: the same pixels turn into a sign and back: a turning ring, a prompt whose cursor types, lines of
  text, or a plus. `lib/work-mark.ts` holds the shapes and pairs the pixels so that their ways are short, and `MorphPlayer`
  (`lib/work-morph.ts`) says when each goes where.
- `dots`: a 3×3 grid that twinkles, sweeps by column, scans by row or fills in reading order.

It stays one mark while the work changes. The light of each pattern is a layer in every pixel (`.work-light`):
the new one comes in while the old one goes out, and one that comes back before it is gone goes on from where it
is. The morphing pixels go to the next sign from wherever they are. When the work ends the mark goes out as the
row's icon settles in (`WorkSlot`).

A tool call sets the pattern for its rows through `WorkPatternContext`; the animation is CSS alone
(`.work-m` and `.work-dots` in `index.css`), so a running row costs no renders. A call the model is still
writing down (`pending`) shows the same mark: for a file that is nearly all of the time it takes. The parts of a
mark are whole screen pixels at any display scale (`--device-pixel`, kept by `lib/device-pixel.ts`), so every
mark of a kind looks the same wherever it is on the page. A failure turns the mark, the verb and the reason red. A row with something
to show opens on a click, with its chevron appearing on hover, onto a panel hung from a rail under
its mark: a terminal for a command, a numbered and syntax-colored preview for a file read (24 lines
then "Show N lines more", copied without its numbers from the right-click menu), results grouped by
file with the matched words marked for `grep`, a list for `glob`, the host and text of a page with
open and copy buttons for `webfetch`, a list of results for `websearch` (JSON as OpenCode's search
tool answers it), a checklist with a progress bar for the to-do list (`todowrite`), the skill's
instructions, and key/value arguments with the output for a tool with no view of its own. A command
shows its exit code (`metadata.exit`, kept by `parse.ts` as `exitCode`) and the escape remnants of
color codes are dropped from its output. The tool names OpenCode renamed (`bash` is `shell`, `task`
is `subagent`, `apply_patch` is `patch`) are read as the same tools, so older conversations look
alike (`toolKind` in `lib/chat-tools.ts`). An `apply_patch` call is drawn as diffs from its
`patchText`, with files added, changed, moved and deleted. A question the person has answered
(`metadata.answers`, kept as `answers`) is a card with the question and the answer chosen.

Unless **Group tool calls** is turned off, runs of steps (thoughts, reads, searches, commands, file changes, skills,
tool calls) fold into one line: an icon for each
kind of work, the commands with how they ended, and the rest as counts (see Grouped steps). A
message the agent left unfinished is not live, so its thoughts do not go on shimmering. Answered
questions and subagent cards are never folded; they break the run. While a thought is written its row previews what it is on: the latest
finished heading (`**Title**`) in it, or else its latest finished sentence. A line that is half written is never shown, each preview
stays up for at least 2.6 seconds (what arrives in between is skipped), and a new one fades in, so the text does not churn
with every streamed token. Once the thought is done the row says "Thought" and the heading it began with, or, as most models
write no headings, the first sentence it began with (`reasoningLead`). OpenCode keeps no thinking time for a thought, so its
row shows none. An answered question is a row like the others ("Asked" and the question, the time it waited at the right),
with the answer under it on the rail as a chip; each question of a call has its own row.

Every row is drawn on one line (`ACTIVITY_LINE` in `chat-ui.tsx`, 13 px, 15 px marks at a 1.75 stroke); one that opens or
leads somewhere shows the hand pointer. Its right-hand side says what came of the call, then how long it took ("6 matches
0.1s", "lines 40–120 <0.1s"); every time is written one way (`scriptDuration`: `<0.1s`, `0.8s`, `5s`, then `45s`, `1m 30s`).
A failure turns only the mark red (and adds the `exit N` chip or OpenCode's reason); the verb and subject stay readable.
What a row opens onto starts with the same strip for every kind (`ResultHeader`): the kind's mark, what it is about (the
command, pattern, file or address) and the small print, with Copy at the right. A command too long for the strip is written
out in full under it. While a command runs, the last two lines it printed show under its row. A step that starts makes its own room and fades in
(`.chat-rise`), the mark that replaces the working one when it ends settles in (`.chat-settle`, only on that change, never for a
row drawn already finished), and the shimmer of running words takes 2.4 s a pass; all of them are off under reduced motion.
Notes (agent switches, errors, goals) are quiet rows of the same kind, and a finished compaction is a
rule across the conversation that opens onto the summary.

**Thread header.** No bar: the header (`ThreadHeader`) floats over the top of the conversation (`absolute`, 52 px, `THREAD_HEADER_SPACE`), whose ground fades in behind it (`.thread-header` in `index.css`) so text scrolling up goes out of sight under it (one unbroken gradient, so nothing under it shows a band where it ends). Its peeks and inspector open above the find bar and the rest of what floats over the conversation; the conversation's area is isolated (`isolate`), so a diff or the Git graph opened over it still covers the header. The transcript starts that much lower (`--thread-header-space`, also used by the find bar), and the header lets clicks through outside its controls. Left: the thread list's button and **Back** and **Forward** (`store/inbox-history.ts`, see below). Middle, centred: the **capsule**, a rounded soft card with the project icon, the title (the only strong text), the state in words while the thread is working, needs input or failed (never "Done", and no timer: the conversation counts the time), and a chevron. The state is also a ring around the icon (`.thread-ring`): a turning accent arc while working, a full accent ring where the person is wanted (the capsule's edge too, in the colour of the Needs mark), a danger ring after a failure, an accent ring after waking from a snooze. A small mark on the icon's corner says how the thread came to be or where it runs when that is unusual: deleted worktree, sandbox, automation, agent, fork (first that applies). Clicking the capsule opens the **inspector**, a non-modal Radix dialog placed under it: the name as a field (Enter or leaving it saves; emptied, or set back to OpenCode's title, it clears the custom name; **Use OpenCode's title** when there is one), the sparkle to regenerate the title, the state with its timer, when it started and was last active; then the facts, a row each; a row with something to do is one button across it, naming what it does at its end: project (**Manage** opens the projects), folder (**Copy**, which says Copied for a moment), branch (**Graph**) or worktree (**Manage**) or sandbox, where it runs, the model by provider and name (as the thread's OpenCode lists them, else their IDs), where it came from (forked from, started by an agent or an automation, links while they exist), the fork lineage (**Show**, see **Fork lineage**) and the approvals the project has saved (**Review**, see **Saved approvals**), each only when there is one; then **Fork**, **Pin**, **Snooze** (1 hour, 5 hours, tomorrow morning) or Unsnooze, and **Park** or To Inbox; and Open in File Explorer, with Open in VS Code beside it where offered. Double-clicking the capsule, or **Rename thread** in its right-click menu (beside **Regenerate title**), opens it with the name selected. Right: one tool cluster, the thread's changes (`+a −d`, only while there are some; it opens their peek, or the sidebar once Changes is pinned there, see **Header peeks**), the number of tool calls (a wrench and the count, a red dot when one failed; it opens their peek the same way), **Find** (the Ctrl+F bar), the view options and **Open** (the file manager; where VS Code is offered, a chevron beside it adds that choice). The right-hand sidebar's button is not here but in the title bar (see **Inbox sidebar activity bar**). By container query on the header, Back and Forward go first as it narrows, then the state's words (the ring stays) and the changes' deletions, then Open's label. Errors from regenerating the title, renaming, forking or copying are shown in error toasts (see **Toasts**).

**Back and Forward.** The Inbox remembers the threads opened, like a browser's history (memory only, 50 each way): any change of the open thread puts the one left on the Back list and forgets Forward; Back and Forward walk them, skipping threads removed since. The header's arrows, Alt+Left and Alt+Right (Cmd+[ and Cmd+] on a Mac, where Alt+Left moves by a word) and the mouse's side buttons do it, anywhere in the Inbox but in a terminal (where Alt+Left is the shell's), a dialog or a menu. With a subagent open, they go up and down its trail first (see the subagent view, above).

**View options.** A menu in the thread's header (`ChatViewMenu`, chat threads only) sets how conversations are shown. It
has three switches at a time and stays open while they are changed. **Group tool calls** (`mde.inbox-group-steps`, on by
default) has one switch under it that goes with its state, and leaves the other out, which keeps its choice: with
grouping on, **Command and tool names** (`mde.inbox-command-names`, on by default, described below); with it off,
**Expand file changes** (`mde.inbox-expand-file-changes`, off by default: a file write or edit starts with its diff open
rather than as a shut line with its counts, provided to the rows by `FileChangesOpenContext`; in a grouped line it always
starts shut). **Changes after each turn** (`mde.inbox-turn-changes`, on by default) is described below. There is one
layout: a finished turn is always shut under its "Worked for" line (see Shut turns), and subagents are always cards of
their own. The keys of the layouts there were before (`mde.inbox-compact-chat`, `mde.inbox-compact-text`,
`mde.inbox-compact-subagents`) are no longer read.

**Grouped steps.** The thoughts and tool calls between two things the agent says fold into one line (`activityFlow` in
`lib/chat-tools.ts`), however few they are, file changes included. What it says is drawn as it is and ends the stretch
before it: every text it writes, a question it asks (the answered-question card once answered) and a view it shows.
Subagents end it too: they are drawn as their cards, those started together as one group, with their model and state in
view. With grouping off nothing is folded, and each step is a row in its own message.
OpenCode starts a new assistant message for every round of tool calls, so a turn is many messages and its
work would otherwise show up as a line per message: `activityPlans` (`lib/chat-tools.ts`) therefore lays out
each run of assistant messages and routine notifications together. Background-process notifications,
ordinary system/context notes, shell-command notes and loaded skills join the surrounding activity;
opening the group shows their original labels and details. User messages, errors, model/agent switches,
goal notices and context-compaction notices end the run and remain visible. A stretch of activity runs
on across the messages. The group is drawn in the message where it
starts, and a message left with nothing to draw (and no error) renders nothing. Layouts are reused when
they did not change, so streaming does not redraw the earlier messages. The group never opens by itself,
not even while the agent is at it. While it is live the line says what is under way (`activityNow`):
the latest running step with what it is about ("Running npm test", "Reading parser.ts", "Searching TODO"),
and "Thinking" while it thinks and in the pauses when
nothing runs. Its mark moves by that action's kind and its words shimmer. `usePacedAction` sets the
pace: each action stays up at least 900 ms, a pause under 550 ms does not say "Thinking", a step the model is still
writing down gets 350 ms to say what it is about, and one that is over before its turn is left out (the opened group has
them all). The words change one by one (`SwapWords`, `lib/word-swap.ts`): from "Running sleep" to "Running echo" the
verb stays and shimmers on, and a word whose neighbour changed length glides to its new place. A word on its way out
keeps its element until it is gone, so a change in the middle of the last one cuts nothing off. **Step transition**
(Settings → Inbox → Replies, `mde.inbox-step-transition`) picks how: `sweep`, the default, is a soft wave from the mark
through the words, `roll` moves the changed word up, and `dissolve` blurs one into the next; the light on the mark
changes along the same way. With reduced motion words are swapped at once. The rows use the same pieces for what
happens to them in front of the person ("Running" to "Ran"), and a first step that turns from a row into the line, or
back, starts from what the other said (`LineBeforeContext`).

Once a command is over, its result takes the place of what the line said ("Running npm test" becomes `npm test ✓`), and
what is under way goes on under it on a line of its own (`NowLine`), which makes its room as it comes (`.chat-rise`) and
folds away when the stretch is over (`.chat-fall`). A result waits until the paced line has moved on from its command, so
the two never say different things of it. A stretch with no command yet has the one line, which sums it up when it is
over. A click opens it onto every step. It stays live in the pauses between the agent's steps
(a finished round of tool calls, the next message not yet begun), so that it does not look done before it
is: the last group of the last run is live for as long as the thread is running and nothing is drawn after
it, and stops when the answer begins, a question is asked or the turn ends. A single finished step, which
is otherwise drawn as its own row, is drawn as the line in such a pause for the same reason. All other tools use this same grouping rule, including writes,
edits, patches and unknown tools. Opening the group shows their full
views, file changes shut with their counts. Active permission and
question requests remain outside the activity group so they can be answered.

A finished line (`ActivityLine`) starts with its icons (`activityIcons`), one for each kind of work, at most five
(`ACTIVITY_ICONS_SHOWN`), in a fixed order: command, change, subagent, other tool, web, search, read, then the rest. Each
is on a disc that overlaps the next; they come out from behind the first, which is where the working mark was, and spread
under the pointer. A thought has an icon only where there is nothing else. The icon of the commands turns into a red
warning while one of them stands as failed. After the icons come the commands and tools the stretch ran and how each
ended: a tick, `exit N`, or `failed` (`commandResults`). Only the latest run of a command counts, so one that failed and
passes now has passed. Failures come first, each on its own and with its file where the same program ran on several
(`vitest wsl.test.ts exit 1`); what went well is one entry a name (`vitest ×2 ✓`). The line shows three at most, failures
before anything else and then what took longest (`pickCommands`), and "+2 more" for the others, which says in red how many
of those failed. The rest is counted after them ("edited 2 files and read 9 files", `quietSummary`), without the thoughts,
and only where that fits whole. What fits is measured in the line (`WordSwap.room`) and worked out again when its width
changes. A step that failed and has no name there is counted in a red "N failed" tag. The commands in full are the
tooltip, and the time its commands and tools took shows under the pointer. All of it is worked out from the tool calls with
no model involved. The words of the line are keyed (`Word.key`), so a command that comes in among the others leaves them in
place, and one whose result changes is replaced as any word is, in the chosen transition.

A name is the program without its folder, the `NAME=value` settings and wrappers (`sudo`, `env`,
`timeout`, …) in front of it and the `npx` that fetches it, and with the subcommand for programs that have them (`git
status`, `npm run build`); in a chain the first step that does more than set up (`cd`, `export`) is named (`commandName` in
`lib/chat-tools.ts`). A Code Mode script is named by each tool it called, by its `namespace.tool` (`mde.show_view`).
The **Command and tool names** switch turns this off: the line then counts the commands too ("Read 3 files and ran 2 commands") and stays one line
while the agent works. A stretch of a single step is not folded: it is drawn as that step's own row ("Read parser.ts"
rather than "Read 1 file"), its icon on a disc as the line's are, which says more and opens onto the step in one click; a file change in it still starts
shut. A command that is over keeps its line, so that all of them read alike; opening it opens the command's output with it.

**Shut turns.** A finished turn is shut under its "Worked for" line, as Codex shows it: the line
also counts the turn's tool calls (`Worked for 2m 35s · 53.1 tok/s · 14 tool calls`, a Code Mode script counting
each call) and ends in a chevron, and only the answer, the last text the agent wrote, is drawn
under it, together with any view the agent drew (`show_view`), which shows the person something as the answer does. A turn that was stopped or failed before its answer keeps its last
words the same way, so that it does not look empty. Routine notes OpenCode writes after the answer (its instructions being updated) fold away without moving
where the answer starts, and a turn with nothing to fold (a reply alone, even with such a note after it) has the line without a chevron. Opening the line (`aria-expanded`) draws the turn as it
was drawn while the agent was at it: its words, the lines of its work (or a row for each step with grouping off), its
subagents and the questions it asked. `turnFolds` in `lib/chat-tools.ts` works out what each message of a shut
turn still draws, and `useTurnFolding` (`ChatTurnTime.tsx`) keeps which turns are open while the thread is shown;
switching threads shuts them again. A note about how a run ended, and the panel of changes, stay. The turn in
progress is never shut.

**Changes after each turn.** Since a shut turn folds its file changes away, each finished turn ends
with a panel of the files the turn changed (`ChatTurnChanges`, worked out by `turnChanges` in
`lib/turn-changes.ts`; a switch in the view options).
A turn starts with a message from the person or a goal, as for the turn's time, and the panel goes under
its last assistant message. It counts the completed `edit`, `write` and patch calls; a
call that failed changed nothing, and a file removed by a shell command is not seen. Shut, it is one
line under a hairline, the counterpart of the "Worked for" line that opens the turn: what was done, the first
two files by name, how many more, and `+added −removed` (`turnChangesSummary`). A turn that changed one file
opens straight onto its diff. Otherwise the line opens onto a row per file, keyed by its path relative to the
thread's folder, and a row opens onto the file's diff: every change the turn made to it, one after
the other, with the counts added up. A file is shown as deleted when its last change deleted it, created
when its first created it, and edited otherwise. A button on a row that is hovered or open, or on the line of
the only file, shows the file itself in the viewer (beside the conversation with a middle-click); a deleted
file and one outside the thread's folder have none. The turn still going is left out until it ends.

**Shutting a long panel.** A panel opened under a row can be far longer than the window, so it can be shut
from wherever it is being read. The line of an open run of steps (`ActivityGroup`) and of an open changes
panel stays at the top of the conversation (`position: sticky`) while what it opened onto scrolls under it,
with a divider once it is held there (`useStuck`, an `IntersectionObserver` on a marker where the line would
be); it lets go when the panel's end scrolls past. The rail a row's panel hangs from shuts the row when
clicked anywhere along it (a strip 12 px wide over the 1 px line, lit up under the pointer, `Rail`'s
`onCollapse`); a rail inside an open run of steps shuts only its own row. Shutting keeps the view in place
(`useFoldAnchor`): from the line, the line stays where it was on screen; from the rail, the line lands
centred on the pointer, so what came after the panel follows straight under it. It finds the conversation
by its `data-chat-scroller` marker. In the changes panel an open file's row stays too, right under the
panel's line, so a long diff is shut from its row. The panel is not clipped (`overflow-hidden`), which would
keep both from staying at the top.

**File changes.** The `edit` and `write` tools are drawn as diffs instead of raw JSON, one row per
file (`ChatFileChange`), the same activity row as every other step with no box around it: the verb
("Edited", "Created", "Overwrote"), the path relative to the thread's folder, and `+added −removed`
counts, and the diff open under it, hung from the rail, with its tinted lines as its only frame
(the Changes panel draws the same lines in a bordered viewer). The lines have a line-number
gutter, green and red tints taken from the theme's `ok` and `danger` colors, a mark on the words
that changed within a line, and syntax colors from the same table as the file viewer
(`lib/syntax-style.ts`). Each side of a hunk is colored as its own piece of code, so a comment or
string spanning lines reads right; a language that is unknown or too big shows plain. Code is parsed for its
colors only when its row is open (the file a `read` step shows too): a conversation can hold dozens of closed steps. The diff is
open by default and folds from its row; a diff over 40 lines starts at 28 with "Show N more
lines". A whole file written at once is only lightly tinted. For a finished edit the diff is the
one OpenCode reports in the tool's metadata (`filediff`, or `files` when it lists several), kept
by `parse.ts` as a unified diff capped at 64 KB per file and 256 KB per call, which gives exact
line numbers and context. While an edit runs, or waits for permission above the permission card,
there is no such diff yet, so the diff is worked out in the renderer from the call's own
`oldString` and `newString` (`lib/diff.ts`), without line numbers. A write has no diff in
OpenCode's metadata, so its content is shown as additions, and only whether the file already
existed is known (once the tool has finished). A failed edit keeps the plain row with OpenCode's
reason. A script's calls to MCP servers get a row of their own (see **MCP servers**).

**MCP servers.** OpenCode can be given MCP servers (programs or remote services that offer tools to the
model) in its configuration. MDE shows the ones OpenCode lists for the folder or thread, and connects or
disconnects them as OpenCode's terminal UI does; it never reads, writes or starts one itself. A plug
icon in the line under the message box, of a thread and of the new-thread page (`McpChip`), is all there is while
the servers are well, with a pulsing dot while one connects. A failed server or one that needs a sign-in is said in
words and colour at every width (`1 failed`, `1 needs sign-in`). The tooltip has the counts. It is not there when OpenCode lists no server, or is too old to have the list. It opens a
list with a switch for each server and its state: Connected, Connecting…, Disabled, Failed (with
OpenCode's error, shortened and stripped of credentials and paths), or Sign-in needed. A switch calls
OpenCode's runtime connect or disconnect (`POST /api/experimental/mcp/{server}/connect` or
`/disconnect`), which lasts until OpenCode restarts; nothing in OpenCode's configuration changes, and a
server disabled in the configuration reads "Disabled" like one disconnected here. MDE does not guess
the result: the row shows a spinner while the change is made, and when OpenCode has answered the list
is read again and shown as it is. A server that needs a sign-in, or whose state MDE does not know, has
no switch (a connect could start a sign-in on the machine running OpenCode); its row says to run
`opencode mcp auth <name>` in a terminal. While the agent works a change is allowed and applies from its
next step. On the new-thread page with a new worktree chosen the list is the folder's and is shown
but cannot be switched, because the worktree loads its own servers. In a thread each row also counts the
calls the shown conversation made to that server ("3 calls", or "3+ calls" when older messages that are
not loaded may hold more).

The list is kept in `store/inbox-mcp.ts` for each service and directory. It is read when the chip
appears and when the list is opened, when the window gets the focus back (at most every five
seconds), when OpenCode reports that a server changed (`mcp.status.changed` or `mcp.tools.changed`,
which carry no session, so they reach the store as a `mcp` chat event for the service) and when the
event stream reconnects, after a switch, and every 1.5 seconds (at most 20 times) while a server is
connecting, because the stream may not be open. A read that began before a switch is thrown away
and made again, so an older answer never undoes the change. In the main process `mcpList` is never
cached. OpenCode answers the first request for a folder it has not loaded with an empty list, so
until a place has answered once, an empty answer is asked for again a few times (six times, 0.75
seconds apart); a place that answers empty after that is taken to have no servers.

By default OpenCode does not give the model one tool per MCP tool. It gives it a single `execute` tool
that takes a JavaScript snippet calling `tools.<server>.<tool>({…})` (Code Mode), and lists the calls the
script made (`server.tool`, status, arguments) in the tool part's metadata. `parse.ts` keeps up to 20
of them, each with its arguments cut at 4 KB, and the time from the tool starting to finishing. The
conversation draws any `execute` with calls as a card (`ChatMcpCall.tsx`), whether or not the server
list has loaded. Closed, a single call is one line: a badge with the server (a plug on the accent colour
for a listed MCP server, a neutral badge for OpenCode's own tool groups such as `browser`), the tool, its
arguments in short and, for a small result, the answer (`→ sum: 12`), with the script's time at the
right; several calls read "Called 2 tools" and the servers. Opened, it shows each call with its
arguments, one result for the whole script (OpenCode reports no result or time per call), the error,
and the generated script behind a "Script" button. The result is laid out and coloured when it is
JSON, shown through the same safe Markdown renderer as replies when it is plainly Markdown (and only
while the card is open), and otherwise as text, cut after twelve lines with a button for the rest. A
tool's output is untrusted: it is only ever text or safe Markdown, with no raw HTML or remote images.
A server whose Code Mode is off exposes direct tools named `<server>_<tool>`; those are recognised by
the longest listed server name they start with and drawn the same way (that form has not been observed
against a live OpenCode). An `execute` without calls, such as one still being written, stays a plain
row, and a lookup of a server's tools reads "Looked up demo_math tools".

**Context usage.** Once a step of the conversation has finished, a control at the right end of
the line under the message box shows how full the model's context window is: a small ring that fills
(`ContextMeter`), with the token count in its tooltip and label. The count is the newest finished assistant step's own tokens
(new input, cache read and write, output and reasoning), which is what the conversation held after
that step; a step that is still streaming has no count yet. The window is the *chosen* model's
`limit.context` from OpenCode's model list, so picking another model in the composer shows at once
whether the thread still fits. The ring turns amber from 70% and red from 90%, and pulses while the
thread works. Without a known window a gauge icon stands in for it, and after a compaction a fold icon. Clicking it opens a
breakdown: the count against the window, one bar split by kind of token, the thread's total tokens
and the cost OpenCode reports (many providers report $0), and the model's window and reply limit.
The thread totals come from `session.get`, requested with the newest page of messages only, so
they stay right however many older pages are loaded; if that request fails, the conversation
still loads and the totals are left out. After a compaction the size is not known until the next
step finishes, so until then it reads "Compacted" (see "Compaction" below). It does not appear in the
new-thread composer, where nothing has been measured yet.

**Composer toolbar.** The box holds only what is touched while writing: attach and the model on the left,
the agent switch, the microphone and Send or Stop on the right (and Save as draft on the new-thread page once there
is something to save). The agent switch
(`AgentPicker`) is two plain words, Build and Plan, the one in use in the stronger text colour; further primary agents
are in a menu at its end that names the one in use. An agent other than Build tints the box's edge with its OpenCode
colour, or the theme's amber (`--color-warn`) when it has none, as OpenCode draws Plan (`agentTint`); the word in use
takes the same colour. The box reaches 16 px past the transcript's column on each side, so its text starts where
the replies' text does.

What is good to know but not touched while writing is in one quiet line under the box (`ComposerBar`), the same for
a new thread and an open one (`chat-status-line`), so nothing moves when the first message is sent. Its left says
where the thread works: the place chip on the new-thread page; in a thread the sandbox, or the branch
(`ThreadBranchChip`, whose menu opens the Git graph and copies the name), then the running background tasks. Its right
says how it runs: the permission mode, the MCP servers, and the schedule (new thread) or the context meter (thread).
**What is as usual is only an icon with a tooltip; what was changed or needs attention is said in words**, so a line
at rest is a branch and three icons. Its chips read `ChipPlaceContext` (`'status'`) and take
`statusChip` instead of `toolbarChip`. The controls
are quiet text and icons that take a background only on hover, with no dividers and no borders; a
chevron shows only while a chip is hovered, focused or open. The model chip is one line in one type size:
the provider's lettered badge, the model name in medium weight and the effort behind it in the regular, quiet tone. The badge (`ProviderMark`, `lib/provider-mark.ts`) is made from the provider's name alone, so
providers someone configured themselves get one too: a camel-cased first word gives two letters
(`OpenRouter` → `OR`), any other name its first letter (`Anthropic` → `A`); the hue is picked from a fixed
set by a hash of the name. The tooltip spells out `Provider / Model · Effort`. The toolbar measures its own width
(`useMeasuredComposerSize`) and every control reads the same size from `ComposerSizeContext`, so a
narrow box drops labels in one fixed order instead of each control truncating on its own. The context
meter is a small ring, with its share in words ("86% full") once it turns amber or red. Below 410 px only the agent in
use is named (a click changes to the other one), the effort goes, background tasks are only their number, and a
permission mode other than full access is only its icon. Failures, full access and a full context keep their words at
every width. Only the model's and the branch's names are ever cut short, with an ellipsis. Send never hides; its Steer / Queue word
stays for screen readers when the box has no room to show it.

Focus after a menu: Radix hands the focus back to the button that opened a menu, and the browser then
draws the focus ring on it as for a keyboard user, which would stay until the next click elsewhere. Every
dropdown menu (`DropdownMenuContent` in `components/ui/dropdown-menu.tsx`) therefore keeps the focus where
the click put it when the mouse closed or chose from the menu, and hands it back, ring included, only when
the last input was a key (`lib/input-modality.ts`, which watches the window's key and pointer presses). A
menu that sets its own `onCloseAutoFocus` (the model menu returning to the message box, the terminal's
tab menus) is not affected.

What is behind an open menu or select list does not take the pointer: a click outside only closes it. Radix does this
with `pointer-events: none` on `<body>`, which every element inherits, so opening any menu or dialog made Chromium
restyle the whole page (about 25 ms with 100 threads, twice for a menu). `index.css` therefore holds that property, and
the scroll lock's scrollbar variable, still on `<body>`; a dialog's backdrop covers the page anyway, and a menu or list
gets a clear element right behind it (`MenuShield` in `components/ui/menu-shield.ts`). A new kind of modal popup needs
one or the other. The MDE browser's check for what lies over its page leaves the shield out.

Menus look like the message box: dropdown menus, right-click menus and select lists (`components/ui/dropdown-menu.tsx`,
`context-menu.tsx`, `select.tsx`) wear `.soft-menu` in `index.css`, a hairline border and a soft lift a little
above `.soft-card`'s (on a dark ground a faint top edge and a deep, diffuse shadow), not a dark halo.

They share one design, in `components/ui/menu-style.ts` and `.menu-row` in `index.css`; a menu gives only its icons,
labels and order. A row of one line is 28px, and one with a second line (`tall`) grows. An icon placed directly in a row
is 15px, thin and faint and darkens with its row, so callers set no size or color, except a color that means something (a
warning, the accent check of the current choice), which wins. The row pointed at is tinted from the text color, not
`hover`, which on some dark themes is nearly the menu's own color; high contrast keeps `hover`. Dividers are inset to
the rows' content, group headings are in sentence case, and checks sit in the icon column where a list has no icons of
its own. `ContextMenuHint` and `DropdownMenuHint` are the faint text at a row's end: a key, a count, or a snooze time.
A `destructive` row is neutral until it is pointed at, then red. A select list is as wide as its field, or wider when a
choice needs it.

In a right-click menu a submenu opens level with its row (`ContextMenuSubTrigger` draws the arrow). Everyday actions come
first, then changes to the thing itself, and deleting last. Labels are short, since the menu already belongs to what was
clicked; `…` marks an action that asks first. What can never apply to the thing clicked is left out rather than
disabled; what only needs something else first, such as Copy without a selection, stays and is disabled.

**Time worked.** A finished turn opens with a line saying how long the agent worked on it (`TurnDuration`,
`ChatTurnTime.tsx`), such as `Worked for 1m 30s`, right under the message that began it, as Codex places it.
The line is plain muted text over a hairline that sets the answer apart (it also opens the
turn; see **Shut turns**). Both headers use a thin top border in a 1px slot so Chromium draws a single
device pixel even at fractional display scales such as 175%. While the turn is still going, the same line reads
`Working for 1m 30s`, counting up every second (`WorkingFor`), and when the turn ends it becomes the finished
line. A turn in progress whose first message is not loaded has its line at the end of the conversation
(`openStart` in `turnStats` is the message it goes under). A turn is a user message with everything after it up to the next user message
(`turnStats` in `lib/chat.ts`); a goal's notes (set, resumed, and each time its reviewer sends the agent
back to work) begin a turn as well, because a goal starts work with no user message, so a goal set a day
after the last prompt is timed from the goal, and each round gets its own line without the reviewer's time
between rounds. It began when the user's message (or the goal's note) was created and ended when
its last step completed, both from the service's own timestamps, so the difference does not depend
on this computer's clock. `turnStats` keys each turn both by its last step (`finished`, where the turn's file
changes go) and by the message that began it (`startedBy`, where its line goes). A turn whose user message is in an older, unloaded page, or that has no finished step,
has no line. For the turn in progress the count starts from the thread's `workingSince`, which is
on this computer's clock like the count itself, and falls back to the user message's time only when
there is none; a clock that disagrees with the service's, as WSL's can after the computer sleeps,
therefore cannot skew it. The sidebar's `Working` pill counts from the same `workingSince` (`Working
· 1m 30s`); the pill in the thread's header only names the state, and `Needs input` pills show no
time. The header has no pill for a finished thread. The finished line also carries the model's generation speed when OpenCode's numbers give
it, such as `Worked for 1m 30s · 53.1 tok/s`. The service has no such field; OpenCode's own
interface works it out from the same messages, and `tokensPerSecond` in `lib/chat.ts` does the same
sum: the output and reasoning tokens of every step in the turn, divided by the time those steps spent
generating, from the step's `time.created` to its `time.streamed` (the end of the stream). The time a
step then spends running tools lies between `streamed` and `completed` and is not counted. A turn
with a step that lacks those times, or with no tokens, shows no speed. One difference from OpenCode:
when a message is sent while the previous one is still being worked on, OpenCode joins both into one
turn, where MDE shows a line for each. Durations are cut off to whole seconds and shown as `45s`, `1m 30s`, `2m` or `1h 5m`
(`lib/duration.ts`), with the full words in a tooltip. The counters are timers that run only while
they are on screen.

**Reverted messages.** OpenCode can revert a conversation to an earlier point (`/undo` and the
message actions in its terminal UI). That is staged, not done: the session records a `revert` with
the first message to hide and the files whose changes were undone, the files on disk are put back
at once, and every message stays in the session until the next message, a compaction, or a commit
makes the revert permanent by deleting the messages from the boundary on. A redo clears the revert
and puts the files back as they were. `session.get` reports it, so the newest page of messages
carries `revert` (`parseSessionRevert`: the first hidden message and, per file, its path, what the
revert did to it and the line counts, without the diff), and the `session.revert.staged`, `.cleared`
and `.committed` events make the thread refetch. A page without `revert` means the service did not
say, and the thread keeps what it knew; `revert: null` means none. The page still holds every
message. The thread view cuts the conversation before the first hidden message, as OpenCode's own
interface does (message IDs sort in the order the messages were written, `hideReverted` in
`lib/chat.ts`), and so does everything computed from the conversation: the context pill, the turn
times and the agent and model the composer starts from. Where the hidden messages would be, a note
(`ChatRevertBanner`) says how many of your messages are hidden, lists the files that were restored
(Restored, Removed or Recreated, with line counts; a list of more than six starts folded and shows
twenty), and warns that sending a message removes the reverted messages for good. When the revert
reaches back past the pages that are loaded, the thread loads earlier pages, one after another,
until a message before the cut is in view, which also makes the count complete; a page that fails
stops it. Reverted messages are only hidden in MDE; this is also what shows a revert made in a
terminal.

A revert does not undo an agent or model switch: sending a message in Plan and reverting it leaves
the session in Plan (with its "You are in Plan mode" reminder, which sits before the reverted
message), even though the last reply still shown is Build's. So every message, and a goal set from
the box, carries the agent and model the box shows, never only when they differ from the last
reply shown, and `applyChoice` compares them with the session itself (`session.get`) and switches
only what differs. When the next message commits the revert, OpenCode deletes the switch marker it
wrote after the cut, then adds its "You are NO LONGER in Plan mode" reminder again when the agent
starts, which can cost the model one extra short reply.

The note has a **Redo** button (`chat:redo`, `InboxChatService.redo`). It sends
`DELETE /api/session/{sessionID}/revert`, which clears the staged revert and makes OpenCode put the
files back as they were when the revert was staged, so any edit you made to those files since then
is replaced. The thread drops its `revert` at once, which shows the hidden messages without waiting
for a refetch, and the `session.revert.cleared` event and a refetch then confirm what OpenCode
holds. While the request runs the button reads "Redoing…" and ignores clicks; a failure keeps the
note and the hidden messages and shows the reason under the summary, so the button can be used
again. OpenCode refuses while the agent is working ("Stop it, then redo"), and a service without
the route (an unknown route answers 404 with no body, where a missing session answers with a named
error) is reported as too old. A redo of a revert that is no longer staged does nothing.

**Reverting to a message.** Each of your own messages has an undo button that appears on hover or
keyboard focus. It opens a dialog (`ChatRevertDialog`, hosted by the thread view because the message
it belongs to is hidden by the revert) that quotes the message, says how many of your messages go,
and offers "Restore file changes", ticked by default, with the warning that changes you made to
those files yourself since then are replaced. It also says when the agent is still working (it is
stopped first) and when the message had attachments (they are not put back), and that a redo is
possible until the next message is sent. Confirming calls `chat:revert`
(`InboxChatService.revert`): it ensures the thread's event stream, always interrupts the session,
then sends `POST /api/session/{sessionID}/revert/stage` with `{ messageID }`, adding
`files: false` only when the box was unticked. OpenCode answers 409 while the session is still
stopping (`interrupt` returns before the work has ended), so a busy answer is retried every 250 ms
up to 40 times and then reported as "OpenCode is still stopping this thread. Try again in a moment."
Any other failure stops at once: a missing message ("That message is no longer in the
conversation."), a service without the route ("…does not support reverting. Update OpenCode…",
told apart from a missing session by the 404 having no named error), or OpenCode's own message. A
failed interrupt means nothing is staged. The result is the same `ChatRevert` the banner shows,
and the thread view hides the messages at once, with the service's events and a refetch
confirming. A folder that is not a git repository has no snapshot, so the revert hides messages
only and lists no files.

The message text then goes into the thread's saved draft **above** whatever is already there,
separated by a blank line (`InboxDraftStore.prepend`, the `prepend` draft action, applied inside
the store's serialized queue so a keystroke saved a moment earlier is kept; a blank text changes
nothing, and a result over the draft's 100,000 characters is refused). The composer then reloads
the draft, focuses the box and puts the caret at the end of the restored text. The revert has
happened by then, so if the draft cannot take the text, the thread shows a notice saying so
instead of failing the dialog; sending or redoing clears the notice. The text is the only thing
put back: attachments are not. The message is not deleted from
OpenCode until the next message is sent, which makes the revert permanent. Only your own messages
can be reverted to for now; stepping back to the middle of a turn is not offered. To keep the
conversation and try another way, fork it instead (below).

**Forking a thread.** A fork is a new Inbox thread that starts with a copy of another's
conversation and goes on from there; the original is not stopped, reverted or otherwise changed.
It is offered in three places. The sidebar's right-click menu has **Fork**, which forks the
whole conversation, and so does typing `/fork` in the thread's message box. Each of your own messages
has a fork button beside the revert button, which forks from just before that message and puts its text
in the new thread's box, so you can say it differently without losing the original; there is no
confirmation because nothing is deleted. A sidebar fork that fails shows its reason in the panel, a
message fork in the thread, and a `/fork` under the box, which gets the command back. Each ignores a
second request while its own fork is in progress (a second `/fork` is refused with a reason and gets
its text back).

`chat:fork` (`InboxChatService.fork`) sends `POST /api/session/{sessionID}/fork` with
`{ before: <message ID> | null }`. OpenCode 2.1.4 copies the messages under new IDs inside the
service, with their tokens, costs, timings, agent and model and any attachments (stored a second
time by OpenCode), and starts the new session idle in the same project and directory, with the
session's own cost and token totals at zero. Its title is the original's plus ` (fork #N)`, where N
counts the depth of forks of forks, so forks of one thread share a title; the thread keeps that
title, and the marker below tells them apart. A fork that names a message cuts there. A fork of the
whole conversation sends `null`, except in two cases, which the main process works out first
(`forkBoundary`) because OpenCode would copy what the person is not looking at:

- **A staged revert.** The copy would bring back the hidden messages and carry no revert, so the
  fork is cut at the revert's first hidden message.
- **A working agent.** The message the agent is answering would arrive with no reply. The fork is
  cut before the turn in progress, which starts at the oldest user message after the newest `idle`
  message (OpenCode writes one when the agent stops; `parseTurnMarkers`, `unfinishedTurnStart`),
  reading back up to ten pages of messages to find it. Its text is returned with the thread, so the
  new thread's box offers it again; the original keeps working.

The result is recorded by `InboxRecorder.recordForkedThread`: idle, read, not parked, in the
original's folder, target, directory and branch, and with `forkedFrom` set to the original's ID. It
copies those from the original thread rather than looking up its folder, so it still works if the
folder has been removed. Events never add threads, so this is the only way a fork appears. The
renderer (`forkThread` in the Inbox store) puts the thread in the list, opens it, then adds the text
to its draft the way a revert does. Failures say what happened: a message that is gone ("That
message is no longer in the conversation."), a service without the route (a 404 with no named
error, "This OpenCode service does not support forking. Update OpenCode and try again."), or
OpenCode's own message; if only the draft cannot take the text, the new thread opens with a notice.

The restored text reaches the box through `draftReloads` in the store, a pending instruction to
read the draft again, take focus and put the caret after the added text. A composer applies it
whenever it sees it, including when it appears after it was set, and then calls `clearDraftReload`,
so what runs first, the box or the text, does not matter and a thread opened later is not told
again. Attachments are not put back in the box, as with a revert, and both threads share one working
directory, so file changes made by either show up in both, which the tooltip of the new thread's "Forked from" line in its inspector says. When
that directory is a worktree MDE made for the original, the fork shares the worktree too, and it is
removed only with the last thread that uses it.

The new thread's header has a fork mark on its project icon, its inspector says "Forked from" with the original's title, a link while the original is
still in the Inbox, and the sidebar row shows a small fork icon. `forkedFrom` is stored in
the thread's record as a thread ID and dropped if it is not one; it is not otherwise used.

**Saved approvals.** "Always allow" on a permission request makes OpenCode save an approval for the project (a Git
repository and its worktrees are one project): the action (`shell`, `edit`, an MCP tool's `<server>_<tool>`) and the
pattern the request offered to save (`git status *`, `*`). OpenCode saves no rejections, so there is no "always deny"
to list. While the open thread's project has any, the thread inspector has an **Allowed** row with how many; its
**Review** opens a dialog listing them grouped by tool (`InboxSavedPermissions`, labels in `lib/saved-permissions.ts`), each
with a button that removes it so OpenCode asks again, in every thread of the project. MDE reads them with
`GET /api/permission/saved?location[directory]=<the thread's folder>` when a thread opens, when the window gains
focus, and when a subscribed thread's request is answered "Always allow" (`permission.replied` with `reply:
"always"`, passed on as a `saved-permissions` chat event). Main removes one (`DELETE /api/permission/saved/{id}`)
only when it is in the list for the thread's folder, so a thread cannot reach another project's approvals. A thread
whose worktree was deleted lists none; an OpenCode without the routes (an untagged 404) lists none either.

**Permission modes.** A thread can run with permissions of its own instead of the OpenCode configuration's
(`PermissionModePicker`). It is a chip in the line under the message box, before the MCP
chip (on the new-thread page it only picks; in a thread it changes the running thread): only a shield on the default,
the mode's icon and name otherwise. In a tight box the name goes, except for the two full-access modes. A sidebar row shows a small mark
for a thread that is not on the default, in the warning colour for the two full-access modes. Every fresh new-thread
page starts on the default; only a saved draft keeps another mode (`ChatDraftChoice.permissionMode`), and nothing
is remembered across threads.

| Mode | What the agent may do |
|---|---|
| Default permissions | Sends nothing: the OpenCode configuration, global and project, decides alone. |
| Read-only | Edits, shell, Code Mode, web fetch and search and MCP tools are denied; outside the project asks. |
| Ask first | Edits, shell, Code Mode, web, MCP tools and outside the project all ask. |
| Auto (reviewed) | OpenCode asks as in Ask first; MDE's tool reviewer answers the safe requests and leaves the rest to you. |
| Auto-accept edits | Edits are allowed; the rest asks. |
| Full access | All of them are allowed. |
| Full access, web asks | All allowed, except web fetch and web search, which ask. |

The rules live in `src/shared/permission-modes.ts`. OpenCode 2 takes a `permissions` ruleset on
`POST /api/session` and `PATCH /api/session/{sessionID}` and keeps it with the session; it evaluates the agent's
rules (its built-ins, then the configuration's, global and project), then the session's, and the last matching rule
wins, so a mode stands on its own and overrides the configuration both ways, a denied `git push` included. A mode
names only the actions it is about (`edit`, which also covers writing and patching, `shell`, `execute`, `webfetch`,
`websearch`, `opencode_api` for Code Mode calls to OpenCode, `external_directory`, and `*_*` for MCP tools, which are named `<server>_<tool>`; reading MCP resources
is let through again). It never sets `*`: that would also override what OpenCode asks or denies by itself, such as
reading `.env` files, and what it forbids subagents (a subagent may not start subagents or ask the person), and a
subagent takes its thread's rules along when it starts. A denied tool is taken from the agent, not refused when it is
called. A deny is final, but where a mode asks, approvals saved with **Always** (`/api/permission/saved`, per project)
still let a call through, which the menu says. Facts checked live on OpenCode 2.2.6 in an isolated service.

`chat:create` sends the mode's rules with the session; `chat:permission-mode` (`InboxChatService.setPermissionMode`)
sends them with `PATCH` (an empty list for the default) and records the mode, which takes effect at the agent's next
step since OpenCode reads the rules at every check; a subagent already running keeps the rules it started with. The
menu says so while the agent works, stays open while the change is on its way and shows the reason when it is
refused. A fork is given its original's mode the same way after `session.fork`; if that fails it is recorded on the
default. The thread's record keeps only the mode's name (`permissionMode`, absent for the default), for the chips; a bad one
is dropped. A thread an agent starts through the MDE MCP takes the mode of the thread that asked (copied when it
starts), uses the configuration when the caller is known to be outside the Inbox, and is not started when the
caller cannot be told.

**Tool reviewer.** The "Auto (reviewed)" mode (`reviewed`) gives OpenCode the "Ask first" rules; the difference is in
MDE. `InboxChatService.onEvent` hands a `permission.asked` of such a thread (and, through `forwardSubagentRequest`,
of its subagents) to `ReviewGate` instead of the recorder, so the thread does not turn to "needs input" yet, and
sends a `requests` event with the review `reviewing` (`since`, and the reviewer's `model` once its settings are read)
so an open conversation shows it (it can be answered meanwhile; `permission.replied` settles the review). The gate reads the request from
`session.permission.list` (a subagent's from `permission.request.list` under its session), with OpenCode's
`metadata` and `source.id` (the tool call ID), and the person's latest messages from one page of
`session.message.list`, then calls `reviewRequest` (`src/main/inbox/tool-reviewer.ts`):

1. No reviewer set up or an incomplete request (targets MDE could not read whole) means manual review.
2. `screenRequest`: fixed rules approve plain reading commands and ordinary in-folder edits, and ask about plainly
   dangerous commands and secret, hook and CI paths, without the model. They judge only the targets (paths and
   commands), which arrive whole, so a large edit is settled here however big its diff. A shell command that only
   writes text to a file (`heredocWrite`: `cat > path <<'END'`, `>>`, `<<-` or `cat <<'END' > path`, the text, the end
   line, nothing before or after; the end word quoted, so bash expands nothing in the text; a path with nothing to
   expand) counts as an edit of that path: its text is data and is not searched for dangerous commands. An unquoted
   end word, more commands on the first line or after the end line, or a missing end line leave it to the model.
   Each approving rule can be turned off in the settings (`TOOL_REVIEW_RULES`, saved as `disabledRules`): `edits`,
   `file-writes` (the heredoc writes), `read-commands` (every reading command but Git's, `find -name` included) and
   `git-reads`. A rule that is off approves nothing, so what it would have approved goes to the model; a command
   chain needs every rule its steps use. The asking rules cannot be turned off.
3. What reaches the model must fit whole: serialized targets and metadata each have a 12,000-character limit and saved
   patterns a 500-character limit; past them it is manual review, as a partial view must never approve the request.
4. Otherwise `askReviewModel` posts to `<base URL>/chat/completions` (OpenAI-compatible, `temperature: 0`, a strict
   `json_schema` response format, asked again without it on a 400; `max_tokens` 2000 because thinking models spend
   it before answering) and `readReviewAnswer` reads the reply strictly.

An approval is sent as `replyPermission` "once" with the revision read, and remembered by call ID (see the decisions
file below; read back as `ChatRequests.reviewedCalls`, with the model and how long it took). Anything else lets the held event through to the recorder (the thread
needs input) with the verdict on the card (`ChatPermission.review`: asked with risk, reason and whether rules or the
model decided, or unavailable with why).

Leaving the mode ends its reviews. `setPermissionMode` calls `ReviewGate.invalidate` before it tells OpenCode, so the
thread's requests still being reviewed, its subagents' included, are let through as "Not reviewed" for the person to
answer; the switch failing or the thread returning to the mode does not take them up again. Each review has an abort
signal: the request to the model on its way is given up, no further one is sent, and an approval checks it right before
it leaves (`beforeSend` of the service client, after the service was found). While the switch is under way nothing new
is reviewed, and a subagent's request whose thread was still being looked up when the mode changed goes to the person.
An approval already sent to OpenCode cannot be taken back.

Deleting a thread ends its reviews too. `InboxChatService.forgetThread` (the thread's own delete, and each thread of a
deleted sandbox) deletes the files kept for it, then calls `ReviewGate.forget` and removes the record in one step.
`reviewSendCheck` also looks the thread up for every request to the model, the retry included, and refuses when it is
no longer in the Inbox (it can also drop out as the oldest beyond the limit): a missing record never reads as "not a
sandbox".

How it looks (`components/inbox/ChatReview.tsx`): a permission carries its tool call ID (`ChatPermission.callId`, from
`source.id`). While a call that has a row in the conversation is being reviewed, the row itself says so
(`ReviewingRow`): a still shield, "Reviewing", the command, the reviewer's model and the time so far, and Allow and
Reject on the line (Allow held for 1.5 s after the request changes); its one motion is a faint accent light passing
over the whole line every few seconds (`.review-pass`), so it stays apart from the turn's spinner. No card is shown. When the person is needed the row reads "Waiting for you · Answer below" (a click scrolls
to the card and focuses it) and the card appears at the end of the chat as before, in the question card's frame:
amber, "Needs your OK", the risk, and the reason with who gave it. A request whose call has no row here (a subagent's)
keeps the card while it is reviewed, in a calm checking state (a slowly turning border, the model, the time, Allow once
and Reject). In a folded compact group, a call awaiting an answer is drawn below the group's line. Once a call ran,
its row carries a chip (`ReviewBadge`, through `RowBadgeContext` in `ActivityRow`): Reviewed, Rule, Allowed by you,
Always allowed or Rejected by you, with the reason, model and time on hover.

The decisions behind these chips are kept with the thread (`ReviewHistory`, `src/main/inbox/review-history.ts`) in
the `review` table, each holding the call ID, who decided
(`rules`, `model` or `you`), the decision (the reviewer's always `once`), the reason (cut to 300 characters), the model,
when and how long. Only main writes them: the gate's approvals through its `remember` dependency, and the person's
answers in `replyPermission` once OpenCode took them, for threads in this mode (a rejection reads the request for its
call ID only on a best-effort basis, so it is never refused for it); an open conversation is then sent `requests`.
`requests()` reads them back as `reviewedCalls` and `answeredCalls` (the latest per call wins); the renderer has no way
to write one. A failed write is warned about once. Reading is strict: any record with an unknown field value, a
reviewer decision other than `once` or an over-long reason is left out, and the newest 500 are kept. They go with
their thread's row, and a decision arriving late for one is not kept.
The records are history only: nothing reads them to answer a request. Animations stop under reduced motion. Settings → OpenCode → Tool reviewer (`ToolReviewerSettings`) edits the URL,
model, key, risk threshold, one switch per built-in approval rule (greyed out while routine actions go to the model),
review instructions and routine action switch through `tool-reviewer:settings`/`save`/`test`; main keeps them in
the `tool-reviewer` setting (`ToolReviewerSettingsStore`), the key encrypted with `safeStorage`. Saving a new origin drops the previous key.
The editor starts with `DEFAULT_REVIEW_PROMPT`. It tells the model to rate possible disclosure of confidential
data as high risk and ask for approval, including when a file’s contents or the recipient’s trustworthiness are
uncertain. The model judges these transfers. Use "Ask first" for manual review of every permission request.
Only overrides are saved, so restoring the default picks up future
updates. Editing the default turns on model review of routine actions. Turning this off restores local approvals.
Mandatory requests for human input still take precedence. Main appends the data handling and JSON instructions to
the selected policy on both model attempts. **Test draft** runs the same decision path with the saved provider,
draft policy and a fixed fictional request chosen by ID. It reports the decision, source, risk when available,
reason and time without executing the action or saving the draft.

Facts checked live on
OpenCode 2.4.1 (a shell request carries the command in `resources` and `save` patterns; an edit the relative path and
its patch in `metadata.files`; a web fetch the URL; several requests of one step arrive at once) and with a free
OpenRouter model, which answered in 1 to 4 seconds. OpenCode's own `generate` routes were not used: the stateless
`/api/experimental/generate/text` refuses OpenCode's free models, and the session-bound one uses the session's model.
In a sandbox thread the reviewer must be on the host of one of the sandbox's model endpoints (`sandboxReviewerProblem`
in `@shared/sandbox`). `create` and `setPermissionMode` refuse "Auto (reviewed)" otherwise, and the picker greys it
out with the reason (`useSandboxReviewerProblem`). Before each request, the gate's `sendCheck` checks the host again
and asks the sandbox's gate (`SandboxManager.sendReviewer`). The gate allows only the sandbox's model
hosts within the upload limit, counts the bytes, and logs `allow`/`end` (or `block`) events with `via: reviewer`,
which the network log marks as "tool reviewer" and the sandbox menu sums in a row of their own, apart from the
model requests to the same host. A refusal makes the review unavailable with that reason.

**Background tasks.** `ChatBackgroundTasks` is a chip in the line under the thread's message box, after the branch or sandbox:
a dot and how many tasks are running ("2 running", their titles in the tooltip). Subagents are left out: they
have their own count in the thread header, their list and their rows (the thread view still reads them from the same
list, to tell a subagent that ended without an answer). It opens a card above it that lists
each with its command and how long it has been going, and closes on a press outside it or Escape. There is no tray
above the box any more; the favorite models that once sat there as a quick switch are only the top group of the
model menu. The main process calls OpenCode's experimental
`GET /api/experimental/job` with the recorded session ID, `status=running`, and `descendants=true`,
so background shells, subagents, and image jobs are counted even after the agent's turn finishes.
Completed but unconsumed jobs are excluded. An unknown response shape is a failure, not an empty list.
Shell lifecycle events refresh open lists on the same target. The visible thread also refreshes every
five seconds, after reconnecting, and on focus or becoming visible; polling stops when it closes.
A later failed read retains the previous list and marks its status unknown. Unsupported API versions
show an unavailable state with an update hint; MDE does not infer background work from shell text.
**Hide** in the card dismisses the unavailable chip ("Tasks unknown") when there are no listed tasks. This choice is remembered in
the window's settings (`mde.background-tasks-hide-unavailable`) across threads and restarts; tracking continues
and running or last-seen tasks remain visible regardless of the preference.

Stop asks OpenCode to cancel just that job after checking the live list again. It uses
`quiet=true` to avoid waking the agent with a cancellation notice that could lead it to restart the process.
Last-seen tasks cannot be stopped while tracking is unavailable. These lists are kept only in memory. Commands that
detach processes outside OpenCode's managed jobs are outside this indicator.

**Transport.** OpenCode 2 runs one background service per machine, which its terminal UI also
uses, so a thread can be continued in a terminal (`opencode --session ses_…`) and both stay in
sync. `src/main/opencode/service/discovery.ts` finds the service for a target by running a fixed
script through the target's login shell: `opencode service start`
(which does nothing when the service is already running), then printing
`${XDG_STATE_HOME:-~/.local/state}/opencode/service.json` between random markers on standard
output. The file's `url` must be plain HTTP on a loopback address with a port, and its password
1–256 printable characters. The endpoint is cached in memory per target and rediscovered once
when a request gets a 401 or cannot connect, or when the OpenCode executable in Settings changes.
On Windows, MDE reaches the WSL service at `127.0.0.1`, which needs WSL's localhost forwarding
(on by default); the error says so. Windows can also reserve the service's port: Hyper-V sets
blocks of ports aside, which can be others after a restart, and WSL cannot forward one of them. So after a failed
connection to a WSL service, `reserved-port.ts` reads the reserved ranges with
`netsh int ipv4 show excludedportrange protocol=tcp`, and when the port is in one, the error names it
and gives the command that moves OpenCode to a free one. MDE does not run that command itself, because
it changes OpenCode's configuration and stops running agents.

`src/main/opencode/service/client.ts` sends requests with Electron's `fetch` and HTTP Basic auth
(user `opencode`). Only a fixed list of OpenCode operations can be called, path parameters must
match OpenCode's ID patterns, requests time out after 30 seconds and responses are capped at
16 MB. `parse.ts` turns every response into MDE's own narrow types and drops unknown fields.
`events.ts` keeps one server-sent-event stream (`/api/event`) per target that has an active chat
thread, from the first request until MDE quits; at launch, streams reopen for threads that were
still working. A dropped
stream reconnects with backoff and gives up after five failures in a row until the next request;
after a reconnect, also the first connection after failed ones, open threads and their models refetch. Events are matched to threads by session ID: text and
reasoning deltas, message and request changes, and run state go to the renderer for threads that
are open (`chat:subscribe`), and run starts, finishes, failures, renames and pending permissions
or questions update the thread's status in the Inbox. Events for sessions the Inbox does not
hold are ignored, except that a change to an MCP server, which names no session, makes the renderer
read that service's server list again.

**Quitting on macOS.** The service outlives MDE, and macOS shows a quit app as running in the background while a
process it started still runs. So when the service runs, quitting asks "Quit OpenCode too?"
(`src/main/quit/opencode.ts`): keep it running (default), quit both, or cancel. **Don't ask again** saves the answer
(`quit`), which Settings → OpenCode → **When quitting MDE** (`QuitSettingsRow`) changes. The question is the same
whoever started the service and whatever it does; it is skipped only when `opencode service status` says the service is
stopped or gives no answer within five seconds, and while macOS logs out or shuts down. The sandbox question follows it,
because that one can stop containers. Quitting both runs `opencode service stop` last, after the MCP bridges were
disconnected through the service. MDE no longer hears events by then, so it marks its working and waiting native threads
idle itself (`markNativeStopped`), and refuses to discover the service again, which would start it. On Windows MDE does
not ask, and leaves the service in WSL as it is.

### Window chrome

The OS title bar is hidden (`titleBarStyle: 'hidden'`) and there is none in its place: every column runs up to the top of
the window, where its own first row is (the thread list's search, the thread's header, the sidebar's title). On Windows
and Linux the OS still draws the minimize, maximize and close buttons over the top right corner (Electron's Window
Controls Overlay), so snap layouts and resize borders keep working; macOS keeps its traffic lights at the top left.

**Room for the buttons.** `index.css` reads it back from the OS: `--window-controls` is the width the buttons take
(from `env(titlebar-area-x)` and `env(titlebar-area-width)`, zero without an overlay), `--window-lights` that of a Mac's
traffic lights, and `--window-row` the height of the rows at the top, never lower than the buttons. The buttons are a
constant 44 device pixels tall (`WINDOW_BUTTONS_HEIGHT` in `src/main/window-chrome.ts`) and these are CSS lengths at the
current page zoom, so nothing runs beneath them at any zoom, also at one Chromium restores at startup or that changes by
mouse wheel, which the main process never sees. The activity bar starts below the buttons (on a Mac, whose buttons are at
the left, it runs up to the top edge: `ActivityBarFrame.tsx`), and beside them is the sidebar's name row. With the sidebar
hidden, the frame draws back to the activity bar and a foot that holds the buttons (`.frame-foot`), rounded where the
conversation meets it, so the bar does not end under Close. The foot is as wide as the buttons need and is not there without
them. Its pieces are whole screen pixels, as a fraction shows as a seam between them. Over an open file, whose header has the
frame's color, it has no left edge (`data-frame-flush`). Whatever is at the top of the conversation ends before the foot:
`App.tsx` sets
`--controls-inset` and `--lights-inset` on `<main>`, and every header that can be there (the thread's, a subagent's, the
file viewer's, the Git graph's, the change review's) pads by them; a file beside the conversation takes over the right
one, and the terminal filling the window sets both for itself. A new header at the top has to do the same.
Tall dialogs stay below the buttons with `--dialog-room`.

**Dragging the window.** The window is dragged by those rows (`app-drag`, and the row of a `thread-header`). A drag region
takes every click in its rectangle whatever is drawn above it, except where an element later in the page opts out. The
style sheet therefore opts out the controls inside such a row, and dialogs, menus and what lies over the window. Anything
else that opens over the top of a column needs `app-no-drag` on its root; its own header can be a drag region again.

The renderer sends the current theme's panel and muted-text colors over `window-chrome:set` at startup and whenever the
theme changes. The buttons are drawn in the muted color with no ground of their own (`setTitleBarOverlay`), so the
sidebar, the conversation or the veil of a dialog shows through.

The hover and pressed backgrounds of the minimize and maximize buttons are a fixed wash of the
OS's own caption color, not something the app can set, and that color follows the OS light or dark
setting. On a dark theme under a light OS theme the wash is black and the hover is invisible, so the
main process sets `nativeTheme.themeSource` to match the brightness of the panel color. The close
button keeps its fixed red.

### Themes

There are twenty-one application themes in two groups, which the Appearance setting lists as Dark and Light with a
small swatch of each (panel, working area, accent). Dark: Slate, Neutral Dark, Ember, Frost, Moss, Catppuccin Mocha,
Tokyo Night, Violet, Steel Blue, One Dark, Gruvbox Dark and High contrast. Light: Neutral Light, Classic Light, Cloud Light,
Meadow, Blossom, Solarized Light, Catppuccin Latte, Gruvbox Light and High contrast light. The choice is saved with the
terminal settings; an id that is no longer known falls back to Slate. A theme that is taken away gets a database step
that moves its users to the closest one left (One Light to Cloud Light, Vitesse Light to Classic Light).

A theme is not named after another product. Violet, Steel Blue, Classic Light and Cloud Light adapt the
palettes of Dracula, Nord, Visual Studio Code and GitHub; their ids (`dracula`, `nord`, `vscode-light`, `github-light`) stay, because people's
settings hold them, and the credits say where the colors come from.

Neutral Light and Neutral Dark are a pair built on one idea: the conversation is a lit sheet (`bg`) and the panels
around it step back, to a soft gray on the light theme and a deeper one on the dark. Both use the same hues, with a
petrol accent that is neither a status color nor a code keyword's, and their code colors are equally light, so none
stands out by accident. The dark ground is a dark gray rather than black, so that shadows and code blocks show; the
light one is an off-white rather than white, which is calmer to read on and lets the white message box stand out.

A theme (`src/renderer/theme/`) is a `mode` (`dark` or `light`), 18 application colors, a 16-color terminal
palette with foreground, background, cursor and selection, and optionally its own syntax colors. Applying it sets
the `--color-*` variables, `data-mode` and `color-scheme` on the root element, so form controls and the default
canvas follow the mode. The layers keep their order in both modes: `bg` is the working area and the wells inside
cards, `panel` the chrome around it, `elevated` the raised cards, menus and composer (the brightest surface on a
light theme, where they cast a shadow), then `hover` and `active`. `shade` is the color of shadows and of the veil
behind a dialog: black on a dark theme, a deep slate on a light one. Never write `black` or `white` into a
component for a shadow, a veil or a border; use `shade` and `fg`, or a light theme turns them into dirt.

What a mode changes elsewhere: the code viewer's CodeMirror base rules and Mermaid diagrams follow it; syntax colors
come from the theme's own `syntax` block, or else from the terminal's bright ANSI colors on a dark theme and the
normal ones on a light theme, where the bright ones fade; light terminals set xterm's `minimumContrastRatio`
(4.5, and 7 for High contrast light) so the faint grays a program picks for a dark ground stay readable, and dark
terminals use 4.5 too, which touches only colors a program picks itself, since every palette's own clear it; an
agent's own color in the composer is blended with the text color on a light theme (`--agent-color-strength`);
and the native window gets the brightness of the panel color (see **Window chrome** above). The terminal's
foreground and background still go to the PTY, so a program asking for the background color (OSC 11) hears that
the ground is light and can pick its own light colors.

`test/themes.test.ts` holds every theme to contrast floors, so a new palette cannot ship unreadable. Text has three
levels, `fg`, `fgMuted` and `fgSubtle`. WCAG's ratio rates light text on a dark ground better than it reads, so each
level also has a floor of perceived contrast (APCA's Lc) on the working area: 90, 60 and 43. In WCAG terms no text color,
accent, status, syntax or terminal color is below 4.5:1 on a surface it is drawn on. The same test fails when two themes
of a mode have both nearly the same surfaces and nearly the same accent.

Ten of the themes adapt the palettes of other projects (Catppuccin, GitHub Primer, Solarized, Gruvbox, Tokyo
Night, Dracula, Nord, One Dark, T3 Code, Visual Studio Code), all MIT licensed. A color that
missed one of the contrast floors is moved in lightness by the smallest step that clears it, keeping its hue, and the
credit says which ones. Their copyright lines and license texts are kept verbatim under
`scripts/license-overrides/themes/`, listed with what MDE changed in `scripts/theme-credits.json`, and
`npm run licenses` writes them into the **Color themes** section of `THIRD_PARTY_NOTICES.md`, which the About
dialog, the packages and the release draft already carry. A theme adapted from another project needs a `source`
key and an entry there; `test/theme-credits.test.ts` fails when the two disagree.

### Notifications

When an Inbox thread becomes Done, needs input (a question or a permission) or Failed, MDE can play a
sound, flash its taskbar button and colour it, so that a long run does not have to be watched. Settings →
Notifications has a switch and volume for the sounds, a sound for each of the three states (with a play
button), a switch to stay quiet while MDE is the window in use, how the taskbar flashes, and, on Windows, a
switch for the colour and badge, which stay on for as long as threads are unread or waiting. On macOS the same
switch is called Dock badge and shows the count on MDE's Dock icon. All of it is on by default except that last quiet switch.

The renderer decides, because it has the threads, the open thread and the window's focus
(`lib/alerts.ts`, started by `lib/alert-controller.ts` from `App`). It watches `inboxThreads` and compares each
changed thread with its earlier self (`alertKind`): a thread that moves into `completed`, `error` or `attention`
(a new reason counts) is an alert; a thread seen for the first time, such as the list loaded at startup, is
not. A thread being read in the focused window in Inbox view never alerts. A second sound within 1.5 s is
dropped unless it is more urgent (Failed over Needs input over Done), so several threads ending together make
one sound. The settings (`lib/alert-settings.ts`) live in the window's settings as `mde.alert-settings`.

The sounds are made by MDE (`lib/alert-sound.ts`): a tune per state (Done rises, Needs input pings twice, Failed
falls to a low minor third) rendered from sine partials into an `AudioBuffer`, in one of three voices (chime,
bell, pluck). There are no audio files, so there is no licence or credit to carry. The window sets
`autoplayPolicy: 'no-user-gesture-required'` so that a sound can play before the first click. A fourth choice,
System beep, asks the main process for `shell.beep()`.

The taskbar is the main process's (`src/main/taskbar-attention.ts`), reached through `attention:update`. A
request holds an optional flash (`brief` or `continuous`) and an indicator: the most urgent state among the
unparked threads (Failed and Done while unread, Needs input until answered) and how many threads are in it.
It is always shown while there is something to show, whether or not MDE is the focused window (a badge that
vanished on focus would be confusing, for example with the window on a second screen); it goes as the threads
are read or answered. Only the flash is for when MDE is not in use. The focus ends it,
and so does every thread it was started for being dealt with otherwise, such as a permission allowed from its toast
(`flashingFor` in `lib/alerts.ts`).

- **Flash:** `BrowserWindow.flashFrame(true)`, which makes Windows flash the button a few times (Chromium asks
  `FlashWindowEx` for four; Windows is expected to leave the button highlighted afterwards, which has not been
  checked on a real Windows machine). `Until I come back` calls it again every 4 s until the window is
  focused (the `focus` event also stops it). Windows never flashes the foreground window, and the code does not
  ask. On macOS it bounces the Dock icon and on Linux it sets the urgency hint.
- **Colour (Windows only):** a full progress bar on the button, `error` (red) for Failed, `paused` (yellow) for
  Needs input, `normal` (green) for Done.
- **Badge (Windows only):** an overlay icon with the number, 16 x 16. It is drawn in code as raw pixels
  (`taskbar-badge.ts`: a disc, and digits made of smooth lines), so no image or font ships. Electron scales every
  overlay to 16 real pixels, so Windows enlarges it on a scaled display and it is a little soft there. Windows'
  own number badges need a packaged app (package identity), which a ZIP is not.
- **When the colour and badge are set (Windows only):** the threads can be loaded before the window is shown, and
  Windows drops what is set before the taskbar button exists. So the main process remembers the indicator, sets
  it when the window is shown, and again every second for five seconds, because the button comes a little later
  and Electron does not say when. It is also set again whenever the window is focused, which brings it back
  after a restart of Windows Explorer.
- **Dock badge (macOS only):** the same count as the Dock icon's badge (`app.dock.setBadge`). The system draws
  it and it is always red, so the three colours are not shown there. Not checked on a real Mac.

None of this needs anything installed: these are window states Windows draws itself, which is why the ZIP
release is enough. Windows' own toast notifications are left out on purpose. An unpackaged app gets them only with a
registered AppUserModelID: a Start Menu shortcut, or a per-user registry key (`HKCU\Software\Classes\AppUserModelId\<id>`
with a display name and icon path), plus a COM activator for clicks after the app has quit. A zipped MDE would have
to write those itself, they go stale when the folder moves, and Focus Assist hides the toasts. MDE draws its own
instead (see **Toasts outside MDE**).

#### Toasts

MDE also shows small cards (toasts) in the bottom-right corner of its own window, over everything else. Settings →
Notifications → Toasts turns them off (on by default). There is no history: a toast that goes is gone. They come from:

- **A thread changing** (`lib/toast-controller.ts`, watching `inboxThreads` like the alerts): Done, Failed, Needs
  input or Needs permission (the same `alertKind`), and Woke up when a snooze ends. They show even for the thread that
  is open; the list loaded at startup shows none.
  The conversation keeps the error on the assistant's response (as a notice line, see below). A run-ending failure note is hidden when it
  repeats that response's error without adding detail; the existing Failed toast announces the failure. Notes with
  different errors, extra detail, or no preceding loaded assistant error remain visible. This is a display filter
  over the loaded conversation, so a match across pages is recognized once both records are loaded.

  **Notices at the end of a turn** (`ChatNotice`): an assistant response's error and the run-ending notes ("Stopped",
  a failed run) are one line each, not boxes: an icon and the text, coloured by how serious it
  is, never by who said it. Grey is what the person did (OpenCode's `aborted` "Step interrupted", MDE's "Stopped"),
  amber what passes (an OpenCode `provider.*-limit` or `provider.quota` error), red a failure (anything else, or an
  error with no type; `errorTone` in `service/parse.ts`). Who said it ("OpenCode" or "MDE") sits quietly at the end,
  so two lines about one stop read as two voices; nothing is hidden for that. A long text shows two lines with Show
  more (then at most 20 rem, scrolling); the time and Copy show on hover; only a red one is `role="alert"`.

  A provider's failure (an error type `provider.*`) opens like a row of activity, onto the provider, the model, the HTTP
  status and OpenCode's error type. Each line is there only when it was reported: the upstream provider is OpenRouter's
  `error.metadata.provider_name`, which many of its errors lack, and is never worked out from the model's name. The
  provider is the name OpenCode lists it under (for an own endpoint, the one given in the settings), or its ID when it
  is not listed. A run-ending note knows neither provider nor model, as OpenCode records none on it. The text is OpenCode's
  message. Only when that repeats the provider's own message, and OpenRouter passed on what the service behind it said
  (`error.metadata.raw`, JSON or plain words), is it the latter. Words that are not the text get a line of their own
  ("Provider message", "OpenCode message"), so none are lost. The label at the end names who said the text, such as
  "Nvidia via OpenRouter". `noticeError` in `service/parse.ts` reads all this in main, cuts each message at 4,000
  characters with a "…" and takes credentials out, sparing long model names. The response itself and its headers
  never reach the renderer. Copy includes the details.
- **A chat started in the background** with Ctrl/Cmd+Enter (`createThread` in `store/inbox-chat.ts`).
- **The MDE MCP:** a thread an agent started (a new thread with `spawnedBy`, created in the last two minutes, with the
  calling thread's title) and a terminal pane an agent opened (`openForAgent` in `store/inbox-terminal.ts`), which
  says when its command waits for approval. `list_projects` changes nothing, so it shows none, and `show_view` is drawn
  in the chat itself.
- **An action that failed** (`notifyActionError` in `lib/toasts.ts`): Regenerate title, Fork, Copy or a rename in the thread's
  inspector. These show even with toasts turned off, since the switch is about news from
  threads and the failure would otherwise go unseen. A title error goes when the thread's title changes after all.

A click on a toast goes there: it opens the thread (and reads it), or for a terminal brings the Inbox terminal into
view where it is, and focuses that pane. Each toast has a key, so a thread's
newer news takes the place of its older toast; at most four are on screen and the oldest goes first. A toast stays
6 s, or 10 s for Failed, a question, a permission, a command to approve or a failed action. The ring round its sign shows the time left
(a CSS animation whose `animationend` dismisses it); it stops while the pointer or keyboard is on the toasts and while
MDE is not the focused window, so news is not missed by looking away. Esc or the X dismisses one.
The pure rules are in `lib/toasts.ts`, the list in
`store/toasts.ts`, one card in `components/ToastCard.tsx` and the window's corner in `components/Toaster.tsx` (mounted
in `App`); the setting is the `toasts` field of `mde.alert-settings`.

A card has the title first, then what happened in the words and weights of the thread list's states, and the project. A
failed action's reason is shown below in full rather than cut to a line. The edge is see-through and the shadow small, as
a menu's: the toasts' window on the desktop cuts whatever goes further than its 16 px round the cards
(`.mde-toast-slot` in `index.css`; `drop-shadow()` takes a standard deviation, not a blur radius, and a test holds it).

**Details in toasts** (Settings → Notifications, on by default; the `toastDetails` field) adds what a thread's news is
about, and buttons (`lib/toast-details.ts`). The toast is shown at once; the details are read from the thread's OpenCode
through `chat:messages` or `chat:requests` and unfold when they arrive, or never when they cannot be read. They live on the
toast in the store, in memory, and go with it. Off, nothing is read and the card is only its title and what happened.

- **Done:** the start of the last turn's reply as plain text (`shared/reply-preview.ts`, as in the thread list's preview),
  the files it changed with their lines, and how long it took. The counts are left out when the turn's start is not in the
  page read. **Failed:** the error, up to three lines.
- **A permission:** the command, or the kind of action and what it is for, with the subagent that asks, and the tool
  reviewer's reason or the request's own explanation. **Reject** is always there. **Allow once** only when
  `allowableFromToast` says so: at most three things asked for, 200 characters and five lines in all, no hidden characters,
  readable, and not a high risk to the reviewer. Such text is never cut on the card. Anything else has **Open thread**
  instead. There is no Always allow, whose reach needs explaining.
- **A question:** when it is a single one with at most three short options (or yes/no), a button for each. **Open thread**
  is there too, for typing an answer; other questions have only that.
- **Answering:** all buttons but Reject and Open thread are off for a second after the card came or anything under it
  changed (`TOAST_HOLD_MS`, `toastsBelow`), so that a click on its way elsewhere answers nothing. An approval carries the
  request's `revision`, and main refuses it for one that changed or is gone; the toast then says so and offers the thread instead. After an answer it
  says which for about a second, then goes, or shows the next request if the thread waits for more. A request answered
  elsewhere takes its toast away.

#### Toasts outside MDE

On Windows, a toast that comes while MDE is not the window in use (another window is, or MDE is minimized) is drawn
in the bottom-right corner of the primary display's work area, above every other window, where Windows puts its own
notifications. Settings → Notifications → **Toasts outside MDE** turns this off (on by default; the `desktopToasts`
field of `mde.alert-settings`). Nothing is installed or registered for it, so it works from the unzipped folder.

- **One store, two places.** Each toast gets a `surface` when it is shown (`setToastSurface` in `store/toasts.ts`,
  chosen by `lib/desktop-toasts.ts`): `desktop` while the main window is not focused, by the main process's
  `focus`/`blur` (`window:focus-changed`), not `document.hasFocus()`, which a page of the MDE browser also takes.
  The window's `Toaster` draws only the `app` ones. When MDE is the window in use again, the ones still on the
  desktop come into it and start their time again (`bringIntoApp`); one already playing its way out finishes there.
  A toast that came while MDE was in use stays in it.
- **The window** (`src/main/desktop-toasts.ts` for the rules, `toast-window.ts` for Electron): frameless,
  transparent, `focusable: false` (on Windows `WS_EX_NOACTIVATE`, so it never takes the keyboard from what the
  person types in), `skipTaskbar`, always on top at the `screen-saver` level, and a fixed 372 × 960 (less on a smaller screen) so cards slide in
  and out without the window resizing under them. It is made for the first toast, shown with `showInactive`, hidden
  260 ms after the last card has gone, kept for the next ones, and destroyed with the main window (a hidden window
  left over would keep MDE from quitting). It lets clicks through (`setIgnoreMouseEvents(true)`)
  except while the pointer is on the cards. Its page only reports where those are (`toast-window:region`); main compares
  that with the system's pointer position every 40 ms while toasts are up. Electron's forwarded mouse moves are not used for
  it: once the window takes clicks, Windows sends it a `WM_MOUSELEAVE`, and a page that believes that lets the click through.
  The window must keep Electron's `backgroundThrottling`. Without it, Electron 45 hides Chromium's inner window (`Chrome Legacy
  Window`, which takes the clicks) with the toasts and does not show it with the next ones; clicks then reach the outer window,
  which Windows may not activate, and are dropped (`MA_NOACTIVATEANDEAT`), while hovering goes on working.
- **The page** (`toasts.html`, `toasts.tsx`, `components/DesktopToaster.tsx`) draws the same `ToastCard`. It reads the theme from the storage it shares with the main window
  and follows a change through the `storage` event. The main window's page sends the desktop toasts without their
  actions (`desktop-toasts:update`); a click goes back through the main process, which first tells the page
  (`desktop-toast:opened`, which runs the toast's action and dismisses it) and then restores, shows and focuses
  the MDE window. A button on a card goes the same way (`toast-window:answer` with the toast's and the button's ID, then
  `desktop-toast:answered`) but leaves MDE where it is; the answer is sent by the main window's page. Windows can refuse a background app
  the focus (`SetForegroundWindow`) and only flash its taskbar button, so MDE is also raised, which is never refused: topmost
  for the moment it asks for the focus, then an ordinary window again, which stays in front.
- **Time.** A desktop toast's time runs while MDE is in the background (unlike in the window, where that is when it
  stops), stops while the pointer is on the toasts, and stops while the person is away: every 2 s while toasts are
  up, `powerMonitor.getSystemIdleState(60)` says `idle` or `locked`.

Not on macOS or Linux: macOS has notifications of its own for an app bundle, and the click-through window was only made
for Windows.

### To Do

To Do is a view of the Inbox's right-hand sidebar (`components/todo/`, state in `store/todo-panel.ts`), so it stays beside
the conversation. Where there is no Inbox project or no usable Inbox, `BareSidebar` shows it in the same frame. It has
projects, chosen from the menu in its title, and one list of to-dos in each; a to-do has a title and a Markdown
description. A To Do project is separate from the Inbox's projects, but one with the same name (`todoFolder`) lends it its
icon and is where threads started from its to-dos run.

**The list.** What is in progress is at the top in cards, and what is to do in rows below, in the order they are dragged
into (also from one part to the other). The field above adds a to-do at the top of To do. A click on a to-do opens it in
place, one at a time, with its title and description edited where they stand and saved by themselves half a second after
the last key, on closing and on leaving (`use-todo-edit.ts`); opening one without changing it saves nothing, though the
editor writes Markdown its own way. The circle finishes a to-do: it is crossed out, leaves after a moment, and for 6 s Undo
takes it back to where it was. A row ends in one slot of a fixed width (`.todo-slot`): it has the mark of a description, and
while the row is pointed at or has the keyboard, the button that sets the to-do in progress. Nothing in a row may take room
only while it is pointed at, or a title wraps and the rows below move under the pointer. Everything finished is behind the **Done** line at the foot, by day for this week and by
folded months before (`todoDoneGroups`), from `doneAt`, or from `updatedAt` for a task finished before that was kept.

**Keys.** With the keyboard in To Do (`inTodo`, `[data-todo-panel]`), Ctrl+N goes to the field and Ctrl+F searches titles
and descriptions, finished ones too; the Inbox leaves both alone then. Up and Down go through the list, Escape closes the
open to-do, then the search or Done, and Ctrl+Enter in a description closes its to-do.

**Start a thread** puts the title and description into a new thread's message box (`openWithText` in
`store/inbox-drafts.ts`), to be read over and sent like any other. The to-do keeps the draft's ID, so choosing it again
opens the same draft, until it is sent; then it keeps the thread's (`linkTodoThread`), moves to In progress and shows how
the thread is getting on. A thread removed from the Inbox is simply not shown.

**Stored shape.** The three columns (`todo`, `in-progress`, `done`, in `shared/todo.ts`), a project's shorthand and the
tasks' numbers are from when To Do was a board. The last two are shown nowhere, but are still written: an older MDE drops
projects without them, and saves the file without their tasks.

### Clipboard

Terminal clipboard shortcuts use the normal system clipboard, including for WSL sessions on Windows.
`Ctrl+C` copies selected terminal text and remains the normal interrupt when there is no selection;
`Ctrl+Shift+C`, `Ctrl+Insert`, `Ctrl+V`, `Ctrl+Shift+V`, and `Shift+Insert` are also supported.
On macOS, use the corresponding `Command` shortcuts. OSC 52 clipboard sequences are accepted, so
copying a selection from the OpenCode TUI updates the system clipboard even while its mouse mode
is enabled. Right-clicking a terminal opens a menu with **Copy**, which copies the text that was selected
when the menu opened to the normal system clipboard (it is off while nothing is selected), and **Paste**,
which gives the terminal the keyboard and pastes the clipboard into it as Ctrl+V does. A program that
has asked for the mouse, such as a full-screen editor or the OpenCode TUI, gets the right-click instead,
and Shift+right-click opens the menu anyway. The Inbox's terminal, in the sidebar or floating, adds
**Send to current thread**, which hands the selection to the thread that is open in the Inbox (it is off
when no thread is open), and **Send to new thread**, which opens the new-thread page with the selection
as a quote in its box (or adds it to the page if that is open already). A chat thread takes the selection
as a quote above its message box, like a selection of the conversation sent with **Quote**; a terminal
thread has it pasted into its terminal, where it waits at the prompt unsent. Each open thread, and the
new-thread page, say how they take text in `src/renderer/lib/inbox-thread-input.ts`; text sent to the
new-thread page while it is still opening waits up to three seconds for it. The menu is drawn by the
shared `TerminalSurface`, and `TerminalSelectionActionsContext` is how a terminal offers more than Copy
and Paste.
Every paste into a terminal, by keyboard, menu or middle-click, is first checked by
`src/renderer/terminal/paste-review.ts`. Text with a line break, while the program in the terminal has not turned on
bracketed paste, is held in a box at the bottom of the pane, and so is text with control, invisible or text-direction
characters, always. The box shows the text line by line, at most 12 lines and 1,200 characters, with each such
character marked, says why it was held, and pastes it only on **Paste**; **Cancel**, which has the focus, and Escape
drop it. If the program changed meanwhile and the text now carries a danger the box did not name (an editor quit
back to a shell that runs pasted lines), **Paste** shows the box again instead. A new paste replaces one that is still waiting. Recent bash (5.1 and later) and zsh turn bracketed paste on by default,
so multiline text pasted at their prompt goes straight through.
On Linux, left-dragged text also becomes the desktop's separate PRIMARY selection, which middle-click
pastes without changing the normal clipboard. WSL terminals on Windows provide the same middle-click
workflow within MDE using an in-app transient selection, and so do terminals on macOS; native Windows
terminals do not.

### Files and drag and drop

Native Windows previews and copied attachments share the pinned-handle reader in
`src/main/files/windows-read.ts`. A fixed no-profile PowerShell/.NET helper holds each ancestor
without write/delete sharing, rejects unresolved reparse points and reads from the verified final handle.
Paths are environment data, not script source. Calls use the worker process launcher, two process
slots, a 15-second timeout and bounded output; unsafe/unavailable native verification fails closed.
This avoids reopening Windows pathnames after containment validation. Linux uses descriptor-path
verification; macOS pathname rechecks still require stronger containment.


The renderer keeps a cache of the 12 most recent roots. Even with Files closed,
the open thread's or project's folder preloads its first level. Opening Files restores
cached rows, expanded folders and scroll position. On opening, returning to the window or expanding
a folder, listings older than five seconds refresh in place. Refresh bypasses the age check.
Concurrent requests for the same listing share one read. A failed refresh leaves the previous
entries visible with a warning. A new active file reveals its ancestor chain. The toolbar filter
matches names in loaded directories only and shows their ancestors without changing expansion.
Home and End move to the first and last visible rows. Escape closes the filter.

Drag a file or folder from the Files tree on the right into any terminal to paste its full path.
A floating preview follows the drag, and the receiving terminal highlights where the path will land.
Paths use the source tree’s root, which the main process resolves from the thread's or project's ID.

Files can also be dragged from Finder, Explorer, or another file manager into any terminal pane. In a
normal shell MDE inserts shell-escaped paths without submitting them. In an alternate-screen
terminal agent, MDE pastes each target-side path separately so agents that support image paths can
create their native attachments immediately. Terminals on a Mac accept files from its filesystem;
WSL terminals on Windows translate accessible host paths into the active distro and explain why paths
cannot be reached there. File drops do not copy file contents or stage clipboard image bytes.

Open a Markdown file from the Files tree to preview it, or switch to Source to read its code.
The preview is a centered column by default; the width control beside Preview and Source makes it fill the
whole page instead, and the choice is remembered for every file.
Source (any file shown as code, and Markdown in Source) wraps long lines at the viewer's width instead of scrolling
sideways; the wrap button in the header turns that off and on, and the choice is remembered for every file
(`mde.code-viewer-wrap`, CodeMirror's `lineWrapping`).
Right-clicking rendered Markdown or a source preview offers **Copy** and **Select all**.
Copy uses the selected text; Select all selects the file contents without the viewer toolbar or
surrounding app. Source selections cover the full document, including lines outside the viewport.
Copy uses the existing main-process clipboard channel and shows a message if the clipboard write fails.
Ctrl+F (Cmd+F on a Mac) anywhere in the file viewer opens a search bar over the top right of the file
(`FileFindBar`), in the rendered Markdown and in the source alike; text selected on one line becomes the query.
Enter and Shift+Enter step through the matches, Escape closes it, and the query stays across Preview and Source
and reloads. The search ignores case. Each view hands the bar a `FileFinder` (`lib/file-find.ts`): the Markdown
preview searches the drawn text and paints it with the Custom Highlight API, like the find in a thread (so Markdown
markers do not count, and the labels of Mermaid diagrams are found), while the source view searches CodeMirror's whole document, lines not drawn included, and
marks only the matches in view (`lib/code-find.ts`). CodeMirror's own search panel stays in the read-only
`CodeViewer`s that have no such bar (the OpenCode config source).
Middle-click in the Files tree retains both the current file and the new file in tabs for that root.
Ordinary clicks reuse one preview slot per root. Selecting another open file leaves that slot
unchanged, so the next ordinary click on a new file replaces the same preview even when it is in the background.
The tab strip appears with two or more files. Click a tab to switch, or close it with its × or a
middle-click. Tabs live in memory only. Only the active file is rendered and it is read again on selection.
The preview header matches the Files sidebar title height. Markdown width and source wrapping are
to the left of Preview and Source, keeping the view switch in place.

Escape closes the active tab (the viewer on the last tab) when the search bar or a dialog or menu does not take it first, and not while a text
field or a terminal outside the viewer has the focus. Ctrl+W (Cmd+W) closes it too. The window menu would close the
window on that key before the page sees it, so the viewer tells the main process while it is open
(`file-viewer:open`), and the main process then takes the key in `before-input-event` and sends `file-viewer:close`
(`src/main/file-viewer-key.ts`); with no viewer open, Ctrl+W still closes the window.
In the Inbox a file can also stand beside the conversation instead of over it. The viewer's header has
**Open beside the chat** (and, once there, **Expand over the chat**); a middle-click on a file in the Files tree
or on a file chip in a reply opens it beside the chat straight away, and the tree's
right-click menu on a file offers **Open** and **Open beside the chat**. Where the viewer stands is kept per Inbox
root (`besideFiles` in the workspace store, beside `openFiles`): opening another file from the tree, a chip or
Ctrl+P keeps it there, and closing it forgets it, so the next plain click opens over the conversation again. Beside
the chat the viewer is a column at the right of the conversation area (`components/inbox/BesideFilePane.tsx`), its
header as tall as the Files sidebar's; dragging the column's left edge (or the arrow keys, Home and End on it; a
double-click resets it) sets its share of the area, between 20% and 80%, kept in the window's settings
(`mde.inbox-beside-file-share`), and neither side gets narrower than 280 px while the area has room for both. The
conversation stays mounted in the same place either way. The floating sidebar card lies over the file column
there, and the conversation then makes no way for it. Beside the chat, Escape closes the viewer only when pressed
in it, F9 leaves it open, and what opens over the conversation (a diff, a Git graph) covers both as before.
The file viewer covers the terminal view while terminals stay mounted at their existing size.
The terminal view has its own stacking context so resize handles and pane overlays stay beneath the viewer.
Fenced `mermaid` blocks render with selectable text and follow the application's color theme.
Wide diagrams scroll horizontally to keep their labels readable. Diagram HTML labels, interactive links,
configuration directives, and frontmatter are disabled. Diagrams are limited to 16,000 characters
and 200 edges; invalid or oversized diagrams show their source instead.
LaTeX math renders in the same read-only Markdown (assistant replies and reasoning, Markdown previews; not the
editable To Do description) with KaTeX (`src/renderer/lib/math-markdown.ts`): `$…$` and `\(…\)` inline, and
`$$…$$` or `\[…\]` on lines of their own as display math. Models write these without being told, so no
instructions are added to prompts. A dollar is also money, so `$…$` is math only as in Pandoc: no space after
the opening `$` or before the closing one, no digit right after the closing one, all on one line ("$5 and $10"
stays text). Code spans and code blocks stay code. KaTeX runs with `trust: false` (no `\href`, `\url`,
`\includegraphics` or HTML commands), `maxSize` 20, `maxExpand` 500, a fresh macro table per formula and a
4,000-character limit; a formula it cannot read shows as its source in monospace with the reason as a tooltip.
Display math scrolls horizontally when wider than the reply. KaTeX's fonts and CSS are bundled; nothing loads
from the network.
In an Inbox chat, a web (http/https) link carries a globe icon before it, so a click that opens the browser
is seen coming. A file of the thread's folder that a reply or its reasoning names, as inline code (`src/a.ts`,
`src/a.ts:12`) or as a link (relative, absolute under the folder, `file://`, or `#L12`), becomes an inline file
link: no box and no code font, the name in the accent and a touch bolder after a small icon for its kind (`fileKind`:
code in the accent, data files amber, pictures green, text and the rest gray, as the Files tree tints them), and a
soft accent wash on hover. The decoration splits it into pieces: the folders it was written with (`.chat-file-dir`),
the name, and a line it points at (`:12`, muted). The folders show only with **Full file paths** (Settings → Inbox →
Replies, `mde.inbox-full-file-paths`, off by default, set on the reply as `data-full-paths`); otherwise they take no
room (`font-size: 0`) but stay text, so a copy has the path as written, and the tooltip names the whole path.
Clicking it, or Enter on it, opens the file in the file viewer (at its top: the viewer has no line jump). `src/renderer/lib/chat-file-links.ts` reads the written path, and a ProseMirror decoration marks it only
once the file is found, by listing the folder it would be in through the same `files:list` channel as the Files
tree (one listing per folder, kept 10 seconds). Folders, paths outside the thread's folder or climbing out of it,
and bare words without an extension stay as written. A thread whose worktree was deleted shows no chips. The
read-only preview keeps `file://` and `C:\…` link targets so they can be chips; a click on a link that is not
http(s) never leaves MDE.

## Git

Each terminal header shows a compact chip with the branch and tracked line changes for its current
directory. Changes without line counts, including untracked entries and binary changes, show a
changed-entry count, and a clean checkout shows the branch alone. Commits ahead, the worktree root
and the clean state are in the chip's tooltip. In a pane narrower than 22rem the chip shrinks to the
branch icon, plus a dot when there are changes, so the title keeps its room. Clicking the chip lays
the checkout's Git graph over the session's terminals (`TerminalGitGraph`), the same view as the
Inbox's (see **Inbox changes**), and clicking it again, Escape or the close button hides it; the
terminals stay mounted beneath it. It shows the folder the terminal is in when it opens (the
terminal cannot change folder while the graph covers it). It is read again when the chip's summary
changes, which a commit made in another pane does, and it closes when the pane closes, the tab or
session changes, or a file is opened over the terminals. Its dashed row lists the uncommitted
files (`git:changes`, the Inbox Changes reader for the terminal's checkout), and choosing one opens
its diff (`git:change-diff`, which, like `inbox:change-diff`, accepts only a path still in Git
status) in the graph's own panel, as in the Inbox; its header goes back to the terminals. The Inbox terminal's panes (in the sidebar or floating) have the same chip,
and their graph is laid over the conversation instead, by `components/inbox/InboxTerminalGitGraph.tsx`
(mounted in `App.tsx` with the Inbox's other overlays): only one of it, the thread's own graph and a
diff under review is open at a time, the one opened last, and it closes when its pane closes or the
Inbox is left. Queries run from the checkout root, so a terminal inside
a subfolder still summarizes the whole repository. Changing directory clears the old metadata. The
session sidebar shows the launch directory and environment; it has no Git view or Git polling.

MDE polls terminal metadata every ten seconds, on directory changes and on window focus through
`src/main/git.ts`, using read-only native, Windows and WSL commands. It never overlaps a header’s
refreshes. The Inbox’s worktrees create and remove a worktree on request through a separate runner.
Every Git process goes through a shared pool of three slots (`src/main/spawn-limiter.ts`), where
polled readers queue behind requests such as opening an Inbox diff.

In WSL, what costs is the round trip, not Git: every `wsl.exe` that is started takes about 100 ms,
while the Git command it runs in the distro takes a few milliseconds. So the commands of one reading
(the Git chip, an Inbox thread's changes, a diff, the Git graph, a commit) travel together
(`src/main/git-batch.ts`): one `wsl.exe` starts one bash script in the distro, which finds the
checkout root, reads `HEAD`, probes the filter drivers and then runs the commands one after the
other, each with the same safety options and environment as a single command. Every value is a
positional argument of the script, and the results come back separated by a boundary that is random
for each batch. A reading takes a second round trip only when its second question depends on the
first answer: the line counts of untracked files, and the diff of an untracked or renamed file.
Commands that would not fit on one Windows command line are spread over several round trips.
Natively the same steps run as separate processes (`runGitCheckoutBatch` in `src/main/git.ts`), so
both paths ask Git the same questions. A terminal's folder is likewise resolved and checked to be a
directory in one round trip (`canonicalWslDirectory`), without a login shell. Listing a folder of the
file tree still costs one `wsl.exe` each; a helper process that stays running in the distro would
remove that cost and is noted in `git-batch.ts` as the next step.

Git and `wsl.exe` processes are started on a worker thread (`src/main/exec-host.ts`), not on the main
thread. Starting a process is a blocking call, and on Windows it occasionally takes over 100 ms (about
one launch in eight on the machine this was measured on, whatever the executable, options or console).
The main thread also runs the window-drag loop and relays terminal input and output, so each slow
launch used to freeze dragging and terminal output; with a refresh every few seconds that was a
stall roughly every five seconds. A CPU profile of the main process showed every one of those stalls
was a single `spawn` call. On the worker, the same 120 launches caused no main-thread stall over
40 ms. The launcher has the same callback shape as `child_process.execFile`; other callers still use
that directly, because they run rarely.

Because those queries run without you asking for them, MDE treats the folder as untrusted input.
Every Git call disables hooks, fsmonitor, credential helpers, submodule recursion/diffs and automatic
maintenance. Diff commands also disable external diff/textconv. Native calls and direct WSL
`/usr/bin/env ... git` argv set an empty `GIT_ALLOW_PROTOCOL` and `GIT_NO_LAZY_FETCH=1`, so missing
objects fail rather than being fetched; explicit per-protocol allow settings cannot enable a remote.

Before status, diff or a converting worktree operation, the runner reads effective filter **key
names**, including info-selected drivers, global/system config, conditional includes and per-worktree
config. It empties clean/smudge/process commands with bounded per-invocation overrides. The list is
not cached, and errors fail closed. `GIT_CONFIG` is unset to prevent a different config file being
used only for that probe. Reads compare unfiltered content, so filter-transformed files can appear
changed compared with a normal terminal Git query. These subprocess checks do not make concurrent
malicious config replacement atomic; filesystem trust remains a separate limit.

Worktree creation first uses `worktree add --no-checkout`, then a guarded `reset --hard` in the new
worktree. That ensures branch-conditional includes are inspected for the actual checkout branch.
Built-in text/eol/ident conversion remains available. A selected configured external filter causes
checkout to fail without running the filter, and the fresh worktree/branch is cleaned up. The user
can create a filter-dependent worktree in a terminal, then add its folder to Inbox. Normal removal
also inspects the target worktree's filter configuration and refuses rather than running a needed
clean filter; failed-start cleanup can force-remove the fresh, unused worktree. Mutations retain
the two-minute timeout; read commands retain ten seconds.

**Fetch** in the Inbox Git graph is the one exception to the denied network, and it runs only when
the person presses it (`git:fetch`, a thread or terminal ID). It runs `git fetch --all --prune
--no-recurse-submodules` from the checkout root through its own runner (`createGitFetchRunner`),
with a two-minute timeout. That runner still disables hooks, fsmonitor, askpass prompts, submodules
and automatic maintenance, and allows only the `file`, `git`, `http`, `https` and `ssh` protocols,
so `ext::` and other remote helpers stay denied. It does not clear the credential helper or the SSH
command, so the person's own Git setup (Git Credential Manager, an SSH agent) can sign in. Before
fetching, main lists the configuration with its scopes and refuses when the repository's own
configuration (its `.git/config`, files that includes, or a worktree's) sets a credential helper,
`core.sshCommand`, `core.gitProxy` or a remote's `uploadpack`, `receivepack` or `vcs`: those name
programs Git would start, and a repository can come from anyone. The refusal names the settings and
suggests fetching in a terminal. Git cannot prompt (`GIT_TERMINAL_PROMPT=0`), so a remote that needs
a password nothing supplies fails with Git's message. The message shown is Git's `fatal:`/`error:`
lines, with credentials written into a URL and control characters removed.

The new-thread branch picker uses only repository detection, symbolic HEAD and `for-each-ref`;
it no longer scans status/diffs. Local and already cached remote-tracking branches remain listed
with missing blobs and without remote access. The picker does not refresh remote branches; a fetch
from the Git graph does.

Regression evidence and platform limits are in
[`docs/security.md`](security.md#git-execution-boundary).

## WSL

- On Windows, `src/main/windows-executable.ts` resolves WSL to the canonical
  absolute executable under the Windows installation directory. Short-lived
  queries, PTYs and OpenCode service discovery share this resolver and an explicit host
  working directory; WSL's `--cd` selects the Linux working directory separately.
  Lookup is lazy and missing WSL never prevents native terminals from opening.
- Short-lived `wsl.exe` queries and path conversions go through `runWslCommand()` in
  `src/main/wsl/distros.ts`, which sets `WSL_UTF8=1`.
- WSL sessions launch the distro user's configured login shell, with an optional per-session
  override. MDE uses `wsl.exe -e` and a non-interactive `/bin/sh` bootstrap to preserve exact
  argument and environment handling; the visible terminal is the configured shell. MDE never uses
  `wsl.exe --`: `--` hands the rest of the command line to the distro's default shell, which
  re-parses it and mangles anything containing quotes, `$`, or `;`. The login shell is required
  because nvm/mise/bun/asdf put their shims on `PATH` from the login profile.
- A macOS app started from the Dock inherits no locale, and a shell in the "C" locale counts each
  byte of a prompt's non-ASCII symbol (Starship, Oh My Zsh) as a column, so zsh redrew the line in
  the wrong place after Tab and left a stale copy of the command on screen. When none of `LC_ALL`,
  `LC_CTYPE` and `LANG` is set, native macOS terminals get `LANG` from the app's locale
  (`de-DE` → `de_DE.UTF-8`, `src/main/pty/locale.ts`), or `en_US.UTF-8` when that locale does not
  exist, as Terminal.app and VS Code do.
- The per-terminal Open in VS Code and File Explorer buttons follow the terminal's current
  directory. They become available once the shell reports it through OSC 7. MDE installs
  process-local prompt hooks for Bash, Zsh, and Fish; other custom shells need to emit OSC 7
  themselves. Native terminals initially report their launch directory, including a restored folder.
- Choosing a WSL Inbox folder on Windows opens MDE's folder browser (`WslFolderBrowser`, backed
  by `path:list-wsl-directories` in `src/main/wsl/browse.ts`). Inbox folders and runtime terminal
  directories use the target's own path format. `wslpath` is used when translating dropped paths
  or revealing a folder in Explorer.
- The OpenCode configuration editor finds the distro's configuration folder with its login shell
  (`OPENCODE_CONFIG_DIR`, else `XDG_CONFIG_HOME`, else `~/.config`) and reads and writes the file
  through `\\wsl.localhost\<distro>\...`; links are resolved with `realpath` inside the distro.

### WSL resource meter

Settings → Appearance → **WSL resource meter** (Windows only, off by default, saved with the local
terminal settings) puts WSL's CPU and memory use at the foot of the thread list, between the tools and Settings
(`WslResourceMeter`): the processor load as a percentage over the memory in use, each of which turns amber from 75%
and red from 90%. In a wider list the two stand side by side, and in one narrower than about 250 px they have a row of their
own over the tools. Clicking it opens a panel with the load over the last two
minutes, one bar for each logical processor, and memory and swap. With no distro running it reads
"WSL idle".

The numbers come from `/proc/stat` and `/proc/meminfo` inside a distro (`src/main/wsl/resources.ts`).
All WSL 2 distros run in one virtual machine, so they describe WSL as a whole, whichever distro they
are read in. A load is the difference between two readings, so the first reading has memory only.
Memory in use is `MemTotal − MemAvailable`, which leaves out caches Linux can give back; Task Manager's
figure for WSL includes them and is usually higher.

Because every `wsl.exe` costs about 100 ms, there is no process for each reading. While the meter is
mounted, the main process keeps one `wsl.exe` running a fixed `sh` loop that writes a reading every two
seconds, and sends each one to the window (`wsl:resources`). The renderer starts and stops it
(`wsl:resources-watch`) by mounting and unmounting the meter; it also stops when the page reloads, the
window closes or MDE quits, and the loop ends by itself once its output is closed. The loop is only
started in a distro that is already running (`wsl.exe --list --running`), so the meter never starts WSL;
with none running the main process looks again every ten seconds. While the loop runs it counts as
activity in the distro, so WSL does not shut down for being idle as long as the meter is shown.

Native Windows shells also resolve before PTY creation: the default PowerShell
and built-in PowerShell/cmd aliases use system locations. Custom Windows shells,
including PowerShell 7, need a full drive-qualified `.exe`/`.com` path; ambiguous
bare names fail with a configuration error. Native shells still start in the
home directory unless a terminal launch supplies its current folder. Linux shell overrides and agent commands inside WSL retain
their existing target-shell behavior.

## Upgrade notes

### Electron 45

MDE moved from Electron 43 (Chromium 150) to Electron 45.4.1 (Chromium 156), which brings Chromium's connection
allowlist that the MDE browser uses to block WebRTC. Electron 44 dropped macOS 12, so MDE now needs macOS 13 or
later. `node-abi` is pinned through `overrides` to a release that knows Electron 45, so `@electron/rebuild` can build
`node-pty`. Under `--ozone-platform=headless` (used only for headless checks), Electron 45 crashes when a window is
made with `titleBarOverlay`; real X11 and Wayland do not, so headless checks have to leave the overlay out.

### Removed terminal launcher

Ctrl+N (Cmd+N on the Mac) no longer opens a launcher for a new shell, OpenCode, Codex or Claude pane;
the key now reaches the program in the terminal like any other. Split a pane with the split controls
instead. The Agents section of Settings and its per-agent executable and argument fields are gone.
Their stored `agents` entry in `mde.terminal-settings` is ignored and not migrated. The one
setting the Inbox still needs, the command that starts OpenCode, moved to Settings → OpenCode →
Executable and starts again as `opencode`; set it there if you had changed it.

### Removed OpenCode status integration

MDE no longer installs or runs an OpenCode status plugin, tracks terminal agents, or requests
Dock/taskbar attention and sound. Inbox status uses the OpenCode API.
Previously installed `plugins/mde-status/` directories (or the older `plugins/mde-status.js` file)
can be removed from each target's OpenCode configuration after closing old MDE terminals.
The unused `opencode-tui.json` and `opencode-notifications.json` files in MDE's user-data directory
are removed when MDE moves its data into the database. Old `mde-opencode` temporary snapshots are no
longer read or written, and are not removed automatically.

### Removing previously installed Codex hooks

Codex hook reporting has been removed, and so has the terminal launcher that started Codex (see
**Removed terminal launcher** above).

Previously installed hooks are not removed automatically. Restart MDE after upgrading; new
terminals no longer receive the `MDE_CODEX_STATUS_*` environment variables, so the old MDE hook
does not report status. To remove the unused hooks, repeat these steps in each WSL distro where
you installed them:

1. Close MDE and the Codex terminals that were launched before the upgrade.
2. Locate the Codex configuration directory: use the configured `$CODEX_HOME` if set, otherwise
   `~/.codex`. Back up its `hooks.json` before editing it.
3. In `hooks.json`, remove only command handlers whose `command` contains
   `mde-codex-status-hook-v1`. Preserve unrelated handlers, event groups, and configuration.
   A group containing both MDE and other handlers must retain the other handlers; remove a group
   only if removing the MDE handlers leaves it empty.
4. Check that `hooks/mde-status.sh` in the same directory contains the
   `mde-codex-status-hook-v1` marker, then delete that MDE-owned script.

The old `codex-status.json` in MDE's user-data directory is ignored, and removed when MDE moves its
data into the database. After closing the old terminals, the unused `/tmp/mde-codex` runtime snapshots in the
affected distro can also be deleted. Codex itself and unrelated Codex configuration remain intact.

### Pictures

MDE shows pictures in the Inbox conversation, in the message box and in the file viewer, and opens any of them in one
full-window image viewer. Nothing is fetched from the web for it, and no instruction is added to what the agent is told.

- **Where pictures come from.** A conversation's pictures are of three kinds, each drawn at its own weight so a thread
  does not fill up with them. Pictures the person **sent** are tiles 120 pixels high above their bubble, as wide as the
  picture's shape asks (at most 300); files that are not pictures stay in the bubble as quiet chips. Pictures a tool
  **gave the agent** (the read tool on a picture file, a screenshot, an MCP tool's image) are small thumbnails at the end
  of the tool's line, and of a folded run of steps; the pointer resting on one shows it larger (`ImagePeek`), a click
  opens the viewer. Pictures a reply **shows** with Markdown `![alt](path)` are cards in the reply: one alone at up to
  36rem wide and 22rem high, two to four of a paragraph of nothing but pictures side by side at one height, and more
  than four folded behind "+N" on the fourth (all of them are still in the viewer). A reply that names a picture file
  of the folder without showing it (`assets/icon.png` in code or a link) keeps the file chip, with a picture icon; the
  pointer on it shows the picture and a click opens the viewer (a middle click still opens the file beside the
  conversation).
- **Tool pictures.** OpenCode 2.5 gives a tool's pictures in the part's `state.content` as
  `{ type: 'file', uri, mime, name }`: the `uri` holds the picture as a `data:` URL (the read tool re-encodes it as JPEG)
  and, for a read file, the name is its absolute path. `parse.ts` turns each picture (at most 12 per part) into a
  `ChatToolImage` with its place in the output, name, path, size and a preview, and drops the bytes; the text output
  still says `[file <name>]`.
- **Previews and full pictures.** Previews are made in the main process (`previewAttachment` in `main/index.ts`): at most
  320 pixels a side, PNG, or JPEG when a busy PNG would pass 180,000 characters, only of a picture whose header gives a
  size within 50 million pixels. They are remembered in memory by the picture's bytes (`main/image-previews.ts`, at most
  16 million characters), because an open conversation is read again for every step of the agent and decoding its
  pictures each time held up the main process. The full picture is read only when it is opened: `chat.image` reads one message again
  with `session.message.get` and takes the picture at its place (a sent file's place among the message's files, which
  its attachment ID ends with, or a tool picture's place in its output), or a draft's saved copy; `files.image` reads a
  picture of the folder. Both answer raw bytes, checked by `checkImage` (`main/image-size.ts`): the kind from the bytes
  (PNG, JPEG, GIF, WebP, BMP or SVG, whatever the file is called), at most 20 MiB, and for a raster picture a size from
  its header within the 50-million-pixel budget, since the renderer decodes every pixel too. `files.image` reads with
  the viewer's containment checks (the same WSL script, with a 20 MiB buffer, and the command-folder reader for sandbox
  threads).
- **In the renderer.** `lib/image-cache.ts` turns the bytes into a `blob:` URL (the CSP's `img-src` allows `blob:`) and
  keeps the 48 last used, keyed by where each picture is from, so a tile, its hover preview and the viewer share one
  copy; the file viewer's reload lets go of its copy. An SVG is always drawn as an `<img>`, which runs none of its
  scripts and loads nothing it points at.
- **Web pictures.** `![alt](https://…)` is never loaded: MDE would tell the server when the reply was read, and an
  address can carry data out. The reply shows a card with the address and **Open in browser**, which hands it to the
  system browser (`openInSystemBrowser`, with the main process's URL check). A path outside the folder, a file that is
  not there or not a picture says so in a card of its own. Before this, the Markdown kept only the alt text.
- **The viewer** (`components/images/ImageViewer.tsx`, store `store/image-viewer.ts`) opens over the whole window: a
  capsule with the picture's name, file, size and bytes, and where it came from ("You · 14:28",
  "Agent · 14:30"), which closes the viewer and scrolls to that message; position ("4 of 7"); zoom out, Fit or the
  percentage, zoom in, Copy (drawn through a canvas to PNG and handed to `clipboard.writeImage`, which the main process
  checks and writes with Electron's `clipboard.write`), open the file in MDE, close. A filmstrip at the bottom holds every
  picture of the thread (`threadImages` in `lib/chat-images.ts`), grouped by the person's messages and the agent's
  turns, each picture file once. Keys: Left and Right step, Home and End go to the first and last, 0 fits, 1 shows the
  picture at its own size, + and − zoom by steps; the wheel zooms around the pointer, a drag pans, a double click
  zooms in or back out, Ctrl+C copies and Escape closes. The pictures either side are loaded ahead.
- **The Images view.** The header counts the thread's pictures (the image mark) when it has any; the count opens a peek
  of them as tiles grouped like the filmstrip (`InboxImages`), which can be pinned into the right-hand sidebar as the
  other views can (`images` among the pinnable views). A tile opens the viewer there.
- **The file viewer** shows a picture instead of "Binary file" (`ImageFileView`): Fit or 100%, a checkerboard, dark or
  light background (kept in the window's settings), the size, kind and bytes, Copy and **Full screen**. Left and Right open the
  folder's other pictures in the tree's order and Space opens the viewer with them; the tree keeps its file icons.

### Inbox attachments and drafts

Both composers accept multiple files through the paperclip's native chooser, clipboard image
paste, external file drops, and Files-sidebar drops; while files are dragged over the box it shows a drop target. The
files sit in a tray above the text (`ComposerAttachments`): pictures as 64-pixel tiles, whose larger preview shows under
the pointer and which Space or a click opens in the image viewer, other files as quiet chips with their extension and
size. × or Delete removes a file, and a tile or chip dragged onto another changes the order (the draft's `order`
action), which is the order they are sent in. Messages can contain attachments without text. The renderer
reads only browser-provided File objects; source-tree reads remain in the main process with the
same real-path containment checks as the viewer. Binary attachment reads have a separate 20 MiB
limit and do not enlarge the text viewer's limit.

`InboxDraftStore` serializes mutations and keeps the drafts in memory; the `draft` table has a copy of
them that is written at a few moments only, and `attachment` the bytes of their files. A change that is not
typing (a file added or removed, a draft sent, moved or deleted, a quote put above the text) writes it
at once. Typing does not: text is written when a draft is opened or looked at again (the `load` and
`flush` draft actions), when the main window loses focus, before MDE quits, and once typing has
paused for five seconds (`DRAFT_IDLE_SAVE_MS`). A crash can therefore lose the last few seconds of
typing. A write that fails is never an error for the change that caused it: the draft stays marked
as unsaved, the failure is logged once, and the next of those moments, or the five-second timer, writes
it again. Only a file that cannot be written is refused, since its bytes are held nowhere else. A draft
that becomes a thread's keeps its row, which gets the new key, so its files are not copied again. Drafts
belong to a thread (`thread:<id>`) or are a new thread not yet started (`draft:drf_<uuid>`), and
survive restart. Native create/send requests carry attachment IDs and a draft revision; a create
also names the draft it starts from (`draftId`). The main process validates ownership, sends copied
contents as OpenCode native data-URL files, and clears only the submitted revision after acceptance.
A created session whose initial prompt fails retains the draft on that session for retry.

A new thread's draft also records the folder it was written for, how it would start (`choice`: the
agent, the model and a worktree `{ base, branch? }`) and when it last changed, which is what the
sidebar's Drafts section lists by. Every change to it (`text`, `prepend`, `add`, `tree`) carries
`folderId` and the main process refuses one without it; the page adds its current `choice` to every
request once the agent and model are known, and a change that names none leaves the stored one alone
(the page does not know them yet when it first loads). `load` and `flush` with a `folderId` or a
`choice` update an existing draft (`InboxDraftStore.setMeta`), which is how the page keeps a draft
when its folder is changed or something else is picked, and never create one. A `choice` replaces
the stored one as a whole, so leaving a worktree takes it away; one that does not read back as an
agent id, model and worktree on load is dropped without losing the draft. `chat:drafts` returns
`{ drafts, threads }`: `drafts` holds only what a row shows (id, folder, the first 300 characters of
the text, the file count and first file name, the choice, the time), never the attachments, and
`threads` the ids of the threads in the Inbox with an unsent message, for the Draft chip. A
new-thread draft that holds nothing (no text, no files) is not kept, and startup drops any. The
renderer's `store/inbox-drafts.ts` holds the list and `page`, the draft the new-thread page edits:
a fresh id (`drf_<uuid>`, saved only once something is typed) that is replaced when the page is
left or New thread is chosen on it, so what was typed stays behind as a draft, and the draft taken
from the list while `opened`. The list is read when the sidebar opens and whenever the page is left,
a draft is opened or deleted, and when another thread is opened (the chip then moves); an answer
that arrives after a newer request is dropped. Before
drafts were listed, a folder had one draft of its own (`folder:<id>`); startup turns each into a
new-thread draft, so nothing typed earlier is lost. Removing a folder does not delete its drafts.
Reverting an Inbox thread to a message adds that message's text to the top of the thread's draft in
the same store.

Prompt bodies and prompt/message-list responses allow 32 MiB; other transport limits stay the
same. Oversized history pages retry the same cursor with successively smaller page sizes down
to one message. Main-process parsing discards full file data before IPC, returning filename,
MIME, size, the picture's own size and bounded raster thumbnails (320 pixels per side, at most 180,000 URL characters,
JPEG when a PNG would be larger; see **Pictures**). A thumbnail is made only of a picture whose header gives a size of
at most 50 million pixels
(`main/image-size.ts`), read before decoding, since a small file can claim enough pixels to need gigabytes
once decoded.
Copies are removed on send, attachment removal, and owner deletion, with startup orphan cleanup.
Limits are 10 files / 20 MiB per draft and 200 MiB across saved attachments. Folders are rejected;
unsupported file contents are handled by OpenCode and the selected model.
