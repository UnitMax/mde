import { useContext, useEffect, useState, type ReactNode } from 'react'
import { ChevronDown, LoaderCircle, Plus, Trash2 } from 'lucide-react'
import {
  SANDBOX_LIMITS,
  SANDBOX_STACK_LABELS,
  SANDBOX_STACKS,
  SANDBOX_PROXY_HOST,
  SANDBOX_PROXY_PORT,
  formatSandboxEnv,
  formatSandboxModels,
  formatSandboxRules,
  normalizeSandboxBaseUrl,
  parseSandboxEnv,
  parseSandboxModels,
  parseSandboxPackages,
  parseSandboxRules,
  sandboxEndpointIdProblem,
  sandboxRecipeProblem,
  sandboxImageProblem,
  sandboxProxyUrlProblem,
  sandboxRefusedEndpoints,
  sandboxUrlProblem,
  sandboxNumberProblem,
  sandboxNumberValid,
  type SandboxNumber,
  type SandboxImageSettings,
  type SandboxRecipe,
  type SandboxRecipeFile,
  type SandboxSettings as Settings,
  type SandboxSettingsUpdate,
  type SandboxBuiltinStack,
} from '@shared/sandbox'
import { SandboxNetworkWarning } from '@/components/inbox/SandboxNetworkWarning'
import { Highlight, SettingsQueryContext, settingsMatch, useSettingVisible } from '@/components/settings/settings-ui'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { SANDBOX_RECIPE_PRESETS } from '@/components/inbox/sandbox-recipe-presets'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'
import { useSandboxRecipes } from '@/store/sandbox-recipes'

/** An endpoint as the form edits it: models as lines, and a key typed only to replace the saved one. */
interface EndpointForm {
  id: string
  name: string
  baseUrl: string
  models: string
  key: string
  hadKey: boolean
  removeKey: boolean
}

/** A recipe as the form edits it: packages and variables as text. A saved recipe keeps its ID, which sandboxes name. */
interface RecipeForm {
  id: string
  name: string
  image: string
  packages: string
  env: string
  files: SandboxRecipeFile[]
  saved: boolean
}

function recipeForm(recipe: SandboxRecipe, saved: boolean): RecipeForm {
  return {
    id: recipe.id,
    name: recipe.name,
    image: recipe.image,
    packages: recipe.packages.join(' '),
    env: formatSandboxEnv(recipe.env),
    files: recipe.files.map((file) => ({ ...file })),
    saved,
  }
}

interface Form {
  endpoints: EndpointForm[]
  allow: string
  deny: string
  upstreamUrl: string
  upstreamUser: string
  upstreamPassword: string
  upstreamBypass: string
  ca: string
  images: SandboxImageSettings
  recipes: RecipeForm[]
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
      hadKey: endpoint.hasKey,
      removeKey: false,
    })),
    allow: formatSandboxRules(settings.allow),
    deny: formatSandboxRules(settings.deny),
    upstreamUrl: settings.upstream?.url ?? '',
    upstreamUser: settings.upstream?.username ?? '',
    upstreamPassword: '',
    upstreamBypass: settings.upstream?.bypass.join('\n') ?? '',
    ca: settings.ca,
    images: { ...settings.images, base: { ...settings.images.base } },
    recipes: settings.recipes.map((recipe) => recipeForm(recipe, true)),
    askSeconds: String(settings.askSeconds),
    uploadLimitMb: String(settings.uploadLimitMb),
    memoryMb: String(settings.memoryMb),
    cpus: String(settings.cpus),
  }
}

function lines(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean)
}

