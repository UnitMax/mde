# Windows release checklist

MDE's Windows release is built on native Windows, either in GitHub Actions or from
WSL using Windows Node.js, so the packaged application contains the correct Windows
`node-pty` prebuilds. Cross-building from Linux is not supported; on native Windows,
run `npm run build:win` directly.

## Voice build dependencies

Install Git and the Visual Studio C++ desktop workload including **C++ CMake tools for Windows**.
The build looks for CMake on the Windows PATH, in its standalone installation and through
Visual Studio Installer's `vswhere`. A developer command prompt is optional.

Local `--dir` builds (including `npm run build:win:remote -- --dir`) automatically build just
the CPU helper when the SDK is unavailable. For GPU support or a full release build, install
the x64 Vulkan SDK (`winget install --id KhronosGroup.VulkanSDK`). The build checks `VULKAN_SDK`
in the Windows process, then the saved Windows user and machine settings. This works even if
WSL started before installation. Look for `Voice GPU build using Vulkan SDK` in the build log.
The release workflow verifies the SDK installer digest. Check both `resources/voice/cpu/voice.exe`
and `resources/voice/gpu/voice.exe` in the ZIP. Test local import with networking disabled and
dictate into the Inbox message box. Verify CPU fallback without a Vulkan driver, GPU mode
on a supported device and cancellation before insertion.

## Automated release builds

The [Build release draft workflow](../.github/workflows/build-release.yml) builds
Windows x64 natively on `windows-2025` alongside the macOS ARM64 DMG when it is run by
hand on the default branch. The version in `package.json` and both root version fields in
`package-lock.json` must agree; the tag `v<version>` is made by the workflow, on the
built commit, once both builds and the proof of the sandbox's gate pass.

