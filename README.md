# mde

Cross-platform desktop app for working with coding agents, with first-class WSL support on Windows.

The Inbox starts and continues OpenCode conversations as chats, through OpenCode's API, with the project's files,
Git changes and Markdown and Mermaid preview beside them. A terminal with tabs and split panes is one key away, with
Git changes in each pane's header, and To Do (F7) keeps a list for each of your projects in the sidebar, where a to-do
can start a thread. **Needs you**, below it, lists every thread that asks something, failed or finished, over all projects;
short questions and permissions can be answered there. The **chief of staff**, above the thread list, is one thread that reads
all the others and tells you what needs you, what runs and what came out of it. It can propose new threads and messages, which start or are sent only once you
approve them, and it writes to you when they are done, when a thread waits long or failed, and in the morning.
**Live view** (F8, or the last button under the thread list) shows all agents at work at once, as a scene. In Storm
every thread is a cloud and every tool call a bolt of lightning; in Night City threads are towers that grow with what is
done. The clapperboard button changes the scene; click a thread's name to open it.
To run something again and again, pick a schedule from the calendar menu under the new-thread message box
(every hour, every day at 9:00, weekdays, or your own): sending then saves an automation that starts a new
thread each time, while MDE is open; a run missed while it was closed is made up once. The calendar-clock
button under the thread list shows what runs when and how each run went, and is where you make, change, pause and
delete them.
Add, rename, remove and give icons to the folders threads start in from Projects (the folder button
beside the Inbox settings); the icon shows beside each project's threads. On macOS and in WSL,
Settings → OpenCode → Edit configuration changes OpenCode's own configuration file: permission rules,
custom OpenAI-compatible providers and disabled providers, and Settings → MDE MCP → Install
lets agents start new Inbox threads themselves (`tools.mde.create_thread`) and open panes in the Inbox
terminal (`tools.mde.open_terminal`, for example to run a dev server; commands wait for your approval unless
you choose otherwise there), read an Inbox terminal pane you put into a message (hold Ctrl+Shift and drag
the pane into the message box; `tools.mde.read_terminal`), and show you charts, tables and small dashboards
in the chat (`tools.mde.show_view`, drawn by MDE from data, never code). See
[`docs/architecture.md`](docs/architecture.md) for how each part behaves.

Settings → Notifications plays a sound and flashes the taskbar button when an Inbox thread is done, needs
input or fails; on Windows the button is also coloured red, yellow or green with a count until you return, and on macOS the
Dock icon shows the count. Toasts tell of the same news in the corner of MDE; on Windows, while MDE is in the
background, they show in the corner of the screen above other windows. They show how a reply starts, and a permission or
a short question can be answered from the toast; Settings → Notifications → Details in toasts turns that off.
It needs nothing installed.

Enable the MDE browser in Settings → Browser to add the Browser tab to the Inbox sidebar. It opens the web app
you are working on (for example `localhost:5173`) beside the conversation, with developer tools. It opens only
local addresses and the hosts you allow (it asks first, with a button to open the address in your system browser
instead). Right-click any link in MDE to open it in either browser; Settings → Browser chooses which one a left
click uses and lists the allowed hosts.

The terminal has tabs, each with its own split panes. In the Inbox it can sit in the sidebar, in a panel below the
conversation, or drop down over the window: the switch in its header moves it, and the Terminal icon at the window's right edge or F11
shows and hides it.

On Windows, choose the Inbox sidebar terminal's WSL distribution from Settings → Terminal →
Inbox sidebar terminal. Apply restarts its panes when the distribution changes; the choice is remembered.

Build terminal layouts by holding Ctrl and clicking + on a pane’s left, right, top or bottom edge.
Drag dividers to resize; closing a pane expands its sibling and preserves the rest of the layout.
A terminal's header shows the current
branch and change counts. On Windows, terminals run in WSL. Each terminal
remembers its own last reported folder across app restarts. Restored shells fall back
to the user’s home directory if their saved folder is unavailable.

## Local voice dictation

In **Settings → Voice**, choose **Import local file**, select a trusted speech model and enable
dictation. Start with [Parakeet Unified English Q8_0](https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf/tree/main)
for English. For other languages, Settings also links to Whisper and Qwen3 ASR. You can transfer a compatible
file offline. MDE reads the selected file in place. **Forget** removes the reference and leaves the
file alone. No account, model download service or CUDA installation is required.

