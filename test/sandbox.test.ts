import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  SANDBOX_DEFAULT_SETTINGS,
  sandboxHostProblem,
  sandboxImageProblem,
  sandboxProxyUrlProblem,
  sandboxRuleIsWide,
  sandboxUrlProblem,
  type SandboxSettingsUpdate,
} from '@shared/sandbox'
import { agentDockerfile, buildArguments, sandboxOpenCodeConfig } from '../src/main/sandbox/images'
import { sandboxNames, sandboxPolicy, type SandboxRecord } from '../src/main/sandbox/manager'
import { SandboxSettingsStore } from '../src/main/sandbox/settings'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function store(available = true) {
  const dir = mkdtempSync(join(tmpdir(), 'mde-sandbox-test-'))
  dirs.push(dir)
  const file = join(dir, 'sandbox.json')
  return {
    file,
    store: new SandboxSettingsStore(file, {
      available: () => available,
      encrypt: (text) => Buffer.from(`enc:${text}`),
      decrypt: (data) => data.toString().replace(/^enc:/, ''),
    }),
  }
}

const update = (patch: Partial<SandboxSettingsUpdate> = {}): SandboxSettingsUpdate => ({
  ...SANDBOX_DEFAULT_SETTINGS,
  images: { ...SANDBOX_DEFAULT_SETTINGS.images, base: { ...SANDBOX_DEFAULT_SETTINGS.images.base } },
  endpoints: [{ id: 'models', name: 'Local models', baseUrl: 'https://llm.example.net/v1/', key: 'sk-secret', models: [{ id: 'coder', contextLimit: 32000 }] }],
  upstream: null,
  ...patch,
})

describe('sandbox host patterns', () => {
  it('accepts names, wildcards and IPv4, and refuses the rest', () => {
    expect(sandboxHostProblem('pypi.org')).toBeNull()
    expect(sandboxHostProblem('*.pypi.org')).toBeNull()
    expect(sandboxHostProblem('10.0.0.5')).toBeNull()
    for (const bad of ['', '*', '*.com', 'a b', 'exa mple.org', '*.1.2.3.4', 'http://x.org']) expect(sandboxHostProblem(bad)).not.toBeNull()
  })

  it('flags rules that make it easy to send data away', () => {
    expect(sandboxRuleIsWide('github.com')).toBe(true)
    expect(sandboxRuleIsWide('raw.githubusercontent.com')).toBe(true)
    expect(sandboxRuleIsWide('*.example.org')).toBe(true)
    expect(sandboxRuleIsWide('index.crates.io')).toBe(false)
  })

  it('refuses URLs with characters that could escape into generated files', () => {
    expect(sandboxUrlProblem('https://mirror.example/debian')).toBeNull()
    expect(sandboxUrlProblem('https://mirror.example/de\nbian')).not.toBeNull()
    expect(sandboxUrlProblem("https://mirror.example/'x")).not.toBeNull()
    expect(sandboxUrlProblem('https://u:p@mirror.example/')).not.toBeNull()
    expect(sandboxProxyUrlProblem('http://proxy.example:3128')).toBeNull()
    expect(sandboxProxyUrlProblem('http://proxy.example')).not.toBeNull()
    expect(sandboxProxyUrlProblem('https://proxy.example:3128')).not.toBeNull()
    expect(sandboxImageProblem('registry.example:5000/team/python:3.12')).toBeNull()
    expect(sandboxImageProblem('python:3.12\nRUN curl x')).not.toBeNull()
  })
})

