import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/** A copy of the build script in a repository of its own, so it never touches this checkout's binaries. */
function repository(): { root: string; output: string; run: (env: Record<string, string>) => string } {
  const root = mkdtempSync(join(tmpdir(), 'mde-proxy-build-'))
  dirs.push(root)
  mkdirSync(join(root, 'scripts'))
  for (const folder of ['proxy', 'gate/src', 'gate/main']) mkdirSync(join(root, 'sandbox', folder), { recursive: true })
  for (const script of ['build-sandbox-proxy.mjs', 'sandbox-gate-compiler.mjs']) copyFileSync(join(__dirname, '..', 'scripts', script), join(root, 'scripts', script))
  const output = join(root, 'resources', 'sandbox-proxy')
  const run = (env: Record<string, string>) => execFileSync(process.execPath, [join(root, 'scripts', 'build-sandbox-proxy.mjs')], {
    env: { PATH: process.env.PATH ?? '', ...env },
    encoding: 'utf8',
  })
  return { root, output, run }
}

it('removes binaries from an earlier build when the proxy is skipped, so none are packaged', () => {
  const { output, run } = repository()
  for (const arch of ['amd64', 'arm64']) {
    mkdirSync(join(output, arch), { recursive: true })
    writeFileSync(join(output, arch, 'mde-sandbox-proxy'), 'earlier build')
  }
  expect(run({ MDE_SKIP_SANDBOX_PROXY: '1' })).toContain('skipped')
  expect(existsSync(output)).toBe(false)
})

it('skips cleanly when there was no earlier build', () => {
  const { output, run } = repository()
  expect(run({ MDE_SKIP_SANDBOX_PROXY: '1' })).toContain('skipped')
  expect(existsSync(output)).toBe(false)
})

it('takes prebuilt binaries only when they are all there and made from this source', () => {
  const { root, output, run } = repository()
  const source = join(root, 'sandbox', 'gate', 'src', 'gate.ads')
  writeFileSync(source, 'package Gate is\nend Gate;\n')
  // What the build script would note: names and contents, in order.
  const note = createHash('sha256').update('gate/src/gate.ads\0package Gate is\nend Gate;\n\0').digest('hex')
  const prebuilt = () => run({ MDE_SANDBOX_PROXY_PREBUILT: '1' })
  expect(prebuilt).toThrow(/incomplete/)
  for (const arch of ['amd64', 'arm64']) {
    mkdirSync(join(output, arch), { recursive: true })
    for (const name of ['mde-sandbox-gate', 'mde-sandbox-proxy']) writeFileSync(join(output, arch, name), 'prebuilt')
  }
  expect(prebuilt).toThrow(/not from this source/)
  writeFileSync(join(output, 'source.sha256'), `${note}\n`)
  expect(prebuilt()).toContain('using the prebuilt')
  // Git may change the line ends on Windows.
  writeFileSync(source, 'package Gate is\r\nend Gate;\r\n')
  expect(prebuilt()).toContain('using the prebuilt')
  // Tests are not part of the programs, everything else is.
  writeFileSync(join(root, 'sandbox', 'proxy', 'gate_test.go'), 'package main\n')
  expect(prebuilt()).toContain('using the prebuilt')
  writeFileSync(source, 'package Gate is\n   X : Integer;\nend Gate;\n')
  expect(prebuilt).toThrow(/not from this source/)
  rmSync(join(output, 'arm64', 'mde-sandbox-gate'))
  expect(prebuilt).toThrow(/incomplete/)
})
