import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, RefreshCw } from 'lucide-react'

/**
 * Retry beside an error that stays on screen until the retry succeeds. It says it is at work only for its own
 * click: the same reading also runs in the background, where a spinner would come and go by itself.
 */
export function RetryButton({ onRetry }: { onRetry: () => Promise<unknown> }): JSX.Element {
  const [retrying, setRetrying] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const retry = async (): Promise<void> => {
    // Not `disabled`, which would take the keyboard focus away.
    if (retrying) return
    setRetrying(true)
    try {
      await onRetry()
    } catch {
      // What failed is told by the error beside the button.
    } finally {
      if (mounted.current) setRetrying(false)
    }
  }
  return (
    <button
      type="button"
      data-testid="retry"
      aria-disabled={retrying}
      className="flex shrink-0 cursor-pointer items-center gap-1 text-accent hover:underline aria-disabled:cursor-default aria-disabled:no-underline"
      onClick={() => void retry()}
    >
      {retrying
        ? <LoaderCircle aria-hidden className="h-3 w-3 animate-spin motion-reduce:animate-none" />
        : <RefreshCw aria-hidden className="h-3 w-3" />}
      {retrying ? 'Retrying…' : 'Retry'}
    </button>
  )
}
