import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, LoaderCircle, RefreshCw, Search, X } from 'lucide-react'
import {
  USAGE_HISTORY_SPANS,
  type ChatTokens, type ChatUsageModel, type ChatUsageSpan, type ChatUsageState, type ChatUsageStats, type InboxFolder,
} from '@shared/types'
import { UsageChart, type UsageSeries } from '@/components/inbox/UsageChart'
import { UsageModels, UsageTools } from '@/components/inbox/UsageLists'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { hoverScrollbar } from '@/lib/hover-scrollbar'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { mcpTargetKey } from '@/lib/mcp'
import {
  assignColors, COLORED_MODELS, formatChange, formatCost, formatCount, formatMetric, formatTokens, metricValue, modelIn, modelKey, modelTitle,
  percent, sortModels, totalTokens, USAGE_RANGES, usageBuckets, usageDays, usageSince, type UsageBucket, type UsageMetric, type UsageRange,
} from '@/lib/usage'
import { cn } from '@/lib/utils'
import { seriesColor } from '@/lib/view-format'
import { useInboxChat } from '@/store/inbox-chat'

/** One folder per OpenCode service the Inbox uses, the project in view's first: each service counts its own sessions. */
export function usageServices(folders: readonly InboxFolder[], preferred: InboxFolder | null): { key: string; label: string; folder: InboxFolder }[] {
  const ordered = preferred ? [preferred, ...folders.filter((folder) => folder.id !== preferred.id)] : folders
  const services = new Map<string, { key: string; label: string; folder: InboxFolder }>()
  for (const folder of ordered) {
    const key = mcpTargetKey(folder.target)
    if (!services.has(key)) services.set(key, { key, label: folder.target.kind === 'wsl' ? folder.target.distro : 'This computer', folder })
  }
  return [...services.values()]
}

function timezone(): string | undefined {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    return /^[A-Za-z][A-Za-z0-9_+/-]{0,63}$/.test(zone) ? zone : undefined
  } catch {
    return undefined
  }
}

/** Whole seconds since it was put on screen, counted once a second. */
function useElapsedSeconds(): number {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const started = Date.now()
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [])
  return elapsed
}

/**
 * Says the statistics are on their way. OpenCode counts them afresh from every message on each request, so a long
 * history (All time most of all) can take a while: the seconds and, after a few, why show the app is not stuck.
 */
function UsageLoading(): JSX.Element {
  const elapsed = useElapsedSeconds()
  return (
    <div role="status" data-testid="usage-loading" className="flex flex-col items-center gap-2 text-center">
      <div className="flex items-center gap-2 rounded-full border border-line bg-panel px-3 py-1.5 text-xs text-fg-muted shadow-sm">
        <LoaderCircle className="h-3.5 w-3.5 animate-spin text-fg-subtle" />
        <span>Reading OpenCode&rsquo;s statistics&hellip;</span>
        {elapsed >= 2 && <span data-testid="usage-loading-seconds" className="tabular-nums text-fg-subtle">{elapsed} s</span>}
      </div>
      {elapsed >= 5 && (
        <p data-testid="usage-loading-hint" className="max-w-xs rounded-md bg-panel/90 px-2 py-1 text-[11px] text-fg-subtle">
          OpenCode counts every session again each time, so a long history takes a while.
        </p>
      )}
    </div>
  )
}

/** The usage on screen: OpenCode's totals for a range, and the columns of its graph. */
interface Shown {
  stats: ChatUsageStats
  range: UsageRange
  folderId: string
  since: number | undefined
  buckets: UsageBucket[]
}

/** The graph's columns by model (null when this OpenCode cannot tell), and the same length of time before the range. */
interface History {
  of: Shown
  spans: ReadonlyMap<string, ChatUsageSpan> | null
  before: ChatUsageSpan | null
}

/**
 * Reads what each column of the graph used, by model. OpenCode only counts whole ranges, so every column with activity
 * is a count of its own; they are asked for in small groups, so that closing the dialog or choosing another range stops
 * a long history soon. Last comes the time before the range, to compare with.
 */
