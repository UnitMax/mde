// Builds the sandbox egress proxy (sandbox/proxy, Go standard library only) as static Linux
// binaries for amd64 and arm64 into resources/sandbox-proxy/, which electron-builder ships.
//
// Uses `go` from PATH when there is one, otherwise the official Go image through Docker, with no
// network: the proxy has no dependencies to download.
//
// Set MDE_SKIP_SANDBOX_PROXY=1 to build MDE without it (sandboxes then say the proxy is missing); this
// also removes binaries left from an earlier build, so none are packaged.
// Set MDE_SANDBOX_PROXY_PREBUILT=1 to use binaries built earlier (the Windows remote build makes them
// in WSL, where Docker is): they must exist and be newer than every source file.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const source = join(root, 'sandbox', 'proxy')
const output = join(root, 'resources', 'sandbox-proxy')
// Go 1.25.14, Alpine 3.24. Review this multi-platform digest alongside the CI Go pin.
const GO_IMAGE = 'golang@sha256:1ae0735f00daffa3aaf1363a5184c0d2dc55c78e3db4ec70241cdac97bf84b59'
const ARCHES = ['amd64', 'arm64']

if (process.env.MDE_SKIP_SANDBOX_PROXY === '1') {
  // electron-builder ships whatever is in the folder: binaries from an earlier build would go out unseen.
  rmSync(output, { recursive: true, force: true })
  console.log('sandbox proxy: skipped (MDE_SKIP_SANDBOX_PROXY=1), removed any earlier binaries')
  process.exit(0)
}

if (process.env.MDE_SANDBOX_PROXY_PREBUILT === '1') {
  const newestSource = Math.max(...readdirSync(source).map((name) => statSync(join(source, name)).mtimeMs))
  for (const arch of ARCHES) {
    const binary = join(output, arch, 'mde-sandbox-proxy')
    if (!existsSync(binary) || statSync(binary).mtimeMs < newestSource) {
      console.error(`sandbox proxy: the prebuilt ${arch} binary is missing or older than its source. Run npm run sandbox-proxy first.`)
      process.exit(1)
    }
  }
  console.log(`sandbox proxy: using the prebuilt ${ARCHES.join(', ')} binaries in resources/sandbox-proxy`)
  process.exit(0)
}

function has(command, args) {
  const result = spawnSync(command, args, { stdio: 'ignore' })
  return result.status === 0
}

rmSync(output, { recursive: true, force: true })
const flags = ['build', '-trimpath', '-buildvcs=false', '-ldflags=-s -w -buildid=', '-o']

if (has('go', ['version'])) {
  for (const arch of ARCHES) {
    mkdirSync(join(output, arch), { recursive: true })
    execFileSync('go', [...flags, join(output, arch, 'mde-sandbox-proxy'), '.'], {
      cwd: source,
      stdio: 'inherit',
      env: { ...process.env, CGO_ENABLED: '0', GOOS: 'linux', GOARCH: arch, GOFLAGS: '-mod=mod' },
    })
  }
} else if (has('docker', ['version'])) {
  mkdirSync(output, { recursive: true })
  // Keep Go's content-addressed compiler cache across disposable containers.
  const cache = join(root, 'node_modules', '.cache', 'sandbox-proxy-go')
  mkdirSync(cache, { recursive: true })
  const user = typeof process.getuid === 'function' ? ['-u', `${process.getuid()}:${process.getgid()}`] : []
  const script = ARCHES.map((arch) => `mkdir -p /out/${arch} && GOARCH=${arch} go ${flags.map((flag) => `'${flag}'`).join(' ')} /out/${arch}/mde-sandbox-proxy .`).join(' && ')
  execFileSync('docker', [
    'run', '--rm', '--network', 'none', ...user,
    '-e', 'CGO_ENABLED=0', '-e', 'GOOS=linux', '-e', 'GOCACHE=/tmp/gocache', '-e', 'GOFLAGS=-mod=mod',
    '-v', `${cache}:/tmp/gocache`, '-v', `${source}:/src:ro`, '-v', `${output}:/out`, '-w', '/src',
    GO_IMAGE, 'sh', '-c', script,
  ], { stdio: 'inherit' })
} else {
  console.error('sandbox proxy: needs Go (https://go.dev/dl/) or Docker to build. Set MDE_SKIP_SANDBOX_PROXY=1 to build MDE without sandboxes.')
  process.exit(1)
}
console.log(`sandbox proxy: built ${ARCHES.join(', ')} into resources/sandbox-proxy`)
