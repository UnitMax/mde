import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { SANDBOX_DEFAULT_SETTINGS } from '@shared/sandbox'
import { SANDBOX_ORIGIN } from '../src/main/sandbox/chat-pipe'
import type { GateLinkHandlers, GateQuestion } from '../src/main/sandbox/gate-link'
import type { GateRules } from '../src/main/sandbox/gate-wire'
import { SandboxManager, sandboxNames } from '../src/main/sandbox/manager'
import { SandboxSettingsStore } from '../src/main/sandbox/settings'
import type { SandboxHost } from '../src/main/sandbox/host'
import { localDocker } from './helpers/local-docker'
import { inspectedSandbox, sandboxParts } from './helpers/sandbox-containers'
import { fillList, listed, memoryDatabase } from './helpers/database'

const first = 'sbx000000000001'
const second = 'sbx000000000002'
const image = 'sha256:' + 'a'.repeat(64)
const rule = { host: 'pkg.example', port: 443 }
const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.useRealTimers()
})

function harness() {
  vi.useFakeTimers()
  const dir = mkdtempSync(join(tmpdir(), 'mde-policy-'))
  const db = memoryDatabase()
  fillList(db, 'sandbox', [first, second].map((id) => ({
    id, folderId: 'project', host: { kind: 'native' }, stack: 'base', agentImage: 'mde-sandbox-base:test', proxyImage: image, parts: sandboxParts(id), password: 'password', branch: 'main', allow: [], seedCommit: 'a'.repeat(40),
  })))
  const settings = new SandboxSettingsStore(db, {
    available: () => false, encrypt: () => { throw new Error() }, decrypt: () => { throw new Error() },
  })
  const docker: string[][] = []
  const running = new Set([first])
  const mode = { docker: true, fail: '', renew: true, usage: '', seccomp: true }
  const run: SandboxHost['run'] = localDocker(async (_host, args) => {
    docker.push(args)
    const result = (stdout: string) => ({ code: 0, stdout, stderr: '' })
    if (!mode.docker) return { code: 1, stderr: 'offline', stdout: '' }
    if (args[1] === 'version') return result('amd64')
    if (args[1] === 'volume' && args[2] === 'ls') return result(mode.fail === 'missing' ? '' : sandboxNames(first).work)
    if (['rm', 'network', 'volume'].includes(args[1]!)) return result('')
    if (args[1] === 'system' && args[2] === 'df') return result(mode.usage)
    if (args[1] === 'stop') return result('')
    if (args[1] === 'info') return result(JSON.stringify(mode.seccomp ? ['name=seccomp,profile=builtin', 'name=cgroupns'] : ['name=cgroupns']))
    if (args[1] === 'ps' && args.includes('-aq')) return result('')
    if (args[1] === 'ps') return result(Array.from(running, (id) => sandboxNames(id).gate + '\trunning').join('\n'))
    if (args[1] === 'inspect' && args.includes('--type')) return result(inspectedSandbox(/^mde-(.*)-agent$/.exec(args.at(-1)!)![1]!, image, running.has(first), (containers) => {
      if (mode.fail === 'container') containers.gate.id = 'd'.repeat(64)
      if (mode.fail === 'image') containers.web.image = 'sha256:' + 'e'.repeat(64)
      if (mode.fail === 'network') containers.agent.host.NetworkMode = 'bridge'
    }))
    if (args[1] === 'inspect') return result(args.slice(4).map(() => running.has(first)).join('\n'))
    if (args[1] === 'create' && args.includes('mde-export')) return result('helper')
    if (args[1] === 'start' && args[2] === '-a') return result('b'.repeat(40))
    if (args[1] === 'start' || args[1] === 'cp') return result('')
    if (args[1] === 'exec') return result('b'.repeat(40))
    throw new Error('Unexpected Docker operation')
  })
  /** What reached each gate, in order, as `<sandbox>:<what>`. */
  const requests: string[] = []
  const gates = new Map<string, { handlers: GateLinkHandlers; end: () => void }>()
  const rulesSent: GateRules[] = []
  const inForce = new Map<string, bigint>()
  const configs: string[] = []
  const decisions: { id: string; allow: boolean }[] = []
  const externals: unknown[] = []
  // A test may answer Git itself; unanswered calls get the unbundled export commit.
  const git: { handler?: (args: string[]) => { code: number; stdout: string; stderr: string } | undefined } = {}
  const manager = new SandboxManager({
    db, settings,
    host: {
      run, open: () => { throw new Error('Unexpected pipe') }, tempDir: async () => dir, removeTempDir: async () => undefined,
      writeFile: async () => { throw new Error('Unexpected file write') },
      copyIn: async () => { throw new Error('Unexpected file copy') },
    },
    proxyBinary: () => null, opencodeBinary: async () => '', emit: () => undefined,
    git: () => async (args) => git.handler?.(args) ?? ({ code: 0, stdout: 'b'.repeat(40) + ' ' + docker.findLast((item) => item.includes('mde-export'))?.at(-1), stderr: '' }),
    links: {
      gate(_host, argv, handlers) {
        const id = [first, second].find((item) => sandboxParts(item).link === argv.at(-1))!
        const at = id === first ? '1' : '2'
        let open = mode.fail !== 'offline'
        const reach = (what: string) => {
          if (!open) throw new Error('not connected')
          requests.push(`${at}:${what}`)
        }
        const end = () => {
          if (!open) return
          open = false
          gates.delete(id)
          handlers.closed()
        }
        gates.set(id, { handlers, end })
        requests.push(`${at}:open`)
        return {
          ready: open ? Promise.resolve() : Promise.reject(new Error('offline')),
          async setRules(rules) {
            reach('rules')
            rulesSent.push(rules)
            if (at === '1' && ['timeout', 'reject'].includes(mode.fail)) throw new Error(mode.fail)
            const revision = BigInt(rulesSent.length)
            inForce.set(at, revision)
            return revision
          },
          async alive(revision) { reach('alive'); return mode.renew && inForce.get(at) === revision },
          async block() { reach('block'); inForce.delete(at) },
          async answer(answered, allow) { reach('answer'); decisions.push({ id: answered, allow }); return mode.fail !== 'expired' },
          async external(host, port, bytes) {
            externals.push({ host, port, bytes })
            return host === 'llm.example' ? null : 'not a model endpoint of this sandbox'
          },
          close: end,
        }
      },
      chat() {
        let open = true
        return { fetch: async () => Response.json({}), helpersReady: async () => true, get open() { return open }, close: () => { open = false } }
      },
      async send(_host, _argv, input) {
        if (mode.fail === 'config') throw new Error('no helper')
        configs.push(input)
      },
    },
  })
  cleanups.push(() => {
    manager.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  return { manager, settings, docker, running, mode, requests, inForce, rulesSent, gates, configs, decisions, db, externals, git }
}

const asked = (id: string, extra: Partial<GateQuestion> = {}): GateQuestion =>
  ({ type: 'question', id, left: 60_000, via: 'connect', model: false, host: 'pkg.example', port: 443, provider: '', method: '', path: '', ...extra })
const line = (seq: number) => ({ seq, kind: 'ask' as const, id: `c${seq}`, host: 'pkg.example', port: 443 })

/** A project repository for Bring back: its branches, which ones worktrees have open, and the branch moves asked for. */
function project(harnessGit: ReturnType<typeof harness>['git'], docker: string[][]) {
  const tips = new Map<string, string>()
  const checkedOut = new Set<string>()
  const moves: string[][] = []
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
  harnessGit.handler = (args) => {
    if (args[0] === 'for-each-ref') return ok([...tips].map(([name, sha]) => `${sha} refs/heads/${name}`).join('\n'))
    if (args[0] === 'worktree') return ok(['worktree /repo', 'HEAD ' + 'c'.repeat(40), ...[...checkedOut].map((name) => `branch refs/heads/${name}`)].join('\n'))
    if (args[0] === 'update-ref') {
      moves.push(args)
      const [ref, next, old] = args.slice(-3) as [string, string, string]
      const name = ref.replace('refs/heads/', '')
      if ((tips.get(name) ?? '0'.repeat(40)) !== old) return { code: 128, stdout: '', stderr: 'cannot lock ref' }
      tips.set(name, next)
      return ok()
    }
    if (args[0] === 'bundle') return ok('b'.repeat(40) + ' ' + docker.findLast((item) => item.includes('mde-export'))?.at(-1))
    return undefined
  }
  return { tips, checkedOut, moves }
}

it('moves the branch only while it is where the last Bring back left it and no worktree has it open (P1.7)', async () => {
  const { manager, docker, git, db } = harness()
  const repo = project(git, docker)
  const zeros = '0'.repeat(40)
  const b = 'b'.repeat(40)

  // First Bring back: the branch must not exist yet.
  await expect(manager.exportChanges(first)).resolves.toEqual({ status: 'done', branch: 'main', commit: b })
  expect(repo.moves.at(-1)?.slice(-3)).toEqual(['refs/heads/main', b, zeros])
  expect(listed(db, 'sandbox')[0]!.exported).toEqual({ branch: 'main', commit: b })

  // Again, untouched: moved with the last commit as the expected old value.
  await expect(manager.exportChanges(first)).resolves.toMatchObject({ status: 'done' })
  expect(repo.moves.at(-1)?.slice(-1)).toEqual([b])

  // Open in a worktree: left alone.
  repo.checkedOut.add('main')
  const moves = repo.moves.length
  await expect(manager.exportChanges(first)).resolves.toEqual({ status: 'conflict', reason: 'checked-out', branch: 'main', suggestion: 'main-2' })
  repo.checkedOut.delete('main')

  // A commit of the person's own on it: left alone.
  repo.tips.set('main', 'd'.repeat(40))
  await expect(manager.exportChanges(first)).resolves.toMatchObject({ status: 'conflict', reason: 'changed', branch: 'main' })
  expect(repo.moves).toHaveLength(moves)
  expect(repo.tips.get('main')).toBe('d'.repeat(40))

  // A new branch skips the names already taken, and later Bring backs follow it.
  repo.tips.set('main-2', 'e'.repeat(40))
  await expect(manager.exportChanges(first, true)).resolves.toEqual({ status: 'done', branch: 'main-3', commit: b })
  expect(repo.moves.at(-1)?.slice(-3)).toEqual(['refs/heads/main-3', b, zeros])
  await expect(manager.exportChanges(first)).resolves.toMatchObject({ status: 'done', branch: 'main-3' })
  expect(repo.tips.get('main')).toBe('d'.repeat(40))
})

it('treats a branch that moved between the check and the move as changed', async () => {
  const { manager, docker, git } = harness()
  const repo = project(git, docker)
  const handler = git.handler!
  git.handler = (args) => {
    // Someone commits on the branch right after MDE read it.
    if (args[0] === 'update-ref') repo.tips.set('main', 'f'.repeat(40))
    return handler(args)
  }
  await expect(manager.exportChanges(first)).resolves.toEqual({ status: 'conflict', reason: 'changed', branch: 'main', suggestion: 'main-2' })
  expect(repo.tips.get('main')).toBe('f'.repeat(40))
})

it('leaves an existing branch alone on the first Bring back, since MDE cannot tell whose commits it holds', async () => {
  const { manager, docker, git } = harness()
  const repo = project(git, docker)
  repo.tips.set('main', 'd'.repeat(40))
  await expect(manager.exportChanges(first)).resolves.toMatchObject({ status: 'conflict', reason: 'changed' })
  expect(repo.moves).toEqual([])
})

it('scopes the log, the upload count and questions to one run of the gate', async () => {
  const { manager, gates } = harness()
  await manager.start(first)
  const gate = () => gates.get(first)!.handlers
  gate().hello('old')
  gate().event(line(6), 1000, 500)
  gate().question(asked('a'))
  expect(await manager.state(first)).toMatchObject({ uploaded: 500, questions: [{ id: 'a' }], events: [{ seq: 6, time: Date.now() - 1000 }] })

  await manager.stop(first)
  expect(gates.size).toBe(0)
  await manager.start(first)
  // The same run repeats its log on a new link: nothing is there twice.
  gate().hello('old')
  gate().event(line(6), 2000, 500)
  gate().event(line(7), 0, 600)
  expect((await manager.state(first)).events.map((event) => event.seq)).toEqual([6, 7])
  expect((await manager.state(first)).questions).toEqual([])
  gate().hello('new')
  expect(await manager.state(first)).toMatchObject({ uploaded: 0, events: [] })
  gate().event(line(1), 0, 5)
  expect(await manager.state(first)).toMatchObject({ uploaded: 5, events: [{ seq: 1 }] })
})

it('shows only what the gate still asks, and saves no rule for an answer that came too late', async () => {
  const { manager, gates, mode, decisions } = harness()
  await manager.start(first)
  const { handlers } = gates.get(first)!
  handlers.question(asked('a'))
  handlers.question(asked('b', { left: 10_000 }))
  expect((await manager.state(first)).questions).toMatchObject([{ id: 'a' }, { id: 'b', expiresAt: Date.now() + 10_000 }])
  handlers.questionGone('a')
  expect((await manager.state(first)).questions.map((question) => question.id)).toEqual(['b'])
  await vi.advanceTimersByTimeAsync(10_000)
  await expect(manager.decide(first, 'b', 'sandbox')).rejects.toThrow(/no longer waiting/)
  expect(decisions).toEqual([])
  handlers.questionGone('b')
  handlers.question(asked('c'))
  mode.fail = 'expired'
  await expect(manager.decide(first, 'c', 'sandbox')).rejects.toThrow(/no longer waiting/)
  expect(await manager.state(first)).toMatchObject({ questions: [], allow: [] })
})

it('serializes exports, thread registration, stop and deletion per sandbox', async () => {
  const { manager, docker } = harness()
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const attached = manager.withThread(first, async () => {
    expect((await manager.endpoint(first)).url).toBe(SANDBOX_ORIGIN)
    await gate
  })
  const exports = [manager.exportChanges(first), manager.exportChanges(first)]
  const join = manager.join(first, 'project')
  const stop = manager.stop(first)
  const remove = manager.remove(first)
  const lateJoin = expect(manager.join(first, 'project')).rejects.toThrow(/no longer exists/)
  await manager.stop(second)
  expect(docker.filter((args) => args[1] === 'stop' && args.at(-1) !== sandboxParts(first).link)).toHaveLength(1)
  expect(docker.some((args) => args.includes('mde-export'))).toBe(false)
  release()
  await Promise.all([attached, ...exports, join, stop, remove, lateJoin])
  const scripts = docker.filter((args) => args.includes('mde-export'))
  expect(scripts).toHaveLength(2)
  expect(scripts[0]?.at(-2)).not.toBe(scripts[1]?.at(-2))
  expect(docker.filter((args) => args.at(-1) !== sandboxParts(first).link)
    .filter((args) => args.includes('mde-export') || ['cp', 'stop', 'rm'].includes(args[1]!))
    .map((args) => args[1])).toEqual(['stop', 'create', 'cp', 'rm', 'create', 'cp', 'rm', 'stop', 'rm'])
})

it('releases the checkout after a failed thread and refuses new sessions after deletion', async () => {
  const { manager } = harness()
  await expect(manager.withThread(first, async () => { throw new Error('session failed') })).rejects.toThrow('session failed')
  await manager.remove(first)
  const work = vi.fn(async () => undefined)
  await expect(manager.withThread(first, work)).rejects.toThrow(/no longer exists/)
  expect(work).not.toHaveBeenCalled()
})

it('reconciles a gate nobody watches, serializes local and global saves and never starts a stopped sandbox', async () => {
  const { manager, requests, docker, rulesSent } = harness()
  await manager.refreshPolicies()
  expect(requests).toEqual(['1:open', '1:rules'])
  await Promise.all([
    manager.setRules(first, [rule]),
    manager.saveSettings({ ...SANDBOX_DEFAULT_SETTINGS, deny: [rule] }),
    manager.setRules(second, [rule]),
  ])
  expect(rulesSent.map(({ allow, deny }) => [allow, deny])).toEqual([[[], []], [[rule], []], [[rule], [rule]]])
  expect(docker.some((args) => args[1] === 'start')).toBe(false)
  expect(requests.some((request) => request.startsWith('2:'))).toBe(false)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(requests.at(-1)).toBe('1:alive')
  manager.dispose()
  const before = requests.length
  await vi.advanceTimersByTimeAsync(30_000)
  expect(requests).toHaveLength(before)
})

it.each(['timeout', 'reject', 'config'])('blocks on %s, reports partial delivery and retries only the failed sandbox', async (failure) => {
  const { manager, running, mode, requests, inForce, settings } = harness()
  if (failure !== 'config') running.add(second)
  mode.fail = failure
  const result = await manager.saveSettings({ ...SANDBOX_DEFAULT_SETTINGS, deny: [rule] })
  expect((await settings.get()).deny).toEqual([rule])
  expect(result.policyWarnings).toEqual({ [first]: expect.stringMatching(/paused/) })
  expect((await manager.state(first)).policyWarning).toMatch(/Retrying/)
  expect(requests).toContain('1:block')
  expect(inForce.has('1')).toBe(false)
  if (failure !== 'config') expect(inForce.has('2')).toBe(true)
  mode.fail = ''
  await vi.advanceTimersByTimeAsync(5000)
  expect((await manager.settingsView()).policyWarnings).toEqual({})
  expect(requests.filter((request) => request === '2:rules').length).toBeLessThan(2)
  expect(inForce.has('1')).toBe(true)
})

it('hands the model helper its keys once, and again only when they change', async () => {
  const { manager, configs } = harness()
  await manager.start(first)
  await manager.setRules(first, [rule])
  expect(configs).toHaveLength(1)
  expect(JSON.parse(configs[0]!)).toMatchObject({ providers: [] })
  await manager.saveSettings({ ...SANDBOX_DEFAULT_SETTINGS, endpoints: [{ id: 'models', name: 'Models', baseUrl: 'https://llm.example/v1', models: [{ id: 'm' }] }] })
  expect(configs.map((config) => JSON.parse(config).providers)).toEqual([[], [{ id: 'models', baseURL: 'https://llm.example/v1' }]])
  await manager.stop(first)
  await manager.start(first)
  expect(configs).toHaveLength(3)
})

it('recovers after Docker returns, then repairs a failed renewal using the latest sandbox rules', async () => {
  const { manager, mode, rulesSent } = harness()
  mode.docker = false
  mode.fail = 'offline'
  await manager.setRules(first, [rule])
  expect((await manager.state(first)).policyWarning).toMatch(/unconfirmed/)
  mode.docker = true
  mode.fail = ''
  await vi.advanceTimersByTimeAsync(5000)
  expect(rulesSent.at(-1)?.allow).toEqual([rule])
  mode.renew = false
  await vi.advanceTimersByTimeAsync(10_000)
  expect((await manager.state(first)).policyWarning).toMatch(/paused/)
  await manager.setRules(first, [])
  await vi.advanceTimersByTimeAsync(5000)
  expect((await manager.state(first)).policyWarning).toBeUndefined()
  expect(rulesSent.map((rules) => rules.allow)).toEqual([[rule], []])
})

it('connects again when only the link was lost, and calls the sandbox stopped when its gate is', async () => {
  const { manager, gates, running, requests } = harness()
  await manager.start(first)
  gates.get(first)!.handlers.question(asked('a'))
  requests.length = 0
  gates.get(first)!.end()
  await vi.advanceTimersByTimeAsync(0)
  expect(await manager.state(first)).toMatchObject({ status: 'running', questions: [], policyWarning: expect.stringMatching(/link/) })
  await vi.advanceTimersByTimeAsync(5000)
  expect(requests).toEqual(['1:open', '1:rules'])
  expect((await manager.state(first)).policyWarning).toBeUndefined()

  running.delete(first)
  gates.get(first)!.end()
  await vi.advanceTimersByTimeAsync(0)
  expect((await manager.state(first)).status).toBe('stopped')
  requests.length = 0
  await vi.advanceTimersByTimeAsync(30_000)
  expect(requests).toEqual([])
  await expect(manager.endpoint(first)).rejects.toThrow(/stopped/)
})

it('checks the combined proxy limit before persisting either side of a rule change', async () => {
  const { manager, settings } = harness()
  const rules = Array.from({ length: 300 }, (_, i) => ({ host: 'host' + i + '.example', port: 0 }))
  await manager.setRules(first, rules.slice(0, 201))
  await expect(manager.saveSettings({ ...SANDBOX_DEFAULT_SETTINGS, allow: rules })).rejects.toThrow(/500/)
  expect((await settings.get()).allow).toEqual([])
  await manager.saveSettings({ ...SANDBOX_DEFAULT_SETTINGS, allow: rules.slice(0, 299) })
  await expect(manager.setRules(first, rules)).rejects.toThrow(/500/)
  expect((await manager.state(first)).allow).toHaveLength(201)
})

it('answers a model-host question only with Deny or by turning direct model access on, which it saves and sends', async () => {
  const { manager, gates, rulesSent, decisions, db, requests } = harness()
  await manager.start(first)
  gates.get(first)!.handlers.question(asked('c0000000000000001', { host: 'api.model.example', model: true }))
  gates.get(first)!.handlers.question(asked('c0000000000000002'))
  const state = await manager.state(first)
  expect(state.directModel).toBe(false)
  expect(state.questions).toEqual([
    expect.objectContaining({ id: 'c0000000000000001', model: true }),
    expect.not.objectContaining({ model: true }),
  ])
  // Rules cannot open a model host, so rule answers do not fit it; the switch answer fits nothing else.
  for (const decision of ['once', 'sandbox', 'always', 'deny-always'] as const) {
    await expect(manager.decide(first, 'c0000000000000001', decision)).rejects.toThrow(/does not fit/)
  }
  await expect(manager.decide(first, 'c0000000000000002', 'model')).rejects.toThrow(/does not fit/)
  expect(decisions).toEqual([])

  requests.length = 0
  await manager.decide(first, 'c0000000000000001', 'model')
  // The switch first: the gate opens a model host for a yes only once it is on.
  expect(requests).toEqual(['1:rules', '1:answer'])
  expect(decisions).toEqual([{ id: 'c0000000000000001', allow: true }])
  expect(rulesSent.at(-1)?.direct).toBe(true)
  expect(rulesSent.at(-1)?.allow).toEqual([])
  expect((await manager.state(first)).directModel).toBe(true)
  expect(listed(db, 'sandbox').find((item) => item.id === first)!.directModel).toBe(true)

  await manager.setDirectModel(first, false)
  expect(rulesSent.at(-1)?.direct).toBe(false)
  expect((await manager.state(first)).directModel).toBe(false)
  expect(listed(db, 'sandbox').find((item) => item.id === first)).not.toHaveProperty('directModel')
  // Setting what is already set sends nothing.
  const sent = rulesSent.length
  await manager.setDirectModel(first, false)
  expect(rulesSent).toHaveLength(sent)
})

it('carries a broker API call into its question and answers it only once or with Deny', async () => {
  const { manager, gates, decisions } = harness()
  await manager.start(first)
  gates.get(first)!.handlers.question(asked('c0000000000000003', { host: 'llm.example', via: 'broker', provider: 'models', method: 'POST', path: '/keys' }))
  const [call] = (await manager.state(first)).questions
  expect(call?.api).toEqual({ provider: 'models', method: 'POST', path: '/keys' })
  for (const decision of ['sandbox', 'always', 'deny-always', 'model'] as const) {
    await expect(manager.decide(first, 'c0000000000000003', decision)).rejects.toThrow(/does not fit/)
  }
  await manager.decide(first, 'c0000000000000003', 'once')
  expect(decisions).toEqual([{ id: 'c0000000000000003', allow: true }])
  expect((await manager.state(first)).allow).toEqual([])
})

it('keeps unusual and incomplete broker requests on the API card without granting host rules', async () => {
  const { manager, gates, decisions } = harness()
  await manager.start(first)
  const { question } = gates.get(first)!.handlers
  question(asked('a', { via: 'broker', provider: 'models', method: 'VERSION-CONTROL', path: '/files' }))
  question(asked('b', { via: 'broker', method: 'post; rm', path: '/' + 'x'.repeat(211) }))
  question(asked('c', { via: 'broker', model: true, method: 'post' }))
  const questions = (await manager.state(first)).questions
  expect(questions.map((question) => question.api)).toEqual([
    { provider: 'models', method: 'VERSION-CONTROL', path: '/files' },
    {},
    { method: 'post' },
  ])
  expect(decisions).toEqual([])
  for (const question of questions) {
    for (const decision of ['sandbox', 'always', 'deny-always', 'model'] as const) {
      await expect(manager.decide(first, question.id, decision)).rejects.toThrow(/does not fit/)
    }
  }
  await manager.decide(first, 'a', 'deny')
  await manager.decide(first, 'b', 'once')
  await manager.decide(first, 'c', 'once')
  expect(decisions).toEqual([{ id: 'a', allow: false }, { id: 'b', allow: true }, { id: 'c', allow: true }])
  expect((await manager.state(first)).allow).toEqual([])
})

it('asks the proxy before a review request leaves for a sandbox thread and refuses with its reason', async () => {
  const { manager, externals, settings } = harness()
  await manager.start(first)
  await manager.sendReviewer(first, 'https://llm.example/v1/chat/completions', 512)
  await expect(manager.sendReviewer(first, 'http://cloud.example:8080/v1/chat/completions', 5)).rejects.toThrow(/not a model endpoint/)
  expect(externals).toEqual([
    { host: 'llm.example', port: 443, bytes: 512 },
    { host: 'cloud.example', port: 8080, bytes: 5 },
  ])
  // The reviewer has to be on one of the settings' model endpoints.
  expect(await manager.reviewerProblem('https://llm.example/v1')).toMatch(/model endpoints/)
  await settings.save({ ...SANDBOX_DEFAULT_SETTINGS, endpoints: [{ id: 'models', name: 'Models', baseUrl: 'https://LLM.example/api/v1', models: [{ id: 'm' }] }] })
  expect(await manager.reviewerProblem('https://llm.example/v1')).toBeNull()
  expect(await manager.reviewerProblem(null)).toBeNull()
})

it('measures only the selected sandbox volumes and writable layers with a read-only Docker query', async () => {
  const { manager, mode, docker } = harness()
  const names = sandboxNames(first)
  mode.usage = [
    `volume ${names.work} 1.25GB`,
    `volume ${names.home} 24.5MB`,
    `volume ${names.seed} 3.2kB`,
    `container ${names.agent} 400B (virtual 9GB)`,
    `container ${names.gate} 0B`,
    `container ${names.web} 1B (virtual 7MB)`,
    `container ${names.model} 2B (virtual 7MB)`,
    `container ${names.work} 3GB`,
    `volume ${sandboxNames(second).work} 900GB`,
  ].join('\r\n')
  expect(await manager.diskUsage(first)).toEqual({ workspace: 1_250_000_000, home: 24_500_000, settings: 3200, containers: 403 })
  mode.usage = `volume ${names.home} 0B\nvolume ${names.work} N/A`
  expect(await manager.diskUsage(first)).toEqual({ workspace: null, home: 0, settings: null, containers: null })
  expect(docker.map((args) => args.slice(1, 3))).toEqual([['system', 'df'], ['system', 'df']])
})

it('refuses a missing checkout before Docker can create a replacement volume', async () => {
  const { manager, docker, mode } = harness()
  mode.fail = 'missing'
  await expect(manager.exportChanges(first)).rejects.toThrow(/workspace volume is missing/)
  expect(docker.map((args) => args.slice(1, 3))).toEqual([['volume', 'ls']])
})

it.each(['container', 'image', 'network'])('starts nothing when the %s is not what MDE made', async (failure) => {
  const { manager, mode, requests, docker } = harness()
  mode.fail = failure
  await expect(manager.start(first)).rejects.toThrow(/not the ones MDE made/)
  expect(docker.some((args) => args[1] === 'start')).toBe(false)
  expect(requests).toEqual([])
})

it('starts nothing while Docker does not filter system calls', async () => {
  const { manager, mode, docker } = harness()
  mode.seccomp = false
  await expect(manager.start(first)).rejects.toThrow(/seccomp/)
  expect(docker.some((args) => args[1] === 'start')).toBe(false)
})

it('starts the gate and the helpers, confirms the rules, and only then starts the agent', async () => {
  const { manager, docker, requests } = harness()
  await manager.start(first)
  const { gate, web, model, agent } = sandboxParts(first)
  expect(docker.filter((args) => args[1] === 'start')).toEqual([['docker', 'start', gate, web, model], ['docker', 'start', agent]])
  expect(requests).toEqual(['1:open', '1:rules'])
})
