import { useEffect, useState, type ReactNode } from 'react'
import { LoaderCircle, Plus, Trash2 } from 'lucide-react'
import {
  SANDBOX_STACK_LABELS,
  SANDBOX_STACKS,
  formatSandboxModels,
  formatSandboxRules,
  parseSandboxModels,
  parseSandboxRules,
  sandboxEndpointIdProblem,
  sandboxImageProblem,
  sandboxProxyUrlProblem,
  sandboxRuleIsWide,
  sandboxUrlProblem,
  type SandboxImageSettings,
  type SandboxSettings as Settings,
  type SandboxSettingsUpdate,
  type SandboxStack,
} from '@shared/sandbox'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'

/** An endpoint as the form edits it: models as lines, and a key typed only to replace the saved one. */
interface EndpointForm {
  id: string
  name: string
  baseUrl: string
  models: string
  key: string
  hasKey: boolean
  removeKey: boolean
}

interface Form {
  endpoints: EndpointForm[]
  allow: string
  deny: string
  upstreamUrl: string
  upstreamUser: string
  upstreamPassword: string
  upstreamHasPassword: boolean
  upstreamBypass: string
  ca: string
  images: SandboxImageSettings
  askSeconds: string
  uploadLimitMb: string
  memoryMb: string
  cpus: string
}

function formFrom(settings: Settings): Form {
  return {
    endpoints: settings.endpoints.map((endpoint) => ({
      id: endpoint.id,
      name: endpoint.name,
      baseUrl: endpoint.baseUrl,
      models: formatSandboxModels(endpoint.models),
      key: '',
      hasKey: endpoint.hasKey,
      removeKey: false,
    })),
    allow: formatSandboxRules(settings.allow),
    deny: formatSandboxRules(settings.deny),
    upstreamUrl: settings.upstream?.url ?? '',
    upstreamUser: settings.upstream?.username ?? '',
    upstreamPassword: '',
    upstreamHasPassword: settings.upstream?.hasPassword ?? false,
    upstreamBypass: settings.upstream?.bypass.join('\n') ?? '',
    ca: settings.ca,
    images: { ...settings.images, base: { ...settings.images.base } },
    askSeconds: String(settings.askSeconds),
    uploadLimitMb: String(settings.uploadLimitMb),
    memoryMb: String(settings.memoryMb),
    cpus: String(settings.cpus),
  }
}

function lines(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean)
}

function whole(text: string, label: string, min: number, max: number): number | string {
  const value = Number(text)
  return Number.isFinite(value) && value >= min && value <= max ? value : `${label} must be between ${min} and ${max}.`
}

/** The update to send, or the first problem in the form. */
function updateFrom(form: Form): SandboxSettingsUpdate | string {
  const endpoints: SandboxSettingsUpdate['endpoints'] = []
  for (const endpoint of form.endpoints) {
    const label = endpoint.name.trim() || endpoint.id || 'An endpoint'
    const idProblem = sandboxEndpointIdProblem(endpoint.id.trim())
    if (idProblem) return `${label}: ${idProblem}`
    const urlProblem = sandboxUrlProblem(endpoint.baseUrl.trim(), 'The base URL')
    if (urlProblem) return `${label}: ${urlProblem}`
    const models = parseSandboxModels(endpoint.models)
    if (models.problem) return `${label}, models: ${models.problem}`
    if (!models.models.length) return `${label}: name at least one model.`
    endpoints.push({
      id: endpoint.id.trim(),
      name: endpoint.name.trim() || endpoint.id.trim(),
      baseUrl: endpoint.baseUrl.trim(),
      models: models.models,
      ...(endpoint.removeKey ? { key: null } : endpoint.key.trim() ? { key: endpoint.key.trim() } : {}),
    })
  }
  const allow = parseSandboxRules(form.allow)
  if (allow.problem) return `Allowed hosts: ${allow.problem}`
  const deny = parseSandboxRules(form.deny)
  if (deny.problem) return `Refused hosts: ${deny.problem}`
  let upstream: SandboxSettingsUpdate['upstream'] = null
  if (form.upstreamUrl.trim()) {
    const problem = sandboxProxyUrlProblem(form.upstreamUrl.trim())
    if (problem) return `Upstream proxy: ${problem}`
    upstream = {
      url: form.upstreamUrl.trim(),
      username: form.upstreamUser.trim(),
      bypass: lines(form.upstreamBypass),
      ...(form.upstreamPassword ? { password: form.upstreamPassword } : !form.upstreamUser.trim() ? { password: null } : {}),
    }
  }
  for (const stack of SANDBOX_STACKS) {
    const problem = sandboxImageProblem(form.images.base[stack].trim())
    if (problem) return `${SANDBOX_STACK_LABELS[stack]} image: ${problem}`
  }
  if (form.images.buildProxy.trim()) {
    const problem = sandboxProxyUrlProblem(form.images.buildProxy.trim())
    if (problem) return `Build proxy: ${problem}`
  }
  for (const [label, value] of [['APT mirror', form.images.aptMirror], ['npm registry', form.images.npmRegistry], ['Python package index', form.images.pipIndex], ['Maven mirror', form.images.mavenMirror]] as const) {
    if (value.trim()) {
      const problem = sandboxUrlProblem(value.trim(), label)
      if (problem) return problem
    }
  }
  const askSeconds = whole(form.askSeconds, 'The answer time', 0, 600)
  const uploadLimitMb = whole(form.uploadLimitMb, 'The upload limit', 0, 1_000_000)
  const memoryMb = whole(form.memoryMb, 'The memory', 512, 1_048_576)
  const cpus = whole(form.cpus, 'The CPUs', 0.5, 256)
  for (const value of [askSeconds, uploadLimitMb, memoryMb, cpus]) if (typeof value === 'string') return value
  return {
    endpoints,
    allow: allow.rules,
    deny: deny.rules,
    upstream,
    ca: form.ca.trim(),
    images: {
      base: Object.fromEntries(SANDBOX_STACKS.map((stack) => [stack, form.images.base[stack].trim()])) as Record<SandboxStack, string>,
      buildProxy: form.images.buildProxy.trim(),
      buildNoProxy: form.images.buildNoProxy.trim(),
      aptMirror: form.images.aptMirror.trim(),
      npmRegistry: form.images.npmRegistry.trim(),
      pipIndex: form.images.pipIndex.trim(),
      mavenMirror: form.images.mavenMirror.trim(),
    },
    askSeconds: Math.round(askSeconds as number),
    uploadLimitMb: Math.round(uploadLimitMb as number),
    memoryMb: Math.round(memoryMb as number),
    cpus: cpus as number,
  }
}