function useUsageHistory(open: boolean, shown: Shown | null): History | null {
  const [history, setHistory] = useState<History | null>(null)
  useEffect(() => {
    if (!open || !shown) return
    let current = true
    const { folderId, buckets, since, stats } = shown
    const read = async (): Promise<void> => {
      const used = buckets.filter((bucket) => bucket.steps > 0)
      const spans = new Map<string, ChatUsageSpan>()
      for (let start = 0; start < used.length; start += USAGE_HISTORY_SPANS) {
        const group = used.slice(start, start + USAGE_HISTORY_SPANS)
        const answer = await window.api.chat.usageHistory({ folderId, spans: group.map(({ from, to }) => ({ from, to })) })
        if (!current) return
        if (!answer.supported) return setHistory({ of: shown, spans: null, before: null })
        group.forEach((bucket, index) => { if (answer.spans[index]) spans.set(bucket.date, answer.spans[index]) })
      }
      setHistory({ of: shown, spans, before: null })
      if (since === undefined) return
      const answer = await window.api.chat.usageHistory({ folderId, spans: [{ from: 2 * since - Math.max(stats.to, since + 1), to: since }] })
      if (current && answer.supported) setHistory({ of: shown, spans, before: answer.spans[0] ?? null })
    }
    // The totals are on screen; without the split the graph falls back to the model calls OpenCode counts per day.
    read().catch(() => { if (current) setHistory((known) => known?.of === shown ? known : { of: shown, spans: null, before: null }) })
    return () => { current = false }
  }, [open, shown])
  return history?.of === shown ? history : null
}

const LABELS: Record<UsageMetric, string> = { tokens: 'Tokens', cost: 'Cost', steps: 'Model calls' }

function Change({ now, before, days }: { now: number; before: number; days: number }): JSX.Element | null {
  const change = formatChange(now, before)
  if (!change) return null
  const Icon = change.direction === 'up' ? ArrowUp : ArrowDown
  const words = { up: 'More than', down: 'Less than', same: 'About the same as' }[change.direction]
  return (
    <span data-testid="usage-change" title={`${words} in the ${days} days before`} className="flex items-center gap-0.5">
      {change.direction !== 'same' && <Icon aria-label={change.direction === 'up' ? 'Up' : 'Down'} className="h-3 w-3" />}
      {change.text}
    </span>
  )
}

/** A figure; one that the graph and the list can measure by is a button that makes them do so. */
function Figure({ label, value, detail, testId, chosen, onChoose }: { label: string; value: string; detail?: ReactNode; testId: string; chosen?: boolean; onChoose?: () => void }): JSX.Element {
  const body = (
    <>
      <span className={cn('block truncate text-xs', chosen ? 'text-fg' : 'text-fg-muted')}>{label}</span>
      <span className="mt-0.5 block truncate text-[22px] font-semibold leading-7 tracking-tight text-fg">{value}</span>
      <span className="flex h-4 items-center gap-1.5 truncate text-[11.5px] tabular-nums text-fg-subtle">{detail}</span>
    </>
  )
  const box = 'min-w-0 rounded-xl px-3 py-2 text-left'
  if (!onChoose) return <div data-testid={testId} className={box}>{body}</div>
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={chosen}
      onClick={onChoose}
      className={cn(box, 'outline-none transition-colors focus-visible:ring-1 focus-visible:ring-accent/60', chosen ? 'bg-fg/[0.06]' : 'hover:bg-fg/[0.03]')}
    >
      {body}
    </button>
  )
}

/** The token kinds, in the order they are stacked: what was sent (fresh, then cached), then what came back. Grays, as colour names models here. */
const TOKEN_KINDS = [
  { key: 'input', label: 'Input', share: 62 },
  { key: 'cacheRead', label: 'Cache read', share: 24 },
  { key: 'cacheWrite', label: 'Cache write', share: 40 },
  { key: 'output', label: 'Output', share: 88 },
  { key: 'reasoning', label: 'Reasoning', share: 48 },
] as const satisfies readonly { key: keyof ChatTokens; label: string; share: number }[]

