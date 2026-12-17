import { execFileSync } from 'node:child_process'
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
  mkdirSync(join(root, 'sandbox', 'proxy'), { recursive: true })
  copyFileSync(join(__dirname, '..', 'scripts', 'build-sandbox-proxy.mjs'), join(root, 'scripts', 'build-sandbox-proxy.mjs'))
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
