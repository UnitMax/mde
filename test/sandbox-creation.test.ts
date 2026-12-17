import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { SandboxManager } from '../src/main/sandbox/manager'
import { SandboxSettingsStore } from '../src/main/sandbox/settings'
import { localDocker } from './helpers/local-docker'

const image = 'sha256:' + 'b'.repeat(64)
const container = 'c'.repeat(64)
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

async function setup(platform?: NodeJS.Platform) {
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
  const fail = { build: false, cleanup: false, invalidImage: false }
  const docker = { endpoint: 'unix:///var/run/docker.sock' }
  const argvs: string[][] = []
  let gitCalls = 0
  const result = (stdout = '', code = 0) => ({ stdout, code, stderr: '' })
  function open() {
    const manager = new SandboxManager({
      file, settings, proxyBinary: () => binary, opencodeBinary: async () => 'opencode', emit: () => undefined,
      ...(platform ? { platform } : {}),
      git: () => async (args) => {
        gitCalls += 1
        if (args.includes('for-each-ref')) return result('refs/heads/main')
        if (args.includes('--show-toplevel')) return result('/repo')
        if (args.includes('--verify') && args[0] === 'rev-parse') return result('a'.repeat(40))
        return result('', args[0] === 'show-ref' ? 1 : 0)
      },
      host: {
        tempDir: async () => dir, removeTempDir: async () => undefined,
        copyIn: async () => undefined, writeFile: async () => undefined,
        run: (host: never, argv: string[], ...rest: never[]) => {
          argvs.push(argv)
          return run(host, argv, ...rest)
        },
      },
    })
    cleanups.push(() => manager.dispose())
    return manager
  }
  const run = localDocker(async (_host: never, args: string[]) => {
          if (args[0] === 'sha256sum') return result('a'.repeat(64))
          if (args[0] !== 'docker') return result()
          commands.push(args[1]!)
          if (args[1] === 'build') return result(fail.invalidImage ? 'some-tag' : image)
          if (args[1] === 'create' && args.includes('mde.sandbox.policy=lease-v1')) return result(container)
          if (args[1] === 'inspect') return result(container + ' ' + image)
          if (args[1] === 'version') return result('amd64')
          if (args[1] === 'network' && args[2] === 'inspect') return result('172.16.0.0/16')
          if (args[1] === 'volume' && args[2] === 'create' && fail.build) return result('', 1)
          if (args[1] === 'network' && args[2] === 'rm' && fail.cleanup) return result('', 1)
          if (args[1] === 'start') return result('', 1)
          return result()
        }, () => docker.endpoint)
  const manager = open()
  const create = () => manager.create({
    id: 'fld_test', name: 'repo', directory: '/repo', target: { kind: 'native' }, createdAt: 0, lastUsedAt: 0,
  }, 'main', 'base')
  return { manager, create, file, commands, fail, open, docker, argvs, gitCalls: () => gitCalls }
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

it('offers no sandbox on macOS and refuses one before touching Docker or Git', async () => {
  const { manager, create, argvs, gitCalls, file } = await setup('darwin')
  expect(await manager.availability({ kind: 'native' })).toEqual({
    available: false, configured: true, reason: 'Sandboxes run only in WSL on Windows for now.',
  })
  await expect(create()).rejects.toThrow('Sandboxes run only in WSL on Windows for now.')
  expect(argvs).toEqual([])
  expect(gitCalls()).toBe(0)
  expect(() => readFileSync(file, 'utf8')).toThrow()
})

it('refuses a Docker on another machine before reading or sending anything of the project', async () => {
  for (const endpoint of ['ssh://me@buildserver', 'tcp://10.0.0.5:2376', 'tcp://docker.example:2375']) {
    const { create, docker, argvs, gitCalls, file } = await setup()
    docker.endpoint = endpoint
    await expect(create()).rejects.toThrow(/Docker points to another machine/)
    expect(argvs.map((argv) => argv.slice(0, 3).join(' '))).toEqual(['docker context inspect'])
    expect(gitCalls()).toBe(0)
    expect(() => readFileSync(file, 'utf8')).toThrow()
  }
})

it('keeps every later Docker command on the daemon the sandbox was made on', async () => {
  const { open, create, docker, argvs, file } = await setup()
  await expect(create()).rejects.toThrow(/start the sandbox proxy/)
  const [saved] = JSON.parse(readFileSync(file, 'utf8')) as { docker: string }[]
  expect(saved!.docker).toBe('unix:///var/run/docker.sock')
  const made = argvs.filter((argv) => argv[0] === 'docker' && argv[1] !== 'context')
  expect(made.length).toBeGreaterThan(5)
  expect(made.filter((argv) => argv[1] !== '--host' || argv[2] !== 'unix:///var/run/docker.sock')).toEqual([])

  docker.endpoint = 'ssh://me@buildserver'
  argvs.length = 0
  const later = open()
  const [entry] = await later.list()
  await later.remove(entry!.sandboxId)
  const removal = argvs.filter((argv) => argv[0] === 'docker' && argv[1] !== 'context')
  expect(removal.length).toBeGreaterThan(0)
  expect(removal.filter((argv) => argv[2] !== 'unix:///var/run/docker.sock')).toEqual([])
})

it('takes the ID from the bundled proxy build even when the expected tag already exists', async () => {
  const { create, argvs, file } = await setup()
  await expect(create()).rejects.toThrow(/start the sandbox proxy/)
  const [record] = JSON.parse(readFileSync(file, 'utf8'))
  expect(record).toMatchObject({ proxyContainer: container, proxyImage: image })
  expect(argvs.some((args) => args.includes('build') && args.includes('mde.sandbox.image=proxy'))).toBe(true)
  const proxy = argvs.find((args) => args.includes('mde.sandbox.policy=lease-v1'))!
  expect(proxy.at(-1)).toBe(image)
  expect(proxy.slice(proxy.indexOf('--pull'), proxy.indexOf('--pull') + 2)).toEqual(['--pull', 'never'])
  expect(argvs.find((args) => args.includes('start'))?.at(-1)).toBe(container)
})

it('rejects invalid build output before creating any container', async () => {
  const { create, fail, commands } = await setup()
  fail.invalidImage = true
  await expect(create()).rejects.toThrow(/identity/)
  expect(commands).not.toContain('create')
})
