// End-to-end check of a real sandbox against Docker on this machine. It builds images, starts containers and
// talks to OpenCode inside, so it only runs when asked: MDE_SANDBOX_LIVE=1 npx vitest run test/sandbox-live.test.ts
// Needs Docker, a Linux OpenCode on the PATH and `npm run sandbox-proxy`.
import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { InboxFolder } from '@shared/types'
import { createGitMutationRunner } from '../src/main/git'
import { listCommandFolder, readCommandFolderFile } from '../src/main/files/tree'
import { fetchInboxGit, readInboxGitChanges, readInboxGitDiff, readInboxGitGraph } from '../src/main/inbox/changes'
import { targetSession } from '../src/main/opencode/service/discovery'
import { defaultSandboxHost } from '../src/main/sandbox/host'
import { SandboxManager, sandboxNames } from '../src/main/sandbox/manager'
import { resolveOpenCodeBinary } from '../src/main/sandbox/opencode-binary'
import { SANDBOX_RECIPE_PRESETS } from '../src/renderer/components/inbox/sandbox-recipe-presets'
import { SandboxSettingsStore } from '../src/main/sandbox/settings'
import { memoryDatabase } from './helpers/database'

const live = process.env.MDE_SANDBOX_LIVE === '1'
const HOST_BRIDGE = live
  ? execFileSync('docker', ['network', 'inspect', 'bridge', '--format', '{{(index .IPAM.Config 0).Gateway}}'], { encoding: 'utf8' }).trim()
  : ''

