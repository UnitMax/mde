import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { SandboxManager } from '../src/main/sandbox/manager'
import { SandboxSettingsStore } from '../src/main/sandbox/settings'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'mde-creation-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'sandboxes.json')
  const binary = join(dir, 'proxy')
  writeFileSync(binary, 'proxy')
  const settings = new SandboxSettingsStore(join(dir, 'settings.json'), {
    available: () => false, encrypt: () => { throw new Error() }, decrypt: () => { throw new Error() },
  })
  await settings.save({
    ...await settings.get(), upstream: null,
    endpoints: [{ id: 'models', name: 'Models', baseUrl: 'https://models.example', models: [{ id: 'model' }] }],
  })
  const commands: string[] = []
  const fail = { build: false, cleanup: false }
  const result = (stdout = '', code = 0) => ({ stdout, code, stderr: '' })
  function open() {
    const manager = new SandboxManager({
      file, settings, proxyBinary: () => binary, opencodeBinary: async () => 'opencode', emit: () => undefined,
      git: () => async (args) => {
        if (args.includes('for-each-ref')) return result('refs/heads/main')
        if (args.includes('--show-toplevel')) return result('/repo')
        if (args.includes('--verify') && args[0] === 'rev-parse') return result('a'.repeat(40))
        return result('', args[0] === 'show-ref' ? 1 : 0)
      },
      host: {
        tempDir: async () => dir, removeTempDir: async () => undefined,
        copyIn: async () => undefined, writeFile: async () => undefined,
        run: async (_host, args) => {
          if (args[0] === 'sha256sum') return result('a'.repeat(64))
          if (args[0] !== 'docker') return result()
          commands.push(args[1]!)
          if (args[1] === 'version') return result('amd64')
          if (args[1] === 'network' && args[2] === 'inspect') return result('172.16.0.0/16')
          if (args[1] === 'volume' && args[2] === 'create' && fail.build) return result('', 1)
          if (args[1] === 'network' && args[2] === 'rm' && fail.cleanup) return result('', 1)
          if (args[1] === 'start') return result('', 1)
          return result()
        },
      },
    })
    cleanups.push(() => manager.dispose())
    return manager
  }
  const manager = open()
  const create = () => manager.create({
    id: 'fld_test', name: 'repo', directory: '/repo', target: { kind: 'native' }, createdAt: 0, lastUsedAt: 0,
  }, 'main', 'base')
  return { manager, create, file, commands, fail, open }
}

it('allocates no sandbox resources when the initial record cannot be saved', async () => {
  const { manager, create, file, commands } = await setup()
  await manager.list()
  mkdirSync(file)
  await expect(create()).rejects.toThrow()
  expect(commands).not.toContain('network')
  expect(await manager.list()).toEqual([])
})

it('retains a failed launch across restart without deleting the checkout', async () => {
  const { open, create, commands } = await setup()
  await expect(create()).rejects.toThrow(/start the sandbox proxy/)
  expect(await open().list()).toHaveLength(1)
  expect(commands).not.toContain('stop')
  expect(commands.at(-2)).toBe('start')
})

it('keeps partially cleaned resources discoverable for a later deletion', async () => {
  const { open, create, fail, file } = await setup()
  fail.build = fail.cleanup = true
  await expect(create()).rejects.toThrow(/retry deletion/)
  const retry = open()
  const [entry] = await retry.list()
  fail.cleanup = false
  await retry.remove(entry!.sandboxId)
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([])
})

it('drops a failed setup record when cleanup succeeds', async () => {
  const { open, create, fail } = await setup()
  fail.build = true
  await expect(create()).rejects.toThrow(/create a sandbox volume/)
  expect(await open().list()).toEqual([])
})
