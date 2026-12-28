import { createHash } from 'node:crypto'
import { SANDBOX_PROXY_HOST, SANDBOX_PROXY_PORT, sandboxRecipeId, type SandboxImageSettings, type SandboxModelProvider, type SandboxRecipeEnv, type SandboxRecipeFile, type SandboxSettings, type SandboxStack } from '@shared/sandbox'
import { parseCertificates } from './settings'

/** The helpers' name in every sandbox, so images can refer to them without knowing the sandbox. */
export const PROXY_ALIAS = SANDBOX_PROXY_HOST
export const PROXY_PORT = SANDBOX_PROXY_PORT
/** The model helper's port, on the sandbox's own loopback like the web helper's (sandbox/proxy/helper.go). */
export const MODEL_PORT = 18032
/** The agent's user. Images whose base already has a user with this ID (node) keep it. */
export const AGENT_UID = 1000

/** Bump when the generated files change in a way that needs new images. */
const TEMPLATE_VERSION = '2'
/** Where the image keeps the empty model catalogue OpenCode reads instead of its built-in one. */
const EMPTY_MODEL_CATALOG = '/usr/local/share/mde/models.json'

/** The folders for the gate's socket files. Docker gives a new volume their owner. */
export const SOCKET_FOLDERS = ['web', 'model', 'control'] as const

/** The programs in the image of the gate and the helpers, and where they are in it. */
export const GATE_PROGRAM = '/mde-sandbox-gate'
export const HELPER_PROGRAM = '/mde-sandbox-proxy'

export const PROXY_DOCKERFILE = [
  '# MDE sandbox gate and helpers: two static binaries, nothing else.',
  'FROM scratch',
  'COPY mde-sandbox-gate mde-sandbox-proxy /',
  'COPY --chown=65534:65534 run/ /run/mde/',
  'USER 65534:65534',
  `ENTRYPOINT ["${HELPER_PROGRAM}"]`,
  '',
].join('\n')

/**
 * Runs as the agent's container command: the first start makes the checkout from the bundle MDE put in /etc/mde,
 * on the sandbox's own branch; every start then runs OpenCode's server for MDE.
 */
export const START_SCRIPT = [
  '#!/bin/sh',
  'set -eu',
  'if [ ! -e /workspace/.git ]; then',
  '  git init -q /workspace',
  '  git -C /workspace fetch -q --no-tags /etc/mde/seed.bundle "$MDE_SEED_REF"',
  '  git -C /workspace checkout -q -b "$MDE_SANDBOX_BRANCH" FETCH_HEAD',
  'fi',
  'cd /workspace',
  'exec opencode serve --hostname 0.0.0.0 --port 4096',
  '',
].join('\n')

