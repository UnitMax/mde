// Compiles programs of the SPARK gate (sandbox/gate) with a pinned compiler in Docker, the same way for the gate MDE
// ships and for the one `npm run gate` tests.
//
//   node scripts/sandbox-gate-compiler.mjs arm64 <folder>
//
// compiles what the tests in sandbox/proxy need, for a computer that cannot run the compiler itself (CI's ARM one).
import { execFile, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const gate = join(dirname(dirname(fileURLToPath(import.meta.url))), 'sandbox', 'gate')

export const hasDocker = () => spawnSync('docker', ['version'], { stdio: 'ignore' }).status === 0

const run = (args) => new Promise((resolve) => {
  execFile('docker', args, { maxBuffer: 64 << 20 }, (error, stdout, stderr) => resolve({ ok: !error, output: stdout + stderr }))
})

/** An image built from one of the gate's Dockerfiles, made when it is not there yet. */
export async function gateImage(name, dockerfile, ...inputs) {
  const hash = createHash('sha256')
  for (const file of [dockerfile, ...inputs]) hash.update(readFileSync(join(gate, file)))
  const image = `${name}:${hash.digest('hex').slice(0, 16)}`
  if (!(await run(['image', 'inspect', image])).ok) {
    console.log(`Building ${name} (only the first time)…`)
    const { ok, output } = await run(['build', '-q', '-t', image, '-f', join(gate, dockerfile), gate])
    if (!ok) throw new Error(output)
  }
  return image
}

/** Compiles [{ arch, main, name }] into `output`, each to its `name`, all at the same time. */
export async function compileGate(output, programs) {
  const image = await gateImage('mde-gate-compiler', 'compiler.Dockerfile')
  mkdirSync(output, { recursive: true })
  const user = typeof process.getuid === 'function' ? ['-u', `${process.getuid()}:${process.getgid()}`] : []
  const results = await Promise.all(programs.map(({ arch, main, name }) => run([
    'run', '--rm', '--platform', 'linux/amd64', '--network', 'none', ...user, '-v', `${gate}:/src:ro`, '-v', `${output}:/out`,
    image, 'sh', '/src/compile.sh', arch, main, `/out/${name}`,
  ])))
  const failed = results.filter((result) => !result.ok)
  if (failed.length) throw new Error(failed.map((result) => result.output).join('\n'))
}

/** The gate and the program that answers questions about its rules, as the tests in sandbox/proxy use them. */
export const compileForTests = (arch, output) =>
  compileGate(output, ['gate_check', 'gate_main'].map((main) => ({ arch, main, name: main })))

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [arch, output] = process.argv.slice(2)
  if (!output) {
    console.error('usage: node scripts/sandbox-gate-compiler.mjs amd64|arm64 <folder>')
    process.exit(2)
  }
  await compileForTests(arch, resolve(output))
}
