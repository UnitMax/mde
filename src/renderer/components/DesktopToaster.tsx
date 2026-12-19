import { useEffect, useRef, useState } from 'react'
import { ToastCard } from '@/components/ToastCard'
import type { DesktopToastsState, ToastWindowApi } from '@shared/desktop-toasts'

/** Whether a point of the window is on a card, where the window takes the click rather than letting it through. */
function overCard(target: EventTarget | Element | null): boolean {
  return target instanceof Element && target.closest('[data-testid="toast"]') !== null
}

/**
 * The toasts on the desktop, in the bottom-right corner of the screen, above every other window. The window is
 * see-through and lets clicks through everywhere but on a card. Time runs while nobody points at them and the person
 * is at the computer; MDE says when they are away.
 */
export function DesktopToaster({ api }: { api: ToastWindowApi }): JSX.Element | null {
  const [state, setState] = useState<DesktopToastsState>({ toasts: [], paused: false })
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const over = useRef(false)

  const setOver = (next: boolean): void => {
    if (over.current === next) return
    over.current = next
    void api.pointer(next).catch(() => {})
  }

  useEffect(() => api.onState(setState), [api])

  useEffect(() => {
    const move = (event: MouseEvent): void => {
      pointer.current = { x: event.clientX, y: event.clientY }
      setOver(overCard(event.target))
    }
    const leave = (): void => {
      pointer.current = null
      setOver(false)
    }
    document.addEventListener('mousemove', move)
    document.documentElement.addEventListener('mouseleave', leave)
    return () => {
      document.removeEventListener('mousemove', move)
      document.documentElement.removeEventListener('mouseleave', leave)
    }
  }, [api])

  // A card that went from under a pointer that did not move would otherwise leave the window taking clicks there.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const at = pointer.current
      setOver(at ? overCard(document.elementFromPoint(at.x, at.y)) : false)
    })
    return () => cancelAnimationFrame(frame)
  }, [state])

  if (state.toasts.length === 0) return null
  return (
    <section
      aria-label="MDE notifications"
      className="mde-toasts pointer-events-none fixed bottom-4 right-4 flex w-[340px] max-w-[calc(100vw-2rem)] flex-col"
      data-paused={state.paused ? '' : undefined}
      data-surface="desktop"
      data-testid="desktop-toaster"
    >
      {state.toasts.map((toast) => (
        <ToastCard
          key={toast.id}
          toast={toast}
          source="MDE"
          onOpen={() => void api.open(toast.id).catch(() => {})}
          onDismiss={() => void api.dismiss(toast.id).catch(() => {})}
        />
      ))}
    </section>
  )
}
