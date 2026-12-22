import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { SandboxDiskUsage } from '@shared/sandbox'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

const PARTS: ReadonlyArray<{ key: keyof SandboxDiskUsage; label: string; color: string }> = [
  { key: 'workspace', label: 'Workspace', color: 'var(--color-accent)' },
  { key: 'home', label: 'Agent data', color: 'color-mix(in oklab, var(--color-accent) 58%, var(--color-panel))' },
  { key: 'containers', label: 'Container changes', color: 'color-mix(in oklab, var(--color-accent) 32%, var(--color-panel))' },
  { key: 'settings', label: 'Settings and seed', color: 'color-mix(in oklab, var(--color-fg) 26%, var(--color-panel))' },
]

function diskSize(value: number | null): string {
  if (value === null) return 'Unavailable'
  if (value < 1000) return `${value} B`
  const power = Math.min(4, Math.floor(Math.log10(value) / 3))
  return `${(value / 1000 ** power).toFixed(1)} ${['B', 'KB', 'MB', 'GB', 'TB'][power]}`
}

/** What the sandbox takes on disk, measured when it is shown and on Refresh; the last reading stays meanwhile. */
export function SandboxDisk({ sandboxId }: { sandboxId: string }): JSX.Element {
  const [usage, setUsage] = useState<SandboxDiskUsage | null>(null)
  const [loading, setLoading] = useState(true)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    window.api.sandbox.diskUsage({ sandboxId }).then(
      (result) => { if (!cancelled) setUsage(result) },
      () => { if (!cancelled) setUsage(null) },
    ).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [sandboxId, refresh])

  const sizes = usage ? PARTS.map((part) => usage[part.key]) : []
  const total = usage && sizes.every((size) => size !== null) ? sizes.reduce<number>((sum, size) => sum + (size ?? 0), 0) : null

  return (
    <section aria-label="Disk usage" data-testid="sandbox-overview-disk">
      <div className="flex min-h-6 items-center gap-2">
        <h3 className="text-[13px] font-semibold text-fg">Disk</h3>
        <span role="status" className="min-w-0 flex-1 truncate text-[12.5px] tabular-nums text-fg-muted">
          {usage ? total === null ? 'total unavailable' : `about ${diskSize(total)}` : loading ? 'measuring…' : ''}
        </span>
        <Button size="icon-sm" variant="ghost" className="-mr-1 rounded-md" disabled={loading} onClick={() => setRefresh((n) => n + 1)}
          aria-label="Refresh disk usage" title="Measure again" data-testid="sandbox-overview-refresh-disk">
          <RefreshCw aria-hidden className={cn('h-3.5 w-3.5', loading && 'motion-safe:animate-spin')} />
        </Button>
      </div>
      {!usage && !loading && <p className="mt-1 text-[11.5px] leading-snug text-fg-subtle">Docker could not measure disk usage. Try refreshing.</p>}
      {usage && (
        <>
          {!!total && (
            <div aria-hidden className="mb-2.5 mt-1.5 flex h-[7px] gap-0.5 overflow-hidden rounded-full">
              {PARTS.map((part) => !!usage[part.key] && (
                <span key={part.key} className="min-w-[3px]" style={{ flexGrow: usage[part.key]!, flexBasis: 0, background: part.color }} />
              ))}
            </div>
          )}
          <dl className="flex flex-col gap-1 text-[12px] tabular-nums">
            {PARTS.map((part) => (
              <div key={part.key} className="flex items-center gap-2">
                <span aria-hidden className="h-[7px] w-[7px] shrink-0 rounded-[2px]" style={{ background: part.color }} />
                <dt className="flex-1 text-fg-muted">{part.label}</dt>
                <dd className={usage[part.key] === null ? 'text-fg-subtle' : 'text-fg'}>{diskSize(usage[part.key])}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-[11.5px] leading-snug text-fg-subtle">Excludes shared images and Docker logs. Stopping keeps it, deleting frees it.</p>
        </>
      )}
    </section>
  )
}
