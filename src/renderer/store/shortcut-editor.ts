import { create } from 'zustand'
import {
  defaultKeys, formatChord, MAX_SHORTCUT_KEYS, refuseChord, resolveShortcuts, sameKeys, SHORTCUT_COMMANDS, shortcutCommand,
  shortcutOwner, shortcutsOverlap, type ShortcutId, type ShortcutKeys,
} from '@shared/shortcuts'
import { shortcutKeys, shortcutPlatform, useShortcuts } from '@/store/shortcuts'

/** A row of Settings that shows a command: the same command can be on two pages, but only one row records. */
export interface ShortcutTarget {
  id: ShortcutId
  place: string
  /** Which of its keys is being set; one past the last adds a key. */
  index: number
}

export interface ShortcutClash {
  id: ShortcutId
  place: string
  /** The keys the command is to have, one of which is taken. */
  next: readonly string[]
  chord: string
  owner: ShortcutId
  /** The key the owner would get in return, when it can have it. */
  swap: string | null
}

interface EditorState {
  target: ShortcutTarget | null
  /** Why the keys just pressed cannot be used; recording goes on. */
  refused: string | null
  clash: ShortcutClash | null
  /** What was just done, while it can be undone. */
  notice: { text: string; before: ShortcutKeys } | null
  /** Looking a shortcut up by its keys: null while not, 'waiting' until they are pressed, then the chord. */
  lookup: string | null
  record: (target: ShortcutTarget) => void
  stop: () => void
  setRefused: (refused: string | null) => void
  /** The keys pressed for the target: taken, refused, or in need of a decision. */
  press: (chord: string) => void
  /** Takes the target's key away. */
  remove: () => void
  settle: (how: 'swap' | 'replace') => void
  reset: (id: ShortcutId, place: string) => void
  resetAll: () => void
  undo: () => void
  dismissNotice: () => void
  setLookup: (lookup: string | null) => void
  /** Leaves whatever is open here, a clash or a lookup. False when nothing was. */
  escape: () => boolean
  clear: () => void
}

/** Every command this chord would be taken from. */
function owners(id: ShortcutId, chord: string, keys: ShortcutKeys): ShortcutId[] {
  return SHORTCUT_COMMANDS.filter((other) => other.id !== id && keys[other.id].includes(chord) && shortcutsOverlap(id, other.id)).map((other) => other.id)
}

/** The first of the wanted keys someone else has, as a question to answer; null when they are all free. */
function findClash(id: ShortcutId, place: string, next: readonly string[], keys: ShortcutKeys): ShortcutClash | null {
  for (const chord of next) {
    const owner = shortcutOwner(id, chord, keys)
    if (!owner) continue
    const mine = keys[id].find((key) => !next.includes(key))
    // A swap is only offered when it settles everything: one owner, which may have the key and does not clash over it.
    const swappable = mine !== undefined && next.every((key) => owners(id, key, keys).every((other) => other === owner)) &&
      refuseChord(owner, mine, shortcutPlatform()) === null &&
      shortcutOwner(owner, mine, { ...keys, [id]: next }) === null
    return { id, place, next, chord, owner, swap: swappable ? mine : null }
  }
  return null
}

export const useShortcutEditor = create<EditorState>((set, get) => {
  /** Gives the command its keys, or asks when one of them is taken. */
  const give = (id: ShortcutId, place: string, next: readonly string[]): void => {
    const keys = shortcutKeys()
    const clash = findClash(id, place, next, keys)
    if (clash) set({ clash })
    else if (!sameKeys(next, keys[id])) {
      set({ notice: null })
      useShortcuts.getState().setKeys({ ...keys, [id]: next })
    }
  }
  return {
    target: null,
    refused: null,
    clash: null,
    notice: null,
    lookup: null,
    record: (target) => set((state) => ({ target, refused: null, clash: null, lookup: state.lookup === 'waiting' ? null : state.lookup })),
    stop: () => set({ target: null, refused: null }),
    setRefused: (refused) => { if (get().refused !== refused) set({ refused }) },
    press: (chord) => {
      const { target } = get()
      if (!target) return
      const refused = refuseChord(target.id, chord, shortcutPlatform())
      if (refused) { set({ refused }); return }
      const next = [...shortcutKeys()[target.id]]
      next[target.index] = chord
      set({ target: null, refused: null })
      give(target.id, target.place, [...new Set(next)].slice(0, MAX_SHORTCUT_KEYS))
    },
    remove: () => {
      const { target } = get()
      set({ target: null, refused: null })
      const keys = shortcutKeys()
      const chord = target && keys[target.id][target.index]
      if (!target || !chord) return
      useShortcuts.getState().setKeys({ ...keys, [target.id]: keys[target.id].filter((key) => key !== chord) })
      set({ notice: { text: `Removed ${formatChord(chord, shortcutPlatform())} from ${shortcutCommand(target.id).title}`, before: keys } })
    },
    settle: (how) => {
      const { clash } = get()
      if (!clash) return
      const before = shortcutKeys()
      const swap = how === 'swap' ? clash.swap : null
      const after: Record<string, readonly string[]> = { ...before, [clash.id]: clash.next }
      const losers = new Set(clash.next.flatMap((chord) => owners(clash.id, chord, before)))
      for (const id of losers) {
        const kept = before[id].filter((chord) => !clash.next.includes(chord))
        // The key given in return takes the place of the one taken.
        after[id] = swap === null ? kept : [...new Set(before[id].flatMap((chord) => chord === clash.chord ? [swap] : kept.includes(chord) ? [chord] : []))]
      }
      const title = shortcutCommand(clash.owner).title
      set({
        clash: null,
        notice: { text: swap ? `Swapped with ${title}` : `Taken from ${title}`, before },
      })
      useShortcuts.getState().setKeys(after as ShortcutKeys)
    },
    reset: (id, place) => {
      set({ target: null, clash: null })
      give(id, place, defaultKeys(id, shortcutPlatform()))
    },
    resetAll: () => {
      const before = shortcutKeys()
      const count = changedShortcuts(before).length
      set({ target: null, clash: null, notice: { text: count === 1 ? 'Reset 1 shortcut' : `Reset ${count} shortcuts`, before } })
      useShortcuts.getState().setKeys(resolveShortcuts(shortcutPlatform(), {}))
    },
    undo: () => {
      const { notice } = get()
      if (!notice) return
      set({ notice: null, clash: null })
      useShortcuts.getState().setKeys(notice.before)
    },
    dismissNotice: () => set({ notice: null }),
    setLookup: (lookup) => set({ lookup, clash: null }),
    escape: () => {
      const { clash, lookup } = get()
      if (clash) set({ clash: null })
      else if (lookup !== null) set({ lookup: null })
      else return false
      return true
    },
    clear: () => set({ target: null, refused: null, clash: null, notice: null, lookup: null }),
  }
})

/** The commands whose keys are not the ones they come with. */
export function changedShortcuts(keys: ShortcutKeys): ShortcutId[] {
  return SHORTCUT_COMMANDS.filter(({ id }) => !sameKeys(keys[id], defaultKeys(id, shortcutPlatform()))).map(({ id }) => id)
}
