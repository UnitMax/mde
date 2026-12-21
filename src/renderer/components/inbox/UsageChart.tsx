import { useMemo, useState, type KeyboardEvent } from 'react'
import type { ChatUsageSpan } from '@shared/types'
import {
  axisTicks, formatAxis, formatBucket, formatMetric, formatTick, metricValue, modelIn, modelKey, type UsageBucket, type UsageMetric,
} from '@/lib/usage'
import { cn } from '@/lib/utils'

export interface UsageSeries {
  key: string
  label: string
  color: string
}

interface Column {
  bucket: UsageBucket
  total: number
  /** From the baseline up. */
  parts: { series: UsageSeries; value: number }[]
}

const OTHERS: UsageSeries = { key: '', label: 'Other models', color: 'var(--usage-other)' }
const HEIGHT = 168
const TICKS = 6

function columns(buckets: readonly UsageBucket[], spans: ReadonlyMap<string, ChatUsageSpan> | null, series: readonly UsageSeries[], metric: UsageMetric, focused: boolean): Column[] {
  return buckets.map((bucket) => {
    // Until the split by model is there, only the number of model calls is known.
    if (!spans) return { bucket, total: bucket.steps, parts: bucket.steps > 0 ? [{ series: { key: '', label: 'Model calls', color: 'var(--usage-other)' }, value: bucket.steps }] : [] }
    const span = spans.get(bucket.date)
    if (!span) return { bucket, total: 0, parts: [] }
    const parts: Column['parts'] = []
    let named = 0
    for (const entry of series) {
      const used = modelIn(span, entry.key)
      const value = used ? metricValue(metric, used) : 0
      named += value
      if (value > 0) parts.push({ series: entry, value })
    }
    if (focused) return { bucket, total: named, parts }
    const known = new Set(series.map((entry) => entry.key))
    const rest = span.models.reduce((sum, entry) => known.has(modelKey(entry.model)) ? sum : sum + metricValue(metric, entry), 0)
    if (rest > 0) parts.push({ series: OTHERS, value: rest })
    return { bucket, total: named + rest, parts }
  })
}

/** Which columns get a date under them: about six, evenly apart, counted back from the last one. */
function tickIndexes(count: number): number[] {
  const step = Math.max(1, Math.ceil(count / TICKS))
  const result: number[] = []
  for (let index = count - 1; index >= 0; index -= step) result.unshift(index)
  return result
}

function Readout({ column, metric, index, count }: { column: Column; metric: UsageMetric; index: number; count: number }): JSX.Element {
  const center = ((index + 0.5) / count) * 100
  const left = center < 50
  const rows = [...column.parts].sort((a, b) => Number(a.series.key === '') - Number(b.series.key === '') || b.value - a.value)
  return (
    <div
      data-testid="usage-readout"
      className="soft-menu pointer-events-none absolute top-1 z-10 w-60 rounded-xl border bg-elevated px-3 py-2.5 text-xs"
      style={left ? { left: `calc(${center}% + 14px)` } : { right: `calc(${100 - center}% + 14px)` }}
    >
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-fg-muted">{formatBucket(column.bucket)}</span>
        <span className="font-semibold tabular-nums text-fg">{formatMetric(metric, column.total)}</span>
      </div>
      {rows.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-1 border-t border-line pt-2">
          {rows.map(({ series, value }) => (
            <li key={series.key} className="flex items-center gap-2">
              <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-[3px]" style={{ background: series.color }} />
              <span className="min-w-0 truncate text-fg-muted">{series.label}</span>
              <span className="ml-auto shrink-0 tabular-nums text-fg">{formatMetric(metric, value)}</span>
            </li>
          ))}
        </ul>
      ) : <p className="mt-1 text-fg-subtle">{column.bucket.steps > 0 && metric === 'cost' ? 'Free or local models only' : 'Not used'}</p>}
    </div>
  )
}

/**
 * Usage over time, a column per day, week or month with a layer per model. `spans` is null until OpenCode has
 * counted each column by model (or when it cannot): the columns are then plain model calls.
 */
