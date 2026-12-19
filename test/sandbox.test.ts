import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  SANDBOX_DEFAULT_SETTINGS,
  SANDBOX_LIMITS,
  sandboxHostProblem,
  sandboxImageProblem,
  isSandboxStack,
  parseSandboxEnv,
  parseSandboxPackages,
  sandboxFilePathProblem,
  sandboxProxyUrlProblem,
  sandboxRecipeProblem,
  sandboxReviewerProblem,
  sandboxRuleWarning,
  sandboxStackLabel,
  type SandboxRecipe,
  sandboxUrlProblem,
  type SandboxSettingsUpdate,
} from '@shared/sandbox'
import { agentDockerfile, agentImageTag, buildArguments, sandboxImageSpec, sandboxOpenCodeConfig } from '../src/main/sandbox/images'
import { SANDBOX_RECIPE_PRESETS } from '../src/renderer/components/inbox/sandbox-recipe-presets'
import { dockerEndpointProblem, sandboxNames, sandboxPolicy } from '../src/main/sandbox/manager'
import { SandboxSettingsStore } from '../src/main/sandbox/settings'
import { localDocker } from './helpers/local-docker'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function store(available = true) {
  const dir = mkdtempSync(join(tmpdir(), 'mde-sandbox-test-'))
  dirs.push(dir)
  const file = join(dir, 'sandbox.json')
  const reopen = () => new SandboxSettingsStore(file, {
    available: () => available,
    encrypt: (text) => Buffer.from(`enc:${text}`),
    decrypt: (data) => data.toString().replace(/^enc:/, ''),
  })
  return { file, store: reopen(), reopen }
}

const update = (patch: Partial<SandboxSettingsUpdate> = {}): SandboxSettingsUpdate => ({
  ...SANDBOX_DEFAULT_SETTINGS,
  images: { ...SANDBOX_DEFAULT_SETTINGS.images, base: { ...SANDBOX_DEFAULT_SETTINGS.images.base } },
  endpoints: [{ id: 'models', name: 'Local models', baseUrl: 'https://llm.example.net/v1/', key: 'sk-secret', models: [{ id: 'coder', contextLimit: 32000 }] }],
  upstream: null,
  ...patch,
})

it('preserves simultaneous approvals and denials across reloads', async () => {
  const { store: settings, reopen } = store()
  const rules = ['one.example', 'two.example', 'three.example'].map((host) => ({ host, port: 443 }))
  await Promise.all(rules.map((rule, index) => settings.addRule(index === 2 ? 'deny' : 'allow', rule)))
  expect(await reopen().get()).toMatchObject({ allow: rules.slice(0, 2), deny: rules.slice(2) })
})

it('leaves unreadable settings intact and retries after repair', async () => {
  const { store: settings, file } = store()
  writeFileSync(file, '{')
  await expect(settings.save(update())).rejects.toThrow(/read sandbox settings/)
  expect(readFileSync(file, 'utf8')).toBe('{')
  writeFileSync(file, '{}')
  await settings.save(update())
})

