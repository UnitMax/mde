// Checks the SPARK gate (sandbox/gate), in three parts that run at the same time:
//   prove     every promise and contract, with nothing left unproved
//   compare   its rules against the Go gate's, on random input
//   breaks    mistakes made on purpose (sandbox/gate/breaks.mjs), each of which the proof must notice
//
//   npm run gate            all of them
//   npm run gate -- prove   only the named ones
//
// Needs Docker on x86-64 Linux. The first run downloads about 1 GB of tools (sandbox/gate/Dockerfile).
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { breaks } from '../sandbox/gate/breaks.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const gate = join(root, 'sandbox', 'gate')
const proxy = join(root, 'sandbox', 'proxy')
// The same image as in build-sandbox-proxy.mjs.
const GO_IMAGE = readFileSync(join(root, 'scripts', 'build-sandbox-proxy.mjs'), 'utf8').match(/golang@sha256:[0-9a-f]{64}/)[0]
const PARTS = ['prove', 'compare', 'breaks']
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : PARTS
if (wanted.some((part) => !PARTS.includes(part))) {
  console.error(`usage: npm run gate -- [${PARTS.join('|')}]...`)
  process.exit(2)
}

const work = mkdtempSync(join(tmpdir(), 'mde-gate-'))
process.on('exit', () => rmSync(work, { recursive: true, force: true }))
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130))

const run = (command, args) => new Promise((resolve) => {
  execFile(command, args, { maxBuffer: 64 << 20 }, (error, stdout, stderr) =>
    resolve({ ok: !error, output: stdout + stderr }))
})

const tag = createHash('sha256')
  .update(readFileSync(join(gate, 'Dockerfile'))).update(readFileSync(join(gate, 'tools.sha256'))).digest('hex').slice(0, 16)
const image = `mde-gate-tools:${tag}`

function inTools(source, out, command) {
  mkdirSync(out, { recursive: true })
  return run('docker', ['run', '--rm', '--network', 'none', '-u', `${process.getuid()}:${process.getgid()}`,
    '-v', `${source}:/src:ro`, '-v', `${out}:/out`, '-e', 'GATE_OUT=/out', '-w', '/src', image, ...command])
}

const gnatprove = (jobs, ...more) => ['nice', 'timeout', '600', 'gnatprove', '-P', 'gate.gpr', `-j${jobs}`, '--output=oneline', ...more]

