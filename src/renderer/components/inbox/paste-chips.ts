import { isolateHistory } from '@codemirror/commands'
import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { isLongPaste, pastedTexts, pastedTextToken, pasteName, pasteSize, type PastedText } from '@shared/pasted-text'

/** Opens the paste that starts at this place in the reader, or closes the reader. */
export const openPaste = StateEffect.define<number | null>()

interface Pastes {
  all: readonly PastedText[]
  /** Where the paste shown in the reader starts. */
  open: number | null
  chips: DecorationSet
}

const SVG = 'http://www.w3.org/2000/svg'

/** Lucide's "clipboard-paste". */
function pasteIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  for (const [name, value] of Object.entries({
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
  })) svg.setAttribute(name, value)
  svg.classList.add('chat-input-paste-icon')
  for (const d of [
    'M11 14h10', 'M16 4h2a2 2 0 0 1 2 2v1.344', 'm17 18 4-4-4-4',
    'M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 1.793-1.113',
    'M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z',
  ]) {
    const path = document.createElementNS(SVG, 'path')
    path.setAttribute('d', d)
    svg.append(path)
  }
  return svg
}

/** A paste in the message box: a button in the line, where the text was pasted. */
class PasteChip extends WidgetType {
  constructor(readonly name: string, readonly size: string, readonly open: boolean) { super() }

  override eq(other: PasteChip): boolean {
    return other.name === this.name && other.size === this.size && other.open === this.open
  }

  toDOM(view: EditorView): HTMLElement {
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'chat-input-paste'
    chip.dataset.testid = 'chat-input-paste'
    const name = document.createElement('span')
    name.className = 'chat-input-paste-name'
    const size = document.createElement('span')
    size.className = 'chat-input-paste-size'
    chip.append(pasteIcon(), name, size)
    // The press must not take the caret; the click opens the reader, or closes it.
    chip.addEventListener('mousedown', (event) => event.preventDefault())
    chip.addEventListener('click', () => {
      const at = view.posAtDOM(chip)
      view.dispatch({ effects: openPaste.of(view.state.field(pasteField).open === at ? null : at) })
    })
    this.updateDOM(chip)
    return chip
  }

  // The chip stays the same element while its text is edited, so it keeps the focus and does not blink.
  override updateDOM(chip: HTMLElement): boolean {
    chip.querySelector('.chat-input-paste-name')!.textContent = this.name
    chip.querySelector('.chat-input-paste-size')!.textContent = this.size
    chip.title = 'Pasted text. Click to read or edit it.'
    chip.setAttribute('aria-label', `Pasted text: ${this.name}, ${this.size}`)
    chip.setAttribute('aria-expanded', String(this.open))
    return true
  }

  // A press and a key on the chip are the chip's: Enter opens it and does not send the message.
  override ignoreEvent(): boolean { return true }
}

function read(state: EditorState, wanted: number | null): Pastes {
  const all = pastedTexts(state.doc.toString())
  const open = all.some((paste) => paste.start === wanted) ? wanted : null
  const chips = Decoration.set(all.map((paste) => Decoration.replace({
    widget: new PasteChip(pasteName(paste.content), pasteSize(paste.content), paste.start === open),
  }).range(paste.start, paste.end)))
  return { all, open, chips }
}

export const pasteField = StateField.define<Pastes>({
  create: (state) => read(state, null),
  update: (value, transaction) => {
    let open = value.open === null ? null : transaction.changes.mapPos(value.open, 1)
    let asked = false
    for (const effect of transaction.effects) if (effect.is(openPaste)) {
      open = effect.value
      asked = true
    }
    return transaction.docChanged || asked ? read(transaction.state, open) : value
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.chips),
    // One piece: the caret steps over it, and Backspace takes all of it.
    EditorView.atomicRanges.of((view) => view.state.field(field).chips),
  ],
})

/** The paste shown in the reader. */
export function openedPaste(state: EditorState): PastedText | null {
  const { all, open } = state.field(pasteField)
  return all.find((paste) => paste.start === open) ?? null
}

