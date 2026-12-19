import { pastePromptReasons, type PasteReview } from '@/terminal/paste-review'

export function PastePreview({ review }: { review: PasteReview }) {
  return (
    <>
      <div
        className="mt-1 max-h-48 overflow-auto whitespace-pre rounded border border-line bg-elevated px-2 py-1 font-mono text-fg-subtle"
        data-testid="terminal-paste-preview"
      >
        {review.lines.map((line, index) => (
          <div key={index}>
            {line.length === 0 ? '\u00a0' : line.map((segment, part) => segment.marked
              ? <mark key={part} className="rounded-sm bg-danger/20 px-0.5 text-danger">{segment.text}</mark>
              : <span key={part}>{segment.text}</span>)}
          </div>
        ))}
        {review.truncated && <div>…</div>}
      </div>
      {pastePromptReasons(review).map((reason) => (
        <p key={reason} className="mt-1 font-medium text-danger">{reason}</p>
      ))}
    </>
  )
}
