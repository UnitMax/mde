import { useEffect, useState } from 'react'
import { sandboxReviewerProblem } from '@shared/sandbox'

/**
 * Why "Auto (reviewed)" cannot be chosen for a sandbox thread, or null: MDE sends the reviewer the requests from
 * outside the sandbox, so the reviewer must be on one of the sandbox's model endpoints. Main checks it again when the
 * mode is set and before every request, so a reading gone stale here is still refused there.
 */
export function useSandboxReviewerProblem(sandbox: boolean): string | null {
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    if (!sandbox) return
    let cancelled = false
    // Inside a promise: windows without these APIs (tests) only leave the mode as it is.
    Promise.resolve()
      .then(() => Promise.all([window.api.toolReviewer.settings(), window.api.sandbox.settings()]))
      .then(([reviewer, settings]) => {
        if (!cancelled) setProblem(sandboxReviewerProblem(reviewer.baseUrl, settings.endpoints))
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [sandbox])
  return sandbox ? problem : null
}