function TokenMix({ tokens }: { tokens: ChatTokens }): JSX.Element | null {
  const total = totalTokens(tokens)
  if (total === 0) return null
  const kinds = TOKEN_KINDS.filter((kind) => tokens[kind.key] > 0)
  const shade = (share: number): string => `color-mix(in oklab, var(--color-fg) ${share}%, var(--color-elevated))`
  return (
    <div data-testid="usage-token-mix" className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[11.5px]">
      <div aria-hidden="true" className="flex h-1.5 min-w-32 flex-1 gap-0.5 overflow-hidden rounded-full">
        {kinds.map((kind) => (
          <div key={kind.key} className="transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${(tokens[kind.key] / total) * 100}%`, background: shade(kind.share), minWidth: 3 }} />
        ))}
      </div>
      <dl className="flex flex-wrap gap-x-4 gap-y-1">
        {kinds.map((kind) => (
          <div key={kind.key} className="flex items-center gap-1.5" title={`${formatCount(tokens[kind.key])} tokens`}>
            <span aria-hidden="true" className="h-2 w-2 rounded-[3px]" style={{ background: shade(kind.share) }} />
            <dt className="text-fg-muted">{kind.label}</dt>
            <dd className="tabular-nums text-fg">{formatTokens(tokens[kind.key])} <span className="text-fg-subtle">{percent(tokens[kind.key], total)}</span></dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/** A small group of choices on a soft ground, the chosen one raised. */
function Choices<T extends string>({ label, options, value, onChange, testId }: { label: string; options: readonly { id: T; label: ReactNode }[]; value: T | undefined; onChange: (id: T) => void; testId: string }): JSX.Element {
  return (
    <div role="tablist" aria-label={label} className="flex shrink-0 gap-0.5 rounded-lg bg-fg/[0.05] p-0.5">
      {options.map((entry) => (
        <button
          key={entry.id}
          type="button"
          role="tab"
          aria-selected={value === entry.id}
          data-testid={`${testId}-${entry.id}`}
          onClick={() => onChange(entry.id)}
          className={cn(
            'h-6 max-w-40 truncate rounded-md px-2.5 text-xs outline-none transition-colors focus-visible:ring-1 focus-visible:ring-accent/60',
            value === entry.id ? 'bg-elevated text-fg shadow-sm shadow-shade/10 [[data-mode=dark]_&]:bg-fg/[0.1]' : 'text-fg-muted hover:text-fg',
          )}
        >
          {entry.label}
        </button>
      ))}
    </div>
  )
}

interface View {
  metric: UsageMetric
  setMetric: (metric: UsageMetric) => void
  focus: string | null
  setFocus: (key: string | null) => void
  query: string
  setQuery: (query: string) => void
}

const NOTHING = { steps: 0, cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 } }

function Overview({ shown, history, view }: { shown: Shown; history: History | null; view: View }): JSX.Element {
  const { stats, range, buckets } = shown
  const { metric, setMetric, setFocus, query, setQuery } = view
  const [list, setList] = useState<'models' | 'tools'>('models')
  const slots = useRef<ReadonlyMap<string, number>>(new Map())
  const colored = useMemo(() => {
    const leading = sortModels(stats.models, metric).slice(0, COLORED_MODELS).filter((entry) => metricValue(metric, entry) > 0)
    slots.current = assignColors(slots.current, leading.map((entry) => modelKey(entry.model)))
    return slots.current
  }, [stats, metric])
  const colorOf = (key: string): string => {
    const slot = colored.get(key)
    return slot === undefined ? 'var(--usage-other)' : seriesColor(slot)
  }

  // A model chosen in one range may not have been used in another: every model is shown there.
  const chosen: ChatUsageModel | undefined = stats.models.find((entry) => modelKey(entry.model) === view.focus)
  const focus = chosen ? view.focus : null
  const series = useMemo((): UsageSeries[] => {
    if (chosen) {
      const key = modelKey(chosen.model)
      return [{ key, label: modelTitle(chosen.model), color: colored.has(key) ? colorOf(key) : 'var(--color-fg-muted)' }]
    }
    return [...colored].sort((a, b) => a[1] - b[1]).flatMap(([key, slot]) => {
      const entry = stats.models.find((model) => modelKey(model.model) === key)
      return entry ? [{ key, label: modelTitle(entry.model), color: seriesColor(slot) }] : []
    })
  }, [stats, colored, chosen])

  if (stats.steps === 0 && stats.sessions === 0) {
    return <p data-testid="usage-empty" className="flex flex-1 items-center justify-center p-10 text-sm text-fg-muted">No OpenCode activity in this time.</p>
  }

  const used = chosen ?? stats
  const before = history?.before ? (focus ? modelIn(history.before, focus) ?? NOTHING : history.before) : null
  const days = usageDays(range)
  const change = (id: UsageMetric): ReactNode => before && days && metricValue(id, before) > 0 ? <Change now={metricValue(id, used)} before={metricValue(id, before)} days={days} /> : null
  const compares = before !== null && (['tokens', 'cost', 'steps'] as const).some((id) => metricValue(id, before) > 0 && metricValue(id, used) > 0)
  const hasSplit = history !== null && history.spans !== null
  const unit = buckets[0]?.unit ?? 'day'

  return (
    <>
      <div className="grid shrink-0 grid-cols-5 gap-1 px-3 max-sm:grid-cols-3">
        <Figure testId="usage-total-tokens" label="Tokens" value={formatTokens(totalTokens(used.tokens))} chosen={metric === 'tokens'} onChoose={() => setMetric('tokens')}
          detail={<>{change('tokens')}<span className="truncate">{formatTokens(used.tokens.output + used.tokens.reasoning)} written</span></>} />
        <Figure testId="usage-cost" label="Cost" value={formatCost(used.cost)} chosen={metric === 'cost'} onChoose={() => setMetric('cost')}
          detail={used.cost === 0 ? 'Free or local' : change('cost') ?? 'Reported by OpenCode'} />
        <Figure testId="usage-steps" label="Model calls" value={formatCount(used.steps)} chosen={metric === 'steps'} onChoose={() => setMetric('steps')}
          detail={<>{change('steps')}<span className="truncate">{formatTokens(Math.round(totalTokens(used.tokens) / Math.max(1, used.steps)))} tokens each</span></>} />
        {chosen ? (
          <>
            <Figure testId="usage-share" label={`Share of ${LABELS[metric].toLocaleLowerCase()}`} value={percent(metricValue(metric, chosen), metricValue(metric, stats))} detail={`of ${formatMetric(metric, metricValue(metric, stats))}`} />
            <Figure testId="usage-cached" label="Read from cache" value={percent(chosen.tokens.cacheRead, chosen.tokens.input + chosen.tokens.cacheRead + chosen.tokens.cacheWrite)} detail="of what was sent" />
          </>
        ) : (
          <>
            <Figure testId="usage-sessions" label="Sessions" value={formatCount(stats.sessions)} detail={`${formatCount(stats.prompts)} prompts`} />
            <Figure testId="usage-days" label="Active days" value={formatCount(stats.activeDays)} detail={stats.streak > 1 ? `Up to ${formatCount(stats.streak)} in a row` : 'None in a row'} />
          </>
        )}
      </div>

      <div className="shrink-0 px-6 pb-4 pt-4">
        <div className="mb-3 flex h-6 items-center gap-2 text-xs">
          <h3 className="shrink-0 font-medium text-fg">{hasSplit ? LABELS[metric] : 'Model calls'} per {unit}</h3>
          {chosen ? (
            <button
              type="button"
              data-testid="usage-focus"
              title="Show every model"
              onClick={() => setFocus(null)}
              className="flex h-6 min-w-0 items-center gap-1.5 rounded-full bg-fg/[0.06] pl-2.5 pr-1.5 text-fg outline-none transition-colors hover:bg-fg/[0.1] focus-visible:ring-1 focus-visible:ring-accent/60"
            >
              <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-[3px]" style={{ background: series[0]?.color }} />
              <span className="truncate">{modelTitle(chosen.model)}</span>
              <X aria-hidden="true" className="h-3 w-3 shrink-0 text-fg-subtle" />
            </button>
          ) : null}
          <span role="status" className="ml-auto flex min-w-0 items-center gap-1.5 truncate text-fg-subtle" data-testid="usage-split-note">
            {!history && <LoaderCircle aria-hidden="true" className="h-3 w-3 shrink-0 animate-spin" />}
            {!history ? 'Splitting by model…' : !history.spans ? 'Could not split this by model' : compares ? `Arrows compare with the ${days} days before` : ''}
          </span>
        </div>
        <UsageChart buckets={buckets} spans={history?.spans ?? null} series={series} metric={metric} focused={chosen !== undefined} onFocus={setFocus} />
        <div className="mt-4 min-h-[18px]"><TokenMix tokens={used.tokens} /></div>
      </div>

      <section aria-label="Details" className="flex min-h-64 flex-1 flex-col border-t border-line">
        <div className="flex h-12 shrink-0 items-center gap-3 px-6">
          <Choices
            label="Details"
            testId="usage-list"
            value={list}
            onChange={setList}
            options={[
              { id: 'models', label: <>Models <span className="tabular-nums text-fg-subtle">{stats.models.length}</span></> },
              { id: 'tools', label: <>Tools <span className="tabular-nums text-fg-subtle">{stats.tools.length}</span></> },
            ]}
          />
          {list === 'models' ? (
            <label className="ml-auto flex h-7 w-48 items-center gap-2 rounded-lg px-2 text-fg-subtle transition-colors focus-within:bg-fg/[0.05] hover:bg-fg/[0.05]">
              <Search aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              <input
                data-testid="usage-search"
                aria-label="Find a model or provider"
                placeholder="Find a model or provider"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="min-w-0 flex-1 bg-transparent text-xs text-fg outline-none placeholder:text-fg-subtle"
              />
            </label>
          ) : (
            <span className="ml-auto truncate text-xs text-fg-subtle">
              {formatCount(stats.toolCalls)} calls{stats.toolFailures > 0 && `, ${formatCount(stats.toolFailures)} failed`}
            </span>
          )}
        </div>
        {list === 'models'
          ? <UsageModels models={stats.models} query={query} metric={metric} onMetric={setMetric} buckets={buckets} spans={history?.spans ?? null} colors={colorOf} focus={focus} onFocus={setFocus} />
          : <UsageTools tools={stats.tools} />}
      </section>
    </>
  )
}

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'done'; state: ChatUsageState }

function Message({ children, ...props }: { children: ReactNode; role?: 'alert'; 'data-testid'?: string }): JSX.Element {
  return <p {...props} className={cn('flex flex-1 items-center justify-center p-10 text-center text-sm', props.role === 'alert' ? 'text-danger' : 'text-fg-muted')}>{children}</p>
}

/**
 * OpenCode's usage overview, like `opencode stats`: totals, a graph over time split by model, every model used and,
 * behind a tab, the tools. It counts every session the OpenCode service holds, the ones started outside MDE too. Read
 * when opened and on Refresh; nothing is kept.
 */
export function InboxUsageDialog({ open, onOpenChange, project }: { open: boolean; onOpenChange: (open: boolean) => void; project: InboxFolder | null }): JSX.Element {
  const folders = useInboxChat((state) => state.folders)
  const services = useMemo(() => usageServices(folders, project), [folders, project])
  const [range, setRange] = useState<UsageRange>('30d')
  const [serviceKey, setServiceKey] = useState<string | null>(null)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [shown, setShown] = useState<Shown | null>(null)
  const [reload, setReload] = useState(0)
  const [metric, setMetric] = useState<UsageMetric>('tokens')
  const [focus, setFocus] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const service = services.find((entry) => entry.key === serviceKey) ?? services[0]
  const history = useUsageHistory(open, shown)

  useEffect(() => {
    if (!open || !service) return
    let current = true
    const since = usageSince(range)
    const folderId = service.folder.id
    setLoad({ status: 'loading' })
    window.api.chat.usage({ folderId, since, timezone: timezone() })
      .then((state) => {
        if (!current) return
        setLoad({ status: 'done', state })
        setShown(state.stats ? { stats: state.stats, range, folderId, since, buckets: usageBuckets(state.stats.activity, since) } : null)
      })
      .catch((error: unknown) => { if (current) setLoad({ status: 'error', message: ipcErrorMessage(error, 'Could not read OpenCode’s usage.') }) })
    return () => { current = false }
  }, [open, service?.folder.id, range, reload])

  const loading = load.status === 'loading'
  // A new count starts the seconds again.
  const loadKey = `${service?.key}:${range}:${reload}`
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="usage-overview flex h-[min(52rem,var(--dialog-room))] w-[calc(100vw-3rem)] max-w-[58rem] flex-col overflow-hidden rounded-2xl border-line p-0 focus:outline-none"
        data-testid="inbox-usage"
        showCloseButton={false}
        // Not the first range button: its focus ring would read as the chosen range.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          ;(event.currentTarget as HTMLElement | null)?.focus()
        }}
        onEscapeKeyDown={(event) => {
          // Escape first undoes the search, then the chosen model; the next one closes the overview.
          if (!query && !focus) return
          event.preventDefault()
          if (query) setQuery('')
          else setFocus(null)
        }}
      >
        <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 py-4 pl-6 pr-4">
          <div className="mr-auto min-w-0">
            <DialogTitle className="text-[15px]">Usage</DialogTitle>
            <DialogDescription className="mt-0.5 truncate">Every OpenCode session, not only the Inbox&rsquo;s threads</DialogDescription>
          </div>
          {services.length > 1 && (
            <Choices label="OpenCode" testId="usage-service" value={service?.key} onChange={setServiceKey} options={services.map((entry) => ({ id: entry.key, label: entry.label }))} />
          )}
          <Choices label="Time range" testId="usage-range" value={range} onChange={setRange} options={USAGE_RANGES} />
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              data-testid="usage-refresh"
              aria-label="Refresh"
              title="Refresh"
              disabled={loading || !service}
              onClick={() => setReload((value) => value + 1)}
              className="flex h-7 w-7 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-hover hover:text-fg disabled:opacity-50"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && service && 'animate-spin')} />
            </button>
            <DialogClose aria-label="Close" title="Close" className="flex h-7 w-7 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-hover hover:text-fg">
              <X className="h-4 w-4" />
            </DialogClose>
          </div>
        </header>

        {!service ? (
          <Message>Add a project to see OpenCode&rsquo;s usage.</Message>
        ) : load.status === 'error' ? (
          <Message role="alert">{load.message}</Message>
        ) : load.status === 'done' && !load.state.supported ? (
          <Message data-testid="usage-unsupported">This OpenCode has no usage statistics. Update OpenCode to see them.</Message>
        ) : shown ? (
          <div className="relative flex min-h-0 flex-1 flex-col" aria-busy={loading}>
            {/* The list scrolls on its own under the graph; a window too low for both scrolls the whole. */}
            <div {...hoverScrollbar} className={cn('hover-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto transition-opacity', loading && 'pointer-events-none opacity-40')}>
              <Overview shown={shown} history={history} view={{ metric, setMetric, focus, setFocus, query, setQuery }} />
            </div>
            {loading && (
              <div className="absolute inset-x-0 top-40 flex justify-center">
                <UsageLoading key={loadKey} />
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center"><UsageLoading key={loadKey} /></div>
        )}
      </DialogContent>
    </Dialog>
  )
}