A job on Linux builds the sandbox's gate and helpers for amd64 and arm64, and both platform jobs package those.
Another repeats the proof of the gate ([gate.yml](../.github/workflows/gate.yml)).
Both platform jobs run tests, the dependency audit, license checks, typechecking,
and the package audit with publishing explicitly disabled. The Windows job extracts
the ZIP and checks all files against the audited `win-unpacked` tree, including
the gate, the helpers and the required ConPTY files. After both builds and the proof succeed, a final job verifies their
checksums and attaches the ZIP, DMG, SHA-256 checksum files, `LICENSE`, and
`THIRD_PARTY_NOTICES.md` to one draft GitHub Release for that tag. It never publishes
it. Review the draft and complete the Windows behavior checks below before manually
publishing. See the [README](../README.md#checks-and-release-builds-with-github-actions) for the
release steps.

The voice helper takes most of the build time, so a release build keeps it in the GitHub Actions cache and the next one
uses it when `native/voice`, `scripts/build-voice.cjs` and the workflow file are unchanged. The build log says **Using the
voice helpers of an earlier build**; exactly the CPU and the GPU helper are taken, or the build stops. The compiler of the
runner is not part of the comparison. To compile again with a newer one, delete the `voice-…` entries under **Actions → Caches**.
GitHub also deletes an entry nobody used for a week. Only this workflow saves the helper, and only from the default branch.

Reruns replace matching assets in the existing draft while preserving its notes.
If the release is already published, the upload job fails without modifying it.
Actions artifacts are also available for three days; release attachments remain
with the draft beyond that artifact retention period.

## Build prerequisites

Node.js and Visual Studio Build Tools ("Desktop development with C++") must be installed on
Windows first (see Requirements in the README).

`npm run build:win:remote` rsyncs the repository to a staging directory under the Windows
temporary directory and runs the build there using native Windows npm/node with `node-pty`'s
Windows x64 prebuilt runtime. Set `MDE_WINDOWS_BUILD_DIR` to a Windows-format path to override
the default `%TEMP%\mde-winbuild`. Choose a new or empty directory. The helper writes a
`.mde-build-root` marker on first use and verifies it before syncing or cleaning on later builds.
If your existing staging folder predates the marker, close the packaged app and rename the
folder once, or point the override at a fresh directory. Keep the old folder until you have
checked its contents. Drive roots, home directories, the source checkout, and paths through
symlinks or junctions are refused. The staging `dist` is emptied before each run, so it only ever holds the
artifacts of the build you just made. The first build runs `npm ci`; later builds reuse the
Windows `node_modules` directory until the dependency or native build inputs change.
Before syncing, it builds the sandbox's gate and helpers (Linux binaries) in WSL, which needs Docker there;
the Windows build then uses those binaries and fails if they are missing or made from another source. Set `MDE_SKIP_SANDBOX_PROXY=1` to build without
sandboxes.

## Prepare the release

1. Close every running packaged MDE instance. Windows keeps Electron DLLs open
   and electron-builder cannot replace `dist/win-unpacked` while they are in use. With the MDE MCP installed
   from that build, OpenCode runs `mde.exe --mcp-bridge` processes from it; MDE stops them when it quits, but
   not when it crashed or was killed. `npm run build:win:remote` stops any that are left before it empties
   `dist`, and prints how many it stopped; OpenCode then shows the `mde` server as failed until MDE's MCP
   menu connects it or `opencode service restart` runs in WSL. For a build made another way, run that
   restart if the folder cannot be replaced.
2. Update `package.json` and `package-lock.json` to the same release version, and add its
   sample database (see the [README](../README.md#checks-and-release-builds-with-github-actions)).
3. Run `npm run audit:deps` against the full lockfile and resolve or document any
   advisories (see [`security.md`](security.md)).
4. Refresh and review the generated notices:

   ```bash
   npm run licenses
   git diff -- THIRD_PARTY_NOTICES.md
   ```

5. Run the release checks and build:

   ```bash
   npm test
   npm run typecheck
   npm run licenses:check
   npm run build:win:remote
   ```

The remote build reuses Windows dependencies when their fingerprint matches and
the required package files are present. It reinstalls them if Vite's build or
client entries are missing. To repair other damage to the cached installation,
run `npm run build:win:remote -- --force-deps` to force a clean `npm ci`.

The build produces exactly one artifact, `dist/mde-<version>-win.zip`, from the
`dist/win-unpacked` tree beside it. The staging `dist` is emptied first, so
nothing from an earlier build survives to be mistaken for this one. The command
runs the license and type checks again, packages the application, deletes
electron-builder metadata dumps containing absolute paths, scans every remaining
artifact for the build user's Linux, WSL, and Windows profile paths, and fails if
an unpacked file the package is not meant to ship is present:
electron-builder's `elevate.exe`, or `node-pty`'s `winpty-agent.exe` and
`winpty.dll`. The only unpacked `node-pty` files allowed are `conpty.node`,
`conpty.dll`, and `OpenConsole.exe`; its JavaScript stays in integrity-checked
`app.asar`. A nonzero exit code means the artifacts must not be published.

There is deliberately no installer and no portable executable. A portable NSIS
build re-extracts the whole application into `%TEMP%` and runs it from there on
every launch, which is the generic pattern behavioral heuristics are written
against, and an unsigned installer buys back little of that. A ZIP has no
self-extracting stub at all.

## Local testing without a ZIP

For local testing, close every packaged MDE instance using the staging directory,
then run:

```bash
npm run build:win:remote -- --dir
```

This creates only `dist/win-unpacked`, skipping ZIP compression while retaining
the license checks, type checks, application compilation, and package audit.
After the audit succeeds, the command prints the path to `mde.exe` using `%TEMP%` or `%MDE_WINDOWS_BUILD_DIR%`.
The staging `dist` is still emptied first, including any ZIP from an earlier run.

Repeat builds keep Windows TypeScript's incremental data in staging. When WSL uses
Docker, Go reuses its compiler cache under `node_modules/.cache/sandbox-proxy-go`
in the checkout. The gate's compiler is a Docker image that is built once. Both programs still build for
both architectures on every run.

Windows `--dir` builds reuse CPU and GPU voice helpers separately. Each cached
executable is checked against its stored digest and the current native sources,
CMake configuration, build script and tool settings. GPU builds also track the
Vulkan SDK path and timestamps of the shader compiler and import library. The
ZIP build always runs CMake. After an in-place compiler upgrade, use
`--dir --force-deps` once to clear the Windows native build cache.

To also reinstall the cached Windows dependencies, add `--force-deps`; the flags
can appear in either order. On native Windows, use `npm run build:win:dir`.
For a release, use the default ZIP build and verify the extracted archive below.

If the matching Windows dependencies are already installed, `npm run
build:win:remote -- --dir --offline` stages the current source and packages the
checksum-verified Electron ZIP from the Windows download cache. It fails if the cached
dependencies or Electron runtime are missing or out of date; `--force-deps` is
not available in this mode. Other packaging tools may still need their own caches.

## Verify Windows behavior

Extract `dist\mde-<version>-win.zip` into an empty folder and run `mde.exe` from
there. Testing the extracted archive rather than `dist\win-unpacked` in place is
deliberate: it is exactly what a user does, and it confirms the archive extracts
into something that runs.

Open two terminals, type a command, resize the window, and
close each terminal. This exercises the unpacked `node-pty` native module and the
bundled ConPTY files. Packaged builds carry no winpty fallback, so a terminal that
opens here proves the ConPTY path works on its own.

With several terminals open across tabs, quit MDE
and repeat a few times. Check that each terminal accepts input immediately after
opening and that MDE exits cleanly. The pinned `node-pty` 1.2.0-beta.18 includes
the [upstream fix](https://github.com/microsoft/node-pty/pull/922) for the
`remove_pty_baton` crash when several terminals exit together.

MDE does not fall back to Windows' inbox ConPTY when the bundled component cannot
start. A damaged or incomplete release therefore leaves its terminal unavailable;
re-extract a fresh release rather than attempting to bypass that protection.

Run the executable-lookup regression from the native Windows build directory
with a WSL distro installed:

```powershell
$env:MDE_WINDOWS_EXECUTABLE_INTEGRATION = '1'
npx vitest run test/windows-executable.integration.test.ts
Remove-Item Env:MDE_WINDOWS_EXECUTABLE_INTEGRATION
```

Optionally set `MDE_WSL_DISTRO` to select a particular installed distro. The
check compiles harmless sentinel executables in a fresh temporary directory,
puts that directory in both cwd and `PATH`, and verifies real WSL queries,
PowerShell and WSL ConPTY do not select the sentinels.
It restores cwd/environment and removes its fixtures. It does not access the
user's OpenCode sessions or type commands into the user's existing terminals.
Also start the extracted app from that fixture-style directory and verify
terminals work there.

Run the native containment regressions from the Windows build directory:

```powershell
npm test -- test/windows-contained-read.test.ts --maxWorkers=1
```

These use temporary directory junctions and need no administrator or symbolic-link privilege.
They verify the repeated ancestor-replacement attack is refused, normal/empty/oversized reads,
internal links and handle cleanup. Also open a native file preview and copy a file into an Inbox
draft in the packaged app. Native Windows reads require system PowerShell's Add-Type capability;
restricted language policies cause a safe read error, with no pathname fallback.

Confirm the packaged binary was hardened, from the build directory:

```powershell
npx electron-fuses read --app '.\dist\win-unpacked\mde.exe'
```

The listing must show `RunAsNode`, `EnableNodeOptionsEnvironmentVariable`, and
`EnableNodeCliInspectArguments` disabled, with `EnableCookieEncryption`,
`EnableEmbeddedAsarIntegrityValidation`, and `OnlyLoadAppFromAsar` enabled. If the
application refuses to start at all, suspect
`enableEmbeddedAsarIntegrityValidation` in `electron-builder.yml` first; the other
fuses cannot prevent startup.

Optionally verify the executable's signature in PowerShell:

```powershell
Get-AuthenticodeSignature '<extracted-folder>\mde.exe'
```

Releases are not code signed, so this reports `NotSigned`. Unsigned builds work
but commonly trigger Microsoft Defender SmartScreen.

## Publish

For automated builds, review the draft release created by the workflow, including
both platform packages and their checksum files. For a manual Windows build, upload
these three files to the matching GitHub release:

- `mde-<version>-win.zip`
- the repository `LICENSE`
- the generated `THIRD_PARTY_NOTICES.md`

Tell users to extract the archive into its own folder and run `mde.exe` from
there. Like Electron's and VS Code's Windows archives, this ZIP is flat: it has no
top-level directory, so extracting it in place scatters the application across the
current folder. Windows Explorer's "Extract All" and 7-Zip's "Extract to
<name>\" both create the folder by default. `mde.exe` cannot be run from inside
the archive.

Both notice files also ship inside the archive under `resources\`. Publishing
them beside it makes the licensing terms readable without downloading and
extracting the application. Do not upload `builder-debug.yml`,
`builder-effective-config.yaml`, an older artifact left in `dist`, or anything
from a build whose package audit failed.

## Known gaps

Windows releases are unsigned. Automated release builds attach a SHA-256 checksum
alongside the ZIP; this detects corruption but does not provide a code signature.
The `OriginalFilename` field of `mde.exe`'s version resource is also empty; electron-builder writes it
that way and setting it would mean rewriting the binary after its fuses and asar
integrity resource are already stamped. Both are accepted for now.