describe('SandboxSettingsStore', () => {
  it('stores keys only encrypted and tells the renderer only that one exists', async () => {
    const { file, store: settings } = store()
    const saved = await settings.save(update())
    expect(saved.endpoints[0]).toMatchObject({ id: 'models', baseUrl: 'https://llm.example.net/v1', hasKey: true })
    expect(JSON.stringify(saved)).not.toContain('sk-secret')
    const written = readFileSync(file, 'utf8')
    expect(written).not.toContain('sk-secret')
    expect((await settings.secrets()).endpoints[0]?.key).toBe('sk-secret')
  })

  it('keeps a saved key when the update leaves it out, and removes it on null', async () => {
    const { store: settings } = store()
    await settings.save(update())
    const kept = await settings.save(update({ endpoints: [{ id: 'models', name: 'Local models', baseUrl: 'https://llm.example.net/v1', models: [{ id: 'coder' }] }] }))
    expect(kept.endpoints[0]?.hasKey).toBe(true)
    const removed = await settings.save(update({ endpoints: [{ id: 'models', name: 'Local models', baseUrl: 'https://llm.example.net/v1', key: null, models: [{ id: 'coder' }] }] }))
    expect(removed.endpoints[0]?.hasKey).toBe(false)
  })

  it('refuses a key where nothing can encrypt it', async () => {
    const { store: settings } = store(false)
    await expect(settings.save(update())).rejects.toThrow(/encrypted/)
  })

  it('refuses bad endpoints, rules and certificates', async () => {
    const { store: settings } = store()
    await expect(settings.save(update({ endpoints: [{ id: 'opencode', name: 'x', baseUrl: 'https://a.example', models: [{ id: 'm' }] }] }))).rejects.toThrow()
    await expect(settings.save(update({ endpoints: [{ id: 'x', name: 'x', baseUrl: 'https://a.example', models: [] }] }))).rejects.toThrow(/model/)
    await expect(settings.save(update({ allow: [{ host: '*', port: 0 }] }))).rejects.toThrow()
    await expect(settings.save(update({ ca: 'not a certificate' }))).rejects.toThrow(/PEM/)
  })

  it('normalizes and deduplicates rules', async () => {
    const { store: settings } = store()
    const saved = await settings.save(update({ allow: [{ host: 'PyPI.org', port: 443 }, { host: 'pypi.org', port: 443 }, { host: '*.Crates.IO', port: 0 }] }))
    expect(saved.allow).toEqual([{ host: 'pypi.org', port: 443 }, { host: '*.crates.io', port: 0 }])
  })

  it('falls back to defaults for an unreadable file', async () => {
    const { store: settings } = store()
    expect((await settings.get()).endpoints).toEqual([])
  })
})

describe('sandbox images and configuration', () => {
  it('points OpenCode only at the broker, with a placeholder key, and refuses OpenCode’s own provider', () => {
    const config = JSON.parse(sandboxOpenCodeConfig([{ id: 'models', name: 'Local models', models: [{ id: 'coder' }] }]))
    expect(config.providers.models.settings).toEqual({ baseURL: 'http://mde-proxy:8081/models', apiKey: 'mde-sandbox-placeholder' })
    expect(config.policies).toEqual([{ action: 'provider.use', resource: 'opencode', effect: 'deny' }])
    expect(config.model).toBe('models/coder')
    expect(config.mcp).toBeUndefined()
  })

  it('keeps the build proxy out of the image', () => {
    const images = { ...SANDBOX_DEFAULT_SETTINGS.images, buildProxy: 'http://build.example:3128', pipIndex: 'https://pypi.example.net/simple' }
    const dockerfile = agentDockerfile('python', images, 0)
    expect(dockerfile).not.toContain('build.example')
    expect(dockerfile).toContain('PIP_INDEX_URL="https://pypi.example.net/simple"')
    expect(dockerfile).toContain('USER 1000:1000')
    expect(buildArguments(images)).toContain('HTTPS_PROXY=http://build.example:3128')
  })

  it('installs extra certificates, into Java’s store too', () => {
    const dockerfile = agentDockerfile('java', SANDBOX_DEFAULT_SETTINGS.images, 2)
    expect(dockerfile).toContain('COPY certificates/ /usr/local/share/ca-certificates/mde/')
    expect(dockerfile).toContain('keytool -importcert')
    expect(dockerfile).toContain('/home/agent/.m2/settings.xml')
  })

  it('builds the proxy policy from the settings, the sandbox and the secrets', () => {
    const record = { id: 'sbx000000000001', allow: [{ host: 'pypi.org', port: 443 }] } as SandboxRecord
    const settings = { ...SANDBOX_DEFAULT_SETTINGS, endpoints: [{ id: 'models', name: 'x', baseUrl: 'https://llm.example.net/v1', hasKey: true, models: [{ id: 'm' }] }], deny: [{ host: 'models.dev', port: 0 }], uploadLimitMb: 5, upstream: { url: 'http://proxy.example:3128', username: 'me', hasPassword: true, bypass: ['*.example.net'] } }
    const policy = sandboxPolicy(record, settings, { endpoints: [{ id: 'models', baseUrl: 'https://llm.example.net/v1', key: 'k' }], upstreamPassword: 'pw' })
    expect(policy.allow).toEqual([{ host: 'pypi.org', port: 443 }])
    expect(policy.deny).toEqual([{ host: 'models.dev', port: 0 }])
    expect(policy.providers).toEqual([{ id: 'models', baseURL: 'https://llm.example.net/v1', apiKey: 'k' }])
    expect(policy.upstream).toEqual({ url: 'http://proxy.example:3128', username: 'me', password: 'pw', bypass: ['*.example.net'] })
    expect(policy.uploadLimit).toBe(5 * 1024 * 1024)
    expect(policy.ca).toContain('BEGIN CERTIFICATE')
  })

  it('names every Docker object after the sandbox', () => {
    expect(Object.values(sandboxNames('sbx0123456789ab')).every((name) => name.startsWith('mde-sbx0123456789ab-'))).toBe(true)
  })
})