function quoteShell(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** A `RUN` that writes a file with fixed content, for settings that only exist as files. */
function writeFileStep(path: string, contents: string): string {
  const encoded = Buffer.from(contents, 'utf8').toString('base64')
  return `RUN mkdir -p ${quoteShell(path.replace(/\/[^/]+$/, '') || '/')} && printf %s ${quoteShell(encoded)} | base64 -d > ${quoteShell(path)}`
}

function mavenSettings(mirror: string): string {
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return [
    '<settings>',
    mirror ? `  <mirrors><mirror><id>mde-mirror</id><mirrorOf>*</mirrorOf><url>${escape(mirror)}</url></mirror></mirrors>` : '',
    `  <proxies><proxy><id>mde-sandbox</id><active>true</active><protocol>http</protocol><host>${PROXY_ALIAS}</host><port>${PROXY_PORT}</port><nonProxyHosts>localhost</nonProxyHosts></proxy>`,
    `  <proxy><id>mde-sandbox-https</id><active>true</active><protocol>https</protocol><host>${PROXY_ALIAS}</host><port>${PROXY_PORT}</port><nonProxyHosts>localhost</nonProxyHosts></proxy></proxies>`,
    '</settings>',
    '',
  ].filter(Boolean).join('\n')
}

/** What one sandbox image is made from: a built-in stack with its base image, or one of the person's recipes. */
export interface SandboxImageSpec {
  stack: SandboxStack
  /** Safe for an image tag and a label: the built-in stack's name, or `custom-<id>`. */
  name: string
  image: string
  packages: string[]
  env: SandboxRecipeEnv[]
  files: SandboxRecipeFile[]
}

/** The image a stack needs with these settings. A recipe that was deleted cannot be built again. */
export function sandboxImageSpec(stack: SandboxStack, settings: Pick<SandboxSettings, 'images' | 'recipes'>): SandboxImageSpec {
  const id = sandboxRecipeId(stack)
  if (id === null) {
    const builtin = stack as keyof SandboxImageSettings['base']
    return { stack, name: builtin, image: settings.images.base[builtin], packages: [], env: [], files: [] }
  }
  const recipe = settings.recipes.find((item) => item.id === id)
  if (!recipe) throw new Error(`The image recipe ${id} no longer exists (Settings, Sandboxes).`)
  return { stack, name: `custom-${id}`, image: recipe.image, packages: recipe.packages, env: recipe.env, files: recipe.files }
}

/** A value inside a Dockerfile's double quotes. `$NAME` stays, so a value can build on one the image sets. */
function dockerfileQuote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * The Dockerfile of a sandbox image. It is written by MDE from the settings, never from text the person types,
 * except values that were validated as URLs, image references, package names and variable names; file contents go
 * in base64 and variable values quoted. The build may use the network (through the build proxy and mirrors); the
 * running sandbox only reaches what its proxy allows.
 */
export function agentDockerfile(spec: SandboxImageSpec, images: SandboxImageSettings, certificateCount: number): string {
  const { stack } = spec
  const lines = [
    '# MDE sandbox image, generated; see docs/architecture.md (Sandboxes).',
    `FROM ${spec.image}`,
    'USER root',
    'SHELL ["/bin/sh", "-c"]',
  ]
  if (certificateCount > 0) lines.push('COPY certificates/ /usr/local/share/ca-certificates/mde/')
  const install = [
    'set -eu',
    'if ! command -v apt-get >/dev/null 2>&1; then echo "MDE sandbox images need a Debian or Ubuntu base image (one with apt-get)." >&2; exit 1; fi',
    '. /etc/os-release',
  ]
  if (images.aptMirror) {
    const mirror = quoteShell(images.aptMirror)
    install.push(
      `if [ "$ID" = debian ]; then printf "deb %s %s main\\ndeb %s %s-updates main\\n" ${mirror} "$VERSION_CODENAME" ${mirror} "$VERSION_CODENAME" > /etc/apt/sources.list; rm -f /etc/apt/sources.list.d/*; fi`,
      `if [ "$ID" = ubuntu ]; then printf "deb %s %s main universe\\ndeb %s %s-updates main universe\\n" ${mirror} "$VERSION_CODENAME" ${mirror} "$VERSION_CODENAME" > /etc/apt/sources.list; rm -f /etc/apt/sources.list.d/*; fi`,
    )
  }
  if (certificateCount > 0) {
    // apt downloads before update-ca-certificates runs, so it is told about the extra authorities first: behind a
    // proxy that inspects HTTPS, the package mirror's certificate is signed by one of them. The image's own list
    // comes along when it has one.
    install.push(
      'cat $(ls /etc/ssl/certs/ca-certificates.crt 2>/dev/null) /usr/local/share/ca-certificates/mde/*.crt > /etc/mde-apt-ca.pem',
      `printf 'Acquire::https::CAInfo "/etc/mde-apt-ca.pem";\\n' > /etc/apt/apt.conf.d/99mde-ca`,
    )
  }
  install.push(
    'export DEBIAN_FRONTEND=noninteractive',
    'apt-get update',
    `apt-get install -y --no-install-recommends ${['ca-certificates', 'git', 'bash', 'procps', 'less', 'ripgrep', 'curl', ...spec.packages].join(' ')}`,
    'update-ca-certificates',
    // From here on the system's list holds them; apt's temporary one goes.
    ...(certificateCount > 0 ? ['rm -f /etc/apt/apt.conf.d/99mde-ca /etc/mde-apt-ca.pem'] : []),
    'rm -rf /var/lib/apt/lists/*',
    `if ! getent passwd ${AGENT_UID} >/dev/null; then useradd -m -u ${AGENT_UID} -s /bin/bash agent; fi`,
    'mkdir -p /home/agent /workspace /etc/mde/config',
    `chown ${AGENT_UID}:${AGENT_UID} /home/agent /workspace /etc/mde/config`,
  )
  if (certificateCount > 0) {
    // Java keeps its own list of authorities; any image with a JDK gets the extra ones there too.
    install.push('if command -v keytool >/dev/null 2>&1; then for cert in /usr/local/share/ca-certificates/mde/*.crt; do keytool -importcert -noprompt -cacerts -storepass changeit -alias "mde-$(basename "$cert" .crt)" -file "$cert" >/dev/null; done; fi')
  }
  lines.push(`RUN ${install.join(' && \\\n  ')}`)
  if (stack === 'java') lines.push(writeFileStep('/home/agent/.m2/settings.xml', mavenSettings(images.mavenMirror)))
  for (const file of spec.files) lines.push(writeFileStep(file.path, file.content))
  // OpenCode merges a configured provider into its built-in model catalogue when the ID matches (an endpoint named
  // "openrouter" would offer every OpenRouter model). An empty catalogue leaves only the models from the settings.
  lines.push(writeFileStep(EMPTY_MODEL_CATALOG, '{}\n'))
  // Files in the agent's home must stay the agent's, folders included, or its tools cannot write beside them.
  lines.push(`RUN chown -R ${AGENT_UID}:${AGENT_UID} /home/agent`)
  const env: string[] = [
    'HOME=/home/agent',
    `OPENCODE_MODELS_PATH=${EMPTY_MODEL_CATALOG}`,
    'NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt',
    'REQUESTS_CA_BUNDLE=/etc/ssl/certs/ca-certificates.crt',
    'SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt',
    'CARGO_HTTP_CAINFO=/etc/ssl/certs/ca-certificates.crt',
  ]
  if (images.npmRegistry) env.push(`NPM_CONFIG_REGISTRY=${JSON.stringify(images.npmRegistry)}`)
  if (images.pipIndex) env.push(`PIP_INDEX_URL=${JSON.stringify(images.pipIndex)}`)
  // Downloads go to the agent's home, a volume of its own, rather than the image's cargo home.
  if (stack === 'rust') env.push('CARGO_HOME=/home/agent/.cargo')
  lines.push(`ENV ${env.join(' \\\n    ')}`)
  // A recipe's own variables come after MDE's, in their own step, so one can build on an earlier one.
  if (spec.env.length) lines.push(`ENV ${spec.env.map((entry) => `${entry.name}=${dockerfileQuote(entry.value)}`).join(' \\\n    ')}`)
  lines.push(
    'COPY --chmod=755 opencode /usr/local/bin/opencode',
    'COPY --chmod=755 mde-sandbox-start /usr/local/bin/mde-sandbox-start',
    `USER ${AGENT_UID}:${AGENT_UID}`,
    'WORKDIR /workspace',
    'ENTRYPOINT ["/usr/local/bin/mde-sandbox-start"]',
    '',
  )
  return lines.join('\n')
}

/** The certificates the images trust beyond their own: the person's extra ones, one file each. */
export function certificateFiles(settings: Pick<SandboxSettings, 'ca'>): Array<{ name: string; contents: string }> {
  return parseCertificates(settings.ca).map((pem, index) => ({ name: `mde-${index + 1}.crt`, contents: `${pem}\n` }))
}

export function shortHash(...parts: Array<string | Buffer>): string {
  const hash = createHash('sha256')
  for (const part of parts) {
    hash.update(part)
    hash.update('\0')
  }
  return hash.digest('hex').slice(0, 16)
}

/** The tag of a stack's image: changes whenever anything that goes into it changes. */
export function agentImageTag(name: string, dockerfile: string, opencodeHash: string, certificates: string[]): string {
  return `mde-sandbox-${name}:${shortHash(TEMPLATE_VERSION, dockerfile, START_SCRIPT, opencodeHash, ...certificates)}`
}

export function proxyImageTag(...binaryHashes: string[]): string {
  return `mde-sandbox-proxy:${shortHash(TEMPLATE_VERSION, PROXY_DOCKERFILE, ...binaryHashes)}`
}

/** Build arguments for the image build's own network access; Docker keeps them out of the image. */
export function buildArguments(images: SandboxImageSettings): string[] {
  const args: string[] = []
  if (images.buildProxy) {
    for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) args.push('--build-arg', `${name}=${images.buildProxy}`)
  }
  if (images.buildNoProxy) for (const name of ['NO_PROXY', 'no_proxy']) args.push('--build-arg', `${name}=${images.buildNoProxy}`)
  return args
}

