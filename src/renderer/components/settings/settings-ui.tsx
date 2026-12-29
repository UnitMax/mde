import { createContext, useContext, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * What the settings search looks for, lower case and trimmed; empty while nothing is searched. Every row and block
 * reads it and draws itself only when it matches, so the search covers each page without a separate index.
 */
export const SettingsQueryContext = createContext('')

/** Whether a row sits in a card of rows, where it is drawn flush with a hairline between rows instead of boxed. */
export const SettingsCardContext = createContext(false)

/** The words of the query, each of which must be somewhere in the texts. */
export function settingsMatch(query: string, texts: readonly (string | undefined)[]): boolean {
  if (!query) return true
  const haystack = texts.filter(Boolean).join(' ').toLowerCase()
  return query.split(/\s+/).every((word) => haystack.includes(word))
}

/**
 * Whether something that belongs to a setting but is drawn outside its row (a warning under it, a list it governs)
 * is shown: when the setting would be, that is when the search is empty or matches the same words.
 */
export function useSettingVisible(texts: readonly (string | undefined)[]): boolean {
  return settingsMatch(useContext(SettingsQueryContext), texts)
}

/** The text with each word of the search marked. */
export function Highlight({ text }: { text: string }): JSX.Element {
  const query = useContext(SettingsQueryContext)
  if (!query) return <>{text}</>
  const words = query.split(/\s+/).filter(Boolean).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const parts = text.split(new RegExp(`(${words.join('|')})`, 'gi'))
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1
          ? <mark key={index} className="rounded-[3px] bg-warn/25 px-px text-inherit">{part}</mark>
          : part,
      )}
    </>
  )
}

/**
 * A page of Settings: its title and what it is for, then its groups. While searching, the page is shown among all the
 * others under a smaller heading, and only when something in it matches.
 */
export function SettingsPage({
  title,
  description,
  icon,
  searching,
  children,
  testId,
  action,
}: {
  title: string
  description?: string
  /** At the right of the title, for something that concerns the whole page. Not shown while searching. */
  action?: ReactNode
  icon?: ReactNode
  searching: boolean
  children: ReactNode
  testId?: string
}): JSX.Element {
  return (
    <section
      data-testid={testId}
      aria-label={title}
      className={cn('space-y-6', searching && '[&:not(:has([data-setting-match]))]:hidden')}
    >
      {searching ? (
        <h3 className="flex items-center gap-2 text-[13px] font-semibold text-fg-muted">
          {icon}
          {title}
        </h3>
      ) : (
        <header className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-[20px] font-semibold tracking-tight text-fg">{title}</h2>
            {description && <p className="mt-1 text-[13px] text-fg-muted">{description}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  )
}

/** A titled card of setting rows, told apart by hairlines. A card none of whose rows match the search is not shown. */
export function SettingsGroup({ title, description, children }: { title?: string; description?: string; children: ReactNode }): JSX.Element {
  return (
    <div className="[&:not(:has([data-setting-match]))]:hidden">
      {title && <h3 className="mb-2 text-[13px] font-semibold text-fg">{title}</h3>}
      {description && <p className="-mt-1 mb-2 text-[12px] text-fg-muted">{description}</p>}
      <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-elevated">
        <SettingsCardContext.Provider value={true}>{children}</SettingsCardContext.Provider>
      </div>
    </div>
  )
}

/**
 * One setting: its name and a line on what it does on the left, its control on the right. `keywords` are other words
 * someone might search it by. A control wider than a switch can go under the text with `stacked`.
 */
export function SettingRow({
  title,
  description,
  keywords,
  control,
  stacked = false,
  testId,
  icon,
  children,
}: {
  title: string
  /** Before the text, where rows stand for things more than for choices. */
  icon?: ReactNode
  description?: ReactNode
  keywords?: string
  control?: ReactNode
  stacked?: boolean
  testId?: string
  /** Shown under the row's text, such as a note on a value that cannot be used. */
  children?: ReactNode
}): JSX.Element | null {
  const query = useContext(SettingsQueryContext)
  const inCard = useContext(SettingsCardContext)
  const plain = typeof description === 'string' ? description : undefined
  if (!settingsMatch(query, [title, plain, keywords])) return null
  return (
    <div
      data-setting-match=""
      data-setting={title}
      data-testid={testId}
      className={cn(
        'flex gap-x-6 gap-y-2.5 px-4 py-3',
        stacked ? 'flex-col' : 'items-center',
        !inCard && 'rounded-xl border border-line bg-elevated',
      )}
    >
      {icon && <span className="-mr-2.5 shrink-0 text-fg-muted">{icon}</span>}
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-fg"><Highlight text={title} /></div>
        {description && (
          <div className="mt-0.5 text-[12px] leading-snug text-fg-muted">
            {plain !== undefined ? <Highlight text={plain} /> : description}
          </div>
        )}
        {children}
      </div>
      {control && <div className={cn('shrink-0', stacked && 'w-full')}>{control}</div>}
    </div>
  )
}

/**
 * A larger piece of Settings that keeps its own layout (the sandbox models, the browser's hosts, the shortcuts): the
 * search shows it whole when its title or keywords match, and hides it otherwise.
 */
export function SettingsBlock({
  title,
  keywords,
  children,
}: {
  title: string
  keywords: string
  children: ReactNode
}): JSX.Element | null {
  const query = useContext(SettingsQueryContext)
  if (!settingsMatch(query, [title, keywords])) return null
  return (
    <div data-setting-match="" data-setting={title} className="rounded-xl">
      {/* Inside, every row shows: the block matched as a whole. */}
      <SettingsQueryContext.Provider value="">
        <SettingsCardContext.Provider value={false}>{children}</SettingsCardContext.Provider>
      </SettingsQueryContext.Provider>
    </div>
  )
}
