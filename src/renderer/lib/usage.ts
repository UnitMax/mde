import type { ChatTokens, ChatUsageModel, ChatUsageSpan, ChatUsageStats } from '@shared/types'

/*
 * What the usage overview works out from OpenCode's statistics: the bars of its graph and the span of time each one
 * covers, the same figure read as tokens, dollars or model calls, and which models get a colour of their own.
 */

export const USAGE_RANGES = [
  { id: '7d', label: '7 days', days: 7 },
  { id: '30d', label: '30 days', days: 30 },
  { id: '90d', label: '90 days', days: 90 },
  { id: 'all', label: 'All time', days: null },
] as const
export type UsageRange = (typeof USAGE_RANGES)[number]['id']

export function usageDays(range: UsageRange): number | null {
  return USAGE_RANGES.find((entry) => entry.id === range)?.days ?? null
}

/** Midnight, local time, `days - 1` days before today: a range of 7 days ends today and holds 7 dates. */
export function usageSince(range: UsageRange, now = Date.now()): number | undefined {
  const days = usageDays(range)
  if (!days) return undefined
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  start.setDate(start.getDate() - (days - 1))
  return start.getTime()
}

function dateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function parseDay(key: string): Date {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(year!, month! - 1, day!)
}

export type UsageUnit = 'day' | 'week' | 'month'

export interface UsageBucket {
  /** The first day of the bucket, `YYYY-MM-DD`. */
  date: string
  unit: UsageUnit
  /** Local midnight at its start and at its end (exclusive), epoch ms. */
  from: number
  to: number
  /** Model calls. */
  steps: number
}

/** All time is drawn a bar per week up to this many, then a bar per month. */
const MAX_WEEKS = 53

function startOf(unit: UsageUnit, date: Date): Date {
  const start = new Date(date)
  start.setHours(0, 0, 0, 0)
  if (unit === 'week') start.setDate(start.getDate() - ((start.getDay() + 6) % 7))
  if (unit === 'month') start.setDate(1)
  return start
}

function next(unit: UsageUnit, date: Date): Date {
  const end = new Date(date)
  if (unit === 'month') end.setMonth(end.getMonth() + 1)
  else end.setDate(end.getDate() + (unit === 'week' ? 7 : 1))
  return end
}

/**
 * The activity as bars, those without any included: a bar per day for a range of days; for all time a bar per week
 * (starting Monday), or per month once there are more than a year of weeks, from the first with activity to this one.
 */
export function usageBuckets(activity: ChatUsageStats['activity'], since: number | undefined, now = Date.now()): UsageBucket[] {
  if (since === undefined && activity.length === 0) return []
  const today = new Date(now)
  const first = since === undefined ? parseDay(activity[0]!.date) : new Date(since)
  const weeks = (startOf('week', today).getTime() - startOf('week', first).getTime()) / (7 * 86_400_000) + 1
  const unit: UsageUnit = since !== undefined ? 'day' : weeks > MAX_WEEKS ? 'month' : 'week'
  const steps = new Map<string, number>()
  for (const entry of activity) {
    const key = dateKey(startOf(unit, parseDay(entry.date)))
    steps.set(key, (steps.get(key) ?? 0) + entry.steps)
  }
  const result: UsageBucket[] = []
  for (let day = startOf(unit, first); day.getTime() <= now; day = next(unit, day)) {
    const key = dateKey(day)
    result.push({ date: key, unit, from: day.getTime(), to: next(unit, day).getTime(), steps: steps.get(key) ?? 0 })
  }
  return result
}

/** A bucket in words: "Mon, Dec 21", "Week of Dec 15, 2026" or "December 2026". */
export function formatBucket(bucket: UsageBucket): string {
  const date = parseDay(bucket.date)
  if (bucket.unit === 'month') return date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
  if (bucket.unit === 'week') return `Week of ${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`
  return date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}

/** A bucket under the graph's axis. */
export function formatTick(bucket: UsageBucket): string {
  return parseDay(bucket.date).toLocaleDateString(undefined, bucket.unit === 'month' ? { month: 'short', year: '2-digit' } : { month: 'short', day: 'numeric' })
}

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
const whole = new Intl.NumberFormat()

export function formatCount(value: number): string {
  return whole.format(value)
}

export function formatTokens(value: number): string {
  return value < 10_000 ? whole.format(value) : compact.format(value)
}

export function formatCost(value: number): string {
  if (value === 0) return '$0'
  if (value < 0.01) return '<$0.01'
  return `$${value.toFixed(value < 100 ? 2 : 0)}`
}

export function totalTokens(tokens: ChatTokens): number {
  return tokens.input + tokens.output + tokens.reasoning + tokens.cacheRead + tokens.cacheWrite
}

