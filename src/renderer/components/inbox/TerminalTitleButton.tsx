import { SquareTerminal } from 'lucide-react'
import { TitleBarButton } from '@/components/TitleBar'
import { cn } from '@/lib/utils'
import { useShortcutLabel } from '@/store/shortcuts'
import { useTerminalShown } from '@/store/terminal-place'
import { useHiddenTerminalNews } from './terminal-news'
import { toggleTerminal } from './TerminalOverlay'

/** The title bar's Terminal button: shows or hides the terminal wherever it is, from every view. */
export function TerminalTitleButton(): JSX.Element {
  const key = useShortcutLabel('toggle-terminal')
  const shown = useTerminalShown()
  const news = useHiddenTerminalNews()
  return (
    <TitleBarButton
      data-testid="title-terminal"
      aria-pressed={shown}
      aria-keyshortcuts={key.aria}
      aria-label={`Terminal${news ? `, ${news}` : ''}`}
      title={`${shown ? 'Hide' : 'Show'} the terminal${key.hint}${news ? `: ${news}` : ''}`}
      onClick={toggleTerminal}
      className={cn('relative text-[12px]', shown && 'bg-active text-fg')}
    >
      <SquareTerminal aria-hidden className="h-3.5 w-3.5" />
      Terminal
      {key.text && (
        <kbd aria-hidden className={cn('rounded border border-line px-1 font-sans text-[9px] leading-[13px] text-fg-subtle', !shown && 'opacity-70')}>
          {key.text}
        </kbd>
      )}
      {news && <span aria-hidden data-testid="title-terminal-news" className="absolute left-4 top-0.5 h-1.5 w-1.5 rounded-full bg-accent ring-2 ring-panel" />}
    </TitleBarButton>
  )
}
