import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChatMessage } from '@shared/types'
import { ChevronRight } from 'lucide-react'
import { ElapsedTime } from '@/components/ElapsedTime'
import { flowAttrs } from '@/components/inbox/chat-ui'
import { formatDuration, formatRate, spokenDuration } from '@/lib/duration'
import { cn } from '@/lib/utils'
import type { TurnStats } from '@/lib/chat'
import { turnFolds, type RenderBlock, type TurnFolds } from '@/lib/chat-tools'

/** The hairline that sets the answer apart: under the line that opens a turn, and over the one of its changes. */
export function TurnDivider({ className = 'mt-2' }: { className?: string }): JSX.Element {
  // Keep the 1px layout slot. Chromium snaps a thin positive border to a whole device pixel,
  // while a filled 1px box can alternate between one and two pixels at 175% scaling.
  return <div aria-hidden className={cn('h-px border-t-[0.25px] border-line', className)} />
}

function Dot(): JSX.Element {
  return (
    <span aria-hidden className="shrink-0 opacity-60">
      ·
    </span>
  )
}

/**
 * The line that opens a finished turn, as Codex and T3 Code show it: how long the agent worked on it and, when
 * OpenCode's numbers allow it, how fast the model generated, over a hairline that sets the answer apart. In the
 * Compact layout it also counts the tool calls and opens and shuts the work it folds away (`onToggle`): shut, only the
 * answer stays under the line.
 */
export function TurnDuration({
  ms,
  tokensPerSecond = null,
  tools,
  open = false,
  onToggle,
}: {
  ms: number
  tokensPerSecond?: number | null
  /** The tool calls of the turn, shown when the line folds the work away. */
  tools?: number
  open?: boolean
  onToggle?: () => void
}): JSX.Element {
  const words = (
    <>
      <span className="shrink-0">
        Worked for <span className="tabular-nums">{formatDuration(ms)}</span>
      </span>
      {tokensPerSecond !== null && (
        <>
          <Dot />
          <span
            className="shrink-0"
            data-testid="chat-turn-rate"
            title="Output and reasoning tokens per second while the model was generating, not counting the time tools ran"
          >
            <span className="tabular-nums">{formatRate(tokensPerSecond)}</span> tok/s
          </span>
        </>
      )}
      {tools !== undefined && tools > 0 && (
        <>
          <Dot />
          <span className="shrink-0" data-testid="chat-turn-tools">
            <span className="tabular-nums">{tools}</span> {tools === 1 ? 'tool call' : 'tool calls'}
          </span>
        </>
      )}
    </>
  )
  return (
    <div data-testid="chat-turn-duration" title={spokenDuration(ms)} {...flowAttrs('header')}>
      {onToggle ? (
        <button
          type="button"
          aria-expanded={open}
          data-testid="chat-turn-toggle"
          className="-mx-1 flex max-w-full cursor-pointer flex-wrap items-center gap-x-1.5 rounded px-1 text-[14px] leading-6 text-fg-muted transition-colors hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          onClick={onToggle}
        >
          {words}
          <ChevronRight aria-hidden className={cn('h-3.5 w-3.5 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
        </button>
      ) : (
        <div className="flex flex-wrap items-center gap-x-1.5 text-[14px] leading-6 text-fg-muted">{words}</div>
      )}
      <TurnDivider />
    </div>
  )
}

/**
 * The same line over a turn the agent is still at, the time so far counting up. `since` is where the count starts; null
 * starts it now.
 */
export function WorkingFor({ since }: { since: number | null }): JSX.Element {
  return (
    <div data-testid="chat-working" {...flowAttrs('header')}>
      <div className="flex flex-wrap items-center gap-x-1.5 text-[14px] leading-6 text-fg-muted">
        <span className="shrink-0">
          Working for <ElapsedTime since={since} className="tabular-nums" />
        </span>
      </div>
      <TurnDivider />
    </div>
  )
}

export interface TurnFolding {
  /** The layout a message draws: the folded one while its turn is shut, else its own. */
  planFor: (id: string) => readonly RenderBlock[] | undefined
  /** What the line that opens the turn begun by `id` adds in the Compact layout: its tool calls and its toggle. */
  toggleFor: (id: string) => { tools: number; open?: boolean; onToggle?: () => void } | undefined
}

/**
 * The finished turns of the Compact layout, each shut under its "Worked for" line until the person opens it. Off
 * (`enabled` false, the other layouts) every message draws its own layout and the line has no toggle. Which turns are
 * open is kept for as long as the conversation is shown; `resetKey` (the thread) starts them shut again.
 */
export function useTurnFolding(
  messages: readonly ChatMessage[],
  plans: ReadonlyMap<string, RenderBlock[]> | undefined,
  turns: TurnStats,
  enabled: boolean,
  resetKey: string,
): TurnFolding {
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => setOpened(new Set()), [resetKey])
  const last = useRef<TurnFolds>()
  const folds = useMemo(() => {
    const next = enabled && plans ? turnFolds(messages, plans, new Set(turns.startedBy.keys()), last.current) : undefined
    last.current = next
    return next
  }, [enabled, plans, messages, turns])
  // An opened turn draws its steps as rows straight away: opening the turn is the one click it takes.
  const flattened = useRef(new WeakMap<readonly RenderBlock[], RenderBlock[]>())
  const flat = (plan: RenderBlock[] | undefined): RenderBlock[] | undefined => {
    if (!plan || !plan.some((block) => block.kind === 'activity')) return plan
    let drawn = flattened.current.get(plan)
    if (!drawn) {
      drawn = plan.map((block) => (block.kind === 'activity' ? { ...block, flat: true } : block))
      flattened.current.set(plan, drawn)
    }
    return drawn
  }
  const toggle = useCallback((id: string) => setOpened((current) => {
    const next = new Set(current)
    if (!next.delete(id)) next.add(id)
    return next
  }), [])
  return {
    planFor: (id) => {
      const turn = folds?.turnOf.get(id)
      if (turn === undefined) return plans?.get(id)
      return opened.has(turn) ? flat(plans?.get(id)) : folds!.folded.get(id)
    },
    // A turn with nothing to fold (a reply and nothing else) has the line without a toggle that would do nothing.
    toggleFor: (id) => {
      if (!folds || !turns.startedBy.has(id)) return undefined
      const tools = folds.tools.get(id) ?? 0
      return folds.foldable.has(id) ? { tools, open: opened.has(id), onToggle: () => toggle(id) } : { tools }
    },
  }
}
