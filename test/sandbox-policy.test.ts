import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { SANDBOX_DEFAULT_SETTINGS, type SandboxRule } from '@shared/sandbox'
import { SandboxManager, sandboxNames } from '../src/main/sandbox/manager'
import { SandboxSettingsStore } from '../src/main/sandbox/settings'
import type { SandboxHost } from '../src/main/sandbox/host'
import { localDocker } from './helpers/local-docker'

const first = 'sbx000000000001'
const second = 'sbx000000000002'
const image = 'sha256:' + 'a'.repeat(64)
const proxyId = (id: string) => (id === first ? 'b' : 'c').repeat(64)
const rule = { host: 'pkg.example', port: 443 }
const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.useRealTimers()
})

function harness() {
  vi.useFakeTimers()
  const dir = mkdtempSync(join(tmpdir(), 'mde-policy-'))
  const file = join(dir, 'sandboxes.json')
  writeFileSync(file, JSON.stringify([first, second].map((id) => ({
    id, folderId: 'project', host: { kind: 'native' }, stack: 'base', agentImage: 'mde-sandbox-base:test', proxyImage: image, proxyContainer: proxyId(id), token: 'token', password: 'password', branch: 'main', allow: [], seedCommit: 'a'.repeat(40),
  }))))
  const settings = new SandboxSettingsStore(join(dir, 'sandbox.json'), {
    available: () => false, encrypt: () => { throw new Error() }, decrypt: () => { throw new Error() },
  })
  const docker: string[][] = []
  const running = new Set([first])
  const mode = { docker: true, fail: '', renew: true, usage: '' }
  const run: SandboxHost['run'] = localDocker(async (_host, args) => {
    docker.push(args)
    const result = (stdout: string) => ({ code: 0, stdout, stderr: '' })
    if (!mode.docker) return { code: 1, stderr: 'offline', stdout: '' }
    if (args[1] === 'version') return result('amd64')
    if (args[1] === 'volume' && args[2] === 'ls') return result(mode.fail === 'missing' ? '' : sandboxNames(first).work)
    if (['rm', 'network', 'volume'].includes(args[1]!)) return result('')
    if (args[1] === 'system' && args[2] === 'df') return result(mode.usage)
    if (args[1] === 'stop') return result('')
    if (args[1] === 'ps') return result(Array.from(running, (id) => sandboxNames(id).proxy + '\trunning').join('\n'))
    if (args[1] === 'port') return result(args[2] === proxyId(first) ? '127.0.0.1:8001' : '127.0.0.1:8002')
    if (args[1] === 'kill') return result('')
    if (args[1] === 'inspect' && args.includes('--type')) {
      const id = args.at(-1) === sandboxNames(first).proxy ? first : second
      const port = id === first ? '8001' : '8002'
      const binding = args.at(-2)?.includes('.NetworkSettings') ? ' true 127.0.0.1:' + (mode.fail === 'port' ? '8999' : port) : ''
      return result([mode.fail === 'container' ? 'd'.repeat(64) : proxyId(id), mode.fail === 'image' ? 'sha256:' + 'e'.repeat(64) : image].join(' ') + binding)
    }
    if (args[1] === 'inspect') return result('true ' + first + ' ')
    if (args[1] === 'create' && args.includes('mde-export')) return result('helper')
    if (args[1] === 'start' && args[2] === '-a') return result('b'.repeat(40))
    if (args[1] === 'start' || args[1] === 'cp') return result('')
    if (args[1] === 'exec') return result('b'.repeat(40))
    throw new Error('Unexpected Docker operation')
  })
  const requests: string[] = []
  const polls: { query: URLSearchParams; reply: (response: Response) => void }[] = []
  const revisions = new Map<string, string>()
  const policies: { allow: SandboxRule[]; deny: SandboxRule[]; directModelAccess?: boolean }[] = []
  const decisions: { id: string; allow: boolean }[] = []
  const externals: unknown[] = []
  // A test may answer Git itself; unanswered calls get the unbundled export commit.
  const git: { handler?: (args: string[]) => { code: number; stdout: string; stderr: string } | undefined } = {}
  const manager = new SandboxManager({
    file, settings,
    host: {
      run, tempDir: async () => dir, removeTempDir: async () => undefined,
      writeFile: async () => { throw new Error('Unexpected file write') },
      copyIn: async () => { throw new Error('Unexpected file copy') },
    },
    proxyBinary: () => null, opencodeBinary: async () => '', emit: () => undefined,
    git: () => async (args) => git.handler?.(args) ?? ({ code: 0, stdout: 'b'.repeat(40) + ' ' + docker.findLast((item) => item.includes('mde-export'))?.at(-1), stderr: '' }),
    fetch: async (url, init) => {
      const { port, pathname, searchParams } = new URL(String(url))
      if (pathname === '/api/session/active') return Response.json({})
      // Allow a delayed response even after cancellation to exercise the watcher guard.
      if (pathname === '/events') return new Promise<Response>((reply) => polls.push({ query: searchParams, reply }))
      requests.push(port + pathname)
      const current = revisions.get(port) ?? 'start'
      const body = JSON.parse(String(init?.body ?? '{}'))
      if (pathname === '/health' && mode.fail === 'offline') throw new Error('offline')
      if (pathname === '/health') return Response.json(mode.fail === 'legacy' ? { ok: true } : { ok: true, revision: current })
      if (pathname === '/policy') {
        policies.push(body.policy)
        if (body.previous !== current) return new Response(null, { status: 409 })
        if (port === '8001' && mode.fail === 'timeout') throw new Error('timeout')
        if (port === '8001' && mode.fail === 'reject') return new Response(null, { status: 400 })
        revisions.set(port, body.revision)
        return Response.json({ ok: true, revision: port === '8001' && mode.fail === 'wrong' ? 'wrong' : body.revision })
      }
      if (pathname === '/block') {
        revisions.delete(port)
        return Response.json({ blocked: true })
      }
      if (pathname === '/external') {
        externals.push(body)
        return Response.json(body.host === 'llm.example' ? { ok: true, reason: '' } : { ok: false, reason: 'not a model endpoint of this sandbox' })
      }
      if (pathname === '/decide') {
        decisions.push(body)
        return Response.json({ pending: mode.fail !== 'expired' })
      }
      if (pathname === '/renew') return Response.json({ ok: mode.renew && current === body.revision, revision: current })
      throw new Error('Unexpected proxy request')
    },
  })
  cleanups.push(() => {
    manager.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  return { manager, settings, docker, running, mode, requests, revisions, policies, polls, decisions, file, externals, git }
}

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
  const { manager, docker, git, file } = harness()
  const repo = project(git, docker)
  const zeros = '0'.repeat(40)
  const b = 'b'.repeat(40)

  // First Bring back: the branch must not exist yet.
  await expect(manager.exportChanges(first)).resolves.toEqual({ status: 'done', branch: 'main', commit: b })
  expect(repo.moves.at(-1)?.slice(-3)).toEqual(['refs/heads/main', b, zeros])
  expect(JSON.parse(readFileSync(file, 'utf8'))[0].exported).toEqual({ branch: 'main', commit: b })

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

it('discards obsolete polls and scopes questions, uploads and sequence numbers to one proxy run', async () => {
  const { manager, polls } = harness()
  function poll(index: number) {
    const request = polls[index]
    if (!request) throw new Error(`Missing event poll ${index}`)
    return request
  }
  const ask = { kind: 'ask', host: 'pkg.example', port: 443, expiresAt: Date.now() + 60_000 }
  const old = { runId: 'old', uploaded: 500, events: [{ ...ask, id: 'a', seq: 6 }], pending: [{ ...ask, id: 'a', seq: 6 }] }
  await manager.start(first)
  poll(0).reply(Response.json(old))
  await vi.advanceTimersByTimeAsync(0)
  expect(poll(1).query.get('after')).toBe('6')
  expect(poll(1).query.get('runId')).toBe('old')
  expect(await manager.state(first)).toMatchObject({ uploaded: 500, questions: [{ id: 'a' }] })

  await manager.stop(first)
  await manager.start(first)
  expect(poll(2).query.get('after')).toBe('0')
  expect(await manager.state(first)).toMatchObject({ uploaded: 0, questions: [], events: [] })
  poll(2).reply(Response.json({ ...old, runId: 'second' }))
  await vi.advanceTimersByTimeAsync(0)
  // The process also restarts under an existing watcher.
  poll(3).reply(Response.json({ runId: 'third', pending: [{ ...ask, id: 'b', seq: 1 }], events: [{ ...ask, id: 'b', seq: 1 }] }))
  await vi.advanceTimersByTimeAsync(0)
  poll(1).reply(Response.json(old))
  await vi.advanceTimersByTimeAsync(0)
  expect(polls).toHaveLength(5)
  expect(poll(4).query.get('after')).toBe('1')
  expect(poll(4).query.get('runId')).toBe('third')
  expect(await manager.state(first)).toMatchObject({ uploaded: 0, questions: [{ id: 'b' }], events: [{ seq: 1 }] })
})

it('replays history without reopening prompts and expires a live request at its original deadline while offline', async () => {
  const { manager, polls, decisions } = harness()
  const expiresAt = Date.now() + 60_000
  const ask = { kind: 'ask', ...rule, expiresAt }
  await vi.advanceTimersByTimeAsync(50_000)
  await manager.start(first)
  polls[0]!.reply(Response.json({
    runId: 'run',
    events: [{ ...ask, id: 'answered', seq: 3 }],
    pending: [{ ...ask, id: 'waiting' }, { ...ask, id: 'expired', expiresAt: Date.now() }],
  }))
  await vi.advanceTimersByTimeAsync(0)
  expect(await manager.state(first)).toMatchObject({
    events: [{ id: 'answered' }],
    questions: [{ id: 'waiting', expiresAt }],
  })
  await vi.advanceTimersByTimeAsync(9_999)
  expect((await manager.state(first)).questions).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect((await manager.state(first)).questions).toEqual([])
  await expect(manager.decide(first, 'waiting', 'sandbox')).rejects.toThrow(/no longer waiting/)
  expect(decisions).toEqual([])
})

it('removes withdrawn prompts without log events and never saves a rule if the proxy rejects a late answer', async () => {
  const { manager, polls, mode } = harness()
  await manager.start(first)
  const ask = { kind: 'ask', ...rule, expiresAt: Date.now() + 60_000 }
  polls[0]!.reply(Response.json({ pending: [{ ...ask, id: 'a' }, { ...ask, id: 'b' }] }))
  await vi.advanceTimersByTimeAsync(0)
  expect((await manager.state(first)).questions).toHaveLength(2)
  polls[1]!.reply(Response.json({ pending: [{ ...ask, id: 'b' }] }))
  await vi.advanceTimersByTimeAsync(0)
  expect((await manager.state(first)).questions.map((q) => q.id)).toEqual(['b'])
  mode.fail = 'expired'
  await expect(manager.decide(first, 'b', 'sandbox')).rejects.toThrow(/no longer waiting/)
  polls[2]!.reply(Response.json({ pending: [{ ...ask, id: 'b' }] }))
  await vi.advanceTimersByTimeAsync(0)
  expect(await manager.state(first)).toMatchObject({ questions: [], allow: [] })
})

it('serializes exports, thread registration, stop and deletion per sandbox', async () => {
  const { manager, docker } = harness()
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const attached = manager.withThread(first, async () => {
    expect((await manager.endpoint(first)).url).toContain('8001')
    await gate
  })
  const exports = [manager.exportChanges(first), manager.exportChanges(first)]
  const join = manager.join(first, 'project')
  const stop = manager.stop(first)
  const remove = manager.remove(first)
  const lateJoin = expect(manager.join(first, 'project')).rejects.toThrow(/no longer exists/)
  await manager.stop(second)
  expect(docker.filter((args) => args[1] === 'stop')).toHaveLength(1)
  expect(docker.some((args) => args.includes('mde-export'))).toBe(false)
  release()
  await Promise.all([attached, ...exports, join, stop, remove, lateJoin])
  const scripts = docker.filter((args) => args.includes('mde-export'))
  expect(scripts).toHaveLength(2)
  expect(scripts[0]?.at(-2)).not.toBe(scripts[1]?.at(-2))
  expect(docker.filter((args) => args.includes('mde-export') || ['cp', 'stop', 'rm'].includes(args[1]!))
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

it('reconciles an unwatched proxy, serializes local and global saves and never starts a stopped sandbox', async () => {
  const { manager, requests, docker, policies } = harness()
  await manager.refreshPolicies()
  expect(requests).toEqual(['8001/health', '8001/policy'])
  await Promise.all([
    manager.setRules(first, [rule]),
    manager.saveSettings({ ...SANDBOX_DEFAULT_SETTINGS, deny: [rule] }),
    manager.setRules(second, [rule]),
  ])
  expect(policies.map(({ allow, deny }) => [allow, deny])).toEqual([[[], []], [[rule], []], [[rule], [rule]]])
  expect(docker.some((args) => args[1] === 'start')).toBe(false)
  expect(requests.some((request) => request.startsWith('8002'))).toBe(false)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(requests.at(-1)).toBe('8001/renew')
  manager.dispose()
  const before = requests.length
  await vi.advanceTimersByTimeAsync(30_000)
  expect(requests).toHaveLength(before)
})

it.each(['wrong', 'timeout', 'reject'])('blocks on %s, reports partial delivery and retries only the failed sandbox', async (failure) => {
  const { manager, running, mode, requests, revisions, settings } = harness()
  running.add(second)
  mode.fail = failure
  const result = await manager.saveSettings({ ...SANDBOX_DEFAULT_SETTINGS, deny: [rule] })
  expect((await settings.get()).deny).toEqual([rule])
  expect(result.policyWarnings).toEqual({ [first]: expect.stringMatching(/paused/) })
  expect((await manager.state(first)).policyWarning).toMatch(/Retrying/)
  expect(requests).toContain('8001/block')
  expect(revisions.has('8001')).toBe(false)
  expect(revisions.has('8002')).toBe(true)
  mode.fail = ''
  await vi.advanceTimersByTimeAsync(5000)
  expect((await manager.settingsView()).policyWarnings).toEqual({})
  expect(requests.filter((request) => request === '8002/policy')).toHaveLength(1)
  expect(revisions.has('8001')).toBe(true)
})

it('recovers after Docker returns, then repairs a failed renewal using the latest sandbox rules', async () => {
  const { manager, mode, policies } = harness()
  mode.docker = false
  await manager.setRules(first, [rule])
  expect((await manager.state(first)).policyWarning).toMatch(/unconfirmed/)
  mode.docker = true
  await vi.advanceTimersByTimeAsync(5000)
  expect(policies.at(-1)?.allow).toEqual([rule])
  mode.renew = false
  await vi.advanceTimersByTimeAsync(10_000)
  expect((await manager.state(first)).policyWarning).toMatch(/paused/)
  await manager.setRules(first, [])
  await vi.advanceTimersByTimeAsync(5000)
  expect((await manager.state(first)).policyWarning).toBeUndefined()
  expect(policies.map((policy) => policy.allow)).toEqual([[rule], []])
})

it.each(['legacy', 'offline'])('stops an old proxy (%s) and still permits offline export', async (failure) => {
  const { manager, mode, docker, requests } = harness()
  mode.fail = failure
  await manager.refreshPolicies()
  expect(requests).toEqual(['8001/health'])
  expect(docker).toContainEqual(['docker', 'kill', proxyId(first)])
  expect((await manager.state(first)).policyWarning).toMatch(/old proxy/)
  await expect(manager.exportChanges(first)).resolves.toMatchObject({ commit: 'b'.repeat(40) })
  const names = sandboxNames(first)
  expect(docker.filter((args) => args[1] === 'start')).toEqual([['docker', 'start', '-a', 'helper']])
  expect(docker.find((args) => args.includes('mde-export'))).toEqual(expect.arrayContaining([
    '--network', 'none', '--pull', 'never', '--cap-drop', 'ALL', '--user', '1000:1000', '--entrypoint', '/bin/sh',
    `type=volume,source=${names.work},target=/workspace,volume-nocopy`,
  ]))
  expect(requests).toEqual(['8001/health'])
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
  const { manager, polls, policies, decisions, file } = harness()
  await manager.start(first)
  polls[0]!.reply(Response.json({ runId: 'run', pending: [
    { kind: 'ask', expiresAt: Date.now() + 60_000, id: 'c0000000000000001', seq: 1, host: 'api.model.example', port: 443, model: true },
    { kind: 'ask', expiresAt: Date.now() + 60_000, id: 'c0000000000000002', seq: 2, host: 'pkg.example', port: 443 },
  ] }))
  await vi.advanceTimersByTimeAsync(0)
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

  await manager.decide(first, 'c0000000000000001', 'model')
  expect(decisions).toEqual([{ id: 'c0000000000000001', allow: true }])
  expect(policies.at(-1)?.directModelAccess).toBe(true)
  expect(policies.at(-1)?.allow).toEqual([])
  expect((await manager.state(first)).directModel).toBe(true)
  expect(JSON.parse(readFileSync(file, 'utf8')).find((item: { id: string }) => item.id === first).directModel).toBe(true)

  await manager.setDirectModel(first, false)
  expect(policies.at(-1)).not.toHaveProperty('directModelAccess')
  expect((await manager.state(first)).directModel).toBe(false)
  expect(JSON.parse(readFileSync(file, 'utf8')).find((item: { id: string }) => item.id === first)).not.toHaveProperty('directModel')
  // Setting what is already set sends nothing.
  const sent = policies.length
  await manager.setDirectModel(first, false)
  expect(policies).toHaveLength(sent)
})

it('carries a broker API call into its question and answers it only once or with Deny', async () => {
  const { manager, polls, decisions } = harness()
  await manager.start(first)
  polls[0]!.reply(Response.json({ runId: 'run', pending: [
    { kind: 'ask', expiresAt: Date.now() + 60_000, id: 'c0000000000000003', seq: 1, host: 'llm.example', port: 443, via: 'broker', provider: 'models', method: 'POST', path: '/keys' },
  ] }))
  await vi.advanceTimersByTimeAsync(0)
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
  const { manager, polls, decisions } = harness()
  await manager.start(first)
  const ask = { kind: 'ask', expiresAt: Date.now() + 60_000, host: 'llm.example', port: 443, via: 'broker' }
  polls[0]!.reply(Response.json({ runId: 'run', pending: [
    { ...ask, id: 'a', seq: 1, provider: 'models', method: 'VERSION-CONTROL', path: '/files' },
    { ...ask, id: 'b', seq: 2, method: 'post; rm', path: '/' + 'x'.repeat(211) },
    { ...ask, id: 'c', seq: 3, model: true, method: 'post' },
  ] }))
  await vi.advanceTimersByTimeAsync(0)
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
    { via: 'reviewer', host: 'llm.example', port: 443, sent: 512 },
    { via: 'reviewer', host: 'cloud.example', port: 8080, sent: 5 },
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
    `container ${names.proxy} 0B`,
    `container ${names.work} 3GB`,
    `volume ${sandboxNames(second).work} 900GB`,
  ].join('\r\n')
  expect(await manager.diskUsage(first)).toEqual({ workspace: 1_250_000_000, home: 24_500_000, settings: 3200, containers: 400 })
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

it.each(['container', 'image', 'port'])('withholds the token and policy from a mismatched proxy %s on reconnect', async (failure) => {
  const { manager, mode, requests, docker } = harness()
  await manager.settingsView()
  mode.fail = failure
  await manager.refreshPolicies()
  expect(requests).toEqual([])
  expect(docker.some((args) => args[1] === 'kill')).toBe(false)
  expect((await manager.state(first)).policyWarning).toMatch(/identity/)
  mode.fail = ''
  await vi.advanceTimersByTimeAsync(5000)
  expect(requests).toEqual(['8001/health', '8001/policy'])
})

it('refuses to start a replaced proxy and rechecks the ID before renewing an active lease', async () => {
  const { manager, mode, requests, docker } = harness()
  await manager.settingsView()
  mode.fail = 'image'
  await expect(manager.start(first)).rejects.toThrow(/identity/)
  expect(docker.some((args) => args[1] === 'start')).toBe(false)
  mode.fail = ''
  await manager.start(first)
  requests.length = 0
  mode.fail = 'container'
  await vi.advanceTimersByTimeAsync(10_000)
  expect(requests).toEqual([])
  expect((await manager.state(first)).policyWarning).toMatch(/identity/)
})