// What would let something through unproved. There is none; the first one needs Max's approval and a list to be on.
const LOOPHOLES = /\bpragma\s+Assume\b|\bAnnotate\b|SPARK_Mode\s*(=>|\()\s*Off|\bSuppress\b|\bImport\b|\bUnchecked_|\bAddress\s*=>/i

const promises = [...readFileSync(join(gate, 'src', 'gate-promises.ads'), 'utf8').matchAll(/^   procedure (\w+)/gm)].map((match) => match[1])

async function prove(jobs) {
  const sources = readdirSync(join(gate, 'src'))
  const loopholes = sources.flatMap((name) => readFileSync(join(gate, 'src', name), 'utf8').split('\n')
    .flatMap((line, index) => LOOPHOLES.test(line.replace(/--.*/, '')) ? [`${name}:${index + 1}: ${line.trim()}`] : []))
  const unmarked = sources.filter((name) => !/^package .*with SPARK_Mode/m.test(readFileSync(join(gate, 'src', name), 'utf8')))
  const { ok, output } = await inTools(gate, join(work, 'prove'), gnatprove(jobs))
  const checks = output.match(/Success: all checks proved \((\d+) checks\)/)?.[1]
  // The prover says nothing about code it leaves out, so every promise and every file must be in its report.
  const report = ok ? readFileSync(join(work, 'prove', 'gate', 'gnatprove', 'gnatprove.out'), 'utf8') : ''
  const left = !ok ? [] : [
    ...promises.filter((name) => !new RegExp(`Gate\\.Promises\\.${name} at .* and proved \\([1-9]\\d* checks\\)`).test(report)),
    ...sources.filter((name) => name.endsWith('.ads') && !report.includes(` at ${name}:`)),
  ].map((name) => `${name}: not in the prover's report`)
  if (loopholes.length || unmarked.length || left.length || !ok || !checks) {
    return { ok: false, text: [...loopholes, ...unmarked.map((name) => `${name}: not marked as SPARK`), ...left, output].join('\n') }
  }
  return { ok: true, text: `${checks} checks, all proved, no assumptions; ${promises.length} promises about the rules` }
}

async function compare() {
  const out = join(work, 'build')
  const built = await inTools(gate, out, ['gprbuild', '-q', '-p', '-P', 'check/gate_check.gpr'])
  if (!built.ok) return { ok: false, text: built.output }
  chmodSync(join(out, 'gate_check'), 0o755)
  const { ok, output } = await run('docker', ['run', '--rm', '--network', 'none', '-v', `${proxy}:/src:ro`, '-v', `${out}:/gate:ro`,
    '-w', '/src', '-e', 'CGO_ENABLED=0', '-e', 'GOFLAGS=-mod=readonly', '-e', 'GATE_CHECK=/gate/gate_check',
    GO_IMAGE, 'go', 'test', '-count=1', '-run', '^TestSpark', '-v', '.'])
  const questions = [...output.matchAll(/(\d+) questions/g)].reduce((sum, match) => sum + Number(match[1]), 0)
  if (!ok || output.includes('--- SKIP') || !questions) return { ok: false, text: output }
  return { ok: true, text: `${questions.toLocaleString('en')} random questions, the same answers as the Go gate` }
}

/** The subprogram a line of a file belongs to. */
function subprogramAt(file, line) {
  const above = readFileSync(file, 'utf8').split('\n').slice(0, line)
  return above.reverse().map((text) => text.match(/^ {0,3}(?:procedure|function) (\w+)/)?.[1]).find(Boolean)
}

// Steps and not seconds, so that a busy computer cannot look like a mistake that was noticed. The control below shows
// that they are enough for the code as it is.
const BREAK_LIMITS = ['--steps=8000', '--timeout=0', '--warnings=continue']

async function control(jobs) {
  const { ok, output } = await inTools(gate, join(work, 'control'), gnatprove(jobs, ...BREAK_LIMITS))
  return ok ? { ok, text: 'control' } : { ok, text: `the unbroken code is not proved with the limits for the breaks:\n${output}` }
}

async function tryBreak(item, index, jobs) {
  const source = join(work, `break-${index}`)
  cpSync(gate, source, { recursive: true })
  for (const [name, find, replacement] of item.edits) {
    const path = join(source, 'src', name)
    const text = readFileSync(path, 'utf8')
    if (text.split(find).length !== 2) return { ok: false, text: `${item.name}: the text to change is not in ${name} exactly once` }
    writeFileSync(path, text.replace(find, () => replacement))
  }
  // Only the file that has to complain, which is much faster than all of them.
  const unit = promises.includes(item.caughtBy) ? 'gate-promises.adb' : item.edits[0][0]
  const { ok, output } = await inTools(source, join(work, `break-${index}-out`), gnatprove(jobs, ...BREAK_LIMITS, '-u', unit))
  const places = [...output.matchAll(/^([\w-]+\.ad[sb]):(\d+):\d+: (?:low|medium|high): /gm)]
    .map(([, name, line]) => subprogramAt(join(source, 'src', name), Number(line)))
  if (ok || !places.includes(item.caughtBy)) {
    return { ok: false, text: `${item.name}: NOT caught by ${item.caughtBy}${places.length ? `, only by ${[...new Set(places)].join(', ')}` : `\n${output}`}` }
  }
  return { ok: true, text: `${item.name}: caught by ${item.caughtBy}` }
}

async function tryBreaks(atOnce, jobs) {
  const results = []
  let next = 0
  const [unbroken] = await Promise.all([control(jobs), ...Array.from({ length: atOnce }, async () => {
    while (next < breaks.length) {
      const index = next++
      results[index] = await tryBreak(breaks[index], index, jobs)
    }
  })])
  const failed = [unbroken, ...results].filter((result) => !result.ok)
  if (failed.length) return { ok: false, text: failed.map((result) => result.text).join('\n') }
  return { ok: true, text: `${results.length} mistakes, all caught\n${results.map((result) => `    ${result.text}`).join('\n')}` }
}

if (!(await run('docker', ['image', 'inspect', image])).ok) {
  console.log('Building the tools image (about 1 GB, only once)…')
  const { ok, output } = await run('docker', ['build', '-q', '-t', image, gate])
  if (!ok) {
    console.error(output)
    process.exit(1)
  }
}
const cores = availableParallelism()
const parts = {
  prove: () => prove(Math.max(2, Math.floor(cores / 4))),
  compare,
  breaks: () => tryBreaks(Math.max(1, Math.floor(cores / 3)), 2),
}
const start = Date.now()
const results = await Promise.all(wanted.map(async (part) => {
  const result = await parts[part]()
  console.log(`${result.ok ? 'ok    ' : 'FAILED'} ${part} (${Math.round((Date.now() - start) / 1000)} s): ${result.text}`)
  return result
}))
process.exit(results.every((result) => result.ok) ? 0 : 1)
