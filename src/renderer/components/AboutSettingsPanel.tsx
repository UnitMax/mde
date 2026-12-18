import { useEffect, useState } from 'react'
import type { AppInfo } from '@shared/ipc'
import thirdPartyNotices from '../../../THIRD_PARTY_NOTICES.md?raw'

export function AboutSettingsPanel(): JSX.Element {
  const [info, setInfo] = useState<AppInfo | null>(null)

  useEffect(() => {
    let active = true
    void window.api.app.info().then((value) => {
      if (active) setInfo(value)
    })
    return () => {
      active = false
    }
  }, [])

  return (
    <section className="space-y-3" aria-label="About MDE">
      <div className="rounded-xl border border-line bg-elevated px-4 py-3 text-[12.5px] text-fg-muted">
        <p className="font-medium text-fg">Max Development Environment</p>
        <p className="mt-1">Version {info?.version ?? 'Loading…'}</p>
        <p className="mt-1">MDE is licensed under the MIT License.</p>
      </div>

      <section className="flex min-h-0 flex-col" aria-labelledby="third-party-notices">
        <h4 id="third-party-notices" className="mb-2 shrink-0 text-[13px] font-semibold text-fg">
          Third-party licenses and notices
        </h4>
        <pre className="max-h-[45vh] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-line bg-elevated p-4 font-mono text-[10px] leading-relaxed text-fg-muted">
          {thirdPartyNotices}
        </pre>
      </section>
    </section>
  )
}
