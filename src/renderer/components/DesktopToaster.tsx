import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ToastCard, toastsAsk, toastsBelow } from '@/components/ToastCard'
import type { DesktopToastsState, ToastWindowApi } from '@shared/desktop-toasts'

/**
 * The toasts on the desktop, in the bottom-right corner of the screen, above every other window. The window is
 * see-through and lets clicks through everywhere but on the toasts: this tells MDE where they are, and MDE watches the
 * pointer (`DesktopToasts` in main). Time runs while nobody points at them and the person is at the computer.
 */
export function DesktopToaster({ api }: { api: ToastWindowApi }): JSX.Element | null {
  const [state, setState] = useState<DesktopToastsState>({ toasts: [], paused: false })
  const stack = useRef<HTMLElement>(null)
  const empty = state.toasts.length === 0

  useEffect(() => api.onState(setState), [api])

  // The stack grows and shrinks with its cards: as they come and go, and as their details unfold.
  useLayoutEffect(() => {
    const element = stack.current
    if (empty || !element) return undefined
    const report = (): void => {
      const { x, y, width, height } = element.getBoundingClientRect()
      void api.region({ x, y, width, height }).catch(() => {})
    }
    report()
    const observer = new ResizeObserver(report)
    observer.observe(element)
    return () => {
      observer.disconnect()
      void api.region({ x: 0, y: 0, width: 0, height: 0 }).catch(() => {})
    }
  }, [api, empty])

  if (empty) return null
  return (
    <section
      ref={stack}
      aria-label="MDE notifications"
      className="mde-toasts pointer-events-none fixed bottom-4 right-4 flex w-[340px] max-w-[calc(100vw-2rem)] flex-col"
      data-paused={state.paused ? '' : undefined}
      data-surface="desktop"
      data-testid="desktop-toaster"
    >
      {state.toasts.map((toast, index) => (
        <ToastCard
          key={toast.id}
          toast={toast}
          desktop
          below={toastsBelow(state.toasts, index)}
          guard={toastsAsk(state.toasts)}
          onAnswer={(action) => void api.answer(toast.id, action).catch(() => {})}
          onOpen={() => void api.open(toast.id).catch(() => {})}
          onDismiss={() => void api.dismiss(toast.id).catch(() => {})}
        />
      ))}
    </section>
  )
}