describe('sandbox settings text', () => {
  it('reads and writes rule lines', async () => {
    const { parseSandboxRules, formatSandboxRules } = await import('@shared/sandbox')
    const parsed = parseSandboxRules('PyPI.org\n# comment\ngit.example.net:22 private\n\n*.crates.io:443')
    expect(parsed).toEqual({ rules: [{ host: 'pypi.org', port: 0 }, { host: 'git.example.net', port: 22, private: true }, { host: '*.crates.io', port: 443 }], problem: null })
    expect(formatSandboxRules(parsed.rules)).toBe('pypi.org\ngit.example.net:22 private\n*.crates.io:443')
    expect(parseSandboxRules('ok.example\n* \n').problem).toMatch(/^Line 2/)
    expect(parseSandboxRules('a.example public').problem).toMatch(/^Line 1/)
  })

  it('reads and writes model lines', async () => {
    const { parseSandboxModels, formatSandboxModels } = await import('@shared/sandbox')
    const parsed = parseSandboxModels('qwen-coder 131072\nllama3.1:70b')
    expect(parsed.models).toEqual([{ id: 'qwen-coder', contextLimit: 131072 }, { id: 'llama3.1:70b' }])
    expect(formatSandboxModels(parsed.models)).toBe('qwen-coder 131072\nllama3.1:70b')
    expect(parseSandboxModels('m big').problem).toMatch(/^Line 1/)
  })
})

describe('sandbox overview', () => {
  const record = (id: string, distro: string) => ({
    id, host: { kind: 'wsl', distro }, stack: 'base', folderId: 'fld_1', repository: '/home/me/app', prefix: '', base: 'main',
    seedCommit: 'a'.repeat(40), branch: `mde/sandbox-${id.slice(-8)}`, createdAt: 1, agentImage: 'a', proxyImage: 'p', allow: [], password: 'pw', token: 't',
  })

  it('lists every sandbox with what Docker says about its containers, asking each host once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mde-sandbox-test-'))
    dirs.push(dir)
    const file = join(dir, 'sandboxes.json')
    const { writeFileSync } = await import('node:fs')
    const { SandboxManager } = await import('../src/main/sandbox/manager')
    writeFileSync(file, JSON.stringify([record('sbx000000000001', 'Ubuntu'), record('sbx000000000002', 'Ubuntu'), record('sbx000000000003', 'Ubuntu'), record('sbx000000000004', 'Debian')]))
    const calls: string[] = []
    const ps = [
      'mde-sbx000000000001-agent\trunning', 'mde-sbx000000000001-proxy\trunning',
      'mde-sbx000000000002-agent\texited', 'mde-sbx000000000002-proxy\trunning',
    ].join('\n')
    const manager = new SandboxManager({
      file,
      host: {
        run: async (host: { kind: string; distro?: string }, argv: string[]) => {
          calls.push(`${host.kind === 'wsl' ? host.distro : 'native'} ${argv.join(' ')}`)
          return host.kind === 'wsl' && host.distro === 'Ubuntu' ? { stdout: ps, stderr: '', code: 0 } : { stdout: '', stderr: 'no docker', code: 1 }
        },
      } as never,
      settings: {} as never,
      git: () => { throw new Error('no git') },
      proxyBinary: () => null,
      opencodeBinary: async () => '',
      emit: () => undefined,
    })
    const list = await manager.list()
    expect(list.map((item) => [item.sandboxId, item.containers, item.status, item.host])).toEqual([
      ['sbx000000000001', 'running', 'stopped', 'WSL: Ubuntu'],
      ['sbx000000000002', 'partly', 'stopped', 'WSL: Ubuntu'],
      ['sbx000000000003', 'missing', 'stopped', 'WSL: Ubuntu'],
      ['sbx000000000004', 'unknown', 'stopped', 'WSL: Debian'],
    ])
    expect(calls).toHaveLength(2)
    expect(JSON.stringify(list)).not.toContain('pw')
  })
})