In an Inbox message box, click the microphone or press **Ctrl+Shift+M** (every shortcut
can be changed in **Settings → Keyboard shortcuts**).
Repeat to stop, or press Escape to discard. Recording continues while MDE is minimized or another
application is in front. In hold-to-record mode, switching away stops and transcribes it.
The recording icon in the system tray or menu bar lets you show MDE or discard the recording.
Suspending or locking the computer discards it when the OS reports the event. On Linux, lock
detection and tray visibility depend on the desktop.
With a GPU, models that stream (such as Parakeet Unified English) show the words while you speak.
Recordings stop automatically just before five minutes.
Settings offers a second shortcut, hold-to-record mode, input selection and hardware preferences.
**Hardware acceleration** shows whether the build includes GPU support, whether a compatible device
was detected and the backend used for the last successful transcription in this session.

For development, run `node scripts/build-voice.cjs` once before using dictation. Packaging runs it
automatically. Use Git, CMake 3.24+, a C++17 toolchain and, on Linux or Windows, the Vulkan SDK
(including glslc and SPIRV-Headers). On Ubuntu install `build-essential cmake git libvulkan-dev glslc spirv-headers`.
Windows can use Visual Studio’s bundled CMake. Local Windows `--dir` builds use CPU dictation
when the Vulkan SDK is absent. See [Windows prerequisites](docs/windows-release.md#voice-build-dependencies).
Apple Silicon builds use Metal via Xcode. Set `MDE_VOICE_CPU_ONLY=1` for builds without GPU support.
The first build fetches pinned native source dependencies from GitHub. No models are bundled.

## Removing the old OpenCode plugin

Close MDE and OpenCode, then delete `~/.config/opencode/plugins/mde-status/` and
the older `~/.config/opencode/plugins/mde-status.js`, if present. On macOS, use
`$OPENCODE_CONFIG_DIR/plugins/` if configured, otherwise `$XDG_CONFIG_HOME/opencode/plugins/`
if configured. On Windows, repeat inside each WSL distro where you installed the plugin.
Restart MDE and OpenCode afterward.

## Requirements

- Node 22.22.2+, or Node 24.15+ (the locked test dependencies require these versions)
- Windows 11, or Windows 10 version 1903 (build 18362) or newer, or Linux (X11 or Wayland)
  or macOS 13 or newer on Apple Silicon
  - Packaged Windows builds ship only `node-pty`'s ConPTY backend; the winpty fallback
    older releases would need is deliberately excluded.
- A C/C++ toolchain, because `node-pty` is a native module and is rebuilt against the
  Electron ABI by `@electron/rebuild` from `postinstall`:
  - Windows: Visual Studio Build Tools with the "Desktop development with C++" workload
  - Debian/Ubuntu: `build-essential python3`
  - macOS: Xcode Command Line Tools (`xcode-select --install`) and Python 3
- Linux only, to *run* Electron: `libnss3 libnspr4 libasound2t64` (`libasound2` on older
  releases). Without them the Electron binary fails with
  `error while loading shared libraries: libnspr4.so`.
- Opening a WSL session in VS Code requires Windows VS Code with the Remote - WSL extension
  installed locally. MDE uses VS Code's registered remote URI, so the `code` command does not
  need to be on PATH.

### Sandboxes (optional)

Sandbox threads run only in WSL on Windows for now (not on macOS). They need Docker Engine in the WSL distro
with your user in the `docker` group, and a Linux OpenCode there. Building MDE builds the sandbox's gate and
helpers (`npm run sandbox-proxy`), which needs Docker on the building computer; set `MDE_SKIP_SANDBOX_PROXY=1`
to build without them (this also deletes binaries left from an earlier build, so none are packaged). CI checks
the helpers and the live sandbox in separate Linux jobs. To repeat them locally, run `go vet ./...` and `go test
-race -count=1 ./...` in `sandbox/proxy`. From the repository root, run `npm run sandbox-proxy` and then
`MDE_SANDBOX_LIVE=1 npx --no-install vitest run test/sandbox-live.test.ts` with Docker Engine and Linux
OpenCode available. The live tests use a local model fixture.

The sandbox's gate, the only part with a network, is written in SPARK (`sandbox/gate`), so that its rules are
proved and not only tested. `npm run gate` repeats the proof, tests the gate from outside and checks that the
proof notices mistakes made on purpose. It needs Docker on x86-64 Linux, downloads about 1 GB of tools the first
time and takes about 8 minutes on 20 cores; `npm run gate -- test` runs only the tests, in under a minute. What
is promised, and how it is checked, is in [`docs/sandbox-verification.md`](docs/sandbox-verification.md).

New sandboxes use the model list in Settings. When you join an existing sandbox, the picker shows its own
configured models for providers still available through the broker. To replace that list for all its threads,
open **Sandboxes**, select the sandbox and choose **Update models from Settings**. A stopped sandbox stays
stopped. Updating a running one restarts its agent and interrupts active tasks and terminals.

For company tool settings, create an image recipe in **Settings → Sandboxes**. Add configuration files such
as `/home/agent/.gitconfig`, `/home/agent/.cargo/config.toml` or `/home/agent/.gradle/gradle.properties`
to point tools at internal repositories. Allow the required hosts in the sandbox network rules. Keep company
proxy credentials in MDE’s upstream proxy settings. Recipe files and environment variables become part of the image.

For more complex setup, build a trusted Debian or Ubuntu base with your own Dockerfile on the same Docker
daemon, for example `docker build -t team-tools:v1 .`. Use `team-tools:v1` as the recipe’s base image and
select the recipe when creating a sandbox. Use a new tag after rebuilding so MDE builds a fresh image.

**Bring back** can recover work even if OpenCode cannot start. It uses Docker, the saved sandbox image and
the workspace volume. A stopped sandbox stays stopped. If the destination branch is in use, you can choose
a new branch or cancel. Both choices keep the sandbox. Check the recovered files before deleting it.

Keep MDE open for sandbox network access. The sandbox's gate closes outbound connections if MDE stops confirming
the network rules for 30 seconds. MDE reconnects to running gates on startup. Sandboxes made before the
gate can no longer be started: bring back their changes, then delete them.

## Development

```sh
npm install     # also runs electron-rebuild for node-pty
npm run dev     # electron-vite dev server + Electron, with its own data (docs/architecture.md, Development data)
npm test        # unit tests for the pure launch/path/parse/validation functions
npm run typecheck
```

Contributor rules (code style, versioning, commit checks) are in [`AGENTS.md`](AGENTS.md).

## Packaging

```sh
npm run build             # license check, typecheck, bundle, package, then audit the output
npm run build:win         # Windows ZIP    -> dist/mde-<version>-win.zip
npm run build:win:dir     # Windows app    -> dist/win-unpacked/mde.exe (no ZIP)
npm run build:mac         # macOS ARM64 DMG -> dist/mde-<version>-arm64.dmg (never publishes)
npm run build:linux       # AppImage + deb  -> dist/mde-<version>.AppImage, .deb
# On macOS, npm run build produces a local ARM64 app, DMG + ZIP.
```

Mac builds place the app in `dist/mac-arm64/mde.app` and use an explicit ad-hoc
signature for local builds. Distribution with Developer ID signing and
notarization requires overriding `mac.identity` and supplying release credentials
and configuration. The Mac
package includes only the rebuilt PTY binding and spawn helper outside `app.asar`,
with compiler debug paths stripped before signing.
WSL-specific actions remain Windows-only.

Cross-building for Windows from Linux is not supported; build on Windows, or from WSL with
`npm run build:win:remote` (add `-- --dir` to skip the ZIP while testing locally). Release steps,
the Windows staging details and verification are in
[`docs/windows-release.md`](docs/windows-release.md).

### Checks and release builds with GitHub Actions

The [CI workflow](.github/workflows/ci.yml) runs on every push and pull request: license
notices, typecheck and the test suite on Linux, the test suite on native Windows, and the
dependency audit as its own job. It builds nothing.

The [Sandbox gate workflow](.github/workflows/gate.yml) runs `npm run gate` when something under `sandbox/` or its
scripts changed, and before every release. It also tests the gate on an ARM computer.

The [Build release draft workflow](.github/workflows/build-release.yml) is started by hand
and builds a release from the head of the default branch. It reads the version from
`package.json`, checks that `package-lock.json` (both fields) agrees and that the tag
`v<version>` is free, then builds Windows x64 on `windows-2025` and macOS ARM64 on `macos-15`
in parallel, using Node 24.21.0 and locked dependencies, while the proof of the sandbox's gate runs. Both jobs run the full test suite,
dependency audit, license checks, typechecking, compilation, packaging, and packaged-output
audit. Windows uses the existing `node-pty` prebuilds; macOS rebuilds the native module.
Packaging explicitly disables publishing.

The macOS job verifies the app signature, architecture, and disk image. The Windows
job extracts the ZIP, checks its required runtime files, and compares every file
against the audited unpacked package. Both produce SHA-256 checksums and upload
Actions artifacts retained for three days. A failed check prevents that job's upload.

For each release:

1. Merge the work to the default branch. The version in `package.json` and both version
   fields in `package-lock.json` change only for a release, in one commit, for example:

   ```sh
   npm version 0.1.15 --no-git-tag-version
   ```

   Add the version's sample database in the same commit, which later versions are tested against; the build fails
   without it:

   ```sh
   MDE_SAMPLE_DATABASE=1 npx vitest run test/released-databases.test.ts
   ```

2. Open **Actions → Build release draft → Run workflow** on the default branch. Nothing
   needs tagging by hand.
3. Check that all jobs succeed. After both builds pass, the final job creates the tag
   `v<version>` on the commit that was built, verifies the downloaded checksums and
   creates a draft GitHub Release for it, attaching the Windows ZIP, macOS DMG, both
   checksums, `LICENSE`, and `THIRD_PARTY_NOTICES.md`.
4. Open the draft under **Releases**, review the files and release notes, and test
   the extracted Windows ZIP as described in [`docs/windows-release.md`](docs/windows-release.md).
   Publish the release manually when ready. For Windows, extract the entire ZIP
   into its own folder and run `mde.exe`. For macOS, mount the DMG and drag MDE into
   Applications.

The workflow refuses to run on any other branch. It fails before building when the version
was already published, when its tag exists on a different commit, or when the three version
fields disagree. Raise the version for a new release; to rebuild one that is still a draft,
run the workflow again: it reuses the draft, replaces matching assets and keeps its release
notes. A published release is never modified. Runs share one concurrency group and each
platform build has a 30-minute timeout. The workflow file must be on the default branch
for **Run workflow** to appear. Tags made before this process (`0.0.x`, no `v`) stay as
they are.

The workflow uses pinned GitHub actions and read-only repository permissions for
builds. Only the final draft-release job receives `contents: write` and `actions: read`,
using the built-in `GITHUB_TOKEN`; no additional secret is needed. It never bumps
versions or publishes a release. Builds need no signing secrets: Windows remains
unsigned and macOS uses the existing ad-hoc signature without Developer ID signing
or notarization. Tests use fixtures and do not submit OpenCode prompts or invoke
models. Local `npm run build` on macOS still produces both DMG and ZIP.

## Licensing

MDE's first-party source, documentation, scripts, and branding are licensed under the MIT
License in `LICENSE`. Third-party packages remain under their own licenses; the complete
locked dependency inventory and available package license/notice text are recorded in
`THIRD_PARTY_NOTICES.md`. The same file credits the color themes that adapt other projects' palettes
(Catppuccin, GitHub Primer, Solarized, Gruvbox, Tokyo Night, Dracula, Nord, One Dark, T3 Code
and Visual Studio Code, all MIT) and reproduces their license texts.

Regenerate the notices after changing dependencies with:

```sh
npm run licenses
npm run licenses:check
```

Packaged builds include MDE's MIT license and third-party notices alongside Electron's
and Chromium's generated legal files. OpenCode is an external executable and is not
bundled or relicensed by MDE.

## Documentation

- [`docs/architecture.md`](docs/architecture.md) — process boundaries, terminals, WSL, Git, OpenCode
  integration, and upgrade notes
- [`docs/security.md`](docs/security.md) — IPC boundary and dependency security maintenance
- [`docs/sandbox-verification.md`](docs/sandbox-verification.md) — what is promised about a sandbox's network traffic, and how it is proved and tested
- [`docs/windows-release.md`](docs/windows-release.md) — Windows build, verification and publishing
- [`PRIVACY.md`](PRIVACY.md) — local data and network behavior
- [`AGENTS.md`](AGENTS.md) — repository guidelines for contributors and coding agents
