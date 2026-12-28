import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const lockPath = join(root, 'package-lock.json')
const outputPath = join(root, 'THIRD_PARTY_NOTICES.md')
const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
const packages = lock.packages ?? {}
const rootPackage = packages[''] ?? {}
const themeCreditsPath = join(root, 'scripts', 'theme-credits.json')
const themeLicenseDirectory = join(root, 'scripts', 'license-overrides')
const supplementalLicenseFiles = {
  'node_modules/react-remove-scroll-bar': [{
    name: 'upstream/LICENSE',
    path: join(root, 'scripts', 'license-overrides', 'react-remove-scroll-bar-LICENSE'),
  }],
}

// electron-vite bundles these renderer libraries into the shipped JavaScript
// and CSS. They remain devDependencies so electron-builder does not also copy
// their complete package trees into app.asar, but their runtime dependency
// closures still require attribution.
export const bundledRendererDependencies = [
  '@codemirror/commands',
  '@codemirror/lang-cpp',
  '@codemirror/lang-css',
  '@codemirror/lang-go',
  '@codemirror/lang-html',
  '@codemirror/lang-java',
  '@codemirror/lang-javascript',
  '@codemirror/lang-json',
  '@codemirror/lang-markdown',
  '@codemirror/lang-python',
  '@codemirror/lang-rust',
  '@codemirror/lang-sql',
  '@codemirror/lang-xml',
  '@codemirror/lang-yaml',
  '@codemirror/language',
  '@codemirror/legacy-modes',
  '@codemirror/search',
  '@codemirror/state',
  '@codemirror/view',
  '@lezer/highlight',
  '@radix-ui/react-alert-dialog',
  '@radix-ui/react-context-menu',
  '@radix-ui/react-dialog',
  '@radix-ui/react-label',
  '@radix-ui/react-radio-group',
  '@radix-ui/react-select',
  '@radix-ui/react-slot',
  '@tiptap/extension-list',
  '@tiptap/extension-code-block',
  '@tiptap/extension-table',
  '@tiptap/markdown',
  '@tiptap/react',
  '@tiptap/starter-kit',
  '@xterm/addon-fit',
  '@xterm/addon-webgl',
  '@xterm/xterm',
  'class-variance-authority',
  'clsx',
  'dompurify',
  'lucide-react',
  'mermaid',
  'react',
  'react-dom',
  'tailwind-merge',
  'zustand',
]

// electron-vite also bundles devDependencies into the main-process script (only `dependencies` are left
// external), so a library used there needs attribution in the same way.
export const bundledMainDependencies = [
  'jsonc-parser',
]

function packageName(packagePath, metadata) {
  if (typeof metadata.name === 'string' && metadata.name) return metadata.name
  const marker = '/node_modules/'
  const index = packagePath.lastIndexOf(marker)
  return index >= 0 ? packagePath.slice(index + marker.length) : packagePath.replace(/^node_modules\//, '')
}

function packageDirectory(packagePath) {
  return join(root, packagePath)
}

function repositoryUrl(metadata) {
  const repository = metadata.repository
  if (typeof repository === 'string') return repository
  if (repository && typeof repository.url === 'string') return repository.url
  if (typeof metadata.homepage === 'string') return metadata.homepage
  if (typeof metadata.resolved === 'string') return metadata.resolved
  return 'Not declared in package metadata'
}

function licenseFiles(packagePath) {
  const directory = packageDirectory(packagePath)
  if (!existsSync(directory)) return supplementalLicenseFiles[packagePath] ?? []

  const files = []
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue
      const path = join(current, entry.name)
      if (entry.isDirectory()) {
        visit(path)
      } else if (entry.isFile() && /^(license|notice)(?:[._-].*)?$/i.test(entry.name)) {
        files.push({ name: relative(directory, path).replaceAll('\\', '/'), path })
      }
    }
  }
  visit(directory)
  files.push(...(supplementalLicenseFiles[packagePath] ?? []))
  return files.sort((a, b) => a.name.localeCompare(b.name))
}

function isPlatformConditioned(metadata) {
  return metadata.optional === true && (metadata.os || metadata.cpu)
}

function dependencyPath(packagePath, dependencyName, packageMetadata = packages) {
  let ancestor = packagePath
  while (true) {
    const candidate = ancestor
      ? `${ancestor}/node_modules/${dependencyName}`
      : `node_modules/${dependencyName}`
    if (packageMetadata[candidate]) return candidate

    const marker = ancestor.lastIndexOf('/node_modules/')
    if (marker >= 0) {
      ancestor = ancestor.slice(0, marker)
    } else if (ancestor.startsWith('node_modules/')) {
      ancestor = ''
    } else {
      return null
    }
  }
}

export function dependencyClosure(rootNames, packageMetadata = packages) {
  const selected = new Set()
  const pending = rootNames.map((name) => ({ name, parentPath: '' }))

  while (pending.length > 0) {
    const dependency = pending.shift()
    const packagePath = dependencyPath(
      dependency.parentPath,
      dependency.name,
      packageMetadata,
    )
    if (!packagePath || selected.has(packagePath)) continue
    selected.add(packagePath)

    const metadata = packageMetadata[packagePath]
    for (const name of Object.keys(metadata.dependencies ?? {})) {
      pending.push({ name, parentPath: packagePath })
    }
  }
  return selected
}