describe('sandbox host patterns', () => {
  it('accepts names, wildcards and IPv4, and refuses the rest', () => {
    expect(sandboxHostProblem('pypi.org')).toBeNull()
    expect(sandboxHostProblem('*.pypi.org')).toBeNull()
    expect(sandboxHostProblem('10.0.0.5')).toBeNull()
    for (const bad of ['', '*', '*.com', 'a b', 'exa mple.org', '*.1.2.3.4', 'http://x.org']) expect(sandboxHostProblem(bad)).not.toBeNull()
  })

  it('flags rules that make it easy to send data away', () => {
    expect(sandboxRuleWarning('github.com')).toBe('upload')
    expect(sandboxRuleWarning('raw.githubusercontent.com')).toBe('upload')
    expect(sandboxRuleWarning('*.example.org')).toBe('wildcard')
    expect(sandboxRuleWarning('index.crates.io')).toBeNull()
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
  const endpoint = { id: 'models', name: 'Models', baseUrl: 'https://llm.example.net/v1', models: [{ id: 'coder' }] }
  const proxy = { url: 'http://proxy.example:3128', username: 'user', bypass: [] }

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

  it('retains credentials across equivalent URLs, model edits and bypass changes', async () => {
    const { store: settings } = store()
    await settings.save(update({ upstream: { ...proxy, password: 'pw' } }))
    const saved = await settings.save(update({
      endpoints: [{ ...endpoint, baseUrl: ' https://LLM.example.net:443/v1/ ', models: [{ id: 'other' }] }],
      upstream: { ...proxy, url: 'http://PROXY.example:3128/', username: ' user ', bypass: ['internal.example'] },
    }))
    expect(saved.endpoints[0]?.hasKey).toBe(true)
    expect(saved.upstream?.hasPassword).toBe(true)
    expect(await settings.secrets()).toMatchObject({ endpoints: [{ key: 'sk-secret' }], upstream: { password: 'pw' } })
    const removed = await settings.save(update({ upstream: { ...proxy, password: null } }))
    expect(removed.upstream?.hasPassword).toBe(false)
  })

  it.each([
    { id: 'other' },
    { baseUrl: 'https://other.example.net/v1' },
    { baseUrl: 'http://llm.example.net/v1' },
    { baseUrl: 'https://llm.example.net:8443/v1' },
    { baseUrl: 'https://llm.example.net/V1' },
    { baseUrl: 'https://llm.example.net/other/../v1' },
  ])('clears the key after an endpoint change %j', async (change) => {
    const { store: settings, reopen } = store()
    await settings.save(update())
    const saved = await settings.save(update({ endpoints: [{ ...endpoint, ...change }] }))
    expect(saved.endpoints[0]?.hasKey).toBe(false)
    expect((await reopen().secrets()).endpoints[0]).not.toHaveProperty('key')
    const restored = await settings.save(update({ endpoints: [endpoint] }))
    expect(restored.endpoints[0]?.hasKey).toBe(false)
  })

  it.each([
    { url: 'http://other.example:3128' },
    { url: 'http://proxy.example:8080' },
    { username: 'User' },
    { username: '' },
  ])('clears the proxy password after a change %j', async (change) => {
    const { store: settings, reopen } = store()
    await settings.save(update({ upstream: { ...proxy, password: 'pw' } }))
    const saved = await settings.save(update({ upstream: { ...proxy, ...change } }))
    expect(saved.upstream?.hasPassword).toBe(false)
    expect((await reopen().secrets()).upstream).toBeUndefined()
  })

  it('rejects a username that would be truncated to a different account', async () => {
    const { store: settings } = store()
    const upstream = { ...proxy, username: 'u'.repeat(SANDBOX_LIMITS.name + 1), password: 'pw' }
    await expect(settings.save(update({ upstream }))).rejects.toThrow(/user name is too long/)
  })

  it('accepts explicit replacements with new destinations', async () => {
    const { store: settings, reopen } = store()
    await settings.save(update({ upstream: { ...proxy, password: 'pw' } }))
    const saved = await settings.save(update({
      endpoints: [{ ...endpoint, baseUrl: 'https://other.example/v1', key: 'replacement' }],
      upstream: { ...proxy, username: 'other', password: 'replacement-pw' },
    }))
    expect(JSON.stringify(saved)).not.toContain('replacement')
    expect(await reopen().secrets()).toMatchObject({
      endpoints: [{ baseUrl: 'https://other.example/v1', key: 'replacement' }],
      upstream: { username: 'other', password: 'replacement-pw' },
    })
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

  it('saves real certificates with Unix line endings and names the one that cannot be read', async () => {
    const { store: settings } = store()
    const pem = readFileSync(join(__dirname, 'fixtures', 'sandbox', 'test-ca.pem'), 'utf8').replace(/\r\n/g, '\n').trim()
    const saved = await settings.save(update({ ca: `${pem.replace(/\n/g, '\r\n')}\r\n` }))
    expect(saved.ca).toBe(pem)
    expect((await settings.save(update({ ca: `# Test authority\n${pem}\n${pem}` }))).ca).toContain('# Test authority')
    const damaged = pem.replace(/^(-----BEGIN CERTIFICATE-----\n)MII/, '$1XXX')
    await expect(settings.save(update({ ca: `${pem}\n${damaged}` }))).rejects.toThrow(/Certificate 2 could not be read/)
    await expect(settings.save(update({ ca: `${pem}\n-----BEGIN CERTIFICATE-----\nMIIB` }))).rejects.toThrow(/Certificate 2 has no -----END/)
    // A refused save keeps what was saved before.
    expect((await settings.get()).ca).toContain('# Test authority')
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

  it('gives OpenCode an empty model catalogue so only configured models are offered', () => {
    const dockerfile = agentDockerfile(sandboxImageSpec('python', SANDBOX_DEFAULT_SETTINGS), SANDBOX_DEFAULT_SETTINGS.images, 0)
    expect(dockerfile).toContain('OPENCODE_MODELS_PATH=/usr/local/share/mde/models.json')
    expect(dockerfile).toContain(`printf %s '${Buffer.from('{}\n').toString('base64')}' | base64 -d > '/usr/local/share/mde/models.json'`)
  })

  it('keeps the build proxy out of the image', () => {
    const images = { ...SANDBOX_DEFAULT_SETTINGS.images, buildProxy: 'http://build.example:3128', pipIndex: 'https://pypi.example.net/simple' }
    const dockerfile = agentDockerfile(sandboxImageSpec('python', { images, recipes: [] }), images, 0)
    expect(dockerfile).not.toContain('build.example')
    expect(dockerfile).toContain('PIP_INDEX_URL="https://pypi.example.net/simple"')
    expect(dockerfile).toContain('USER 1000:1000')
    expect(buildArguments(images)).toContain('HTTPS_PROXY=http://build.example:3128')
  })

  it('installs extra certificates, into Java’s store too', () => {
    const dockerfile = agentDockerfile(sandboxImageSpec('java', SANDBOX_DEFAULT_SETTINGS), SANDBOX_DEFAULT_SETTINGS.images, 2)
    expect(dockerfile).toContain('COPY certificates/ /usr/local/share/ca-certificates/mde/')
    expect(dockerfile).toContain('keytool -importcert')
    expect(dockerfile).toContain('/home/agent/.m2/settings.xml')
    // apt trusts them for its own downloads before update-ca-certificates runs, and only until then.
    const at = (text: string) => dockerfile.indexOf(text)
    expect(at('/etc/apt/apt.conf.d/99mde-ca')).toBeGreaterThan(-1)
    expect(at('Acquire::https::CAInfo "/etc/mde-apt-ca.pem"')).toBeLessThan(at('apt-get update'))
    expect(at('rm -f /etc/apt/apt.conf.d/99mde-ca')).toBeGreaterThan(at('update-ca-certificates'))
    const plain = agentDockerfile(sandboxImageSpec('java', SANDBOX_DEFAULT_SETTINGS), SANDBOX_DEFAULT_SETTINGS.images, 0)
    expect(plain).not.toContain('mde-apt-ca')
  })

  it('builds the proxy policy from the settings, the sandbox and the secrets', () => {
    const record = { allow: [{ host: 'pypi.org', port: 443 }] }
    const settings = { ...SANDBOX_DEFAULT_SETTINGS, endpoints: [{ id: 'models', name: 'x', baseUrl: 'https://llm.example.net/v1', hasKey: true, models: [{ id: 'm' }] }], deny: [{ host: 'models.dev', port: 0 }], uploadLimitMb: 5, upstream: { url: 'http://proxy.example:3128', username: 'me', hasPassword: true, bypass: ['*.example.net'] } }
    const policy = sandboxPolicy(record, settings, {
      endpoints: [{ id: 'models', baseUrl: 'https://llm.example.net/v1', key: 'k' }],
      upstream: { url: 'http://proxy.example:3128', username: 'me', password: 'pw' },
    })
    expect(policy.allow).toEqual([{ host: 'pypi.org', port: 443 }])
    expect(policy.deny).toEqual([{ host: 'models.dev', port: 0 }])
    expect(policy.providers).toEqual([{ id: 'models', baseURL: 'https://llm.example.net/v1', apiKey: 'k' }])
    expect(policy.upstream).toEqual({ url: 'http://proxy.example:3128', username: 'me', password: 'pw', bypass: ['*.example.net'] })
    expect(policy.uploadLimit).toBe(5 * 1024 * 1024)
    expect(policy.ca).toContain('BEGIN CERTIFICATE')
    // Model hosts stay reserved for the broker unless the sandbox turned direct access on.
    expect(policy).not.toHaveProperty('directModelAccess')
    expect(sandboxPolicy({ ...record, directModel: true }, settings, { endpoints: [] }).directModelAccess).toBe(true)
  })

  it('never pairs a policy with credentials read for a different destination or account', async () => {
    const { store: settings } = store()
    const record = { allow: [] }
    const upstream = { url: 'http://proxy.example:3128', username: 'user', password: 'pw', bypass: [] }
    await settings.save(update({ upstream }))
    const stale = await settings.secrets()
    for (const change of [{ url: 'http://other.example:3128' }, { username: 'other' }]) {
      const current = await settings.save(update({
        endpoints: [{ ...update().endpoints[0]!, baseUrl: 'https://other.example/v1', key: 'replacement' }],
        upstream: { ...upstream, ...change, password: 'replacement-pw' },
      }))
      const policy = sandboxPolicy(record, current, stale)
      expect(policy.providers[0]).not.toHaveProperty('apiKey')
      expect(policy.upstream?.password).toBe('')
    }
  })

  it('builds a recipe: its image, packages, variables and files on top of MDE’s layer', () => {
    const recipe: SandboxRecipe = {
      id: 'go',
      name: 'Go',
      image: 'registry.example:5000/golang:1-bookworm',
      packages: ['pkg-config', 'libssl-dev=3.0.15-1'],
      env: [{ name: 'GOPROXY', value: 'https://go.example/"x"\\y' }, { name: 'PATH', value: '/opt/tools/bin:$PATH' }],
      files: [{ path: '/home/agent/.config/tool/config.toml', content: "a = 'b'\n$(touch /evil-marker)\n" }],
    }
    const spec = sandboxImageSpec('custom:go', { images: SANDBOX_DEFAULT_SETTINGS.images, recipes: [recipe] })
    const dockerfile = agentDockerfile(spec, SANDBOX_DEFAULT_SETTINGS.images, 1)
    expect(dockerfile).toContain('FROM registry.example:5000/golang:1-bookworm')
    expect(dockerfile).toContain('ripgrep curl pkg-config libssl-dev=3.0.15-1')
    expect(dockerfile).toContain('command -v apt-get')
    // Any image with a JDK gets the extra certificates in Java's store.
    expect(dockerfile).toContain('if command -v keytool')
    expect(dockerfile).toContain('ENV GOPROXY="https://go.example/\\"x\\"\\\\y" \\\n    PATH="/opt/tools/bin:$PATH"')
    // File contents only ever reach the build as base64.
    expect(dockerfile).not.toContain('evil-marker')
    expect(dockerfile).toContain(Buffer.from(recipe.files[0]!.content).toString('base64'))
    expect(dockerfile).toContain('RUN chown -R 1000:1000 /home/agent')
    expect(dockerfile.indexOf('ENV GOPROXY')).toBeGreaterThan(dockerfile.indexOf('ENV HOME=/home/agent'))
    expect(agentImageTag(spec.name, dockerfile, 'h', [])).toMatch(/^mde-sandbox-custom-go:[0-9a-f]{16}$/)
    expect(() => sandboxImageSpec('custom:gone', { images: SANDBOX_DEFAULT_SETTINGS.images, recipes: [recipe] })).toThrow(/no longer exists/)
  })

  it('names every Docker object after the sandbox', () => {
    expect(Object.values(sandboxNames('sbx0123456789ab')).every((name) => name.startsWith('mde-sbx0123456789ab-'))).toBe(true)
  })
})

describe('sandbox image recipes', () => {
  const recipe = (patch: Partial<SandboxRecipe> = {}): SandboxRecipe => ({ id: 'go', name: 'Go', image: 'golang:1-bookworm', packages: [], env: [], files: [], ...patch })

  it('tells built-in stacks from recipes', () => {
    expect(isSandboxStack('rust')).toBe(true)
    expect(isSandboxStack('custom:java-gradle')).toBe(true)
    expect(isSandboxStack('custom:Go')).toBe(false)
    expect(isSandboxStack('custom:')).toBe(false)
    expect(isSandboxStack('go')).toBe(false)
    expect(sandboxStackLabel('custom:go', [{ id: 'go', name: 'Go 1.23' }])).toBe('Go 1.23')
    expect(sandboxStackLabel('custom:go')).toBe('go')
    expect(sandboxStackLabel('java')).toBe('Java')
  })

  it('refuses what could reach past the recipe’s place in the Dockerfile', () => {
    expect(sandboxRecipeProblem(recipe())).toBeNull()
    expect(sandboxRecipeProblem(recipe({ id: 'Go' }))).toMatch(/ID/)
    expect(sandboxRecipeProblem(recipe({ image: 'golang\nRUN x' }))).toMatch(/image reference/)
    expect(sandboxRecipeProblem(recipe({ packages: ['curl;rm'] }))).toMatch(/APT package/)
    expect(sandboxRecipeProblem(recipe({ packages: ['-oAPT::x'] }))).toMatch(/APT package/)
    expect(sandboxRecipeProblem(recipe({ env: [{ name: 'A B', value: 'x' }] }))).toMatch(/variable name/)
    expect(sandboxRecipeProblem(recipe({ env: [{ name: 'A', value: 'x\nRUN y' }] }))).toMatch(/line breaks/)
    expect(sandboxRecipeProblem(recipe({ env: [{ name: 'https_proxy', value: 'x' }] }))).toMatch(/MDE sets/)
    expect(sandboxRecipeProblem(recipe({ env: [{ name: 'OPENCODE_CONFIG_DIR', value: 'x' }] }))).toMatch(/MDE sets/)
    expect(sandboxRecipeProblem(recipe({ env: [{ name: 'A', value: '1' }, { name: 'A', value: '2' }] }))).toMatch(/twice/)
    expect(sandboxRecipeProblem(recipe({ files: [{ path: '/home/agent/a', content: '' }, { path: '/home/agent/a', content: '' }] }))).toMatch(/twice/)
    expect(sandboxFilePathProblem('/home/agent/.cargo/config.toml')).toBeNull()
    expect(sandboxFilePathProblem('/etc/pip.conf')).toBeNull()
    for (const path of ['relative/file', '/home/agent/../etc/passwd', '/home/agent/a b', "/home/agent/'x", '/etc/mde/config/opencode.json', '/workspace/x', '/usr/local/bin/opencode', '/tmp/x', '/']) {
      expect(sandboxFilePathProblem(path), path).not.toBeNull()
    }
  })

  it('reads variables and packages as the form writes them', () => {
    expect(parseSandboxEnv('# note\nGOPROXY=https://a.example,direct\n\nX= y=z ')).toEqual({ env: [{ name: 'GOPROXY', value: 'https://a.example,direct' }, { name: 'X', value: 'y=z' }], problem: null })
    expect(parseSandboxEnv('JUST_A_NAME').problem).toMatch(/^Line 1/)
    expect(parseSandboxPackages('pkg-config, libssl-dev\npkg-config')).toEqual({ packages: ['pkg-config', 'libssl-dev'], problem: null })
  })

  it('offers presets that are valid recipes', () => {
    for (const preset of SANDBOX_RECIPE_PRESETS) expect(sandboxRecipeProblem(preset.recipe), preset.key).toBeNull()
  })

  it('saves recipes, refuses a bad one, and drops a bad one it reads back', async () => {
    const { file, store: settings } = store()
    const saved = await settings.save(update({ recipes: [recipe({ name: '  Go  ', packages: [' make '] })] }))
    expect(saved.recipes).toEqual([recipe({ packages: ['make'] })])
    await expect(settings.save(update({ recipes: [recipe(), recipe()] }))).rejects.toThrow(/another recipe/)
    await expect(settings.save(update({ recipes: [recipe({ env: [{ name: 'HOME', value: '/x' }] })] }))).rejects.toThrow(/MDE sets HOME/)
    const stored = JSON.parse(readFileSync(file, 'utf8'))
    stored.recipes.push({ ...recipe({ id: 'bad' }), files: [{ path: '/workspace/x', content: '' }] })
    writeFileSync(file, JSON.stringify(stored))
    const reread = await new SandboxSettingsStore(file, { available: () => true, encrypt: (text) => Buffer.from(text), decrypt: (data) => data.toString() }).get()
    expect(reread.recipes.map((item) => item.id)).toEqual(['go'])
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
        run: localDocker(async (host: { kind: string; distro?: string }, argv: string[]) => {
          calls.push(`${host.kind === 'wsl' ? host.distro : 'native'} ${argv.join(' ')}`)
          return host.kind === 'wsl' && host.distro === 'Ubuntu' ? { stdout: ps, stderr: '', code: 0 } : { stdout: '', stderr: 'no docker', code: 1 }
        }),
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
    expect(await manager.quitCandidates()).toEqual({
      running: ['sbx000000000001', 'sbx000000000002'],
      unknown: ['sbx000000000004'],
    })
    calls.length = 0
    expect(await manager.stopForQuit()).toBe(false)
    const stops = calls.filter((call) => call.includes('stop -t'))
    expect(stops).toHaveLength(3)
    expect(stops.join(' ')).not.toContain('sbx000000000003')
  })
})

describe('deleting a sandbox', () => {
  async function manager(run: (argv: string[]) => { stdout?: string; stderr?: string; code: number }) {
    const dir = mkdtempSync(join(tmpdir(), 'mde-sandbox-test-'))
    dirs.push(dir)
    const file = join(dir, 'sandboxes.json')
    const { SandboxManager } = await import('../src/main/sandbox/manager')
    writeFileSync(file, JSON.stringify([{
      id: 'sbx000000000001', host: { kind: 'wsl', distro: 'Ubuntu' }, stack: 'base', folderId: 'fld_1', repository: '/home/me/app', prefix: '', base: 'main',
      seedCommit: 'a'.repeat(40), branch: 'mde/sandbox-00000001', createdAt: 1, agentImage: 'a', proxyImage: 'p', allow: [], password: 'pw', token: 't',
    }]))
    const calls: string[][] = []
    const sandboxes = new SandboxManager({
      file,
      host: { run: localDocker(async (_host: unknown, argv: string[]) => { calls.push(argv); return { stdout: '', stderr: '', ...run(argv) } }) } as never,
      settings: {} as never,
      git: () => { throw new Error('no git') },
      proxyBinary: () => null,
      opencodeBinary: async () => '',
      emit: () => undefined,
    })
    return { sandboxes, calls, file }
  }

  it('rejects damaged records without losing the readable entries and retries after repair', async () => {
    const { sandboxes, file } = await manager(() => ({ code: 0 }))
    const original = readFileSync(file, 'utf8')
    writeFileSync(file, JSON.stringify([...JSON.parse(original), {}]))
    await expect(sandboxes.list()).rejects.toThrow(/read sandbox records/)
    writeFileSync(file, original)
    expect(await sandboxes.exists('sbx000000000001')).toBe(true)
  })

  it('persists concurrent removals without restoring either record', async () => {
    const { sandboxes, file } = await manager(() => ({ code: 0, stdout: 'amd64' }))
    const [first] = JSON.parse(readFileSync(file, 'utf8'))
    const second = { ...first, id: 'sbx000000000002' }
    writeFileSync(file, JSON.stringify([first, second]))
    await Promise.all([sandboxes.remove(first.id), sandboxes.remove(second.id)])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([])
  })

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

describe('stopping a sandbox', () => {
  async function manager(run: (argv: string[]) => { stdout?: string; stderr?: string; code: number }) {
    const dir = mkdtempSync(join(tmpdir(), 'mde-sandbox-test-'))
    dirs.push(dir)
    const file = join(dir, 'sandboxes.json')
    const { SandboxManager } = await import('../src/main/sandbox/manager')
    writeFileSync(file, JSON.stringify([{
      id: 'sbx000000000001', host: { kind: 'wsl', distro: 'Ubuntu' }, stack: 'base', folderId: 'fld_1', repository: '/home/me/app', prefix: '', base: 'main',
      seedCommit: 'a'.repeat(40), branch: 'mde/sandbox-00000001', createdAt: 1, agentImage: 'a', proxyImage: 'sha256:' + 'b'.repeat(64), proxyContainer: 'c'.repeat(64), allow: [], password: 'pw', token: 't',
    }]))
    const calls: string[] = []
    const stopped: string[] = []
    const sandboxes = new SandboxManager({
      file,
      host: { run: localDocker(async (_host: unknown, argv: string[]) => { calls.push(argv[1]!); return { stdout: '', stderr: '', ...run(argv) } }) } as never,
      settings: {} as never,
      git: () => { throw new Error('no git') },
      proxyBinary: () => null,
      opencodeBinary: async () => '',
      emit: () => undefined,
      stopped: (id) => stopped.push(id),
    })
    return { sandboxes, calls, stopped }
  }

  it('is not started again by a reconnect after Stop', async () => {
    const { SandboxStoppedError } = await import('../src/main/sandbox/stopped')
    const { sandboxes, calls, stopped } = await manager((argv) => argv[1] === 'inspect' ? { stdout: 'false\nfalse\n', code: 0 } : { code: 0 })
    await sandboxes.stop('sbx000000000001')
    expect(stopped).toEqual(['sbx000000000001'])
    // Service discovery, as an event stream or a page load asks it, attaches but never starts.
    await expect(sandboxes.endpoint('sbx000000000001')).rejects.toBeInstanceOf(SandboxStoppedError)
    expect(calls).toEqual(['stop', 'inspect'])
  })

  it('refuses to attach when Docker does not answer, without starting anything', async () => {
    const { sandboxes, calls } = await manager(() => ({ stderr: 'Cannot connect to the Docker daemon', code: 1 }))
    await expect(sandboxes.endpoint('sbx000000000001')).rejects.toThrow(/sandbox is stopped/)
    expect(calls).toEqual(['inspect'])
  })

  it('starts on Start', async () => {
    const { sandboxes, calls } = await manager((argv) => argv[1] === 'version' ? { stdout: 'amd64', code: 0 }
      : argv[1] === 'inspect' ? { stdout: 'c'.repeat(64) + ' sha256:' + 'b'.repeat(64), code: 0 } : { stderr: 'boom', code: 1 })
    await expect(sandboxes.start('sbx000000000001')).rejects.toThrow(/Could not start the sandbox proxy/)
    expect(calls).toEqual(['version', 'inspect', 'start'])
  })

  it('reports a Stop that Docker refused, and counts containers already gone as stopped', async () => {
    const refused = await manager(() => ({ stderr: 'Error response from daemon: permission denied', code: 1 }))
    await expect(refused.sandboxes.stop('sbx000000000001')).rejects.toThrow('Could not stop the sandbox. permission denied')
    expect(refused.stopped).toEqual([])
    expect((await refused.sandboxes.state('sbx000000000001')).error).toBe('Could not stop the sandbox. permission denied')

    const gone = await manager(() => ({ stderr: 'Error response from daemon: No such container: mde-sbx000000000001-agent', code: 1 }))
    await gone.sandboxes.stop('sbx000000000001')
    expect(gone.stopped).toEqual(['sbx000000000001'])
  })
})

describe('sandbox tool reviewer', () => {
  it('lets only a reviewer on the host of one of the sandbox\'s model endpoints judge its threads', () => {
    const endpoints = [{ baseUrl: 'https://llm.example.net/v1' }, { baseUrl: 'http://10.0.0.5:8000/v1' }]
    expect(sandboxReviewerProblem('https://LLM.example.net./other/v1', endpoints)).toBeNull()
    expect(sandboxReviewerProblem('http://10.0.0.5:9000', endpoints)).toBeNull()
    expect(sandboxReviewerProblem('https://openrouter.ai/api/v1', endpoints)).toMatch(/model endpoints/)
    expect(sandboxReviewerProblem('not a url', endpoints)).toMatch(/model endpoints/)
    expect(sandboxReviewerProblem('https://llm.example.net/v1', [])).toMatch(/model endpoints/)
    // Without a reviewer nothing is sent.
    expect(sandboxReviewerProblem('', [])).toBeNull()
  })
})

describe('dockerEndpointProblem', () => {
  it('accepts only a Docker on this computer', () => {
    for (const local of ['unix:///var/run/docker.sock', 'unix:///home/me/.colima/default/docker.sock', 'npipe:////./pipe/docker_engine', 'tcp://127.0.0.1:2375', 'tcp://localhost:2375', 'tcp://[::1]:2376', 'tcp://127.0.0.1']) {
      expect(dockerEndpointProblem(local)).toBeNull()
    }
    for (const remote of ['ssh://me@buildserver', 'tcp://10.0.0.5:2376', 'tcp://docker.example:2375', 'tcp://127.0.0.1.example:2375', 'tcp://localhost.example', 'http://127.0.0.1:2375', '', 'unix://']) {
      expect(dockerEndpointProblem(remote)).toMatch(/another machine/)
    }
    expect(dockerEndpointProblem('ssh://me:hunter2@buildserver')).not.toContain('hunter2')
  })
})
