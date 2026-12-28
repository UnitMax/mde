// Checks the SPARK gate (sandbox/gate), in three parts that run at the same time:
//   prove     every promise and contract, with nothing left unproved
//   compare   it against the Go gate: the rules on random input, and both programs with real connections
//   breaks    mistakes made on purpose (sandbox/gate/breaks.mjs), each of which the proof must notice
//
//   npm run gate            all of them
//   npm run gate -- prove   only the named ones
//
// The proof is the slowest: about 8 minutes with 20 cores.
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

// Steps and not seconds, so that the result does not depend on how busy the computer is: a slow run must not look like a
// mistake in the code, nor like one made on purpose that was noticed.
const gnatprove = (jobs, ...more) => ['nice', 'timeout', '900', 'gnatprove', '-P', 'gate.gpr', `-j${jobs}`, '--output=oneline',
  '--steps=8000', '--timeout=0', '--memlimit=2000', ...more]

// What would let something through unproved is only in the trusted edge: this file and gate_net.c. Its contracts, in
// gate-net.ads, are the list of what is assumed. Anything else needs Max's approval.
const TRUSTED = ['gate-net.adb']
const LOOPHOLES = /\bpragma\s+Assume\b|\bAnnotate\b(?!\s*\(GNATprove, (?:Unhide|Hide)_Info,)|SPARK_Mode\s*(=>|\()\s*Off|\bSuppress\b|\bImport\b|\bUnchecked_|\bAddress\s*=>/i

const promises = [...readFileSync(join(gate, 'src', 'gate-promises.ads'), 'utf8').matchAll(/^   procedure (\w+)/gm)].map((match) => match[1])

async function prove(jobs) {
  const sources = readdirSync(join(gate, 'src')).filter((name) => name.endsWith('.ads') || name.endsWith('.adb'))
    .filter((name) => !TRUSTED.includes(name))
  const loopholes = sources.flatMap((name) => readFileSync(join(gate, 'src', name), 'utf8').split('\n')
    .flatMap((line, index) => LOOPHOLES.test(line.replace(/--.*/, '')) ? [`${name}:${index + 1}: ${line.trim()}`] : []))
  const unmarked = sources.filter((name) => !/^package [\w. ]+ with\s+SPARK_Mode(?! *=>)/m.test(readFileSync(join(gate, 'src', name), 'utf8')))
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
  return { ok: true, text: `${checks} checks, all proved, assuming only gate-net.ads; ${promises.length} promises about the rules` }
}

async function compare() {
  const out = join(work, 'build')
  const built = await inTools(gate, out, ['gprbuild', '-q', '-p', '-P', 'programs.gpr'])
  if (!built.ok) return { ok: false, text: built.output }
  for (const program of ['gate_check', 'gate_main']) chmodSync(join(out, program), 0o755)
  const { ok, output } = await run('docker', ['run', '--rm', '--network', 'none', '-v', `${proxy}:/src:ro`, '-v', `${out}:/gate:ro`,
    '-w', '/src', '-e', 'CGO_ENABLED=0', '-e', 'GOFLAGS=-mod=readonly', '-e', 'GATE_CHECK=/gate/gate_check', '-e', 'GATE_MAIN=/gate/gate_main',
    GO_IMAGE, 'go', 'test', '-count=1', '-run', '^Test(Spark|Both)', '-v', '.'])
  const questions = [...output.matchAll(/(\d+) questions/g)].reduce((sum, match) => sum + Number(match[1]), 0)
  if (!ok || output.includes('--- SKIP') || !questions) {
    return { ok: false, text: output.split('\n').filter((line) => !/^=== |^ *--- PASS/.test(line)).join('\n') }
  }
  const scenarios = output.match(/^    --- PASS: TestBoth\w+\/spark /gm)?.length ?? 0
  return { ok: true, text: `the same as the Go gate in ${questions.toLocaleString('en')} random questions and ${scenarios} scenarios with real connections` }
}

/** The subprogram a line of a file belongs to. */
function subprogramAt(file, line) {
  const above = readFileSync(file, 'utf8').split('\n').slice(0, line)
  return above.reverse().map((text) => text.match(/^ {0,3}(?:procedure|function) (\w+)/)?.[1]).find(Boolean)
}

/** Proves one subprogram of a copy of the source, which is much faster than all of it. */
function proveOne(source, name, out, jobs) {
  const files = readdirSync(join(source, 'src')).filter((file) => file.endsWith('.adb') && bodyLine(join(source, 'src', file), name))
  if (files.length !== 1) throw new Error(`${name} is not in exactly one file of sandbox/gate/src: ${files.join(', ') || 'none'}`)
  const [file] = files
  return inTools(source, out, gnatprove(jobs, '--warnings=continue', '-u', file, `--limit-subp=${file}:${bodyLine(join(source, 'src', file), name)}`))
}

function bodyLine(file, name) {
  const lines = readFileSync(file, 'utf8').split('\n')
  return lines.findIndex((line) => new RegExp(`^   (?:procedure|function) ${name}\\b`).test(line)) + 1
}

async function control(name, jobs) {
  const { ok, output } = await proveOne(gate, name, join(work, `control-${name}`), jobs)
  return ok ? { ok } : { ok, text: `the unbroken ${name} is not proved with the limits for the breaks:\n${output}` }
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
  const { ok, output } = await proveOne(source, item.caughtBy, join(work, `break-${index}-out`), jobs)
  const places = [...output.matchAll(/^([\w-]+\.ad[sb]):(\d+):\d+: (?:low|medium|high): /gm)]
    .map(([, name, line]) => subprogramAt(join(source, 'src', name), Number(line)))
  if (ok || !places.includes(item.caughtBy)) {
    return { ok: false, text: `${item.name}: NOT caught by ${item.caughtBy}${places.length ? `, only by ${[...new Set(places)].join(', ')}` : `\n${output}`}` }
  }
  return { ok: true, text: `${item.name}: caught by ${item.caughtBy}` }
}

async function tryBreaks(atOnce, jobs) {
  // Without a mistake the same subprograms are proved. When all is proved in the same run, that has shown it.
  const names = wanted.includes('prove') ? [] : [...new Set(breaks.map((item) => item.caughtBy))]
  const tasks = [...names.map((name) => () => control(name, jobs)), ...breaks.map((item, index) => () => tryBreak(item, index, jobs))]
  const done = []
  let next = 0
  await Promise.all(Array.from({ length: atOnce }, async () => {
    while (next < tasks.length) {
      const index = next++
      done[index] = await tasks[index]()
    }
  }))
  const results = done.slice(names.length)
  const failed = done.filter((result) => !result.ok)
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
  prove: () => prove(Math.max(2, Math.floor(cores / 2))),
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