describe('deleting a sandbox', () => {
  async function manager(run: (argv: string[]) => { stdout?: string; stderr?: string; code: number }) {
    const dir = mkdtempSync(join(tmpdir(), 'mde-sandbox-test-'))
    dirs.push(dir)
    const file = join(dir, 'sandboxes.json')
    const { writeFileSync } = await import('node:fs')
    const { SandboxManager } = await import('../src/main/sandbox/manager')
    writeFileSync(file, JSON.stringify([{
      id: 'sbx000000000001', host: { kind: 'wsl', distro: 'Ubuntu' }, stack: 'base', folderId: 'fld_1', repository: '/home/me/app', prefix: '', base: 'main',
      seedCommit: 'a'.repeat(40), branch: 'mde/sandbox-00000001', createdAt: 1, agentImage: 'a', proxyImage: 'p', allow: [], password: 'pw', token: 't',
    }]))
    const calls: string[][] = []
    const sandboxes = new SandboxManager({
      file,
      host: { run: async (_host: unknown, argv: string[]) => { calls.push(argv); return { stdout: '', stderr: '', ...run(argv) } } } as never,
      settings: {} as never,
      git: () => { throw new Error('no git') },
      proxyBinary: () => null,
      opencodeBinary: async () => '',
      emit: () => undefined,
    })
    return { sandboxes, calls, file }
  }

  it('refuses and keeps the sandbox when Docker cannot be reached', async () => {
    const { sandboxes, calls, file } = await manager(() => ({ stderr: 'Cannot connect to the Docker daemon', code: 1 }))
    await expect(sandboxes.remove('sbx000000000001')).rejects.toThrow(/not deleted.*Docker is not running/)
    expect(calls.map((argv) => argv[1])).toEqual(['version'])
    expect(await sandboxes.exists('sbx000000000001')).toBe(true)
    expect(readFileSync(file, 'utf8')).toContain('sbx000000000001')
  })

  it('refuses when Docker does not remove a piece, and deletes one whose pieces are already gone', async () => {
    const busy = await manager((argv) => argv[1] === 'version' ? { stdout: 'amd64', code: 0 }
      : argv[1] === 'network' ? { stderr: 'error while removing network: network mde-sbx000000000001-internal has active endpoints', code: 1 } : { code: 0 })
    await expect(busy.sandboxes.remove('sbx000000000001')).rejects.toThrow(/networks/)
    expect(await busy.sandboxes.exists('sbx000000000001')).toBe(true)

    const gone = await manager((argv) => argv[1] === 'version' ? { stdout: 'amd64', code: 0 }
      : argv[1] === 'rm' ? { stderr: 'Error response from daemon: No such container: mde-sbx000000000001-agent', code: 1 }
      : argv[1] === 'network' ? { stderr: 'Error response from daemon: network mde-sbx000000000001-internal not found', code: 1 } : { code: 0 })
    await gone.sandboxes.remove('sbx000000000001')
    expect(await gone.sandboxes.exists('sbx000000000001')).toBe(false)
    expect(gone.calls.map((argv) => argv[1])).toEqual(['version', 'rm', 'network', 'volume'])
  })
})
