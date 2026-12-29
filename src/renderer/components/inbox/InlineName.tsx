import { useEffect, useRef, useState } from 'react'

/** A page's name, changed where it stands: leaving the field or Enter keeps it, Escape puts the old one back. */
export function InlineName({ id, label, testId, value, maxLength, onKeep }: {
  id?: string
  label: string
  testId: string
  value: string
  maxLength: number
  /** Called with a name that differs from `value`, without spaces around it; empty when the field was cleared. */
  onKeep: (name: string) => void
}): JSX.Element {
  const [draft, setDraft] = useState<string | null>(null)
  const now = useRef({ draft, value, onKeep })
  now.current = { draft, value, onKeep }

  const keep = (): void => {
    const name = now.current.draft?.trim()
    now.current.draft = null
    if (name !== undefined && name !== now.current.value) now.current.onKeep(name)
  }
  // The dialog can close with the field still being typed in, which then never loses the keyboard.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => keep(), [])

  return (
    <input
      id={id}
      aria-label={label}
      data-testid={testId}
      data-own-escape
      title="Rename"
      spellCheck={false}
      maxLength={maxLength}
      value={draft ?? value}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => { keep(); setDraft(null) }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') {
          now.current.draft = null
          setDraft(null)
        }
        if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
      }}
      className="-ml-1.5 h-7 w-full max-w-md truncate rounded-md bg-transparent px-1.5 text-[17px] font-semibold tracking-[-0.01em] text-fg outline-none transition-colors hover:bg-hover focus:bg-bg focus:ring-2 focus:ring-accent/70"
    />
  )
}