export function UsageChart({ buckets, spans, series, metric, focused, onFocus }: {
  buckets: UsageBucket[]
  spans: ReadonlyMap<string, ChatUsageSpan> | null
  series: UsageSeries[]
  metric: UsageMetric
  /** One model is shown on its own. */
  focused: boolean
  onFocus: (key: string) => void
}): JSX.Element {
  const [active, setActive] = useState<number | null>(null)
  const shown = spans ? metric : 'steps'
  const data = useMemo(() => columns(buckets, spans, series, shown, focused), [buckets, spans, series, shown, focused])
  const ticks = axisTicks(Math.max(0, ...data.map((column) => column.total)), shown !== 'cost')
  const top = ticks[ticks.length - 1] || 1
  const dates = tickIndexes(data.length)
  const current = active !== null ? data[active] : undefined

  const onKeyDown = (event: KeyboardEvent): void => {
    const last = data.length - 1
    const target = { ArrowLeft: Math.max(0, (active ?? data.length) - 1), ArrowRight: Math.min(last, (active ?? -1) + 1), Home: 0, End: last }[event.key]
    if (target === undefined || last < 0) return
    event.preventDefault()
    setActive(target)
  }

  return (
    <div data-testid="usage-activity" className="flex gap-2.5">
      <div
        role="group"
        aria-label={`${{ tokens: 'Tokens', cost: 'Cost', steps: 'Model calls' }[shown]} per ${buckets[0]?.unit ?? 'day'}. Use the arrow keys to read each one.`}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onBlur={() => setActive(null)}
        onMouseLeave={() => setActive(null)}
        className="relative min-w-0 flex-1 rounded-sm outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
      >
        <div className="relative" style={{ height: HEIGHT }}>
          {ticks.map((tick, index) => (
            <div key={tick} aria-hidden="true" className={cn('absolute inset-x-0 border-t', index === 0 ? 'border-line-strong' : 'border-line opacity-70')} style={{ bottom: `${(tick / top) * 100}%` }} />
          ))}
          {data.every((column) => column.total === 0) && (
            <p data-testid="usage-nothing" className="absolute inset-0 flex items-center justify-center text-xs text-fg-subtle">
              {{ tokens: 'No tokens reported', cost: 'Nothing paid: free or local models', steps: 'Not used' }[shown]}
            </p>
          )}
          <div className="absolute inset-0 flex">
            {data.map((column, index) => (
              <div
                key={column.bucket.date}
                data-testid="usage-activity-bar"
                onMouseEnter={() => setActive(index)}
                className={cn('relative flex h-full min-w-0 flex-1 justify-center px-px transition-opacity duration-150', active !== null && active !== index && 'opacity-45')}
              >
                <div className={cn('relative h-full w-full max-w-6', !spans && 'opacity-60')}>
                  <div className="absolute inset-x-0 bottom-0 flex flex-col-reverse overflow-hidden rounded-t-[4px] transition-[height] duration-300 ease-out motion-reduce:transition-none" style={{ height: column.total > 0 ? `max(2px, ${(column.total / top) * 100}%)` : 0 }}>
                    {column.parts.map(({ series: entry, value }, part) => {
                      const gap = part < column.parts.length - 1 && (value / top) * HEIGHT > 4
                      const style = { height: `${(value / column.total) * 100}%`, background: entry.color, backgroundClip: 'content-box', paddingTop: gap ? 1.5 : 0 }
                      return entry.key && !focused
                        ? <div key={entry.key} data-testid="usage-segment" data-model={entry.key} onClick={() => onFocus(entry.key)} className="w-full shrink-0 cursor-pointer" style={style} />
                        : <div key={entry.key} data-testid="usage-segment" className="w-full shrink-0" style={style} />
                    })}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
        <div aria-hidden="true" className="relative mt-2 h-4 text-[11px] text-fg-subtle">
          {dates.map((index) => {
            const center = ((index + 0.5) / data.length) * 100
            // The outer dates stay inside the graph rather than being centered past its edge.
            const edge = center > 96 ? 'right-0' : center < 4 ? 'left-0' : '-translate-x-1/2'
            return <span key={index} className={cn('absolute whitespace-nowrap', edge)} style={edge.startsWith('-') ? { left: `${center}%` } : undefined}>{formatTick(data[index]!.bucket)}</span>
          })}
        </div>
        {current && <Readout column={current} metric={shown} index={active!} count={data.length} />}
        <span className="sr-only" aria-live="polite">
          {current && `${formatBucket(current.bucket)}: ${formatMetric(shown, current.total)}${current.parts.map((part) => `, ${part.series.label} ${formatMetric(shown, part.value)}`).join('')}`}
        </span>
      </div>
      <div aria-hidden="true" className="relative w-9 shrink-0 text-[11px] tabular-nums text-fg-subtle" style={{ height: HEIGHT }}>
        {ticks.map((tick) => (
          <span key={tick} className="absolute left-0 translate-y-1/2 leading-none" style={{ bottom: `${(tick / top) * 100}%` }}>{formatAxis(shown, tick)}</span>
        ))}
      </div>
    </div>
  )
}
