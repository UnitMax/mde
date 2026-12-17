import { sandboxRuleWarning } from '@shared/sandbox'

/** The host list is advisory. Every allowed connection can carry project data. */
export function SandboxNetworkWarning({ hosts, prompt = false }: { hosts: string[]; prompt?: boolean }): JSX.Element {
  const uploads: string[] = []
  const wildcards: string[] = []
  for (const host of new Set(hosts)) {
    const warning = sandboxRuleWarning(host)
    if (warning === 'upload') uploads.push(host)
    if (warning === 'wildcard') wildcards.push(host)
  }
  return (
    <div className={prompt ? 'mb-2 text-[12px]' : 'text-[11px]'}>
      <p className="text-fg-muted">
        {prompt
          ? 'Allowing this request lets the sandbox send code and other data to this destination.'
          : 'The sandbox can send code and other data to any destination you allow.'}
      </p>
      <div aria-live="polite" className="break-words font-medium text-warn">
        {uploads.length > 0 && <p>Other users can receive uploads through {uploads.join(', ')}. Your code could reach someone else’s account.</p>}
        {wildcards.length > 0 && <p>Broad access through {wildcards.join(', ')} can include subdomains you don’t control.</p>}
      </div>
    </div>
  )
}
