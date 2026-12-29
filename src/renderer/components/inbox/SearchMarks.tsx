import { markTerms, type SearchTerms } from '@shared/text-search'

/** Text with the words that were searched for marked. */
export function SearchMarks({ text, terms }: { text: string; terms: SearchTerms | null }): JSX.Element {
  return (
    <>
      {markTerms(text, terms).map((piece, index) => (
        piece.marked ? <mark key={index} className="search-mark">{piece.text}</mark> : piece.text
      ))}
    </>
  )
}