/** What the graph and the list of models measure. */
export type UsageMetric = 'tokens' | 'cost' | 'steps'

type Used = Pick<ChatUsageModel, 'steps' | 'tokens' | 'cost'>

export function metricValue(metric: UsageMetric, used: Used): number {
  return metric === 'tokens' ? totalTokens(used.tokens) : used[metric]
}

export function formatMetric(metric: UsageMetric, value: number): string {
  return metric === 'tokens' ? formatTokens(value) : metric === 'cost' ? formatCost(value) : formatCount(value)
}

/** The same figure on the axis: round numbers, so dollars only need cents below $5 or so. */
export function formatAxis(metric: UsageMetric, value: number): string {
  if (metric !== 'cost') return value < 1000 ? whole.format(value) : compact.format(value)
  return value === 0 ? '$0' : `$${Number.isInteger(value) ? whole.format(value) : value.toFixed(value < 0.01 ? 3 : 2)}`
}

export function percent(part: number, all: number): string {
  if (all <= 0 || part <= 0) return '0%'
  const value = (part / all) * 100
  return value < 1 ? '<1%' : `${Math.round(value)}%`
}

export function modelKey(model: ChatUsageModel['model']): string {
  return `${model.providerId}/${model.id}`
}

/** The name without its publisher: `deepseek/deepseek-v4-flash` reads as `deepseek-v4-flash`. */
export function modelTitle(model: ChatUsageModel['model']): string {
  return model.id.split('/').filter(Boolean).pop() ?? model.id
}

/** The models by what is measured, most first; ones that tie (all the free ones, by cost) by tokens. */
export function sortModels(models: readonly ChatUsageModel[], metric: UsageMetric): ChatUsageModel[] {
  return [...models].sort((a, b) =>
    metricValue(metric, b) - metricValue(metric, a) || totalTokens(b.tokens) - totalTokens(a.tokens) || b.steps - a.steps)
}

/** The models drawn in a colour of their own; the rest share a gray. */
export const COLORED_MODELS = 6

/**
 * Gives each of the leading models one of the six colours. A model that had one keeps it, so another range or another
 * measure does not repaint it; a newcomer takes the first one free.
 */
export function assignColors(previous: ReadonlyMap<string, number>, leading: readonly string[]): Map<string, number> {
  const result = new Map<string, number>()
  for (const key of leading) {
    const slot = previous.get(key)
    if (slot !== undefined) result.set(key, slot)
  }
  const taken = new Set(result.values())
  for (const key of leading) {
    if (result.has(key)) continue
    let slot = 0
    while (taken.has(slot)) slot += 1
    taken.add(slot)
    result.set(key, slot)
  }
  return result
}

/** The top of the axis and its steps: the smallest round scale of two to four steps that holds `max`. */
export function axisTicks(max: number, integer = false): number[] {
  if (max <= 0) return [0]
  const magnitude = 10 ** Math.floor(Math.log10(max))
  for (const factor of [0.25, 0.5, 1, 2, 2.5, 5]) {
    const step = factor * magnitude
    if (integer && !Number.isInteger(step)) continue
    const count = Math.ceil(max / step - 1e-9)
    if (count <= 4) return Array.from({ length: count + 1 }, (_, index) => Number((index * step).toPrecision(6)))
  }
  return [0, Math.ceil(max)]
}

/** One model's figure in each bucket, in at most `points` steps: neighbours are added up in a long history. */
export function modelTrend(values: readonly number[], points: number): number[] {
  if (values.length <= points) return [...values]
  const size = Math.ceil(values.length / points)
  // Counted from the end, so that the last step is as full as the others.
  const result: number[] = []
  for (let end = values.length; end > 0; end -= size) {
    result.unshift(values.slice(Math.max(0, end - size), end).reduce((sum, value) => sum + value, 0))
  }
  return result
}

/** How much more or less than before, in words: "18% more", "about the same", or nothing without a before. */
export function formatChange(now: number, before: number): { direction: 'up' | 'down' | 'same'; text: string } | null {
  if (before <= 0) return null
  const change = now / before - 1
  if (Math.abs(change) < 0.005) return { direction: 'same', text: 'Same' }
  if (change >= 9) return { direction: 'up', text: `${Math.round(change + 1)}×` }
  return { direction: change > 0 ? 'up' : 'down', text: `${Math.max(1, Math.round(Math.abs(change) * 100))}%` }
}

/** The part of a span one model used, or null when it was not used in it. */
export function modelIn(span: ChatUsageSpan | undefined, key: string): ChatUsageModel | null {
  return span?.models.find((entry) => modelKey(entry.model) === key) ?? null
}