export function attributedPackagePaths(packageMetadata = packages) {
  const selected = new Set(
    Object.entries(packageMetadata)
      .filter(([packagePath, metadata]) => packagePath !== '' && !metadata.dev)
      .map(([packagePath]) => packagePath),
  )
  for (const packagePath of dependencyClosure([...bundledRendererDependencies, ...bundledMainDependencies], packageMetadata)) {
    selected.add(packagePath)
  }
  return selected
}

function packageEntries() {
  const attributed = attributedPackagePaths()
  return Object.entries(packages)
    .filter(([packagePath]) => attributed.has(packagePath))
    .map(([packagePath, metadata]) => ({
      packagePath,
      metadata,
      name: packageName(packagePath, metadata),
      version: typeof metadata.version === 'string' ? metadata.version : 'unknown',
      license: typeof metadata.license === 'string' ? metadata.license : 'Not declared',
      repository: repositoryUrl(metadata),
      // Platform-specific optional packages (e.g. esbuild/rollup native binaries)
      // are only present on disk for whichever OS ran npm ci, which would make
      // the rendered notice text differ by host platform. Skip embedding their
      // license file text so output is identical on Linux and Windows; they
      // still appear in the inventory table above from lockfile metadata alone.
      files: isPlatformConditioned(metadata) ? [] : licenseFiles(packagePath)
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version) || a.packagePath.localeCompare(b.packagePath))
}

function directDependencyNames() {
  return new Set([
    ...Object.keys(rootPackage.dependencies ?? {}),
    ...bundledRendererDependencies,
    ...bundledMainDependencies,
  ])
}

function markdownCell(value) {
  return String(value).replaceAll('|', '\\|').replaceAll('\n', ' ')
}

function noticeText(entries) {
  const groups = new Map()
  for (const entry of entries) {
    for (const file of entry.files) {
      const text = readFileSync(file.path, 'utf8').replaceAll('\r\n', '\n').trim()
      if (!text) continue
      const hash = createHash('sha256').update(text).digest('hex')
      const group = groups.get(hash) ?? { text, files: [], packages: [] }
      group.files.push(`${entry.packagePath}/${file.name}`)
      group.packages.push(`${entry.name}@${entry.version}`)
      groups.set(hash, group)
    }
  }
  return [...groups.values()].sort((a, b) => a.packages[0].localeCompare(b.packages[0]))
}

/** The color themes MDE adapted from other projects, and the originals it made itself: `scripts/theme-credits.json`. */
export function loadThemeCredits() {
  return JSON.parse(readFileSync(themeCreditsPath, 'utf8'))
}

function themeNoticeLines() {
  const credits = loadThemeCredits()
  const names = (themes) => {
    const labels = themes.map((theme) => theme.label)
    return labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}` : labels.join('')
  }
  const lines = [
    '## Color themes',
    '',
    `The ${names(credits.original)} themes are original to MDE and are licensed with it under the MIT License in \`LICENSE\`.`,
    'The other themes adapt the color palettes of the projects below, which publish them under the MIT License. MDE uses only their color values, no code or other assets. It is not affiliated with them or endorsed by them; their names only say where a palette comes from. Each license text is reproduced exactly as the project publishes it.',
    '',
    '| Theme | Adapted from | Source | License |',
    '| --- | --- | --- | --- |'
  ]
  for (const source of credits.sources) {
    for (const theme of source.themes) {
      lines.push(`| ${markdownCell(theme.label)} | ${markdownCell(source.name)} | ${markdownCell(source.url)} | ${markdownCell(source.license)} |`)
    }
  }
  for (const source of credits.sources) {
    const text = readFileSync(join(themeLicenseDirectory, source.licenseFile), 'utf8').replaceAll('\r\n', '\n').trim()
    lines.push('', `### ${source.name}`, '')
    lines.push(`Themes: ${names(source.themes)}`, '', `Source: ${source.url}`, '', `What MDE changed: ${source.changes}`, '')
    lines.push('~~~text', text, '~~~')
  }
  return lines
}

/** The sandbox's helpers (`sandbox/proxy`) are a Go program built with the standard library only; its binary carries the Go runtime. */
function goNoticeLines() {
  const text = readFileSync(join(themeLicenseDirectory, 'go-LICENSE'), 'utf8').replace(/\r\n/g, '\n').trimEnd()
  return [
    '## Go',
    '',
    'The helpers of a sandbox’s gate shipped with MDE (`sandbox-proxy/<arch>/mde-sandbox-proxy`, built from `sandbox/proxy`) are written in Go and use only its standard library, which is compiled into the binary. Source: https://go.dev/',
    '',
    '~~~text',
    text,
    '~~~',
  ]
}

