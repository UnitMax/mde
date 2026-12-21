import { useMemo } from 'react'
import { ArrowDown } from 'lucide-react'
import type { ChatUsageModel, ChatUsageSpan, ChatUsageTool } from '@shared/types'
import {
  formatCost, formatCount, formatMetric, formatTokens, metricValue, modelIn, modelKey, modelTitle, modelTrend, percent, sortModels, totalTokens,
  type UsageBucket, type UsageMetric,
} from '@/lib/usage'
import { formatDuration } from '@/lib/duration'
import { hoverScrollbar } from '@/lib/hover-scrollbar'
import { cn } from '@/lib/utils'

const TREND = { width: 84, height: 20, points: 30 }

/** A model's own small graph over the same time as the big one, on its own scale: when it was used, not how much. */
function Trend({ values, color }: { values: number[]; color: string }): JSX.Element {
  const max = Math.max(0, ...values)
  const slot = TREND.width / Math.max(1, values.length)
  const width = Math.min(6, Math.max(1.5, slot - 1))
  return (
    <svg aria-hidden="true" data-testid="usage-model-trend" width={TREND.width} height={TREND.height} className="block">
      {values.map((value, index) => {
        const height = value > 0 ? Math.max(2, (value / max) * TREND.height) : 1
        return (
          <rect
            key={index}
            x={index * slot + (slot - width) / 2}
            y={TREND.height - height}
            width={width}
            height={height}
            rx={value > 0 ? Math.min(1, width / 2) : 0}
            fill={value > 0 ? color : 'var(--color-line)'}
          />
        )
      })}
    </svg>
  )
}

const MODEL_GRID = 'grid grid-cols-[minmax(0,1fr)_84px_4.5rem_4.5rem_4rem_7.5rem] items-center gap-x-4 max-sm:grid-cols-[minmax(0,1fr)_4.5rem_4.5rem]'
const WIDE = 'max-sm:hidden'

