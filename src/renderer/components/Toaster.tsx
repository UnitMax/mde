import { useEffect, useState } from 'react'
import { ToastCard } from '@/components/ToastCard'
import { useToasts, type Toast } from '@/store/toasts'

function AppToast({ toast }: { toast: Toast }): JSX.Element {
  const dismiss = useToasts((state) => state.dismiss)
  return (
    <ToastCard
      toast={{ ...toast, openable: Boolean(toast.onOpen) }}
      onOpen={() => {
        toast.onOpen?.()
        dismiss(toast.id)
      }}
      onDismiss={() => dismiss(toast.id)}
    />
  )
}

/**
 * The toasts, in the bottom-right corner over everything. Their time runs only while MDE is the window in use and
 * the pointer or keyboard is not on them, so one is never missed by looking away.
 */
export function Toaster(): JSX.Element | null {
  // The ones on the desktop are drawn there; they come in here when MDE is the window in use again.
  const all = useToasts((state) => state.toasts)
  const toasts = all.filter((toast) => toast.surface === 'app')
  const [focused, setFocused] = useState(() => typeof document === 'undefined' || document.hasFocus())

  useEffect(() => {
    const update = (): void => setFocused(document.hasFocus())
    window.addEventListener('focus', update)
    window.addEventListener('blur', update)
    return () => {
      window.removeEventListener('focus', update)
      window.removeEventListener('blur', update)
    }
  }, [])

  if (toasts.length === 0) return null
  return (
    <section
      aria-label="Notifications"
      className="mde-toasts pointer-events-none fixed bottom-4 right-4 z-[70] flex w-[340px] max-w-[calc(100vw-2rem)] flex-col"
      data-paused={focused ? undefined : ''}
      data-testid="toaster"
    >
      {toasts.map((toast) => (
        <AppToast key={toast.id} toast={toast} />
      ))}
    </section>
  )
}
