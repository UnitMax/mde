import { CHIEF_NOTE_LINE_LIMIT, CHIEF_NOTES_LIMIT } from '@shared/chief'
import { proposalText } from './chief-proposals'

/** The notes as they are kept: nothing invisible, no blank ends. Throws when they are too long. */
export function cleanChiefNotes(text: string): string {
  const notes = proposalText(text)
  if (notes.length > CHIEF_NOTES_LIMIT) throw new Error(`The notes would be longer than ${CHIEF_NOTES_LIMIT} characters. Take something out first.`)
  return notes
}

const bare = (line: string): string => line.replace(/^\s*(?:[-*•]\s+)?/, '').trim()

/**
 * The chief of staff changing its notes, a line at a time: a model that had to give the whole page would lose parts of it.
 * What goes must name one line, whole or by a part only that line has.
 */
export function changeChiefNotes(notes: string, change: { add?: string; remove?: string }): string {
  const lines = notes ? notes.split('\n') : []
  for (const gone of (change.remove ?? '').split('\n').map(bare).filter(Boolean)) {
    const wanted = gone.toLowerCase()
    const whole = lines.filter((line) => bare(line).toLowerCase() === wanted)
    const found = whole.length > 0 ? whole : lines.filter((line) => line.toLowerCase().includes(wanted))
    if (found.length !== 1) throw new Error(`${found.length === 0 ? 'No note says' : 'More than one note says'} “${gone.slice(0, 200)}”. Give the whole line as it stands in the notes.`)
    lines.splice(lines.indexOf(found[0]!), 1)
  }
  for (const line of proposalText(change.add ?? '').split('\n').map(bare).filter(Boolean)) {
    if (line.length > CHIEF_NOTE_LINE_LIMIT) throw new Error(`A note is one short line, up to ${CHIEF_NOTE_LINE_LIMIT} characters.`)
    if (!lines.some((item) => bare(item).toLowerCase() === line.toLowerCase())) lines.push(`- ${line}`)
  }
  return cleanChiefNotes(lines.join('\n'))
}
