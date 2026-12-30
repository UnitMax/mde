import { invertedEffects, isolateHistory } from '@codemirror/commands'
import { EditorState, StateEffect, StateField, type ChangeDesc, type Text } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import { cardAction, cardBar, cardFrame, draftSurface } from './composer-card'

interface Paste {
  from: number
  to: number
  open: boolean
}

const encoder = new TextEncoder()
const bytes = (text: string) => encoder.encode(text).length

// Typing next to a closed card stays outside it. An edit through its edge exposes the text.
function mapped(paste: Paste, changes: ChangeDesc): Paste | undefined {
  const { from, to, open } = paste
  let replaced = false
  let edited = false
  changes.iterChangedRanges((a, b) => {
    if (a <= from && b >= to) replaced = true
    if (a < to && b > from) edited = true
  })
  if (replaced) return undefined
  // The caret lands at the first character on expansion. Include text typed there in the paste.
  const start = changes.mapPos(from, open ? -1 : 1)
  const end = changes.mapPos(to, -1)
  if (start >= end) return undefined
  return { from: start, to: end, open: open || edited }
}

const restore = StateEffect.define<Paste>({ map: mapped })
const toggle = StateEffect.define<number>()

const pastes = StateField.define<readonly Paste[]>({
  create: () => [],
  update(previous, tr) {
    if (!tr.docChanged && !tr.effects.some((e) => e.is(toggle) || e.is(restore))) return previous
    const next: Paste[] = []
    for (const paste of previous) {
      const current = mapped(paste, tr.changes)
      if (!current) continue
      if (tr.effects.some((e) => e.is(toggle) && e.value === paste.from)) current.open = !current.open
      next.push(current)
    }
    function add(paste: Paste) {
      // A second paste inside an expanded one edits that paste, without nesting controls.
      if (!next.some((p) => p.from < paste.to && p.to > paste.from)) next.push(paste)
    }
    if (tr.isUserEvent('input.paste')) {
      tr.changes.iterChanges((_a, _b, from, to, inserted) => {
        if (inserted.lines > 200 || bytes(inserted.toString()) > 16 * 1024) add({ from, to, open: false })
      })
    }
    for (const effect of tr.effects) if (effect.is(restore)) add(effect.value)
    return next
  },
  provide: (field) => [
    EditorView.decorations.compute([field, 'doc', EditorState.readOnly], (state) => {
      const ranges = state.field(field).map((paste) => {
        const widget = new PasteCard(paste, state.doc, state.readOnly)
        return paste.open
          ? Decoration.widget({ widget, side: -1 }).range(paste.from)
          : Decoration.replace({ widget }).range(paste.from, paste.to)
      })
      return Decoration.set(ranges, true)
    }),
    EditorView.atomicRanges.of((view) => Decoration.set(view.state.field(field)
      .filter((p) => !p.open).map((p) => Decoration.replace({}).range(p.from, p.to)), true)),
  ],
})

// Undo of a removal (and redo of a paste) brings the card back with its text.
export const pasteCards = [
  pastes,
  // Otherwise an immediate Backspace can join the paste in history, making it impossible to undo just the deletion.
  EditorState.transactionExtender.of((tr) => tr.isUserEvent('input.paste')
    ? { annotations: isolateHistory.of('full') }
    : null),
  invertedEffects.of((tr) => tr.docChanged
    ? tr.startState.field(pastes).filter((p) => !mapped(p, tr.changes)).map((p) => restore.of(p))
    : []),
]

function control(label: string, path: string, action: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.title = label
  button.setAttribute('aria-label', label)
  button.className = cardAction
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('aria-hidden', 'true')
  const icon = document.createElementNS(svg.namespaceURI, 'path')
  icon.setAttribute('d', path)
  icon.setAttribute('fill', 'none')
  icon.setAttribute('stroke', 'currentColor')
  icon.setAttribute('stroke-width', '2')
  icon.setAttribute('stroke-linecap', 'round')
  icon.setAttribute('stroke-linejoin', 'round')
  svg.append(icon)
  button.append(svg)
  button.onmousedown = (event) => event.preventDefault()
  button.onclick = action
  return button
}

/** The document stays plain text. Opening a paste edits it in the same editor with the same undo stack. */
class PasteCard extends WidgetType {
  readonly text: string

  constructor(readonly paste: Paste, doc: Text, readonly disabled: boolean) {
    super()
    this.text = doc.sliceString(paste.from, paste.to)
  }

  override eq(other: PasteCard): boolean {
    return this.disabled === other.disabled && this.paste.from === other.paste.from && this.paste.open === other.paste.open && this.text === other.text
  }

  toDOM(view: EditorView): HTMLElement {
    const { from, to, open } = this.paste
    const card = document.createElement('span')
    card.dataset.testid = 'chat-paste'
    card.className = `${cardFrame} ${draftSurface} my-1 inline-flex w-full select-none pl-[18px] pr-1 align-middle indent-0`
    const bar = document.createElement('span')
    bar.className = cardBar
    const body = document.createElement('span')
    body.className = 'min-w-0 flex-1 cursor-pointer whitespace-normal'
    if (!open) {
      const preview = document.createElement('span')
      preview.className = 'line-clamp-2 break-words py-0.5'
      preview.textContent = this.text.trimStart().slice(0, 400)
      body.append(preview)
    }
    const source = document.createElement('span')
    source.className = 'block py-0.5 text-[11px] text-fg-subtle'
    const lines = this.text.split('\n').length
    source.textContent = `Pasted text · ${lines} ${lines === 1 ? 'line' : 'lines'} · ${(bytes(this.text) / 1024).toFixed(1)} KB`
    body.append(source)
    const flip = () => {
      view.dispatch({ effects: toggle.of(from), selection: { anchor: open ? to : from }, scrollIntoView: true })
      view.focus()
    }
    body.onmousedown = (event) => event.preventDefault()
    body.onclick = flip
    const expand = control(open ? 'Collapse pasted text' : 'Expand pasted text', open ? 'm18 15-6-6-6 6' : 'm6 9 6 6 6-6', flip)
    expand.setAttribute('aria-expanded', String(open))
    const remove = control('Remove pasted text', 'M18 6 6 18M6 6l12 12', () => {
      if (view.state.readOnly) return
      view.dispatch({
        changes: { from, to },
        selection: { anchor: from },
        userEvent: 'delete',
        annotations: isolateHistory.of('full'),
        scrollIntoView: true,
      })
      view.focus()
    })
    remove.disabled = this.disabled
    card.append(bar, body, expand, remove)
    return card
  }
}