const textarea = 'mt-1 block w-full resize-y rounded border border-line-strong bg-bg px-2.5 py-1.5 font-mono text-[12px] text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none'

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <label className="block text-xs font-medium text-fg-muted">
      {label}
      {children}
      {hint && <span className="mt-0.5 block text-[11px] font-normal text-fg-subtle">{hint}</span>}
    </label>
  )
}

function Group({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <div className="space-y-2 rounded border border-line bg-panel p-3">
      <div>
        <h4 className="text-xs font-medium text-fg">{title}</h4>
        {description && <p className="mt-0.5 text-[11px] text-fg-subtle">{description}</p>}
      </div>
      {children}
    </div>
  )
}

/**
 * Settings → Sandboxes: what sandbox threads may reach. The model endpoints are the only places a sandbox reaches
 * without asking; the proxy adds their keys, which stay encrypted in main. Everything else is asked about, or
 * allowed or refused here for every sandbox.
 */
export function SandboxSettingsPanel(): JSX.Element {
  const [saved, setSaved] = useState<Settings | null>(null)
  const [form, setForm] = useState<Form | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  useEffect(() => {
    window.api.sandbox.settings().then(
      (settings) => {
        setSaved(settings)
        setForm(formFrom(settings))
      },
      (reason: unknown) => setError(ipcErrorMessage(reason, 'MDE could not read the sandbox settings.')),
    )
  }, [])

  if (!form) {
    return error ? <p role="alert" className="text-[11px] text-danger">{error}</p> : <LoaderCircle className="h-4 w-4 animate-spin text-fg-subtle" />
  }
  const patch = (next: Partial<Form>): void => {
    setForm({ ...form, ...next })
    setDone(false)
  }
  const patchEndpoint = (index: number, next: Partial<EndpointForm>): void =>
    patch({ endpoints: form.endpoints.map((endpoint, at) => (at === index ? { ...endpoint, ...next } : endpoint)) })
  const patchImages = (next: Partial<SandboxImageSettings>): void => patch({ images: { ...form.images, ...next } })
  const update = updateFrom(form)
  const problem = typeof update === 'string' ? update : null
  const wide = parseSandboxRules(form.allow).rules.filter((rule) => sandboxRuleIsWide(rule.host))
  const dirty = saved !== null && JSON.stringify(formFrom(saved)) !== JSON.stringify(form)

  const save = async (): Promise<void> => {
    if (typeof update === 'string') return
    setBusy(true)
    setError(null)
    try {
      const next = await window.api.sandbox.save(update)
      setSaved(next)
      setForm(formFrom(next))
      setDone(true)
    } catch (reason) {
      setError(ipcErrorMessage(reason, 'MDE could not save the sandbox settings.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-3" data-testid="sandbox-settings">
      <p className="text-[11px] text-fg-subtle">
        A sandbox thread runs OpenCode in a Docker container with a copy of one branch. It has no network of its own:
        a proxy MDE starts beside it is the only way out, and it reaches the model endpoints below and nothing else
        until you allow it. Its work comes back to the project as a branch when you ask for it.
      </p>

      <Group title="Model endpoints" description="OpenAI-compatible servers sandboxes use. The proxy adds the key, so the sandbox never sees it.">
        {form.endpoints.length === 0 && <p className="text-[11px] text-fg-muted">None yet. A sandbox needs at least one.</p>}
        {form.endpoints.map((endpoint, index) => (
          <div key={index} className="space-y-2 rounded border border-line p-2" data-testid="sandbox-endpoint">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Name">
                <Input value={endpoint.name} onChange={(event) => patchEndpoint(index, { name: event.target.value })} placeholder="My models" className="mt-1" />
              </Field>
              <Field label="ID" hint="The provider name inside the sandbox.">
                <Input value={endpoint.id} onChange={(event) => patchEndpoint(index, { id: event.target.value })} placeholder="models" className="mt-1" spellCheck={false} />
              </Field>
            </div>
            <Field label="Base URL">
              <Input value={endpoint.baseUrl} onChange={(event) => patchEndpoint(index, { baseUrl: event.target.value })} placeholder="https://llm.example.com/v1" className="mt-1" spellCheck={false} />
            </Field>
            <Field label="API key">
              <Input
                type="password"
                value={endpoint.key}
                onChange={(event) => patchEndpoint(index, { key: event.target.value, removeKey: false })}
                placeholder={endpoint.hasKey && !endpoint.removeKey ? 'Saved. Type a new one to replace it.' : 'None'}
                className="mt-1"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Field label="Models" hint="One per line: the model ID, then its context size in tokens if you know it.">
              <textarea value={endpoint.models} onChange={(event) => patchEndpoint(index, { models: event.target.value })} rows={3} className={textarea} placeholder={'qwen2.5-coder-32b 131072'} spellCheck={false} />
            </Field>
            <div className="flex gap-1.5">
              {endpoint.hasKey && !endpoint.removeKey && (
                <Button type="button" size="sm" variant="ghost" onClick={() => patchEndpoint(index, { removeKey: true, key: '' })}>Remove key</Button>
              )}
              <Button type="button" size="sm" variant="ghost" onClick={() => patch({ endpoints: form.endpoints.filter((_, at) => at !== index) })}>
                <Trash2 className="h-3.5 w-3.5" />
                Remove endpoint
              </Button>
            </div>
          </div>
        ))}
        <Button
          type="button"
          size="sm"
          variant="secondary"
          data-testid="sandbox-endpoint-add"
          onClick={() => patch({ endpoints: [...form.endpoints, { id: form.endpoints.length ? `endpoint${form.endpoints.length + 1}` : 'models', name: '', baseUrl: '', models: '', key: '', hasKey: false, removeKey: false }] })}
        >
          <Plus className="h-3.5 w-3.5" />
          Add endpoint
        </Button>
      </Group>

      <Group
        title="Network"
        description="Anything not listed is held until you answer in the thread, then refused. Write one host per line, with :port to allow only that port, and “private” after it to let it reach an address on a local network (otherwise refused)."
      >
        <Field label="Allowed in every sandbox">
          <textarea value={form.allow} onChange={(event) => patch({ allow: event.target.value })} rows={4} className={textarea} placeholder={'pypi.org:443\nfiles.pythonhosted.org:443\ngit.example.internal:443 private'} spellCheck={false} data-testid="sandbox-allow" />
        </Field>
        {wide.length > 0 && (
          <p className="text-[11px] text-warn">
            Anyone can put files on {wide.map((rule) => rule.host).join(', ')}. A sandbox allowed to reach it can send your code there.
          </p>
        )}
        <Field label="Refused without asking">
          <textarea value={form.deny} onChange={(event) => patch({ deny: event.target.value })} rows={2} className={textarea} placeholder="models.dev" spellCheck={false} />
        </Field>
        <Field label="Time to answer (seconds)" hint="How long a connection waits for you; 0 refuses at once without asking.">
          <Input value={form.askSeconds} onChange={(event) => patch({ askSeconds: event.target.value })} className="mt-1 w-28" inputMode="numeric" />
        </Field>
        <Field label="Upload limit (MB per sandbox run)" hint="Connections are cut once a sandbox has sent this much in total (model requests included). 0 is no limit.">
          <Input value={form.uploadLimitMb} onChange={(event) => patch({ uploadLimitMb: event.target.value })} className="mt-1 w-28" inputMode="numeric" />
        </Field>
      </Group>

      <Group title="Upstream proxy" description="When this network reaches the internet only through a proxy (CNTLM or another proxy), the sandbox proxy goes through it.">
        <Field label="Proxy URL" hint="http://host:port. A proxy on this computer is host.docker.internal.">
          <Input value={form.upstreamUrl} onChange={(event) => patch({ upstreamUrl: event.target.value })} placeholder="http://host.docker.internal:3128" className="mt-1" spellCheck={false} />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="User name">
            <Input value={form.upstreamUser} onChange={(event) => patch({ upstreamUser: event.target.value })} className="mt-1" autoComplete="off" spellCheck={false} />
          </Field>
          <Field label="Password">
            <Input type="password" value={form.upstreamPassword} onChange={(event) => patch({ upstreamPassword: event.target.value })} placeholder={form.upstreamHasPassword ? 'Saved' : ''} className="mt-1" autoComplete="off" />
          </Field>
        </div>
        <Field label="Reached directly" hint="Hosts that do not go through the upstream proxy, one per line.">
          <textarea value={form.upstreamBypass} onChange={(event) => patch({ upstreamBypass: event.target.value })} rows={2} className={textarea} placeholder="*.example.internal" spellCheck={false} />
        </Field>
        <Field label="Extra certificate authorities (PEM)" hint="For servers whose certificates your own authority signed. Also installed in the images.">
          <textarea value={form.ca} onChange={(event) => patch({ ca: event.target.value })} rows={3} className={textarea} placeholder="-----BEGIN CERTIFICATE-----" spellCheck={false} />
        </Field>
      </Group>

      <Group title="Images" description="What each stack starts from, and where packages come from while MDE builds its image. A change builds new images for new sandboxes.">
        <div className="grid grid-cols-2 gap-2">
          {SANDBOX_STACKS.map((stack) => (
            <Field key={stack} label={SANDBOX_STACK_LABELS[stack]}>
              <Input value={form.images.base[stack]} onChange={(event) => patchImages({ base: { ...form.images.base, [stack]: event.target.value } })} className="mt-1" spellCheck={false} />
            </Field>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Build proxy" hint="Used while building only.">
            <Input value={form.images.buildProxy} onChange={(event) => patchImages({ buildProxy: event.target.value })} placeholder="http://proxy.example:3128" className="mt-1" spellCheck={false} />
          </Field>
          <Field label="Build proxy exceptions">
            <Input value={form.images.buildNoProxy} onChange={(event) => patchImages({ buildNoProxy: event.target.value })} placeholder=".example.internal" className="mt-1" spellCheck={false} />
          </Field>
          <Field label="APT mirror">
            <Input value={form.images.aptMirror} onChange={(event) => patchImages({ aptMirror: event.target.value })} placeholder="https://mirror.example/debian" className="mt-1" spellCheck={false} />
          </Field>
          <Field label="npm registry" hint="Also used inside the sandbox.">
            <Input value={form.images.npmRegistry} onChange={(event) => patchImages({ npmRegistry: event.target.value })} className="mt-1" spellCheck={false} />
          </Field>
          <Field label="Python package index" hint="Also used inside the sandbox.">
            <Input value={form.images.pipIndex} onChange={(event) => patchImages({ pipIndex: event.target.value })} className="mt-1" spellCheck={false} />
          </Field>
          <Field label="Maven mirror" hint="Also used inside the sandbox.">
            <Input value={form.images.mavenMirror} onChange={(event) => patchImages({ mavenMirror: event.target.value })} className="mt-1" spellCheck={false} />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Memory (MB)">
            <Input value={form.memoryMb} onChange={(event) => patch({ memoryMb: event.target.value })} className="mt-1" inputMode="numeric" />
          </Field>
          <Field label="CPUs">
            <Input value={form.cpus} onChange={(event) => patch({ cpus: event.target.value })} className="mt-1" inputMode="decimal" />
          </Field>
        </div>
      </Group>

      {problem && dirty && <p className="text-[11px] text-danger" data-testid="sandbox-settings-problem">{problem}</p>}
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" disabled={!dirty || problem !== null || busy} onClick={() => void save()} data-testid="sandbox-settings-save">
          {busy && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
          Save
        </Button>
        <span role="status" className={cn('text-[11px] text-fg-muted', !done && 'invisible')}>Saved. Running sandboxes use it at once.</span>
      </div>
      {error && <p role="alert" className="text-[11px] text-danger">{error}</p>}
    </section>
  )
}