/** The gate (`sandbox/gate`) is linked with the Ada run-time library and the C library. */
function gateNoticeLines() {
  const text = (file) => readFileSync(join(themeLicenseDirectory, file), 'utf8').replace(/\r\n/g, '\n').trimEnd()
  return [
    '## GNAT run-time library and GNU C library',
    '',
    'The sandbox gate shipped with MDE (`sandbox-proxy/<arch>/mde-sandbox-gate`, built from `sandbox/gate`) contains parts of two libraries, as Debian 13 builds them:',
    '',
    '- the GNAT run-time library of GCC 14 (https://gcc.gnu.org/), under the GNU General Public License version 3 with the GCC Runtime Library Exception below, which permits this use;',
    '- the GNU C Library (https://www.gnu.org/software/libc/), under the GNU Lesser General Public License version 2.1 below.',
    '',
    'Their source is at https://sources.debian.org/src/gcc-14/ and https://sources.debian.org/src/glibc/. The source of the gate is in MDE’s repository. To link it with another version of these libraries, change `sandbox/gate/compiler.Dockerfile` and run `npm run sandbox-proxy`.',
    '',
    '~~~text',
    text('gcc-runtime-exception'),
    '~~~',
    '',
    '~~~text',
    text('LGPL-2.1'),
    '~~~',
  ]
}

export function renderThirdPartyNotices() {
  const entries = packageEntries()
  const direct = directDependencyNames()
  const notices = noticeText(entries)
  const lines = [
    '# Third-party notices',
    '',
    'MDE first-party source, documentation, scripts, and branding are licensed under the MIT License in `LICENSE`.',
    'This file records third-party packages resolved by `package-lock.json`. Those packages are not relicensed by MDE and remain under their respective licenses.',
    '',
    'The packaged application also includes Electron and Chromium legal files generated by electron-builder:',
    '',
    '- `LICENSE.electron.txt`',
    '- `LICENSES.chromium.html`',
    '',
    'The OpenCode executable is an external dependency and is not bundled or relicensed by MDE.',
    '',
    'The `react-remove-scroll-bar@2.3.8` npm tarball declares MIT but omits its license file. Its notice text below is preserved from the upstream repository license at `https://github.com/theKashey/react-remove-scroll-bar/blob/master/LICENSE`.',
    '',
    '## Local voice helper',
    '',
    'transcribe.cpp (fcdf11ce), its bundled dependencies and miniaudio 0.11.23. Model weights are supplied by the user.',
    '',
    ...['LICENSE', 'THIRD-PARTY-LICENSES.md', 'miniaudio.txt'].map((file) => readFileSync(join(root, 'scripts/license-overrides/voice', file), 'utf8').replaceAll('\r\n', '\n').trim()),
    '',
    ...themeNoticeLines(),
    '',
    ...goNoticeLines(),
    '',
    ...gateNoticeLines(),
    '',
    '## Locked package inventory',
    '',
    `Generated from \`package-lock.json\` by \`npm run licenses\`. ${entries.length} shipped package entries are listed, including production dependencies and libraries bundled into the renderer assets and the main-process script. Build-time-only dependencies are excluded.`,
    '',
    '| Package | Version | Direct dependency | Declared license | Source |',
    '| --- | --- | --- | --- | --- |'
  ]

  for (const entry of entries) {
    lines.push(
      `| \`${markdownCell(entry.name)}\` | \`${markdownCell(entry.version)}\` | ${direct.has(entry.name) ? 'yes' : 'no'} | ${markdownCell(entry.license)} | ${markdownCell(entry.repository)} |`
    )
  }

  lines.push('', '## Package-provided license and notice text', '')
  lines.push(
    'The sections below preserve distinct `LICENSE*` and `NOTICE*` files found in the installed package trees. The package inventory above identifies which packages each text belongs to.'
  )

  for (const [index, notice] of notices.entries()) {
    lines.push('', `### Notice text ${index + 1}`, '', `Packages: ${notice.packages.map((name) => `\`${name}\``).join(', ')}`, '')
    lines.push('Files:', '', ...notice.files.map((file) => `- \`${file}\``), '')
    lines.push('~~~text', notice.text, '~~~')
  }

  return `${lines.join('\n')}\n`
}

export function generateThirdPartyNotices({ check = false } = {}) {
  const entryCount = packageEntries().length
  const rendered = renderThirdPartyNotices()
  if (check) {
    const current = existsSync(outputPath) ? readFileSync(outputPath, 'utf8') : ''
    // Windows checkouts may use CRLF; line endings do not change attribution.
    if (current.replaceAll('\r\n', '\n') !== rendered) {
      console.error('THIRD_PARTY_NOTICES.md is out of date. Run `npm run licenses` and commit the result.')
      process.exitCode = 1
    }
  } else {
    writeFileSync(outputPath, rendered)
    console.log(`Wrote ${relative(root, outputPath)} from ${entryCount} shipped package entries.`)
  }
  return { entryCount, rendered }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : null
if (invokedPath === fileURLToPath(import.meta.url)) {
  generateThirdPartyNotices({ check: process.argv.includes('--check') })
}
