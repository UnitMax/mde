// Builds the two programs of a sandbox as static Linux binaries for amd64 and arm64 into resources/sandbox-proxy/,
// which electron-builder ships:
//   mde-sandbox-gate    the only part with a network (sandbox/gate, SPARK); needs Docker, which has the compiler
//   mde-sandbox-proxy   the helpers around it (sandbox/proxy, Go standard library only)
//
// The helpers are built with `go` from PATH when there is one, otherwise with the official Go image. Neither build
// has a network: there are no dependencies to download.
//
// Set MDE_SKIP_SANDBOX_PROXY=1 to build MDE without them (sandboxes then say the proxy is missing); this also removes
// binaries left from an earlier build, so none are packaged.
// Set MDE_SANDBOX_PROXY_PREBUILT=1 to use binaries built elsewhere from the same source (Windows has no Docker for
// Linux programs of its own: a remote build makes them in WSL, a release in a job on Linux).
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileGate, hasDocker } from './sandbox-gate-compiler.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const source = join(root, 'sandbox', 'proxy')
const output = join(root, 'resources', 'sandbox-proxy')
// Go 1.25.14, Alpine 3.24. Review this multi-platform digest alongside the CI Go pin.
const GO_IMAGE = 'golang@sha256:1ae0735f00daffa3aaf1363a5184c0d2dc55c78e3db4ec70241cdac97bf84b59'
const ARCHES = ['amd64', 'arm64']
const PROGRAMS = ['mde-sandbox-gate', 'mde-sandbox-proxy']

if (process.env.MDE_SKIP_SANDBOX_PROXY === '1') {
  // electron-builder ships whatever is in the folder: binaries from an earlier build would go out unseen.
  rmSync(output, { recursive: true, force: true })
  console.log('sandbox proxy: skipped (MDE_SKIP_SANDBOX_PROXY=1), removed any earlier binaries')
  process.exit(0)
}

/** What the binaries are made from. Line ends do not count: Git may change them on Windows. */
function sourceHash() {
  const hash = createHash('sha256')
  const files = ['proxy', 'gate', 'gate/src', 'gate/main'].flatMap((folder) =>
    readdirSync(join(root, 'sandbox', folder), { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(?:go|mod|ad[bs]|c|sh|Dockerfile)$/.test(entry.name) && !entry.name.endsWith('_test.go'))
      .map((entry) => `${folder}/${entry.name}`)).sort()
  for (const file of files) hash.update(file).update('\0').update(readFileSync(join(root, 'sandbox', file), 'utf8').replaceAll('\r\n', '\n')).update('\0')
  return hash.digest('hex')
}
const marker = join(output, 'source.sha256')

if (process.env.MDE_SANDBOX_PROXY_PREBUILT === '1') {
  const missing = ARCHES.flatMap((arch) => PROGRAMS.map((name) => join(arch, name))).find((name) => !existsSync(join(output, name)))
  if (missing || !existsSync(marker) || readFileSync(marker, 'utf8').trim() !== sourceHash()) {
    console.error(`sandbox proxy: the prebuilt binaries are ${missing ? `incomplete (${missing})` : 'not from this source'}. Run npm run sandbox-proxy first.`)
    process.exit(1)
  }
  console.log(`sandbox proxy: using the prebuilt ${ARCHES.join(', ')} binaries in resources/sandbox-proxy`)
  process.exit(0)
}

const docker = hasDocker()
if (!docker) {
  console.error('sandbox proxy: needs Docker to build. Set MDE_SKIP_SANDBOX_PROXY=1 to build MDE without sandboxes.')
  process.exit(1)
}

rmSync(output, { recursive: true, force: true })
for (const arch of ARCHES) mkdirSync(join(output, arch), { recursive: true })
await compileGate(output, ARCHES.map((arch) => ({ arch, main: 'gate_main', name: `${arch}/mde-sandbox-gate` })))

const flags = ['build', '-trimpath', '-buildvcs=false', '-ldflags=-s -w -buildid=', '-o']
if (spawnSync('go', ['version'], { stdio: 'ignore' }).status === 0) {
  for (const arch of ARCHES) {
    execFileSync('go', [...flags, join(output, arch, 'mde-sandbox-proxy'), '.'], {
      cwd: source,
      stdio: 'inherit',
      env: { ...process.env, CGO_ENABLED: '0', GOOS: 'linux', GOARCH: arch, GOFLAGS: '-mod=mod' },
    })
  }
} else {
  // Keep Go's content-addressed compiler cache across disposable containers.
  const cache = join(root, 'node_modules', '.cache', 'sandbox-proxy-go')
  mkdirSync(cache, { recursive: true })
  const user = typeof process.getuid === 'function' ? ['-u', `${process.getuid()}:${process.getgid()}`] : []
  const script = ARCHES.map((arch) => `GOARCH=${arch} go ${flags.map((flag) => `'${flag}'`).join(' ')} /out/${arch}/mde-sandbox-proxy .`).join(' && ')
  execFileSync('docker', [
    'run', '--rm', '--network', 'none', ...user,
    '-e', 'CGO_ENABLED=0', '-e', 'GOOS=linux', '-e', 'GOCACHE=/tmp/gocache', '-e', 'GOFLAGS=-mod=mod',
    '-v', `${cache}:/tmp/gocache`, '-v', `${source}:/src:ro`, '-v', `${output}:/out`, '-w', '/src',
    GO_IMAGE, 'sh', '-c', script,
  ], { stdio: 'inherit' })
}
writeFileSync(marker, `${sourceHash()}\n`)
console.log(`sandbox proxy: built ${PROGRAMS.join(' and ')} for ${ARCHES.join(', ')} into resources/sandbox-proxy`)