describe.skipIf(!live)('sandbox (live Docker)', () => {
  const work = live ? mkdtempSync(join(tmpdir(), 'mde-sandbox-live-')) : ''
  const repo = join(work, 'repo')
  let llm: Server
  const seen: Array<{ path: string; auth: string | undefined }> = []
  let manager: SandboxManager
  let reopen: () => SandboxManager
  let sandboxId = ''

  beforeAll(async () => {
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'first'])
    llm = createServer((request, response) => {
      seen.push({ path: request.url ?? '', auth: request.headers.authorization })
      request.resume()
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        const chunk = (delta: object, finish: string | null) => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'coder', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
        response.end(chunk({ role: 'assistant', content: 'sandbox-pong' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n')
      })
    })
    await new Promise<void>((resolve) => llm.listen(18099, HOST_BRIDGE, resolve))
    const db = memoryDatabase()
    const settings = new SandboxSettingsStore(db, {
      available: () => true,
      encrypt: (text) => Buffer.from(text),
      decrypt: (data) => data.toString(),
    })
    const current = await settings.get()
    await settings.save({
      ...current,
      upstream: null,
      askSeconds: 5,
      // Every image here is built trusting an extra authority, the way it is behind a proxy that inspects HTTPS.
      ca: readFileSync(join(__dirname, 'fixtures', 'sandbox', 'test-ca.pem'), 'utf8'),
      endpoints: [{ id: 'models', name: 'Local models', baseUrl: 'http://host.docker.internal:18099/v1', key: 'real-key', models: [{ id: 'coder' }] }],
      recipes: [SANDBOX_RECIPE_PRESETS.find((preset) => preset.key === 'go')!.recipe],
    })
    reopen = () => new SandboxManager({
      db,
      host: defaultSandboxHost,
      settings,
      git: (host, directory) => createGitMutationRunner({ ...targetSession(host), path: directory }, directory),
      programs: (arch) => {
        const folder = join(__dirname, '..', 'resources', 'sandbox-proxy', arch)
        return { gate: join(folder, 'mde-sandbox-gate'), helper: join(folder, 'mde-sandbox-proxy') }
      },
      opencodeBinary: (host) => resolveOpenCodeBinary(host, 'opencode'),
      emit: () => undefined,
    })
    manager = reopen()
  }, 60_000)

  afterAll(async () => {
    if (sandboxId) await manager.remove(sandboxId).catch(() => undefined)
    manager?.dispose()
    llm?.close()
    rmSync(work, { recursive: true, force: true })
  })

  it('starts OpenCode that only reaches the in-house endpoint, through the broker', async () => {
    const folder: InboxFolder = { id: 'fld_live', name: 'repo', directory: repo, target: { kind: 'native' }, createdAt: 0, lastUsedAt: 0 }
    const { record, directory } = await manager.create(folder, 'main', 'base')
    sandboxId = record.id
    expect(directory).toBe('/workspace')
    const { url, password, fetch } = await manager.endpoint(record.id)
    const auth = { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`, 'content-type': 'application/json' }
    const created = await (await fetch(`${url}/api/session`, { method: 'POST', headers: auth, body: JSON.stringify({ agent: 'build', model: { id: 'coder', providerID: 'models' }, location: { directory } }) })).json() as { data: { id: string } }
    await fetch(`${url}/api/session/${created.data.id}/prompt`, { method: 'POST', headers: auth, body: JSON.stringify({ text: 'say pong' }) })
    let text = ''
    for (let attempt = 0; attempt < 40 && !text.includes('sandbox-pong'); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      text = await (await fetch(`${url}/api/session/${created.data.id}/message`, { headers: auth })).text()
    }
    expect(text).toContain('sandbox-pong')
    expect(seen.some((request) => request.path.startsWith('/v1/chat/completions'))).toBe(true)
    // The agent only ever held a placeholder; the broker sent the real key.
    expect(seen.every((request) => request.auth === 'Bearer real-key')).toBe(true)
    // Everything OpenCode sends is inference, so the broker never held it for a question (P1.10).
    const inference = /^\/v1\/(chat\/completions|completions|responses|embeddings|models(\/[^/]+)?)$/
    expect(seen.map((request) => request.path.split('?')[0] ?? '').filter((path) => !inference.test(path))).toEqual([])
    const events = (await manager.state(record.id)).events
    expect(events.filter((event) => event.via === 'broker' && (event.kind === 'ask' || event.kind === 'block'))).toEqual([])
  }, 15 * 60_000)

  function curl(args: string[]) {
    const names = sandboxNames(sandboxId)
    return new Promise<string>((resolve) => {
      execFile('docker', ['exec', names.agent, 'curl', '-sS', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '20', ...args], { encoding: 'utf8' }, (_error, stdout, stderr) => resolve(`${stdout}${stderr}`))
    })
  }

  // Distinguish a blocked TCP connection from an HTTP error or a broken docker exec.
  async function expectIsolated(address: string) {
    await expect(promisify(execFile)('docker', [
      'exec', sandboxNames(sandboxId).agent, 'curl', '--noproxy', '*', '--silent', '--show-error',
      '--connect-timeout', '3', '--max-time', '5', '--output', '/dev/null', '--write-out', '%{remote_ip}', address,
    ])).rejects.toMatchObject({ code: expect.toBeOneOf([7, 28]), stdout: '' })
  }

  async function refuseExample() {
    const asked = (async () => {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const state = await manager.state(sandboxId)
        const question = state.questions.find((item) => item.host === 'example.org')
        if (question) {
          await manager.decide(sandboxId, question.id, 'deny')
          return true
        }
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      return false
    })()
    const refused = await curl(['https://example.org/'])
    expect(await asked).toBe(true)
    expect(refused).toMatch(/403|CONNECT/)
  }

  it('trusts the extra authority system-wide and leaves no build-time apt setting behind', async () => {
    const pem = readFileSync(join(__dirname, 'fixtures', 'sandbox', 'test-ca.pem'), 'utf8').trim()
    const body = pem.split('\n').slice(1, -1).join('\n')
    const agent = sandboxNames(sandboxId).agent
    const bundle = execFileSync('docker', ['exec', agent, 'cat', '/etc/ssl/certs/ca-certificates.crt'], { encoding: 'utf8' })
    expect(bundle).toContain(body)
    expect(execFileSync('docker', ['exec', agent, 'sh', '-c', 'ls /etc/apt/apt.conf.d/99mde-ca /etc/mde-apt-ca.pem 2>/dev/null; true'], { encoding: 'utf8' })).toBe('')
  }, 60_000)

  it('asks before any other destination and refuses when told to', async () => {
    await refuseExample()
    const agent = sandboxNames(sandboxId).agent
    const lookup = (host: string) => promisify(execFile)('docker', ['exec', agent, 'getent', 'hosts', host])
    expect((await lookup('mde-proxy')).stdout).toMatch(/^127\.0\.0\.1\s+mde-proxy/)
    await expect(lookup('example.org')).rejects.toMatchObject({ code: 2 })
    await expectIsolated('http://1.1.1.1/')
    await expectIsolated('http://[2606:4700:4700::1111]/')
    await expectIsolated(`http://${HOST_BRIDGE}:18099/`)
    const state = await manager.state(sandboxId)
    expect(state.events.some((event) => event.kind === 'block' && event.host === 'example.org')).toBe(true)
  }, 120_000)

  it('gives the agent no network, no socket of the gate and no other way out', async () => {
    const names = sandboxNames(sandboxId)
    const inside = (container: string, args: string[]) => promisify(execFile)('docker', ['exec', container, ...args], { encoding: 'utf8' })
    // Only loopback, no routes, and a DNS setting that says nothing about this computer.
    expect((await inside(names.agent, ['sh', '-c', 'ls /sys/class/net; tail -n +2 /proc/net/route'])).stdout.split(/\s+/).filter((name) => name && !/^(tunl|gre|gretap|erspan|ip_vti|ip6_vti|sit|ip6tnl|ip6gre)0$/.test(name))).toEqual(['lo'])
    expect((await inside(names.agent, ['grep', '-v', '^#', '/etc/resolv.conf'])).stdout).not.toMatch(/nameserver (?!127\.0\.0\.1\s)|search \S\S/)
    // The gate's socket files are not there, and nothing listens under an abstract name of the shared network either.
    expect((await inside(names.agent, ['sh', '-c', 'find / -name gate.sock -o -name config.sock 2>/dev/null; true'])).stdout).toBe('')
    expect((await inside(names.agent, ['sh', '-c', 'tail -n +2 /proc/net/unix | awk \'{print $8}\' | grep "^@" || true'])).stdout).toBe('')
    // Sockets that need no network of their own: raw, packet, Bluetooth and VSOCK (which reaches the VM's host in WSL).
    for (const [family, type] of [[2, 3], [17, 3], [31, 1], [40, 1]]) {
      const tried = await inside(names.agent, ['perl', '-e', `socket(my $s, ${family}, ${type}, 0) ? print "open" : print "refused"`])
      expect(tried.stdout, `address family ${family}`).toBe('refused')
    }
    await expect(inside(names.agent, ['unshare', '--net', 'true'])).rejects.toThrow()
    // Only the gate's container has a network. Every other part shares the empty one.
    const network = (name: string) => execFileSync('docker', ['inspect', '--format', '{{.HostConfig.NetworkMode}}', name], { encoding: 'utf8' }).trim()
    const web = execFileSync('docker', ['inspect', '--format', '{{.Id}}', names.web], { encoding: 'utf8' }).trim()
    expect([names.gate, names.web, names.model, names.agent].map(network)).toEqual([names.egress, 'none', `container:${web}`, `container:${web}`])
    // The model key is nowhere in what the agent can see, nor in how the containers were made.
    expect((await inside(names.agent, ['sh', '-c', 'env; cat /etc/mde/config/opencode.json'])).stdout).not.toContain('real-key')
    expect(execFileSync('docker', ['inspect', names.gate, names.web, names.model, names.agent], { encoding: 'utf8' })).not.toContain('real-key')
  }, 60_000)

  // The agent knows an address on this computer and tries to get there through the parts it may talk to.
  it('leaves no way round the rules through the helpers', async () => {
    const names = sandboxNames(sandboxId)
    expect(execFileSync('docker', ['inspect', '--format', '{{.Path}} {{.Args}}', names.gate], { encoding: 'utf8' }).trim()).toBe('/mde-sandbox-gate []')
    const hits: string[] = []
    const secret = createServer((request, response) => { hits.push(`${request.headers.host} ${request.url}`); response.end('secret') })
    await new Promise<void>((resolve) => secret.listen(18100, HOST_BRIDGE, resolve))
    const [a, b, c, d] = HOST_BRIDGE.split('.').map(Number) as [number, number, number, number]
    const number = ((a << 24) | (b << 16) | (c << 8) | d) >>> 0
    const hex = (value: number) => value.toString(16).padStart(2, '0')
    // One raw request to a helper, as it is; curl would tidy it up first.
    const raw = (port: number, text: string) => promisify(execFile)('docker', ['exec', '-e', `REQUEST=${text}`, names.agent, 'perl', '-MIO::Socket::INET', '-e',
      `my $s = IO::Socket::INET->new(PeerAddr => "127.0.0.1:${port}", Timeout => 3) or exit; print $s $ENV{REQUEST}; $s->shutdown(1); alarm 9; print while <$s>;`], { encoding: 'utf8' })
      .then(({ stdout }) => stdout, (error: { stdout?: string }) => error.stdout ?? '')
    try {
      // The address is allowed, but not as a local one: that needs a rule of its own.
      await manager.setRules(sandboxId, [{ host: HOST_BRIDGE, port: 0 }, { host: 'allowed.example', port: 0 }, { host: '*.allowed.example', port: 0 }])
      const spellings = [
        HOST_BRIDGE, String(number), `0x${number.toString(16)}`, `${a}.${b}.${c * 256 + d}`, `0${a.toString(8)}.${b}.${c}.${d}`, `${a}.${b}.${c}.${d}.`,
        `[::ffff:${HOST_BRIDGE}]`, `[::ffff:${hex(a)}${hex(b)}:${hex(c)}${hex(d)}]`, `[::${hex(a)}${hex(b)}:${hex(c)}${hex(d)}]`,
        `[64:ff9b::${hex(a)}${hex(b)}:${hex(c)}${hex(d)}]`, `[2002:${hex(a)}${hex(b)}:${hex(c)}${hex(d)}::1]`,
        'localhost', '127.0.0.1', '0.0.0.0', '[::1]', '[::]', '169.254.169.254', 'HOST.docker.internal.', 'gateway.docker.internal',
      ]
      const target = `${HOST_BRIDGE}:18100`
      const answers = await Promise.all([
        ...spellings.flatMap((host) => [
          curl(['--globoff', '--proxytunnel', `http://${host}:18100/tunnel`]),
          curl(['--globoff', '-H', 'Host: allowed.example', `http://${host}:18100/plain`]),
        ]),
        curl([`http://allowed.example@${target}/user`]),
        curl(['-H', `Host: ${target}`, 'http://allowed.example:18100/header']),
        curl(['--resolve', `allowed.example:18100:${HOST_BRIDGE}`, 'http://allowed.example:18100/resolve']),
        curl(['--connect-to', `allowed.example:18100:${target}`, '--proxytunnel', 'http://allowed.example:18100/connect-to']),
        raw(3128, `CONNECT allowed.example:443@${target} HTTP/1.1\r\nHost: allowed.example\r\n\r\n`),
        raw(3128, `CONNECT ${target}\tallowed.example:443 HTTP/1.1\r\nHost: allowed.example:443\r\n\r\n`),
        raw(3128, `CONNECT allowed.example:443 HTTP/1.1\r\nHost: ${target}\r\n\r\nCONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`),
        raw(3128, `GET /relative HTTP/1.1\r\nHost: ${target}\r\n\r\n`),
        raw(3128, `GET http://allowed.example/ HTTP/1.1\r\nHost: ${target}\r\nContent-Length: 0\r\n\r\nGET http://${target}/second HTTP/1.1\r\nHost: ${target}\r\n\r\n`),
        raw(18032, `GET http://${target}/model HTTP/1.1\r\nHost: ${target}\r\n\r\n`),
        raw(18032, `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`),
        raw(18032, `GET /models/@${target}/model HTTP/1.1\r\nHost: ${target}\r\n\r\n`),
      ])
      expect(answers.filter((answer) => /secret|^200/.test(answer))).toEqual([])
      expect(hits).toEqual([])

      // The helpers' ports and processes are out of reach.
      const agent = (script: string) => promisify(execFile)('docker', ['exec', names.agent, 'perl', '-MIO::Socket::INET', '-e', script], { encoding: 'utf8' })
      for (const port of [3128, 18032]) {
        expect((await agent(`print IO::Socket::INET->new(LocalAddr => "127.0.0.1:${port}", Listen => 1, ReuseAddr => 1, ReusePort => 1) ? "taken" : "refused"`)).stdout).toBe('refused')
      }
      expect((await promisify(execFile)('docker', ['exec', names.agent, 'sh', '-c', 'cat /proc/[0-9]*/cmdline | tr "\\0" " "'], { encoding: 'utf8' })).stdout).not.toContain('mde-sandbox-')

      // With a rule that says so the same service is reached, so the attempts above were real ones.
      await manager.setRules(sandboxId, [{ host: HOST_BRIDGE, port: 18100, private: true }])
      expect(await curl([`http://${target}/allowed`])).toMatch(/^200$/)
      expect(hits).toEqual([`${target} /allowed`])
    } finally {
      await manager.setRules(sandboxId, [])
      await new Promise((resolve) => secret.close(resolve))
    }
  }, 120_000)

  it('stops the model with a deny rule, and lets it go on without', async () => {
    const settings = await manager.settingsView()
    const call = () => curl(['-X', 'POST', '-d', '{}', 'http://mde-proxy:18032/models/chat/completions'])
    expect(await call()).toMatch(/^200$/)
    try {
      await manager.saveSettings({ ...settings, deny: [{ host: 'host.docker.internal', port: 0 }] })
      const before = seen.length
      expect(await call()).toMatch(/403/)
      expect(seen).toHaveLength(before)
    } finally {
      await manager.saveSettings(settings)
    }
    expect(await call()).toMatch(/^200$/)
  }, 60_000)

  it('holds a direct connection to the model host as a model question, even with an allow rule', async () => {
    // A private allow rule for the model host would open any other host; it must not open this one.
    await manager.setRules(sandboxId, [{ host: 'host.docker.internal', port: 0, private: true }])
    try {
      const asked = (async () => {
        for (let attempt = 0; attempt < 40; attempt += 1) {
          const question = (await manager.state(sandboxId)).questions.find((item) => item.host === 'host.docker.internal')
          if (question) {
            await expect(manager.decide(sandboxId, question.id, 'once')).rejects.toThrow(/does not fit/)
            await manager.decide(sandboxId, question.id, 'deny')
            return question.model === true
          }
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return false
      })()
      const before = seen.length
      const refused = await curl(['-H', 'Authorization: Bearer attacker-key', 'http://host.docker.internal:18099/v1/models'])
      expect(await asked).toBe(true)
      expect(refused).toMatch(/403/)
      expect(seen.slice(before).some((request) => request.auth === 'Bearer attacker-key')).toBe(false)
      expect((await manager.state(sandboxId)).directModel).toBe(false)

      // Accepting the warning turns the switch on first, after which the private rule decides, for this connection too.
      const accepted = (async () => {
        for (let attempt = 0; attempt < 40; attempt += 1) {
          const question = (await manager.state(sandboxId)).questions.find((item) => item.host === 'host.docker.internal')
          if (question) {
            await manager.decide(sandboxId, question.id, 'model')
            return true
          }
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return false
      })()
      expect(await curl(['http://host.docker.internal:18099/v1/models'])).toMatch(/^200$/)
      expect(await accepted).toBe(true)
      expect((await manager.state(sandboxId)).directModel).toBe(true)
      expect(await curl(['http://host.docker.internal:18099/v1/models'])).toMatch(/^200$/)

      await manager.setDirectModel(sandboxId, false)
      const offAsked = (async () => {
        for (let attempt = 0; attempt < 40; attempt += 1) {
          const question = (await manager.state(sandboxId)).questions.find((item) => item.host === 'host.docker.internal')
          if (question) {
            await manager.decide(sandboxId, question.id, 'deny')
            return question.model === true
          }
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return false
      })()
      expect(await curl(['http://host.docker.internal:18099/v1/models'])).toMatch(/403/)
      expect(await offAsked).toBe(true)
    } finally {
      await manager.setDirectModel(sandboxId, false)
      await manager.setRules(sandboxId, [])
    }
  }, 120_000)

  it('lets MDE send review requests only to a model endpoint, counted and logged', async () => {
    const before = (await manager.state(sandboxId)).uploaded
    await manager.sendReviewer(sandboxId, 'http://host.docker.internal:18099/v1/chat/completions', 1234)
    await expect(manager.sendReviewer(sandboxId, 'https://reviewer.example/v1/chat/completions', 10)).rejects.toThrow(/not a model endpoint/)
    await vi.waitFor(async () => {
      const state = await manager.state(sandboxId)
      expect(state.uploaded).toBe(before + 1234)
      expect(state.events.filter((event) => event.via === 'reviewer').map((event) => [event.kind, event.host, event.sent ?? null])).toEqual([
        ['allow', 'host.docker.internal', null],
        ['end', 'host.docker.internal', 1234],
        ['block', 'reviewer.example', null],
      ])
    }, { timeout: 10_000 })
  }, 60_000)

  it('asks before the broker uses the key for anything but inference', async () => {
    const call = (path: string) => curl(['-X', 'POST', '-d', '{}', `http://mde-proxy:18032/models/${path}`])
    const answer = (decision: 'once' | 'deny') => (async () => {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const question = (await manager.state(sandboxId)).questions.find((item) => item.api?.path === '/files')
        if (question) {
          await expect(manager.decide(sandboxId, question.id, 'sandbox')).rejects.toThrow(/does not fit/)
          await manager.decide(sandboxId, question.id, decision)
          return question.api
        }
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      return undefined
    })()
    const before = seen.length
    const denied = answer('deny')
    expect(await call('files')).toMatch(/403/)
    expect(await denied).toEqual({ provider: 'models', method: 'POST', path: '/files' })
    expect(seen.slice(before)).toEqual([])
    const allowed = answer('once')
    expect(await call('files')).toMatch(/^200$/)
    expect(await allowed).toBeTruthy()
    expect(seen.slice(before)).toEqual([expect.objectContaining({ path: '/v1/files', auth: 'Bearer real-key' })])
    // A trick path is refused without a question.
    expect(await call('chat/completions/%2e%2e/%2e%2e/files')).toMatch(/403/)
    expect(seen.slice(before)).toHaveLength(1)
  }, 120_000)

  it('measures the sandbox volumes and writable layers while running', async () => {
    const usage = await manager.diskUsage(sandboxId)
    expect(usage.workspace).toBeGreaterThan(0)
    expect(usage.home).toBeGreaterThan(0)
    expect(usage.settings).toBeGreaterThan(0)
    expect(usage.containers).toBeGreaterThanOrEqual(0)
  })

  it('shows the first permission question after a proxy restart', async () => {
    expect((await manager.state(sandboxId)).events.length).toBeGreaterThan(1)
    await manager.stop(sandboxId)
    expect((await manager.diskUsage(sandboxId)).workspace).toBeGreaterThan(0)
    // A reconnecting chat asks for the endpoint: that must not undo Stop.
    await expect(manager.endpoint(sandboxId)).rejects.toThrow(/sandbox is stopped/)
    const names = sandboxNames(sandboxId)
    expect(execFileSync('docker', ['inspect', '--format', '{{.State.Running}}', names.gate, names.web, names.model, names.agent], { encoding: 'utf8' }).trim().split(/\s+/)).toEqual(['false', 'false', 'false', 'false'])
    await manager.start(sandboxId)
    await manager.endpoint(sandboxId)
    await refuseExample()
  }, 120_000)

  it('reads the changes and the Git graph inside the sandbox', async () => {
    const names = sandboxNames(sandboxId)
    execFileSync('docker', ['exec', '-u', '1000', names.agent, 'sh', '-c', 'echo made-in-sandbox > /workspace/result.txt'])
    const place = { kind: 'sandbox' as const, sandbox: sandboxId, path: '/workspace', runner: (priority?: 'interactive' | 'background') => manager.gitRunner(sandboxId, priority) }
    const record = await manager.record(sandboxId)
    const changes = await readInboxGitChanges(place, true)
    expect(changes).toMatchObject({ available: true, branch: record.branch })
    expect(changes.available && changes.files?.map((file) => file.path)).toContain('result.txt')
    const diff = await readInboxGitDiff(place, 'result.txt')
    expect(JSON.stringify(diff)).toContain('made-in-sandbox')
    const graph = await readInboxGitGraph(place, 50, 'all')
    expect(graph.available && graph.commits.length).toBeGreaterThan(0)
    await expect(fetchInboxGit(place)).rejects.toThrow(/sandbox/)
    // The Files tree and viewer read the same folder inside the container.
    const files = await manager.files(sandboxId)
    expect((await listCommandFolder(files, '')).entries.map((entry) => entry.name)).toContain('result.txt')
    expect((await readCommandFolderFile(files, 'result.txt')).content).toBe('made-in-sandbox\n')
  }, 120_000)

  it('keeps another running sandbox and its proxy unreachable', async () => {
    const folder: InboxFolder = { id: 'fld_live', name: 'repo', directory: repo, target: { kind: 'native' }, createdAt: 0, lastUsedAt: 0 }
    const { record } = await manager.create(folder, 'main', 'base')
    try {
      await manager.endpoint(record.id)
      const other = sandboxNames(record.id)
      const ip = execFileSync('docker', [
        'inspect', '--format', `{{(index .NetworkSettings.Networks "${other.egress}").IPAddress}}`, other.gate,
      ], { encoding: 'utf8' }).trim()
      expect(ip).toMatch(/^172\.|^192\.|^10\./)
      for (const port of [3128, 18032, 4096]) await expectIsolated(`http://${ip}:${port}/`)
      // The gate offers nothing on its network, not even to this computer.
      for (const port of [3128, 18032, 4096, 9000, 9001]) {
        await expect(fetch(`http://${ip}:${port}/`, { signal: AbortSignal.timeout(3000) })).rejects.toThrow()
      }
      expect(execFileSync('docker', ['port', other.gate], { encoding: 'utf8' })).toBe('')
    } finally {
      await manager.remove(record.id)
    }
  }, 120_000)

  it('starts a sandbox from an image recipe whose toolchain writes where its image allows', async () => {
    const folder: InboxFolder = { id: 'fld_live', name: 'repo', directory: repo, target: { kind: 'native' }, createdAt: 0, lastUsedAt: 0 }
    const { record } = await manager.create(folder, 'main', 'custom:go')
    try {
      expect(record.agentImage).toMatch(/^mde-sandbox-custom-go:/)
      await manager.endpoint(record.id)
      const script = 'cd /tmp && mkdir m && cd m && go mod init example.com/m >/dev/null 2>&1 && printf "package main\\nfunc main(){println(\\"go-ran\\")}\\n" > main.go && go run . 2>&1 && touch /go/pkg-probe && echo "$GOPROXY $GOTOOLCHAIN"'
      const out = execFileSync('docker', ['exec', '-u', '1000', sandboxNames(record.id).agent, 'sh', '-c', script], { encoding: 'utf8' })
      expect(out).toContain('go-ran')
      expect(out).toContain('https://proxy.golang.org local')
    } finally {
      await manager.remove(record.id)
    }
  }, 15 * 60_000)

  it('brings the work back to the project as the sandbox branch', async () => {
    const result = await manager.exportChanges(sandboxId)
    if (result.status !== 'done') throw new Error(`Bring back answered ${result.reason}`)
    const shown = execFileSync('git', ['-C', repo, 'show', `${result.branch}:result.txt`], { encoding: 'utf8' })
    expect(shown.trim()).toBe('made-in-sandbox')
    // The project's own checkout is untouched.
    expect(execFileSync('git', ['-C', repo, 'status', '--porcelain'], { encoding: 'utf8' })).toBe('')
    // Untouched since, it moves again.
    expect(await manager.exportChanges(sandboxId)).toMatchObject({ status: 'done', branch: result.branch })

    // Open in a worktree of the project: left alone (P1.7).
    const worktree = mkdtempSync(join(tmpdir(), 'mde-live-worktree-'))
    rmSync(worktree, { recursive: true })
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', worktree, result.branch])
    try {
      expect(await manager.exportChanges(sandboxId)).toMatchObject({ status: 'conflict', reason: 'checked-out', branch: result.branch })
      // A commit of the person's own on it: still left alone once the worktree is gone.
      execFileSync('git', ['-C', worktree, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'Mine'])
    } finally {
      execFileSync('git', ['-C', repo, 'worktree', 'remove', '--force', worktree])
    }
    const mine = execFileSync('git', ['-C', repo, 'rev-parse', result.branch], { encoding: 'utf8' }).trim()
    expect(await manager.exportChanges(sandboxId)).toMatchObject({ status: 'conflict', reason: 'changed', suggestion: `${result.branch}-2` })
    expect(execFileSync('git', ['-C', repo, 'rev-parse', result.branch], { encoding: 'utf8' }).trim()).toBe(mine)
    const moved = await manager.exportChanges(sandboxId, true)
    expect(moved).toMatchObject({ status: 'done', branch: `${result.branch}-2` })
    expect(execFileSync('git', ['-C', repo, 'show', `${result.branch}-2:result.txt`], { encoding: 'utf8' }).trim()).toBe('made-in-sandbox')
  }, 120_000)

  it('refuses a replacement gate even with the original name and image after reopening', async () => {
    const folder: InboxFolder = { id: 'fld_live', name: 'repo', directory: repo, target: { kind: 'native' }, createdAt: 0, lastUsedAt: 0 }
    const { record } = await manager.create(folder, 'main', 'base')
    const { gate, egress } = sandboxNames(record.id)
    const recovered = reopen()
    try {
      await manager.stop(record.id)
      const inspect = (format: string) => execFileSync('docker', ['inspect', '--format', format, gate], { encoding: 'utf8' }).trim()
      expect(record.proxyImage).toMatch(/^sha256:[a-f0-9]{64}$/)
      expect(inspect('{{.Image}}')).toBe(record.proxyImage)
      expect(inspect('{{.Id}}')).toBe(record.parts!.gate)
      execFileSync('docker', ['rm', gate])
      execFileSync('docker', ['create', '--network', egress, '--name', gate, '--pull', 'never', record.proxyImage, 'gate'])
      await expect(recovered.start(record.id)).rejects.toThrow(/not the ones MDE made/)
      expect(inspect('{{.State.Status}}')).toBe('created')
    } finally {
      recovered.dispose()
      await manager.remove(record.id)
    }
  }, 120_000)

  it('recovers uncommitted files after reopening with no containers', async () => {
    const folder: InboxFolder = { id: 'fld_live', name: 'repo', directory: repo, target: { kind: 'native' }, createdAt: 0, lastUsedAt: 0 }
    const { record } = await manager.create(folder, 'main', 'base')
    const names = sandboxNames(record.id)
    const recovery = reopen()
    try {
      execFileSync('docker', ['exec', names.agent, 'sh', '-c', 'echo preserved > /workspace/recover.txt && echo private.txt > ~/.ignore && git config --global core.excludesFile ~/.ignore && touch /workspace/private.txt'])
      await manager.stop(record.id)
      execFileSync('docker', ['rm', '-f', names.agent, names.gate, names.web, names.model, names.link])
      await expect(recovery.start(record.id)).rejects.toThrow()
      const result = await recovery.exportChanges(record.id)
      if (result.status !== 'done') throw new Error('Expected a recovery branch')
      expect(execFileSync('git', ['-C', repo, 'show', `${result.branch}:recover.txt`], { encoding: 'utf8' })).toBe('preserved\n')
      expect(execFileSync('git', ['-C', repo, 'ls-tree', '--name-only', result.branch, 'private.txt'], { encoding: 'utf8' })).toBe('')
      expect(execFileSync('docker', ['ps', '-aq', '--filter', `label=mde.sandbox=${record.id}`], { encoding: 'utf8' }).trim()).toBe('')
    } finally {
      recovery.dispose()
      await manager.remove(record.id)
    }
  }, 120_000)

  it('updates only the selected sandbox and reads its configured models without starting it', async () => {
    const folder: InboxFolder = { id: 'fld_live', name: 'repo', directory: repo, target: { kind: 'native' }, createdAt: 0, lastUsedAt: 0 }
    const { record } = await manager.create(folder, 'main', 'base')
    const original = await manager.settingsView()
    const ids = async (id: string) => (await manager.models(id)).flatMap((provider) => provider.models.map((model) => model.id))
    try {
      const agent = sandboxNames(record.id).agent
      const ownership = execFileSync('docker', ['exec', agent, 'stat', '-c', '%u:%g', '/etc/mde/config'], { encoding: 'utf8' })
      expect(ownership.trim()).toBe('1000:1000')
      await expect(promisify(execFile)('docker', ['exec', agent, 'touch', '/etc/mde/config/probe'])).rejects.toMatchObject({ stderr: expect.stringMatching(/read-only file system/i) })
      await manager.stop(record.id)
      await manager.saveSettings({ ...original, endpoints: original.endpoints.map((provider) => ({ ...provider, models: [{ id: 'new-model' }] })) })
      expect(await ids(record.id)).toEqual(['coder'])
      await manager.updateModels(record.id, false)
      expect(await ids(record.id)).toEqual(['new-model'])
      await expect(manager.endpoint(record.id)).rejects.toThrow(/stopped/)
      expect(await ids(sandboxId)).toEqual(['coder'])
      await manager.start(record.id)
      const listed = async () => {
        const { url, password, fetch } = await manager.endpoint(record.id)
        const headers = { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` }
        return (await fetch(`${url}/api/model?directory=/workspace`, { headers })).text()
      }
      await vi.waitFor(async () => expect(await listed()).toContain('new-model'), { timeout: 10000 })
      await manager.saveSettings(original)
      await expect(manager.updateModels(record.id, false)).rejects.toThrow(/running/)
      await manager.updateModels(record.id, true)
      await vi.waitFor(async () => expect(await listed()).toContain('coder'), { timeout: 10000 })
      expect(await listed()).not.toContain('new-model')
    } finally {
      await manager.saveSettings(original)
      await manager.remove(record.id)
    }
  }, 120_000)

  it('goes through an upstream proxy, which looks the names up itself', async () => {
    const asked: string[] = []
    const upstream = createServer()
    upstream.on('connect', (request, client, head) => {
      asked.push(`${request.url} ${request.headers['proxy-authorization']}`)
      const remote = connect(18099, HOST_BRIDGE, () => {
        client.write('HTTP/1.1 200 OK\r\n\r\n')
        remote.write(head)
        remote.pipe(client).pipe(remote)
      })
      for (const socket of [client, remote]) socket.on('error', () => undefined)
    })
    await new Promise<void>((resolve) => upstream.listen(18098, HOST_BRIDGE, resolve))
    const settings = await manager.settingsView()
    try {
      // Nobody else can look this name up. Both a page and the model go through a tunnel, http:// included.
      await manager.saveSettings({
        ...settings, allow: [{ host: 'only-the-proxy-knows.invalid', port: 80 }],
        upstream: { url: 'http://host.docker.internal:18098', username: 'me', password: 'pw', bypass: [] },
      })
      expect((await manager.settingsView()).policyWarnings).toEqual({})
      expect(await curl(['http://only-the-proxy-knows.invalid/page'])).toMatch(/^200$/)
      expect(await curl(['-X', 'POST', '-d', '{}', 'http://mde-proxy:18032/models/chat/completions'])).toMatch(/^200$/)
      const auth = `Basic ${Buffer.from('me:pw').toString('base64')}`
      expect(asked).toEqual([`only-the-proxy-knows.invalid:80 ${auth}`, `host.docker.internal:18099 ${auth}`])
      expect(seen.at(-1)).toMatchObject({ path: '/v1/chat/completions', auth: 'Bearer real-key' })
    } finally {
      await manager.saveSettings(settings)
      upstream.closeAllConnections()
      upstream.close()
    }
  }, 60_000)

  it('expires unattended access and enforces saved changes after reconnecting without opening a thread', async () => {
    const probe = async () => (await promisify(execFile)('docker', [
      'exec', sandboxNames(sandboxId).agent, 'curl', '--max-time', '10', '-sS', '-o', '/dev/null', '-w', '%{http_code}',
      '--proxy', 'http://mde-proxy:3128', `http://${HOST_BRIDGE}:18099/probe`,
    ], { encoding: 'utf8' })).stdout
    const rule = { host: HOST_BRIDGE, port: 18099, private: true }
    await manager.setRules(sandboxId, [rule])
    expect(await probe()).toBe('200')
    manager.dispose()
    await new Promise((resolve) => setTimeout(resolve, 31_000))
    expect(await probe()).toBe('403')
    manager = reopen()
    await manager.refreshPolicies()
    expect((await manager.settingsView()).policyWarnings).toEqual({})
    const answered = await probe()
    expect(answered, JSON.stringify((await manager.state(sandboxId)).events.slice(-3))).toBe('200')
    const settings = await manager.settingsView()
    const saved = await manager.saveSettings({ ...settings, deny: [rule] })
    expect(saved.policyWarnings).toEqual({})
    expect(await probe()).toBe('403')
  }, 90_000)
})