/** Every model used, most first by what the overview measures. Choosing one shows it alone in the graph above. */
export function UsageModels({ models, query, metric, onMetric, buckets, spans, colors, focus, onFocus }: {
  models: ChatUsageModel[]
  query: string
  metric: UsageMetric
  onMetric: (metric: UsageMetric) => void
  buckets: UsageBucket[]
  spans: ReadonlyMap<string, ChatUsageSpan> | null
  colors: (key: string) => string
  focus: string | null
  onFocus: (key: string | null) => void
}): JSX.Element {
  const sorted = useMemo(() => sortModels(models, metric), [models, metric])
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const found = sorted.filter((entry) => {
    const text = modelKey(entry.model).toLocaleLowerCase()
    return words.every((word) => text.includes(word))
  })
  const all = models.reduce((sum, entry) => sum + metricValue(metric, entry), 0)
  const most = Math.max(0, ...models.map((entry) => metricValue(metric, entry)))
  const trends = useMemo(() => {
    if (!spans) return null
    return new Map(models.map((entry) => {
      const key = modelKey(entry.model)
      return [key, modelTrend(buckets.map((bucket) => {
        const used = modelIn(spans.get(bucket.date), key)
        return used ? metricValue(metric, used) : 0
      }), TREND.points)]
    }))
  }, [models, buckets, spans, metric])

  const head = (id: UsageMetric, label: string): JSX.Element => (
    <button
      type="button"
      data-testid={`usage-sort-${id}`}
      aria-pressed={metric === id}
      title={`Measure by ${label.toLocaleLowerCase()}`}
      onClick={() => onMetric(id)}
      className={cn('flex items-center justify-end gap-1 rounded transition-colors hover:text-fg', metric === id && 'font-medium text-fg')}
    >
      {metric === id && <ArrowDown aria-hidden="true" className="h-3 w-3" />}
      {label}
    </button>
  )

  return (
    <>
      <div className={cn(MODEL_GRID, 'h-8 shrink-0 border-b border-line px-6 text-[11.5px] text-fg-subtle')}>
        <span>Model</span>
        <span className={WIDE}>Over time</span>
        {head('tokens', 'Tokens')}
        {head('cost', 'Cost')}
        <span className={cn(WIDE, 'flex justify-end')}>{head('steps', 'Calls')}</span>
        <span className={WIDE}>Share</span>
      </div>
      <div {...hoverScrollbar} className="hover-scrollbar min-h-0 flex-1 overflow-y-auto px-3 py-1.5" data-testid="usage-models">
        {found.length === 0 && <p className="py-8 text-center text-xs text-fg-muted">No model matches “{query.trim()}”.</p>}
        <ul>
          {found.map((entry) => {
            const key = modelKey(entry.model)
            const value = metricValue(metric, entry)
            const chosen = focus === key
            const cell = (id: UsageMetric): string => cn('text-right tabular-nums', metric === id ? 'text-fg' : 'text-fg-muted')
            return (
              <li key={key}>
                <button
                  type="button"
                  data-testid="usage-model"
                  aria-pressed={chosen}
                  title={`${key}\n${chosen ? 'Click to show every model again' : 'Click to show only this model'}`}
                  onClick={() => onFocus(chosen ? null : key)}
                  className={cn(
                    MODEL_GRID,
                    'h-9 w-full rounded-lg px-3 text-left text-[12.5px] outline-none transition-colors focus-visible:ring-1 focus-visible:ring-accent/60',
                    chosen ? 'bg-fg/[0.06]' : 'hover:bg-fg/[0.03]',
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-[3px]" style={{ background: colors(key) }} />
                    <span className="min-w-0 truncate text-fg">{modelTitle(entry.model)}</span>
                    <span className="max-w-[45%] shrink-0 truncate text-[11.5px] text-fg-subtle">{entry.model.providerId}</span>
                  </span>
                  <span className={WIDE}>{trends && <Trend values={trends.get(key) ?? []} color={colors(key)} />}</span>
                  <span className={cell('tokens')}>{formatTokens(totalTokens(entry.tokens))}</span>
                  <span className={cell('cost')}>{formatCost(entry.cost)}</span>
                  <span className={cn(WIDE, cell('steps'))}>{formatCount(entry.steps)}</span>
                  <span className={cn(WIDE, 'flex items-center gap-2')} title={`${formatMetric(metric, value)} of ${formatMetric(metric, all)}`}>
                    <span aria-hidden="true" className="h-1 flex-1 overflow-hidden rounded-full bg-fg/[0.07]">
                      {value > 0 && <span className="block h-full rounded-full" style={{ width: `max(2px, ${(value / most) * 100}%)`, background: colors(key) }} />}
                    </span>
                    <span className="w-8 text-right tabular-nums text-fg-muted">{percent(value, all)}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </>
  )
}

const TOOL_GRID = 'grid grid-cols-[minmax(0,1fr)_5rem_7rem_6rem] items-center gap-x-4'

/** The tools called, as plain figures: a side note to the models. */
export function UsageTools({ tools }: { tools: ChatUsageTool[] }): JSX.Element {
  return (
    <>
      <div className={cn(TOOL_GRID, 'h-8 shrink-0 border-b border-line px-6 text-[11.5px] text-fg-subtle')}>
        <span>Tool</span>
        <span className="text-right">Calls</span>
        <span className="text-right">Failed</span>
        <span className="text-right" title="Half of the calls took less than this">Typical time</span>
      </div>
      <div {...hoverScrollbar} className="hover-scrollbar min-h-0 flex-1 overflow-y-auto px-3 py-1.5" data-testid="usage-tools">
        {tools.length === 0 && <p className="py-8 text-center text-xs text-fg-muted">No tools were called in this time.</p>}
        <ul>
          {tools.map((tool) => (
            <li key={tool.name} data-testid="usage-tool" className={cn(TOOL_GRID, 'h-8 px-3 text-[12.5px] tabular-nums')}>
              <span className="truncate text-fg" title={tool.name}>{tool.name}</span>
              <span className="text-right text-fg">{formatCount(tool.calls)}</span>
              <span className="text-right text-fg-muted">
                {tool.failed > 0 ? <>{formatCount(tool.failed)} <span className="text-fg-subtle">({percent(tool.failed, tool.calls)})</span></> : <span className="text-fg-subtle">None</span>}
              </span>
              <span className="text-right text-fg-muted">{tool.medianMs === undefined ? '' : tool.medianMs < 1000 ? `${Math.round(tool.medianMs)} ms` : formatDuration(tool.medianMs)}</span>
            </li>
          ))}
        </ul>
      </div>
    </>
  )
}