/** A Settings number from its field, or what is wrong with it. An empty field is not 0. */
function whole(text: string, key: SandboxNumber): number | string {
  const value = text.trim() === '' ? Number.NaN : Number(text)
  return sandboxNumberValid(key, value) ? value : sandboxNumberProblem(key)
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
    if (form.upstreamUser.trim().length > SANDBOX_LIMITS.name) return 'The proxy user name is too long.'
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
  const recipes: SandboxRecipe[] = []
  for (const item of form.recipes) {
    const label = item.name.trim() || item.id.trim() || 'A recipe'
    const packages = parseSandboxPackages(item.packages)
    if (packages.problem) return `${label}, packages: ${packages.problem}`
    const env = parseSandboxEnv(item.env)
    if (env.problem) return `${label}, variables: ${env.problem}`
    const recipe: SandboxRecipe = {
      id: item.id.trim(),
      name: item.name.trim() || item.id.trim(),
      image: item.image.trim(),
      packages: packages.packages,
      env: env.env,
      files: item.files.map((file) => ({ path: file.path.trim(), content: file.content })),
    }
    const problem = sandboxRecipeProblem(recipe)
    if (problem) return problem
    if (recipes.some((other) => other.id === recipe.id)) return `${label}: another recipe has the ID ${recipe.id}.`
    recipes.push(recipe)
  }
  const askSeconds = whole(form.askSeconds, 'askSeconds')
  const uploadLimitMb = whole(form.uploadLimitMb, 'uploadLimitMb')
  const memoryMb = whole(form.memoryMb, 'memoryMb')
  const cpus = whole(form.cpus, 'cpus')
  for (const value of [askSeconds, uploadLimitMb, memoryMb, cpus]) if (typeof value === 'string') return value
  return {
    endpoints,
    allow: allow.rules,
    deny: deny.rules,
    upstream,
    ca: form.ca.trim(),
    images: {
      base: Object.fromEntries(SANDBOX_STACKS.map((stack) => [stack, form.images.base[stack].trim()])) as Record<SandboxBuiltinStack, string>,
      buildProxy: form.images.buildProxy.trim(),
      buildNoProxy: form.images.buildNoProxy.trim(),
      aptMirror: form.images.aptMirror.trim(),
      npmRegistry: form.images.npmRegistry.trim(),
      pipIndex: form.images.pipIndex.trim(),
      mavenMirror: form.images.mavenMirror.trim(),
    },
    recipes,
    askSeconds: askSeconds as number,
    uploadLimitMb: uploadLimitMb as number,
    memoryMb: memoryMb as number,
    cpus: cpus as number,
  }
}

const textarea = 'mt-1 block w-full resize-y rounded border border-line-strong bg-bg px-2.5 py-1.5 font-mono text-[12px] text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none'

/**
 * A field of the form. While Settings is searched it shows only when its label or hint matches, unless its group
 * matched as a whole (which clears the search inside it).
 */
function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }): JSX.Element | null {
  const visible = useSettingVisible([label, typeof hint === 'string' ? hint : undefined])
  if (!visible) return null
  return (
    <label data-setting-match="" className="block text-xs font-medium text-fg-muted">
      <Highlight text={label} />
      {children}
      {hint && <span className="mt-0.5 block text-[11px] font-normal text-fg-subtle">{typeof hint === 'string' ? <Highlight text={hint} /> : hint}</span>}
    </label>
  )
}

/**
 * A card of the form. A search that matches its title or keywords shows all of it; otherwise only its matching
 * fields, and the card goes when none does.
 */