/** Puts pasted text in for the selection: as a chip when it is long, unless it brings chips of its own (a message copied from a box). */
export function insertPaste(view: EditorView, text: string): void {
  const { state } = view
  if (!isLongPaste(text) || pastedTexts(text).length > 0) {
    view.dispatch(state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true })
    return
  }
  const { from, to } = state.selection.main
  const before = from > 0 && !/\s/.test(state.sliceDoc(from - 1, from)) ? ' ' : ''
  const after = to < state.doc.length && !/\s/.test(state.sliceDoc(to, to + 1)) ? ' ' : ''
  view.dispatch(state.replaceSelection(before + pastedTextToken(text) + after), {
    userEvent: 'input.paste',
    scrollIntoView: true,
    // A step of its own to undo, whatever was typed right before or after.
    annotations: isolateHistory.of('full'),
  })
}

/** Writes text over the opened paste: its new content, or with `plain` what takes the chip's place. */
export function writePaste(view: EditorView, content: string, plain = false): void {
  const paste = openedPaste(view.state)
  if (!paste || view.state.readOnly) return
  const old = view.state.sliceDoc(paste.start, paste.end)
  const next = plain ? content : pastedTextToken(content)
  // Only what differs is changed, so that a key typed in a long paste is a small step in the history.
  let head = 0
  while (head < old.length && head < next.length && old[head] === next[head]) head += 1
  let tail = 0
  while (tail < old.length - head && tail < next.length - head && old[old.length - 1 - tail] === next[next.length - 1 - tail]) tail += 1
  view.dispatch({
    changes: { from: paste.start + head, to: paste.end - tail, insert: next.slice(head, next.length - tail) },
    userEvent: 'input.edit-paste',
    ...(plain ? { selection: { anchor: paste.start + next.length }, effects: openPaste.of(null), annotations: isolateHistory.of('full') } : {}),
  })
}

/** Closes the reader and puts the caret behind the chip. A paste that was emptied goes. */
export function closePaste(view: EditorView, remove = false): void {
  const paste = openedPaste(view.state)
  if (!paste) return
  if (!view.state.readOnly && (remove || !paste.content.trim())) writePaste(view, '', true)
  else view.dispatch({ selection: { anchor: paste.end }, effects: openPaste.of(null), scrollIntoView: true })
}

export const pasteChips: Extension = [
  pasteField,
  EditorView.theme({
    '.chat-input-paste': {
      display: 'inline-flex',
      alignItems: 'baseline',
      gap: '5px',
      maxWidth: '100%',
      margin: '0 1px',
      padding: '0 6px',
      border: '1px solid color-mix(in srgb, var(--color-accent) 40%, transparent)',
      borderRadius: '5px',
      backgroundColor: 'color-mix(in srgb, var(--color-accent) 12%, transparent)',
      color: 'var(--color-fg)',
      fontSize: '12.5px',
      lineHeight: '1.5',
      whiteSpace: 'nowrap',
      textIndent: '0',
      verticalAlign: 'baseline',
      cursor: 'pointer',
      transition: 'background-color 120ms',
    },
    '.chat-input-paste:hover, .chat-input-paste[aria-expanded="true"]': {
      backgroundColor: 'color-mix(in srgb, var(--color-accent) 22%, transparent)',
    },
    '.chat-input-paste:focus-visible': { outline: '2px solid var(--color-accent)', outlineOffset: '1px' },
    '.chat-input-paste-icon': { width: '12px', height: '12px', flexShrink: '0', alignSelf: 'center', color: 'var(--color-accent)' },
    '.chat-input-paste-name': { minWidth: '0', maxWidth: '15rem', overflow: 'hidden', textOverflow: 'ellipsis' },
    '.chat-input-paste-size': { flexShrink: '0', color: 'var(--color-fg-muted)', fontVariantNumeric: 'tabular-nums' },
  }),
]
