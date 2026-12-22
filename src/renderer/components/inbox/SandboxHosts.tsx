import { useEffect, useMemo, useRef, useState } from 'react'
import { LoaderCircle, Pencil, X } from 'lucide-react'
import { formatSandboxRules, parseSandboxRules, type SandboxRule, sandboxRuleWarning, type SandboxSummary } from '@shared/sandbox'
import { SandboxNetworkWarning } from '@/components/inbox/SandboxNetworkWarning'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { notifyActionError } from '@/lib/toasts'
import { cn } from '@/lib/utils'

function ruleText(rule: SandboxRule): string {
  return rule.port ? `${rule.host}:${rule.port}` : rule.host
}

function ruleWarning(host: string): string | null {
  const warning = sandboxRuleWarning(host)
  if (warning === 'upload') return 'Others can receive uploads through this host.'
  return warning === 'wildcard' ? 'Can include subdomains you don’t control.' : null
}

const same = (a: SandboxRule, b: SandboxRule): boolean => a.host === b.host && a.port === b.port

/**
 * The rules of one sandbox only; the rules of every sandbox are in Settings. A row per rule, each with what is risky
 * about it, and a field for one more; the pencil edits them all as lines. `suggestion` is a refused destination put
 * in the field for the person to confirm: nothing is allowed until they do.
 */
