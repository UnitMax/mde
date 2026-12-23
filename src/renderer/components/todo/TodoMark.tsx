import type { TodoState } from '@/lib/todo'
import { cn } from '@/lib/utils'

/** The circle before a to-do: empty, half full while it is in progress, and checked when it is done. */
export function TodoGlyph({ state, quiet = false }: { state: TodoState; quiet?: boolean }): JSX.Element {
  return (
    <svg aria-hidden viewBox="0 0 18 18" fill="none" className="h-[18px] w-[18px] shrink-0">
      {state === 'done' ? (
        <>
          <circle cx="9" cy="9" r={quiet ? 7.2 : 8} strokeWidth="1.6" className={quiet ? 'stroke-line-strong' : 'fill-ok'} />
          <path d="m5.6 9.2 2.3 2.3 4.5-4.8" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={quiet ? 'stroke-fg-subtle' : 'stroke-panel'} />
        </>
      ) : (
        <>
          <circle
            cx="9" cy="9" r="7.2" strokeWidth="1.6"
            className={cn('transition-colors group-hover/mark:stroke-ok', state === 'started' ? 'stroke-accent' : 'stroke-fg-subtle/60')}
          />
          {state === 'started' && <path d="M9 4.6a4.4 4.4 0 0 1 0 8.8z" className="fill-accent transition-colors group-hover/mark:fill-ok" />}
        </>
      )}
    </svg>
  )
}

/** The circle as a button: a click finishes the to-do, or takes a finished one back. */
export function TodoMark({ state, title, leaving, onClick }: { state: TodoState; title: string; leaving: boolean; onClick: () => void }): JSX.Element {
  const label = state === 'done' ? 'Put back in To do' : 'Mark as done'
  return (
    <button
      type="button"
      aria-label={`${label}: ${title}`}
      title={label}
      disabled={leaving}
      data-testid="todo-mark"
      onClick={onClick}
      // Above the row's own button, which covers the whole row. The target reaches past the circle, to the row's edge.
      className="group/mark relative z-[1] mt-px h-[18px] w-[18px] shrink-0 cursor-pointer rounded-full before:absolute before:-inset-x-2 before:-inset-y-1.5 before:content-['']"
    >
      <TodoGlyph state={leaving ? 'done' : state} quiet={state === 'done' && !leaving} />
    </button>
  )
}