function Group({ title, description, keywords, children }: { title: string; description?: ReactNode; keywords?: string; children: ReactNode }): JSX.Element {
  const query = useContext(SettingsQueryContext)
  const whole = query !== '' && settingsMatch(query, [title, keywords])
  return (
    <div data-setting={title} data-setting-match={whole ? '' : undefined} className="space-y-2 rounded-xl border border-line bg-elevated p-4 [&:not(:has([data-setting-match]))]:hidden">
      <div>
        <h4 className="text-[13px] font-semibold text-fg"><Highlight text={title} /></h4>
        {description && <p className="mt-0.5 text-[11px] text-fg-subtle">{description}</p>}
      </div>
      <SettingsQueryContext.Provider value={whole ? '' : query}>{children}</SettingsQueryContext.Provider>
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
  const [warnings, setWarnings] = useState<Record<string, string>>({})

  useEffect(() => {
    window.api.sandbox.settings().then(
      (settings) => {
        setSaved(settings)
        setForm(formFrom(settings))
        setWarnings(settings.policyWarnings ?? {})
      },
      (reason: unknown) => setError(ipcErrorMessage(reason, 'MDE could not read the sandbox settings.')),
    )
    return window.api.sandbox.onChanged(({ sandboxId, policyWarning }) => {
      setWarnings((current) => {
        if (current[sandboxId] === policyWarning) return current
        const next = { ...current }
        if (policyWarning) next[sandboxId] = policyWarning
        else delete next[sandboxId]
        return next
      })
    })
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
  const patchRecipe = (index: number, next: Partial<RecipeForm>): void =>
    patch({ recipes: form.recipes.map((recipe, at) => (at === index ? { ...recipe, ...next } : recipe)) })
  const patchFile = (index: number, fileIndex: number, next: Partial<SandboxRecipeFile>): void =>
    patchRecipe(index, { files: form.recipes[index]!.files.map((file, at) => (at === fileIndex ? { ...file, ...next } : file)) })
  const addRecipe = (recipe: SandboxRecipe): void => {
    let id = recipe.id
    for (let n = 2; form.recipes.some((item) => item.id === id); n += 1) id = `${recipe.id}-${n}`
    patch({ recipes: [...form.recipes, recipeForm({ ...recipe, id }, false)] })
  }
  const update = updateFrom(form)
  const problem = typeof update === 'string' ? update : null
  const dirty = saved !== null && JSON.stringify(formFrom(saved)) !== JSON.stringify(form)
  const endpoints = form.endpoints.map((endpoint) => {
    const previous = saved?.endpoints.find((item) => item.id === endpoint.id.trim())
    const keepsKey = previous?.hasKey && normalizeSandboxBaseUrl(previous.baseUrl) === normalizeSandboxBaseUrl(endpoint.baseUrl)
    return {
      ...endpoint,
      hasKey: keepsKey && !endpoint.removeKey,
      losesKey: (endpoint.hadKey || previous?.hasKey) && !keepsKey && !endpoint.removeKey && !endpoint.key.trim(),
    }
  })
  const refusedEndpoints = sandboxRefusedEndpoints(parseSandboxRules(form.deny).rules, form.endpoints)
  const proxy = saved?.upstream
  const keepsPassword = proxy?.hasPassword && proxy.username === form.upstreamUser.trim() &&
    !sandboxProxyUrlProblem(form.upstreamUrl) && proxy.url === new URL(form.upstreamUrl.trim()).origin

  const save = async (): Promise<void> => {
    if (typeof update === 'string') return
    setBusy(true)
    setError(null)
    try {
      const next = await window.api.sandbox.save(update)
      setSaved(next)
      setForm(formFrom(next))
      setWarnings(next.policyWarnings ?? {})
      useSandboxRecipes.getState().set(next.recipes)
      setDone(true)
    } catch (reason) {
      setError(ipcErrorMessage(reason, 'MDE could not save the sandbox settings.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-3" data-testid="sandbox-settings">
      <Group title="Model endpoints" keywords="models endpoints llm provider openai api key base url" description="OpenAI-compatible servers sandboxes use. The proxy adds the key, so the sandbox never sees it. New sandboxes use this model list. To update an existing one, choose Update models from Settings in its Sandboxes overview.">
        {form.endpoints.length === 0 && <p className="text-[11px] text-fg-muted">None yet. A sandbox needs at least one.</p>}
        {endpoints.map((endpoint, index) => (
          <div key={index} className="space-y-2 rounded border border-line p-2" data-testid="sandbox-endpoint">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Name">
                <Input value={endpoint.name} onChange={(event) => patchEndpoint(index, { name: event.target.value })} placeholder="My models" className="mt-1" />
              </Field>
              <Field label="ID" hint="The provider name inside the sandbox.">
                <Input value={endpoint.id} onChange={(event) => patchEndpoint(index, { id: event.target.value, key: '' })} placeholder="models" className="mt-1" spellCheck={false} />
              </Field>
            </div>
            <Field label="Base URL">
              <Input value={endpoint.baseUrl} onChange={(event) => patchEndpoint(index, { baseUrl: event.target.value, key: '' })} placeholder="https://llm.example.com/v1" className="mt-1" spellCheck={false} />
            </Field>
            <Field label="API key">
              <Input
                type="password"
                value={endpoint.key}
                onChange={(event) => patchEndpoint(index, { key: event.target.value, removeKey: false })}
                placeholder={endpoint.hasKey ? 'Saved. Type a new one to replace it.' : 'None'}
                className="mt-1"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            {endpoint.losesKey && (
              <p role="status" className="text-[11px] text-warn">Saving this ID or base URL will clear the saved API key. Enter a key if this endpoint needs one.</p>
            )}
            <Field label="Models" hint="One per line: the model ID, then its context size in tokens if you know it.">
              <textarea value={endpoint.models} onChange={(event) => patchEndpoint(index, { models: event.target.value })} rows={3} className={textarea} placeholder={'qwen2.5-coder-32b 131072'} spellCheck={false} />
            </Field>
            <div className="flex gap-1.5">
              {endpoint.hasKey && (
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
          onClick={() => patch({ endpoints: [...form.endpoints, { id: form.endpoints.length ? `endpoint${form.endpoints.length + 1}` : 'models', name: '', baseUrl: '', models: '', key: '', hadKey: false, removeKey: false }] })}
        >
          <Plus className="h-3.5 w-3.5" />
          Add endpoint
        </Button>
      </Group>

      <Group
        title="Network"
        keywords="network allow deny refuse hosts ports private upload limit ask"
        description="Anything not listed is held until you answer in the thread, then refused. Write one host per line, with :port to allow only that port, and “private” after it to let it reach an address on a local network (otherwise refused)."
      >
        <Field label="Allowed in every sandbox">
          <textarea value={form.allow} onChange={(event) => patch({ allow: event.target.value })} rows={4} className={textarea} placeholder={'pypi.org:443\nfiles.pythonhosted.org:443\ngit.example.internal:443 private'} spellCheck={false} data-testid="sandbox-allow" />
        </Field>
        <SandboxNetworkWarning hosts={parseSandboxRules(form.allow).rules.map((rule) => rule.host)} />
        <Field label="Refused without asking">
          <textarea value={form.deny} onChange={(event) => patch({ deny: event.target.value })} rows={2} className={textarea} placeholder="models.dev" spellCheck={false} data-testid="sandbox-deny" />
        </Field>
        {refusedEndpoints.length > 0 && (
          <p role="status" data-testid="sandbox-deny-models" className="break-words text-[11px] font-medium text-warn">
            This also refuses your model endpoint{refusedEndpoints.length > 1 && 's'} {refusedEndpoints.map((endpoint) => endpoint.name.trim() || endpoint.id).join(', ')}. No sandbox can use {refusedEndpoints.length > 1 ? 'them' : 'it'} then.
          </p>
        )}
        <Field label="Time to answer (seconds)" hint="How long a connection waits for you; 0 refuses at once without asking.">
          <Input value={form.askSeconds} onChange={(event) => patch({ askSeconds: event.target.value })} className="mt-1 w-28" inputMode="numeric" />
        </Field>
        <Field label="Upload limit (MB per sandbox run)" hint="Includes model requests, headers and encryption overhead. The count resets when the sandbox proxy restarts. Set to 0 for no limit.">
          <Input value={form.uploadLimitMb} onChange={(event) => patch({ uploadLimitMb: event.target.value })} className="mt-1 w-28" inputMode="numeric" />
        </Field>
      </Group>

      <Group title="Upstream proxy" keywords="proxy upstream cntlm corporate password certificate ca pem bypass" description="When this network reaches the internet only through a proxy (CNTLM or another proxy), the sandbox proxy goes through it.">
        <Field label="Proxy URL" hint="http://host:port. A proxy on this computer is host.docker.internal. It has to allow tunnels (CONNECT), also to port 80 for http:// pages.">
          <Input value={form.upstreamUrl} onChange={(event) => patch({ upstreamUrl: event.target.value, upstreamPassword: '' })} placeholder="http://host.docker.internal:3128" className="mt-1" spellCheck={false} />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="User name">
            <Input value={form.upstreamUser} onChange={(event) => patch({ upstreamUser: event.target.value, upstreamPassword: '' })} className="mt-1" autoComplete="off" spellCheck={false} />
          </Field>
          <Field label="Password">
            <Input type="password" value={form.upstreamPassword} onChange={(event) => patch({ upstreamPassword: event.target.value })} placeholder={keepsPassword ? 'Saved' : ''} className="mt-1" autoComplete="off" />
          </Field>
        </div>
        {proxy?.hasPassword && !keepsPassword && !form.upstreamPassword && (
          <p role="status" className="text-[11px] text-warn">Saving this proxy URL or user name will clear the saved password. Enter a password if this proxy needs one.</p>
        )}
        <Field label="Reached directly" hint="Hosts that do not go through the upstream proxy, one per line.">
          <textarea value={form.upstreamBypass} onChange={(event) => patch({ upstreamBypass: event.target.value })} rows={2} className={textarea} placeholder="*.example.internal" spellCheck={false} />
        </Field>
        <Field label="Extra certificate authorities (PEM)" hint="For servers whose certificates your own authority signed. Also installed in the images.">
          <textarea value={form.ca} onChange={(event) => patch({ ca: event.target.value })} rows={3} className={textarea} placeholder="-----BEGIN CERTIFICATE-----" spellCheck={false} />
        </Field>
      </Group>

      <Group title="Images" keywords="images stack base docker build proxy mirror apt npm pip python maven memory cpu" description="What each stack starts from, and where packages come from while MDE builds its image. A change builds new images for new sandboxes.">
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
            <Input value={form.cpus} onChange={(event) => patch({ cpus: event.target.value })} className="mt-1" inputMode="numeric" />
          </Field>
        </div>
      </Group>

      <Group
        title="Image recipes"
        keywords="recipes custom image packages environment files"
        description={<>
          Your own images, offered beside the stacks above when a sandbox starts. Any Debian or Ubuntu image works: MDE
          adds OpenCode, Git and the certificates on top, and the tools in it may write where the image lets them. Inside,
          the way out is http://{SANDBOX_PROXY_HOST}:{SANDBOX_PROXY_PORT}, already set as HTTPS_PROXY. The agent can read
          everything here, and it is saved unencrypted: keep tokens and passwords out of it.
        </>}
      >
        {form.recipes.length === 0 && <p className="text-[11px] text-fg-muted">None yet.</p>}
        {form.recipes.map((recipe, index) => (
          <div key={index} className="space-y-2 rounded border border-line p-2" data-testid="sandbox-recipe">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Name">
                <Input value={recipe.name} onChange={(event) => patchRecipe(index, { name: event.target.value })} className="mt-1" data-testid="sandbox-recipe-name" />
              </Field>
              <Field label="ID" hint={recipe.saved ? 'Sandboxes made from it name it by this, so it stays.' : 'Lowercase letters, digits and dashes.'}>
                <Input value={recipe.id} onChange={(event) => patchRecipe(index, { id: event.target.value })} disabled={recipe.saved} className="mt-1" spellCheck={false} data-testid="sandbox-recipe-id" />
              </Field>
            </div>
            <Field label="Base image" hint="Debian or Ubuntu based, from any registry Docker can pull from.">
              <Input value={recipe.image} onChange={(event) => patchRecipe(index, { image: event.target.value })} placeholder="registry.example/golang:1-bookworm" className="mt-1" spellCheck={false} data-testid="sandbox-recipe-image" />
            </Field>
            <Field label="Extra APT packages" hint="Separated by spaces, such as pkg-config libssl-dev.">
              <Input value={recipe.packages} onChange={(event) => patchRecipe(index, { packages: event.target.value })} className="mt-1" spellCheck={false} data-testid="sandbox-recipe-packages" />
            </Field>
            <Field label="Environment variables" hint="One NAME=value per line. $NAME uses a value the image already sets, such as $PATH.">
              <textarea value={recipe.env} onChange={(event) => patchRecipe(index, { env: event.target.value })} rows={3} className={textarea} placeholder={'GOPROXY=https://goproxy.example\nGOTOOLCHAIN=local'} spellCheck={false} data-testid="sandbox-recipe-env" />
            </Field>
            {recipe.files.map((file, fileIndex) => (
              <div key={fileIndex} className="space-y-1 rounded border border-line/70 p-2" data-testid="sandbox-recipe-file">
                <div className="flex items-end gap-1.5">
                  <Field label="File">
                    <Input value={file.path} onChange={(event) => patchFile(index, fileIndex, { path: event.target.value })} placeholder="/home/agent/.cargo/config.toml" className="mt-1 w-[22rem] max-w-full" spellCheck={false} />
                  </Field>
                  <Button type="button" size="sm" variant="ghost" aria-label="Remove file" onClick={() => patchRecipe(index, { files: recipe.files.filter((_, at) => at !== fileIndex) })}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
                <textarea value={file.content} onChange={(event) => patchFile(index, fileIndex, { content: event.target.value })} rows={4} className={textarea} spellCheck={false} aria-label="File contents" />
              </div>
            ))}
            <div className="flex gap-1.5">
              <Button type="button" size="sm" variant="ghost" onClick={() => patchRecipe(index, { files: [...recipe.files, { path: '/home/agent/', content: '' }] })} data-testid="sandbox-recipe-add-file">
                <Plus className="h-3.5 w-3.5" />
                Add file
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => patch({ recipes: form.recipes.filter((_, at) => at !== index) })}>
                <Trash2 className="h-3.5 w-3.5" />
                Remove recipe
              </Button>
            </div>
          </div>
        ))}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="sm" variant="secondary" data-testid="sandbox-recipe-add">
              <Plus className="h-3.5 w-3.5" />
              Add recipe
              <ChevronDown className="h-3 w-3 opacity-70" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-72">
            {SANDBOX_RECIPE_PRESETS.map((preset) => (
              <DropdownMenuItem key={preset.key} onSelect={() => addRecipe(preset.recipe)} tall data-testid={`sandbox-recipe-preset-${preset.key}`}>
                <span className="min-w-0 flex-1">
                  <span className="block">{preset.label}</span>
                  <span className="block text-[11px] leading-snug text-fg-subtle">{preset.description}</span>
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </Group>

      {problem && dirty && <p className="text-[11px] text-danger" data-testid="sandbox-settings-problem">{problem}</p>}
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" disabled={!dirty || problem !== null || busy} onClick={() => void save()} data-testid="sandbox-settings-save">
          {busy && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
          Save
        </Button>
        <span role="status" className={cn('text-[11px] text-fg-muted', !done && 'invisible')}>Settings saved.</span>
      </div>
      {Object.entries(warnings).map(([id, message]) => (
        <p key={id} role="alert" className="text-[11px] text-danger">Sandbox {id} — {message}</p>
      ))}
      {error && <p role="alert" className="text-[11px] text-danger">{error}</p>}
    </section>
  )
}