/** Read only the model labels and limits from the configuration MDE puts in the read-only settings volume. */
export function sandboxModelProviders(text: string): SandboxModelProvider[] {
  const { providers } = JSON.parse(text) as { providers: Record<string, {
    name: string
    models: Record<string, { name: string; limit: { context: number; output: number } }>
  }> }
  return Object.entries(providers).map(([id, provider]) => ({
    id,
    name: provider.name,
    models: Object.entries(provider.models).map(([id, model]) => ({
      id, name: model.name, contextLimit: model.limit.context, outputLimit: model.limit.output,
    })),
  }))
}

/**
 * The OpenCode configuration inside a sandbox. Only the person's inference endpoints exist, each pointing at the
 * model helper with a placeholder key (the helper adds the real one). OpenCode's own hosted provider is refused,
 * and nothing else (no MCP servers, no plugins) comes along from the host's configuration.
 */
export function sandboxOpenCodeConfig(endpoints: SandboxModelProvider[]): string {
  const providers: Record<string, unknown> = {}
  for (const endpoint of endpoints) {
    const models: Record<string, unknown> = {}
    for (const model of endpoint.models) {
      models[model.id] = {
        name: model.name ?? model.id,
        limit: { context: model.contextLimit ?? 128_000, output: model.outputLimit ?? 8192 },
      }
    }
    providers[endpoint.id] = {
      name: endpoint.name,
      package: '@opencode/ai/providers/openai-compatible',
      settings: { baseURL: `http://${PROXY_ALIAS}:${MODEL_PORT}/${endpoint.id}`, apiKey: 'mde-sandbox-placeholder' },
      models,
    }
  }
  const first = endpoints[0]
  return `${JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    ...(first?.models[0] ? { model: `${first.id}/${first.models[0].id}` } : {}),
    policies: [{ action: 'provider.use', resource: 'opencode', effect: 'deny' }],
    providers,
  }, null, 2)}\n`
}
