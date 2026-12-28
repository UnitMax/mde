import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { SandboxManager, sandboxNames } from '../src/main/sandbox/manager'
import { SandboxSettingsStore } from '../src/main/sandbox/settings'
import { localDocker } from './helpers/local-docker'
import { fillList, listed, memoryDatabase, refuseWrites } from './helpers/database'
import { inspectedSandbox, sandboxParts } from './helpers/sandbox-containers'

const image = 'sha256:' + 'b'.repeat(64)
const old = 'sbx00000000000a'
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

async function setup(platform: NodeJS.Platform = 'linux') {
  const dir = mkdtempSync(join(tmpdir(), 'mde-creation-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const db = memoryDatabase()
  const binary = join(dir, 'proxy')
  writeFileSync(binary, 'proxy')
  const settings = new SandboxSettingsStore(db, {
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
      db, settings, programs: () => ({ gate: binary, helper: binary }), opencodeBinary: async () => 'opencode', emit: () => undefined,
      platform,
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
        open: () => { throw new Error('Unexpected pipe') },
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
          if (args[1] === 'create') {
            const [, id, part] = /^mde-(sbx[0-9a-f]+)-(gate|web|model|link|agent)$/.exec(args[args.indexOf('--name') + 1]!) ?? []
            return result(id ? sandboxParts(id)[part as 'gate'] : 'helper')
          }
          if (args[1] === 'inspect' && args.includes('--type')) return result(inspectedSandbox(/^mde-(.*)-agent$/.exec(args.at(-1)!)![1]!, image, false))
          if (args[1] === 'info') return result('["name=seccomp,profile=builtin"]')
          if (args[1] === 'version') return result('amd64')
          if (args[1] === 'volume' && args[2] === 'create' && fail.build) return result('', 1)
          if (args[1] === 'network' && args[2] === 'rm' && fail.cleanup) return result('', 1)
          if (args[1] === 'start') return result('', 1)
          return result()
        }, () => docker.endpoint)
  const manager = open()
  const create = () => manager.create({
    id: 'fld_test', name: 'repo', directory: '/repo', target: { kind: 'native' }, createdAt: 0, lastUsedAt: 0,
  }, 'main', 'base')
  return { manager, create, db, commands, fail, open, docker, argvs, gitCalls: () => gitCalls }
}

it('allocates no sandbox resources when the initial record cannot be saved', async () => {
  const { manager, create, db, commands } = await setup()
  await manager.list()
  refuseWrites(db)
  await expect(create()).rejects.toThrow()
  expect(commands).not.toContain('network')
  expect(await manager.list()).toEqual([])
})

it('retains a failed launch across restart without deleting the checkout', async () => {
  const { open, create, commands } = await setup()
  await expect(create()).rejects.toThrow(/start the sandbox’s gate/)
  expect(await open().list()).toHaveLength(1)
  expect(commands).not.toContain('stop')
  expect(commands.at(-2)).toBe('start')
})

it('keeps partially cleaned resources discoverable for a later deletion', async () => {
  const { open, create, fail, db } = await setup()
  fail.build = fail.cleanup = true
  await expect(create()).rejects.toThrow(/retry deletion/)
  const retry = open()
  const [entry] = await retry.list()
  fail.cleanup = false
  await retry.remove(entry!.sandboxId)
  expect(listed(db, 'sandbox')).toEqual([])
})

it('drops a failed setup record when cleanup succeeds', async () => {
  const { open, create, fail } = await setup()
  fail.build = true
  await expect(create()).rejects.toThrow(/create a sandbox volume/)
  expect(await open().list()).toEqual([])
})

it('offers no sandbox on macOS and refuses one before touching Docker or Git', async () => {
  const { manager, create, argvs, gitCalls, db } = await setup('darwin')
  expect(await manager.availability({ kind: 'native' })).toEqual({
    available: false, configured: true, reason: 'Sandboxes run only in WSL on Windows for now.',
  })
  await expect(create()).rejects.toThrow('Sandboxes run only in WSL on Windows for now.')
  expect(argvs).toEqual([])
  expect(gitCalls()).toBe(0)
  expect(listed(db, 'sandbox')).toEqual([])
})

it('refuses a Docker on another machine before reading or sending anything of the project', async () => {
  for (const endpoint of ['ssh://me@buildserver', 'tcp://10.0.0.5:2376', 'tcp://docker.example:2375']) {
    const { create, docker, argvs, gitCalls, db } = await setup()
    docker.endpoint = endpoint
    await expect(create()).rejects.toThrow(/Docker points to another machine/)
    expect(argvs.map((argv) => argv.slice(0, 3).join(' '))).toEqual(['docker context inspect'])
    expect(gitCalls()).toBe(0)
    expect(listed(db, 'sandbox')).toEqual([])
  }
})

it('keeps every later Docker command on the daemon the sandbox was made on', async () => {
  const { open, create, docker, argvs, db } = await setup()
  await expect(create()).rejects.toThrow(/start the sandbox’s gate/)
  const [saved] = listed(db, 'sandbox')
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

it('gives only the gate a network, and each helper only its own socket folder', async () => {
  const { create, argvs, db } = await setup()
  await expect(create()).rejects.toThrow(/start the sandbox’s gate/)
  const [record] = listed(db, 'sandbox')
  const id = record!.id as string
  const names = sandboxNames(id)
  const parts = sandboxParts(id)
  // The image is the bundled one's ID, even when its tag already exists.
  expect(record).toMatchObject({ parts, proxyImage: image })
  expect(record).not.toHaveProperty('token')
  expect(argvs.some((args) => args.includes('build') && args.includes('mde.sandbox.image=proxy'))).toBe(true)
  const made = (name: string) => argvs.find((args) => args.includes('create') && args[args.indexOf('--name') + 1] === name)!
  const values = (name: string, option: string) => made(name).flatMap((arg, index, all) => all[index - 1] === option ? [arg] : [])
  for (const part of ['gate', 'web', 'model', 'agent'] as const) {
    expect(values(names[part], '--pull')).toEqual(['never'])
    expect(values(names[part], '--cap-drop')).toEqual(['ALL'])
    expect(values(names[part], '--security-opt')).toEqual(['no-new-privileges'])
    expect(made(names[part])).not.toContain('-p')
    if (part === 'gate') expect(made(names[part]).slice(-3)).toEqual(['--entrypoint', '/mde-sandbox-gate', image])
    else if (part !== 'agent') expect(made(names[part]).slice(-2)).toEqual([image, part])
  }
  expect((['gate', 'web', 'model', 'agent'] as const).map((part) => values(names[part], '--network'))).toEqual([[names.egress], ['none'], [`container:${parts.web}`], [`container:${parts.web}`]])
  expect(values(names.web, '-v')).toEqual([`${names.gateWeb}:/run/mde/web:ro,nocopy`])
  expect(values(names.model, '-v')).toEqual([`${names.gateModel}:/run/mde/model:ro,nocopy`])
  expect(values(names.link, '-v')).toEqual([`${names.gateControl}:/run/mde/control:ro,nocopy`])
  expect([values(names.link, '--network'), values(names.link, '--log-driver')]).toEqual([['none'], ['none']])
  expect(values(names.agent, '-v').join(' ')).not.toContain('gate')
  expect(argvs.find((args) => args.includes('start'))?.slice(-3)).toEqual([parts.gate, parts.web, parts.model])
})

it('neither starts nor manages the network of a sandbox from before the gate, and can still delete it', async () => {
  const { db, open, argvs, commands } = await setup()
  fillList(db, 'sandbox', [{
    id: old, host: { kind: 'native' }, stack: 'base', folderId: 'fld_test', repository: '/repo', prefix: '', base: 'main', seedCommit: 'a'.repeat(40), branch: 'mde/sandbox-0000000a',
    createdAt: 1, agentImage: 'mde-sandbox-base:old', proxyImage: 'sha256:' + 'a'.repeat(64), proxyContainer: 'c'.repeat(64), allow: [], password: 'pw', token: 'old-token',
  }])
  const manager = open()
  await manager.refreshPolicies()
  expect((await manager.settingsView()).policyWarnings).toEqual({})
  await expect(manager.start(old)).rejects.toThrow(/earlier version.*Bring back.*delete/)
  expect(commands).toEqual([])
  await manager.remove(old)
  expect(listed(db, 'sandbox')).toEqual([])
  const names = sandboxNames(old)
  expect(argvs.filter((args) => args.includes('rm')).flat()).toEqual(expect.arrayContaining([names.proxy, names.agent, names.internal, names.egress, names.work, names.home, names.seed]))
})

it('rejects invalid build output before creating any container', async () => {
  const { create, fail, commands } = await setup()
  fail.invalidImage = true
  await expect(create()).rejects.toThrow(/not the ones MDE made/)
  expect(commands).not.toContain('create')
})