export function SandboxHosts({ summary, suggestion }: { summary: SandboxSummary; suggestion: { host: string } | null }): JSX.Element {
  const saved = formatSandboxRules(summary.allow)
  const [draft, setDraft] = useState('')
  /** The rules as lines while they are edited that way, else null. */
  const [text, setText] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const editing = text !== null
  const parsed = useMemo(() => parseSandboxRules(text ?? draft), [text, draft])
  const problem = editing ? parsed.problem : parsed.problem?.replace(/^Line 1: /, '')

  useEffect(() => {
    if (!suggestion) return
    setError(null)
    // Lines being edited are kept: the host joins them.
    if (area.current) {
      setText((lines) => [lines?.trimEnd(), suggestion.host].filter(Boolean).join('\n'))
      area.current.focus()
    } else {
      setDraft(suggestion.host)
      field.current?.focus()
    }
  }, [suggestion])

  const save = (allow: SandboxRule[], done: () => void): void => {
    setBusy(true)
    setError(null)
    window.api.sandbox.setRules({ sandboxId: summary.sandboxId, allow }).then(
      done,
      (failure) => setError(ipcErrorMessage(failure, 'Could not save the rules.')),
    ).finally(() => setBusy(false))
  }
  const add = (): void => {
    const rule = parsed.rules[0]
    if (busy || problem || !rule) return
    // The same destination again replaces its rule, so “private” can be added to it.
    save([...summary.allow.filter((item) => !same(item, rule)), rule], () => setDraft(''))
  }

  const note = (
    <p className={cn('text-[11.5px] leading-snug', problem || error ? 'text-danger' : 'text-fg-subtle')} role={problem || error ? 'alert' : undefined}>
      {problem ?? error ?? (editing
        ? 'Enter one host per line. Use host, host:port or *.domain. Add “private” to allow a local address.'
        : 'Hosts you allow can receive your code and other data. Add “private” after a local address.')}
    </p>
  )

  return (
    <section aria-label="Allowed hosts" className="flex flex-col gap-2">
      <div className="flex min-h-6 items-center gap-2">
        <h3 className="flex-1 text-[13px] font-semibold text-fg">Allowed hosts</h3>
        {!editing && (
          <Button size="icon-sm" variant="ghost" className="-mr-1 rounded-md" onClick={() => { setError(null); setText(saved) }} aria-label="Edit the hosts as text" title="Edit as text" data-testid="sandbox-overview-rules-edit">
            <Pencil aria-hidden className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
      {editing ? (
        <>
          <textarea
            ref={area}
            autoFocus
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={Math.min(8, Math.max(3, text.split('\n').length + 1))}
            spellCheck={false}
            data-testid="sandbox-overview-rules"
            aria-label="Hosts this sandbox may reach"
            className="block w-full resize-y rounded-lg border border-line-strong bg-elevated px-2.5 py-1.5 font-mono text-[12px] text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
          />
          <SandboxNetworkWarning hosts={parsed.rules.map((rule) => rule.host)} />
          {note}
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" className="rounded-lg" onClick={() => { setError(null); setText(null) }} disabled={busy}>Cancel</Button>
            <Button size="sm" className="rounded-lg" onClick={() => save(parsed.rules, () => setText(null))} disabled={busy || !!problem || text.trim() === saved.trim()} data-testid="sandbox-overview-rules-save">
              {busy && <LoaderCircle aria-hidden className="h-3 w-3 motion-safe:animate-spin" />}
              Save
            </Button>
          </div>
        </>
      ) : (
        <>
          {summary.allow.length === 0 ? (
            <p className="text-[11.5px] leading-snug text-fg-subtle">None of its own yet. The hosts for all sandboxes in Settings apply too.</p>
          ) : (
            <ul className="-my-0.5 max-h-44 overflow-y-auto" data-testid="sandbox-overview-hosts">
              {summary.allow.map((rule) => {
                const name = ruleText(rule)
                const warning = ruleWarning(rule.host)
                return (
                  <li key={name} className="py-0.5">
                    <div className="flex min-h-6 items-center gap-2">
                      <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-fg" title={name}>{name}</span>
                      {rule.private && <span className="shrink-0 rounded-[5px] border border-line-strong px-1.5 text-[10.5px] leading-4 text-fg-muted" title="May be a local or private address">private</span>}
                      <Button size="icon-sm" variant="ghost" className="-mr-1 rounded-md text-fg-subtle" disabled={busy} aria-label={`Stop allowing ${name}`} title="Stop allowing"
                        onClick={() => save(summary.allow.filter((item) => !same(item, rule)), () => undefined)}>
                        <X aria-hidden className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                    {warning && <p className="text-[11.5px] leading-snug text-warn">{warning}</p>}
                  </li>
                )
              })}
            </ul>
          )}
          <form className="flex gap-1.5" onSubmit={(event) => { event.preventDefault(); add() }}>
            <input
              ref={field}
              value={draft}
              onChange={(event) => { setError(null); setDraft(event.target.value) }}
              spellCheck={false}
              placeholder="Add host, host:port or *.domain"
              aria-label="Allow a host for this sandbox"
              data-testid="sandbox-overview-host"
              className="h-[30px] min-w-0 flex-1 rounded-lg border border-line-strong bg-elevated px-2.5 text-[12px] text-fg outline-none placeholder:text-fg-subtle focus:border-accent"
            />
            {draft.trim() && (
              <Button type="submit" size="sm" className="h-[30px] rounded-lg" disabled={busy || !!problem || !parsed.rules.length} data-testid="sandbox-overview-host-add">
                {busy && <LoaderCircle aria-hidden className="h-3 w-3 motion-safe:animate-spin" />}
                Allow
              </Button>
            )}
          </form>
          {parsed.rules[0] && !problem && ruleWarning(parsed.rules[0].host) && (
            <p aria-live="polite" className="text-[11.5px] font-medium leading-snug text-warn">{ruleWarning(parsed.rules[0].host)}</p>
          )}
          {note}
        </>
      )}
    </section>
  )
}

/**
 * The sandbox's switch for reaching model hosts around the broker (P1.29). Off, they are reached only through the
 * broker, which always sends the person's key; on, a direct connection could carry any key to any account.
 */
export function DirectModelAccess({ sandboxId, on }: { sandboxId: string; on: boolean }): JSX.Element {
  const [busy, setBusy] = useState(false)
  const toggle = (next: boolean): void => {
    setBusy(true)
    window.api.sandbox.setDirectModel({ sandboxId, on: next })
      .catch((failure) => notifyActionError({ label: 'Sandbox', title: ipcErrorMessage(failure, next ? 'Could not turn on direct model access.' : 'Could not turn off direct model access.') }))
      .finally(() => setBusy(false))
  }
  return (
    <section aria-label="Direct model access">
      <div className="flex items-center gap-3">
        <h3 className={cn('flex-1 text-[12.5px] font-medium', on ? 'text-danger' : 'text-fg')}>Direct model access</h3>
        <Switch checked={on} onCheckedChange={toggle} disabled={busy} aria-label="Direct model access" className={cn(on && '[&>span]:bg-danger')} data-testid="sandbox-overview-direct-model" />
      </div>
      <p className="mt-1 text-[11.5px] leading-snug text-fg-subtle">
        {on
          ? 'On: the sandbox can reach your model hosts around the broker with any API key, so it could send your code to another account. Your network rules still decide. Turning it off cuts every open connection.'
          : 'Off: model hosts are reached only through the broker, always with your own key. A direct connection asks with a warning first.'}
      </p>
    </section>
  )
}
